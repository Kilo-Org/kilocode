#!/usr/bin/env node
// Step 1 of the secrets cutover: copy one GitHub Actions secret scope into Infisical.
//
// The workflow passes the job's whole `secrets` context as one JSON env value (`toJSON(secrets)`).
// For every name in it this script makes one Create-only request to Infisical EU, reads the stored
// value back, compares it with the source value in memory, and prints a names-only receipt:
// { source, repo, scope, name, outcome }. No value, prefix, length or digest is printed, written to
// disk or uploaded as an artifact.
//
// Outcomes: created_equal, exists_equal, exists_differs, failed. A name is never overwritten; an
// existing value is only read and compared.
//
// Credential: STEP1_WRITER_TOKEN, the access token of the one temporary machine identity that may
// create and read under /migration-temp/** in the production environment. Its name is excluded from
// the copy, as is GITHUB_TOKEN.
//
// Infisical EU project "kilo", environment `production` (the slug the cloud one-shot CI copiers
// and the runtime copier already write to). The destination of a name is
// /migration-temp/ci/<repo>/<scope>/<NAME> with scope `repo` or `env-<environment>`.
//
// Run: node script/github-secrets-export.mjs  (see main() for the env it reads).

import { appendFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const API_BASE = "https://eu.infisical.com"
export const PROJECT_ID = "8cf601df-1c5a-4c8f-9e21-7e9af6728b06" // EU project "kilo"
export const INFISICAL_ENVIRONMENT = "production"
export const SCOPE_ROOT = "/migration-temp/ci"
export const WRITER_TOKEN_NAME = "STEP1_WRITER_TOKEN"

// Design 4.1 / M3. Excluded names are skipped and receipted as `excluded` with a fixed reason.
// STS and UTS own their signing, login and bootstrap keys: the STS deploy job's own token lives in
// Infisical /sts-deploy under its own lifecycle, so a copy here would fork it. None of these names
// appears in the three repositories' secret lists today; the operator checks `gh secret list`
// before dispatch. Everything else is copied.
export const PLATFORM_NAMES = Object.freeze(["GITHUB_TOKEN"])
export const STS_UTS_KEY_NAMES = Object.freeze([
  "STS_DEPLOY_TOKEN",
  "STS_LOGIN_KEY",
  "STS_SIGNING_KEY",
  "UTS_DEPLOY_TOKEN",
  "UTS_LOGIN_KEY",
  "UTS_SIGNING_KEY",
])
export const EXCLUDED_NAMES = Object.freeze([...PLATFORM_NAMES, WRITER_TOKEN_NAME, ...STS_UTS_KEY_NAMES])

/** The exclusion reason of a name, or null when the name is copied. */
export function exclusionReason(name) {
  if (PLATFORM_NAMES.includes(name)) return "platform_injected"
  if (name === WRITER_TOKEN_NAME) return "writer_token"
  if (STS_UTS_KEY_NAMES.includes(name)) return "sts_uts_key"
  return null
}

const MAX_VALUE_BYTES = 65_536
const MAX_RESPONSE_BYTES = 1_048_576
const FETCH_TIMEOUT_MS = 15_000
const REPOSITORY_NAME = /^[A-Za-z0-9._-]{1,100}$/
const ENVIRONMENT_NAME = /^[^\p{Cc}/\\]{1,100}$/u
const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/

// Infisical's v4 create schema stores `val.at(-1) === "\n" ? `${val.trim()}\n` : val.trim()`.
// A value that rule would change is refused, never normalized.
export const infisicalStoredForm = (value) => (value.at(-1) === "\n" ? `${value.trim()}\n` : value.trim())

// Infisical parses `${...}` as a secret reference at create time.
const INFISICAL_REFERENCE = /\$\{[a-zA-Z0-9-_.]+\}/

/** The destination folder of one scope: /migration-temp/ci/<repo>/repo or .../env-<environment>. */
export function scopePath({ repo, environment = null }) {
  if (typeof repo !== "string" || !REPOSITORY_NAME.test(repo)) {
    throw new Error("invalid repository name")
  }
  if (environment === null) return `${SCOPE_ROOT}/${repo}/repo`
  if (
    typeof environment !== "string" ||
    !ENVIRONMENT_NAME.test(environment) ||
    environment.trim() !== environment ||
    environment === ""
  ) {
    throw new Error("invalid environment name")
  }
  return `${SCOPE_ROOT}/${repo}/env-${environment}`
}

/** The folder chain of a destination path, root first: [{ name, path }] for POST /api/v2/folders. */
export function folderChain(secretPath) {
  const chain = []
  let parent = "/"
  for (const name of secretPath.split("/").filter(Boolean)) {
    chain.push({ name, path: parent })
    parent = parent === "/" ? `/${name}` : `${parent}/${name}`
  }
  return chain
}

/**
 * Infisical does not auto-create folders on a secret create, and the temporary identity may only
 * create them under /migration-temp/**. Creates the chain root first and tolerates an existing
 * folder (the API answers 400 "already exists"). Returns false on any other answer.
 */
export async function ensureFolders({ secretPath, accessToken, fetchImpl }) {
  for (const { name, path } of folderChain(secretPath)) {
    const answer = await request(fetchImpl, `${API_BASE}/api/v2/folders`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        environment: INFISICAL_ENVIRONMENT,
        name,
        path,
      }),
    })
    if (answer.redirected) return false
    if (answer.status === 200) continue
    if (
      (answer.status === 400 || answer.status === 422) &&
      typeof answer.body?.message === "string" &&
      /already exists/i.test(answer.body.message)
    ) {
      continue
    }
    return false
  }
  return true
}

