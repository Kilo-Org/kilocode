#!/usr/bin/env node
// Step 1 of the secrets cutover: copy one GitHub Actions secret scope into Infisical.
//
// The workflow passes the job's whole `secrets` context as one JSON env value (`toJSON(secrets)`)
// and the committed per-scope name list (`github-secret-scopes.json`). For every name this script
// creates the secret below EXPORT_ROOT with the shared writer, which reads the stored value back and
// compares it with the source in memory, and prints a names-only receipt:
// { source, scope, name, outcome }. No value, prefix, length or digest is printed, written to disk or
// uploaded as an artifact.
//
// Provenance: only a name on the committed list for this scope is copied, so the set is reviewed
// rather than whatever the context happens to hold. A name on the list but absent from the context
// is `failed` (missing_source). A name in the context that is on no list belongs to the organization
// and is copied to /migration-temp/ci/org-kilo-org/ by the cloud repository job only; every other
// scope receipts it as `excluded` / `org_inherited_skipped`.
//
// Outcomes: created_equal, exists_equal, exists_differs, failed (the shared writer's), plus
// `excluded` for a name this scope does not write. The job exits non-zero when a row failed or an
// existing value differs.
//
// Credential: STEP1_WRITER_TOKEN, the access token of the one temporary machine identity that may
// create and read under /migration-temp/** in the production environment. Its name is excluded from
// the copy, as is GITHUB_TOKEN and any STS_/UTS_ name.
//
// Destination of a name: /migration-temp/ci/repo-<repositoryId>-repo/<NAME> and
// /migration-temp/ci/repo-<repositoryId>-env-<environmentId>/<NAME>, the folder shape
// batch-copy/ci-copy-admission.mjs admits for the reviewed copy, and
// /migration-temp/ci/org-kilo-org/<NAME> for an organization name. The operator creates
// /migration-temp; the exporter creates the folders below it through the shared writer.
//
// Run: node script/github-secrets-export.mjs  (see main() for the env it reads).

import { appendFileSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { EXPORT_ROOT, SECRET_NAME, createFolders, exportSecret, summarizeOutcomes } from "./infisical-writer.mjs"

export const SCOPE_ROOT = `${EXPORT_ROOT}/ci`
export const ORG_FOLDER = "org-kilo-org"
export const WRITER_TOKEN_NAME = "STEP1_WRITER_TOKEN"
export const MAX_SECRETS_JSON_BYTES = 100 * 1024

// Design 4.1 / M3, hardened in M10. Excluded names are receipted as `excluded` with a fixed reason.
// STS and UTS own their signing, login and bootstrap keys: the STS deploy job's own token lives in
// Infisical /sts-deploy under its own lifecycle, so a copy here would fork it. The rule is a prefix
// rather than a list of guessed names, so no token-service key reaches Infisical under a name this
// file did not predict.
export const PLATFORM_NAMES = Object.freeze(["GITHUB_TOKEN"])
export const TOKEN_SERVICE_PREFIXES = Object.freeze(["STS_", "UTS_"])

const DECIMAL_ID = /^[1-9][0-9]{0,19}$/

/** The exclusion reason of a name, or null when the name is copied. */
export function exclusionReason(name) {
  if (PLATFORM_NAMES.includes(name)) return "platform_injected"
  if (name === WRITER_TOKEN_NAME) return "writer_token"
  if (TOKEN_SERVICE_PREFIXES.some((prefix) => name.startsWith(prefix))) return "token_service_prefix"
  return null
}

/** The destination folder of one scope, in the shape ci-copy-admission.mjs admits. */
export function scopePath({ repositoryId, environmentId = null }) {
  if (typeof repositoryId !== "string" || !DECIMAL_ID.test(repositoryId)) {
    throw new Error("invalid repository id")
  }
  if (environmentId === null) return `${SCOPE_ROOT}/repo-${repositoryId}-repo`
  if (typeof environmentId !== "string" || !DECIMAL_ID.test(environmentId)) {
    throw new Error("invalid environment id")
  }
  return `${SCOPE_ROOT}/repo-${repositoryId}-env-${environmentId}`
}

/** The folder of a name inherited from the organization. */
export function orgPath() {
  return `${SCOPE_ROOT}/${ORG_FOLDER}`
}

/**
 * Parse the committed scope list: { repository: [name], environments: { name: [name] } }. Throws on
 * any other shape, a non-array, or a name that is not a GitHub secret name.
 */
export function readScopeList(text) {
  const parsed = JSON.parse(text)
  const shapeOk =
    parsed !== null &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    Object.keys(parsed).sort().join(",") === "environments,repository" &&
    Array.isArray(parsed.repository) &&
    parsed.environments !== null &&
    typeof parsed.environments === "object" &&
    !Array.isArray(parsed.environments)
  if (!shapeOk) throw new Error("invalid scope list")
  const names = (value) => {
    if (!Array.isArray(value) || value.some((name) => typeof name !== "string" || !SECRET_NAME.test(name))) {
      throw new Error("invalid scope list")
    }
    return [...new Set(value)].sort()
  }
  const environments = {}
  for (const [environment, value] of Object.entries(parsed.environments)) {
    environments[environment] = names(value)
  }
  return { repository: names(parsed.repository), environments }
}

/** Why `SECRETS_JSON` cannot be used, or null: the size guard runs before parsing. */
export function secretsJsonProblem(text) {
  if (typeof text !== "string") return "missing"
  if (Buffer.byteLength(text, "utf8") > MAX_SECRETS_JSON_BYTES) return "too_large"
  return null
}

function listedFor(list, environmentName) {
  if (environmentName === null) return list.repository
  const names = list.environments[environmentName]
  if (names === undefined) throw new Error("no list for this environment")
  return names
}

/**
 * Writes one scope. Every row is attempted; one row's failure never stops the next. `log` receives
 * names-only lines. `copyOrgInherited` is true only in the cloud repository job. Returns
 * { receipts, counts, complete, failing }.
 */
export async function exportScope({
  repositoryId,
  environmentId = null,
  environmentName = null,
  list,
  secrets,
  accessToken,
  fetchImpl,
  log = () => {},
  copyOrgInherited = false,
}) {
  const scope = environmentName === null ? "repo" : `env-${environmentId}`
  const base = { source: "github-actions", scope }
  const listed = listedFor(list, environmentName)
  const inScope = new Set(listed)
  const allListed = new Set([...list.repository, ...Object.values(list.environments).flat()])
  const secretPath = scopePath({ repositoryId, environmentId })
  const receipts = []
  const written = {}

  const receipt = (name, outcome, reason, receiptScope = scope) => {
    const row = { ...base, scope: receiptScope, name, outcome }
    if (reason !== undefined) row.reason = reason
    receipts.push(row)
    log(`RECEIPT ${JSON.stringify(row)}`)
    if (outcome !== "excluded") written[name] = outcome
  }

  // One folder chain per destination this job writes: its scope, plus the organization folder in
  // the one job that copies inherited names. A chain that cannot be created fails its rows.
  const destinations = [{ path: secretPath, scope }]
  if (copyOrgInherited) destinations.push({ path: orgPath(), scope: "org" })
  const ready = {}
  for (const destination of destinations) {
    try {
      await createFolders({ paths: [destination.path], accessToken, fetchImpl })
      ready[destination.scope] = true
    } catch {
      ready[destination.scope] = false
    }
  }

  const write = async (name, destination) => {
    if (!ready[destination.scope]) {
      receipt(name, "failed", "folder_failed", destination.scope)
      return
    }
    const outcome = await exportSecret({
      name,
      secretPath: destination.path,
      value: secrets[name],
      accessToken,
      fetchImpl,
    })
    receipt(name, outcome, undefined, destination.scope)
  }

  for (const name of Object.keys(secrets).sort()) {
    const exclusion = exclusionReason(name)
    if (exclusion !== null) {
      receipt(name, "excluded", exclusion)
      continue
    }
    if (inScope.has(name)) {
      await write(name, destinations[0])
      continue
    }
    if (!allListed.has(name)) {
      // On no committed list: an organization secret this repository can read.
      if (copyOrgInherited) await write(name, destinations[1])
      else receipt(name, "excluded", "org_inherited_skipped")
      continue
    }
    // On another scope's list: not this scope's name.
    receipt(name, "excluded", list.repository.includes(name) ? "repository_scope" : "other_scope")
  }

  // Fail closed on a listed name the context does not hold: unset, empty, or visible only elsewhere.
  for (const name of listed) {
    if (Object.hasOwn(secrets, name)) continue
    receipt(name, "failed", "missing_source")
  }

  const { counts, complete } = summarizeOutcomes(written)
  const failing = receipts.filter((row) => row.outcome === "failed" || row.outcome === "exists_differs").length
  return { receipts, counts, complete, failing }
}

// ---- CLI -------------------------------------------------------------------------------------

function summary(receipts, scope) {
  const lines = [
    `### Step 1 export: ${scope}`,
    "",
    "Names only. `exists_*` rows were not written by this run.",
    "",
    "| Scope | Name | Outcome | Reason |",
    "|---|---|---|---|",
  ]
  for (const row of receipts) {
    lines.push(`| ${row.scope} | \`${row.name}\` | ${row.outcome} | ${row.reason ?? ""} |`)
  }
  return `${lines.join("\n")}\n`
}

async function main(env = process.env) {
  const write = (line) => process.stdout.write(`${line}\n`)

  const problem = secretsJsonProblem(env.SECRETS_JSON)
  if (problem !== null) {
    write(`::error::SECRETS_JSON is ${problem}; nothing was sent to Infisical`)
    return 1
  }
  let secrets
  try {
    secrets = JSON.parse(env.SECRETS_JSON)
    if (secrets === null || typeof secrets !== "object" || Array.isArray(secrets)) throw new Error()
    for (const value of Object.values(secrets)) {
      if (typeof value !== "string") throw new Error()
    }
  } catch {
    write("::error::SECRETS_JSON is not a JSON object of strings; nothing was sent to Infisical")
    return 1
  }

  if (typeof env[WRITER_TOKEN_NAME] !== "string" || env[WRITER_TOKEN_NAME] === "") {
    write(`::error::${WRITER_TOKEN_NAME} is missing or empty; nothing was sent to Infisical`)
    return 1
  }

  const environmentName =
    env.SCOPE_ENVIRONMENT === undefined || env.SCOPE_ENVIRONMENT === "" ? null : env.SCOPE_ENVIRONMENT
  const environmentId =
    env.SCOPE_ENVIRONMENT_ID === undefined || env.SCOPE_ENVIRONMENT_ID === "" ? null : env.SCOPE_ENVIRONMENT_ID
  if ((environmentName === null) !== (environmentId === null)) {
    write("::error::SCOPE_ENVIRONMENT and SCOPE_ENVIRONMENT_ID must be set together")
    return 1
  }

  let scope
  let list
  try {
    scope = scopePath({ repositoryId: env.SCOPE_REPOSITORY_ID ?? "", environmentId })
    list = readScopeList(readFileSync(env.SCOPE_LIST ?? "", "utf8"))
  } catch {
    write("::error::the scope or its committed name list is invalid; nothing was sent")
    return 1
  }

  const { receipts, counts, complete, failing } = await exportScope({
    repositoryId: env.SCOPE_REPOSITORY_ID,
    environmentId,
    environmentName,
    list,
    secrets,
    accessToken: env[WRITER_TOKEN_NAME],
    log: write,
    copyOrgInherited: env.COPY_ORG_INHERITED === "true",
  })

  const excluded = receipts.filter((row) => row.outcome === "excluded").length
  write(
    `scope=${scope} rows=${receipts.length - excluded} created_equal=${counts.created_equal}` +
      ` exists_equal=${counts.exists_equal} exists_differs=${counts.exists_differs}` +
      ` failed=${counts.failed} excluded=${excluded} complete=${complete} failing=${failing}`,
  )

  if (typeof env.GITHUB_STEP_SUMMARY === "string" && env.GITHUB_STEP_SUMMARY !== "") {
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, summary(receipts, scope))
    } catch {
      write("::warning::could not write the step summary")
    }
  }
  return failing === 0 ? 0 : 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main()
}