/** Why a source value cannot be stored and served back byte for byte, or null when it can. */
export function valueProblem(value) {
  if (value.length === 0) return "empty"
  if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) return "too_large"
  if (Buffer.from(value, "utf8").toString("utf8") !== value) return "not_utf8"
  if (INFISICAL_REFERENCE.test(value)) return "reference_syntax"
  if (infisicalStoredForm(value) !== value) return "would_be_trimmed"
  return null
}

/** The `::add-mask::` commands that redact every line of every value before anything else runs. */
export function maskCommands(secrets) {
  const commands = []
  for (const value of Object.values(secrets)) {
    if (typeof value !== "string") continue
    for (const raw of value.split("\n")) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw
      if (line === "") continue
      commands.push(`::add-mask::${line.replaceAll("%", "%25").replaceAll("\r", "%0D")}`)
    }
  }
  return commands
}

/**
 * The names this exporter writes for one scope, in order: every listed secret except the excluded
 * names. Nothing is filtered by value.
 */
export function exportNames(secrets) {
  return Object.keys(secrets)
    .filter((name) => exclusionReason(name) === null)
    .sort()
}

async function readBoundedJson(response) {
  const body = response.body
  if (!body) return undefined
  const reader = body.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let size = 0
  let text = ""
  let complete = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        complete = true
        return JSON.parse(text + decoder.decode())
      }
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) return undefined
      text += decoder.decode(value, { stream: true })
      value.fill(0)
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

async function request(fetchImpl, url, init) {
  const response = await fetchImpl(url, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  const body = await readBoundedJson(response)
  return { status: response.status, redirected: response.redirected, body }
}

async function readBack(fetchImpl, accessToken, name, secretPath) {
  const query = new URLSearchParams({
    projectId: PROJECT_ID,
    environment: INFISICAL_ENVIRONMENT,
    secretPath,
    type: "shared",
    viewSecretValue: "true",
    expandSecretReferences: "false",
    includeImports: "false",
  })
  const answer = await request(fetchImpl, `${API_BASE}/api/v4/secrets/${encodeURIComponent(name)}?${query}`, {
    method: "GET",
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (answer.redirected || answer.status !== 200 || typeof answer.body !== "object") return null
  const secret = answer.body?.secret
  if (
    secret === null ||
    typeof secret !== "object" ||
    secret.secretKey !== name ||
    secret.secretPath !== secretPath ||
    secret.environment !== INFISICAL_ENVIRONMENT ||
    typeof secret.secretValue !== "string"
  ) {
    return null
  }
  return secret.secretValue
}

/**
 * One row: Create-only, then read back and compare in memory. Never overwrites and never retries.
 * The returned receipt carries the four contract outcomes only.
 */
export async function copyOne({ repo, environment, name, value, accessToken, fetchImpl, foldersChecked = false }) {
  const receipt = {
    source: "github-actions",
    repo,
    scope: environment === null ? "repo" : `env-${environment}`,
    name,
    outcome: "failed",
  }
  const secretPath = scopePath({ repo, environment })
  // SECRET_NAME is checked by the caller; a source value that Infisical cannot store losslessly is
  // refused before any request.
  const problem = valueProblem(value)
  if (problem !== null) return { ...receipt, reason: problem }

  if (!foldersChecked) {
    let ready = false
    try {
      ready = await ensureFolders({ secretPath, accessToken, fetchImpl })
    } catch {
      ready = false
    }
    if (!ready) return { ...receipt, reason: "folder_failed" }
  }

  const body = JSON.stringify({
    projectId: PROJECT_ID,
    environment: INFISICAL_ENVIRONMENT,
    secretPath,
    type: "shared",
    secretValue: value,
  })
  let created = false
  try {
    const answer = await request(fetchImpl, `${API_BASE}/api/v4/secrets/${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body,
    })
    if (answer.redirected) return { ...receipt, reason: "create_unconfirmed" }
    if (answer.status === 200) {
      created = true
    } else if (
      answer.status !== 400 ||
      typeof answer.body?.message !== "string" ||
      !/already exists/i.test(answer.body.message)
    ) {
      return { ...receipt, reason: "create_refused" }
    }
  } catch {
    return { ...receipt, reason: "create_unconfirmed" }
  }

  let stored
  try {
    stored = await readBack(fetchImpl, accessToken, name, secretPath)
  } catch {
    stored = null
  }
  if (stored === null) return { ...receipt, reason: "readback_failed" }
  if (stored !== value) {
    // A created value that reads back different was not stored losslessly; an existing value that
    // differs is reported, never overwritten.
    return created ? { ...receipt, reason: "readback_differs" } : { ...receipt, outcome: "exists_differs" }
  }
  return { ...receipt, outcome: created ? "created_equal" : "exists_equal" }
}

/**
 * Writes one scope. Every row is attempted; one row's failure never stops the next. `log` receives
 * names-only lines. `skipNames` are names the repository scope already exported: an environment job
 * passes them so it copies only that environment's own names. Returns
 * { names, receipts, skipped, failed } where `failed` counts outcome 'failed'.
 */
export async function exportScope({
  repo,
  environment = null,
  secrets,
  accessToken,
  fetchImpl = fetch,
  log = () => {},
  skipNames = [],
}) {
  const names = exportNames(secrets)
  const skip = new Set(skipNames)
  const scope = environment === null ? "repo" : `env-${environment}`
  const base = { source: "github-actions", repo, scope }
  const receipts = []
  const skipped = []

  // One folder chain per scope; each row then skips its own check. A scope whose chain cannot be
  // created has no writable destination, so every row is failed without a create.
  let foldersReady = false
  try {
    foldersReady = await ensureFolders({
      secretPath: scopePath({ repo, environment }),
      accessToken,
      fetchImpl,
    })
  } catch {
    foldersReady = false
  }
  for (const name of Object.keys(secrets).sort()) {
    const exclusion = exclusionReason(name)
    if (exclusion !== null) {
      const receipt = { ...base, name, outcome: "excluded", reason: exclusion }
      receipts.push(receipt)
      log(`RECEIPT ${JSON.stringify(receipt)}`)
      continue
    }
    if (skip.has(name)) {
      // Copied by the repository-scope job; not this environment's own name.
      skipped.push(name)
      const receipt = { ...base, name, outcome: "excluded", reason: "repository_scope" }
      receipts.push(receipt)
      log(`RECEIPT ${JSON.stringify(receipt)}`)
      continue
    }
    const receipt = !SECRET_NAME.test(name)
      ? { ...base, name, outcome: "failed", reason: "invalid_name" }
      : !foldersReady
        ? { ...base, name, outcome: "failed", reason: "folder_failed" }
        : await copyOne({
            repo,
            environment,
            name,
            value: secrets[name],
            accessToken,
            fetchImpl,
            foldersChecked: true,
          })
    receipts.push(receipt)
    log(`RECEIPT ${JSON.stringify(receipt)}`)
  }
  const failed = receipts.filter((receipt) => receipt.outcome === "failed").length
  return { names, receipts, skipped, failed }
}

// ---- CLI -------------------------------------------------------------------------------------

function summary(receipts, skipped, scope) {
  const lines = [
    `### Step 1 export: ${scope}`,
    "",
    "Names only. `exists_*` rows were not written by this run.",
    "",
    "| Name | Outcome | Reason |",
    "|---|---|---|",
  ]
  for (const receipt of receipts) {
    lines.push(`| \`${receipt.name}\` | ${receipt.outcome} | ${receipt.reason ?? ""} |`)
  }
  if (skipped.length > 0) {
    lines.push("", "Copied by the repository-scope job, not here:", "", skipped.map((name) => `\`${name}\``).join(", "))
  }
  return `${lines.join("\n")}\n`
}

async function main(env = process.env) {
  const write = (line) => process.stdout.write(`${line}\n`)
  let secrets
  try {
    secrets = JSON.parse(env.SECRETS_JSON ?? "")
    if (secrets === null || typeof secrets !== "object" || Array.isArray(secrets)) throw new Error()
    for (const value of Object.values(secrets)) {
      if (typeof value !== "string") throw new Error()
    }
  } catch {
    write("::error::SECRETS_JSON is not a JSON object of strings; nothing was sent to Infisical")
    return 1
  }

  // Redact every value before anything else can print it.
  for (const command of maskCommands(secrets)) write(command)
  if (typeof env[WRITER_TOKEN_NAME] !== "string" || env[WRITER_TOKEN_NAME] === "") {
    write(`::error::${WRITER_TOKEN_NAME} is missing or empty; nothing was sent to Infisical`)
    return 1
  }

  const environment = env.SCOPE_ENVIRONMENT === undefined || env.SCOPE_ENVIRONMENT === "" ? null : env.SCOPE_ENVIRONMENT
  let scope
  try {
    scope = scopePath({ repo: env.SCOPE_REPO ?? "", environment })
  } catch {
    write("::error::SCOPE_REPO or SCOPE_ENVIRONMENT is not a valid scope; nothing was sent")
    return 1
  }

  // An environment job receives the repository job's names so it copies only the names that job did
  // not: `secrets` there is the environment's secrets layered over the repository's.
  let skipNames = []
  if (env.REPOSITORY_NAMES !== undefined && env.REPOSITORY_NAMES !== "") {
    try {
      skipNames = JSON.parse(env.REPOSITORY_NAMES)
      if (!Array.isArray(skipNames) || skipNames.some((name) => typeof name !== "string" || !SECRET_NAME.test(name))) {
        throw new Error()
      }
    } catch {
      write("::error::REPOSITORY_NAMES is not a JSON array of secret names; nothing was sent")
      return 1
    }
  }

  const { names, receipts, skipped, failed } = await exportScope({
    repo: env.SCOPE_REPO,
    environment,
    secrets,
    accessToken: env[WRITER_TOKEN_NAME],
    log: write,
    skipNames,
  })
  if (typeof env.GITHUB_OUTPUT === "string" && env.GITHUB_OUTPUT !== "") {
    // Names only: the repository job hands its name list to the environment jobs.
    try {
      appendFileSync(env.GITHUB_OUTPUT, `names=${JSON.stringify(names)}\n`)
    } catch {
      write("::error::could not write the names output")
      return 1
    }
  }
  if (receipts.some((receipt) => receipt.name === WRITER_TOKEN_NAME)) {
    write("::error::the writer token name reached the receipt set")
    return 1
  }
  write(
    `scope=${scope} rows=${receipts.length} created_equal=${receipts.filter((r) => r.outcome === "created_equal").length}` +
      ` exists_equal=${receipts.filter((r) => r.outcome === "exists_equal").length}` +
      ` exists_differs=${receipts.filter((r) => r.outcome === "exists_differs").length}` +
      ` excluded=${receipts.filter((r) => r.outcome === "excluded").length} failed=${failed}`,
  )

  if (typeof env.GITHUB_STEP_SUMMARY === "string" && env.GITHUB_STEP_SUMMARY !== "") {
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, summary(receipts, skipped, scope))
    } catch {
      write("::warning::could not write the step summary")
    }
  }
  return failed === 0 ? 0 : 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main()
}
