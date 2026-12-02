#!/usr/bin/env node
// Step 1 of the secrets cutover: copy one GitHub Actions secret scope into Infisical.
//
// The workflow passes each name of the scope's committed list as its own env entry
// (`NAME: ${{ secrets.NAME }}`), so this script reads exactly the names the reviewed list holds and
// nothing else. For every name it creates the secret below EXPORT_ROOT with the shared writer, which
// reads the stored value back and compares it with the source in memory, and prints a names-only
// receipt: { source, scope, name, outcome }. No value, prefix, length or digest is printed, written to
// disk or uploaded as an artifact.
//
// Provenance: only a name on the committed list for this scope is passed in at all. A listed name
// without a value is `failed` (missing_source). Cloud also commits an organization list, and its
// repository job copies those names to /migration-temp/ci/org-kilo-org/.
//
// Outcomes: created_equal, exists_equal, exists_differs, failed (the shared writer's), plus
// `excluded` for a name this scope does not write. The run exits non-zero when a row failed or an
// existing value differs.
//
// Credential: STEP1_WRITER_TOKEN, the access token of the one temporary machine identity that may
// create and read under /migration-temp/** in the production environment. Its name is excluded from
// the copy, as is GITHUB_TOKEN and any STS_/UTS_ name that is not on the include list.
//
// Destination of a name: /migration-temp/ci/repo-<repositoryId>-repo/<NAME> and
// /migration-temp/ci/repo-<repositoryId>-env-<environmentId>/<NAME>, the folder shape
// batch-copy/ci-copy-admission.mjs admits for the reviewed copy, and
// /migration-temp/ci/org-kilo-org/<NAME> for an organization name. The operator creates
// /migration-temp; the exporter creates the folders below it through the shared writer.
//
// Run: node script/github-secrets-export.mjs
//      node script/github-secrets-export.mjs --check-scopes <observed.json>
// The second form compares the committed list with a names file the operator produces with
// `gh secret list`, prints only name differences, and exits non-zero when they differ.

import { appendFileSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { EXPORT_ROOT, SECRET_NAME, createFolders, exportSecret, summarizeOutcomes } from "./infisical-writer.mjs"

export const SCOPE_ROOT = `${EXPORT_ROOT}/ci`
export const ORG_FOLDER = "org-kilo-org"
export const WRITER_TOKEN_NAME = "STEP1_WRITER_TOKEN"

// Design 4.1 / M3, hardened in M10 and M14. Excluded names are receipted with a fixed reason. STS and
// UTS own their signing, login and bootstrap keys: the STS deploy job's own token lives in Infisical
// /sts-deploy under its own lifecycle, so a copy here would fork it. The rule is a prefix rather than
// a list of guessed names, with an explicit include list for the few STS_/UTS_ names that are not
// token-service keys.
export const PLATFORM_NAMES = Object.freeze(["GITHUB_TOKEN"])
export const TOKEN_SERVICE_PREFIXES = Object.freeze(["STS_", "UTS_"])
export const PREFIX_INCLUDE = Object.freeze(["STS_WATCH_CLOUDFLARE_TOKEN"])

const DECIMAL_ID = /^[1-9][0-9]{0,19}$/
// The committed list sits next to this file; the preflight reads it there, never from the environment.
const COMMITTED_LIST = fileURLToPath(new URL("./github-secret-scopes.json", import.meta.url))

/** The exclusion reason of a name, or null when the name is copied. */
export function exclusionReason(name) {
  if (PLATFORM_NAMES.includes(name)) return "platform_injected"
  if (name === WRITER_TOKEN_NAME) return "writer_token"
  if (PREFIX_INCLUDE.includes(name)) return null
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

function environmentNames(value) {
  if (!Array.isArray(value) || value.some((name) => typeof name !== "string" || name === "")) {
    throw new Error("invalid scope list")
  }
  return [...new Set(value)].sort()
}

function names(value) {
  if (!Array.isArray(value) || value.some((name) => typeof name !== "string" || !SECRET_NAME.test(name))) {
    throw new Error("invalid scope list")
  }
  return [...new Set(value)].sort()
}

/**
 * Parse the committed scope list: { repository: [name], environments: { name: [name] }, org: [name] }.
 * Throws on any other shape; names are deduplicated and sorted.
 */
export function readScopeList(text) {
  const parsed = JSON.parse(text)
  const shapeOk =
    parsed !== null &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    Object.keys(parsed).sort().join(",") === "environments,nonProduction,org,repository" &&
    parsed.environments !== null &&
    typeof parsed.environments === "object" &&
    !Array.isArray(parsed.environments)
  if (!shapeOk) throw new Error("invalid scope list")
  const environments = {}
  for (const [environment, value] of Object.entries(parsed.environments)) {
    environments[environment] = names(value)
  }
  return {
    repository: names(parsed.repository),
    environments,
    nonProduction: environmentNames(parsed.nonProduction),
    org: names(parsed.org),
  }
}

/** The names of one scope from the committed list, or a throw when the environment is unlisted. */
export function namesFor(list, environmentName) {
  if (environmentName === null) return list.repository
  const listed = list.environments[environmentName]
  if (listed === undefined) throw new Error("no list for this environment")
  return listed
}

function receiptRow(base, scope, name, outcome, reason) {
  const row = { ...base, scope, name, outcome }
  if (reason !== undefined) row.reason = reason
  return row
}

/**
 * Writes one scope. Every row is attempted; one row's failure never stops the next. `log` receives
 * names-only lines. Returns { receipts, counts, complete, failing }.
 */
export async function exportScope({
  repositoryId,
  environmentId = null,
  names: scopeNames,
  orgNames = [],
  secrets,
  accessToken,
  fetchImpl,
  log = () => {},
}) {
  const scope = environmentId === null ? "repo" : `env-${environmentId}`
  const base = { source: "github-actions", scope }
  const secretPath = scopePath({ repositoryId, environmentId })
  const receipts = []
  const written = {}

  const missing = (name) => typeof secrets[name] !== "string" || secrets[name] === ""

  // One folder chain per destination this job writes: its scope, plus the organization folder in the
  // one job that carries org names.
  const destinations = [{ path: secretPath, scope, names: scopeNames }]
  if (orgNames.length > 0) destinations.push({ path: orgPath(), scope: "org", names: orgNames })
  // The shared parent is created by the first chain; each destination then has its own readiness, so
  // an org-folder failure cannot block the repository rows (and the reverse).
  const ready = {}
  for (const destination of destinations) {
    try {
      await createFolders({ paths: [destination.path], accessToken, fetchImpl })
      ready[destination.scope] = true
    } catch {
      ready[destination.scope] = false
    }
  }
  const readyFor = (destination) => ready[destination.scope] === true

  const emit = (row, copyScope) => {
    receipts.push(row)
    log(`RECEIPT ${JSON.stringify(row)}`)
    if (row.outcome !== "excluded") written[`${copyScope}:${row.name}`] = row.outcome
  }

  for (const destination of destinations) {
    for (const name of [...destination.names].sort()) {
      const exclusion = exclusionReason(name)
      if (exclusion !== null) {
        emit(receiptRow(base, destination.scope, name, "excluded", exclusion), destination.scope)
        continue
      }
      if (missing(name)) {
        emit(receiptRow(base, destination.scope, name, "failed", "missing_source"), destination.scope)
        continue
      }
      if (!readyFor(destination)) {
        emit(receiptRow(base, destination.scope, name, "failed", "folder_failed"), destination.scope)
        continue
      }
      const outcome = await exportSecret({
        name,
        secretPath: destination.path,
        value: secrets[name],
        accessToken,
        fetchImpl,
      })
      emit(receiptRow(base, destination.scope, name, outcome), destination.scope)
    }
  }

  // Counted per scope and name; summarizeOutcomes reads the outcome values only.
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

/**
 * `--check-scopes <observed.json>`: the operator's names-only preflight over every scope at once.
 * `observed.json` is { repo: [name], org: [name], envs: { <environment>: [name] } } from fresh
 * `gh secret list` calls. A name in a committed list that the provider no longer lists is MISSING; a
 * listed name that is not committed for that scope, including a whole environment that gained a
 * secret without a committed list, is EXTRA. Either one fails.
 */
export function checkScopes(list, observedPath) {
  const observed = JSON.parse(readFileSync(observedPath, "utf8"))
  const okShape =
    observed !== null &&
    typeof observed === "object" &&
    Array.isArray(observed.repo) &&
    Array.isArray(observed.org) &&
    observed.envs !== null &&
    typeof observed.envs === "object" &&
    !Array.isArray(observed.envs)
  if (!okShape) throw new Error("invalid observed file")

  const problems = []
  const compare = (label, committed, seen) => {
    const committedSet = new Set(committed)
    const seenSet = new Set(seen)
    for (const name of committed) if (!seenSet.has(name)) problems.push(`MISSING ${label} ${name}`)
    for (const name of seen) if (!committedSet.has(name)) problems.push(`EXTRA ${label} ${name}`)
  }

  compare("repo", list.repository, names(observed.repo))
  if (list.org.length > 0) {
    compare("org", list.org, names(observed.org))
  } else if (names(observed.org).length > 0) {
    // Only the cloud repository owns the org scope; another repository states that and moves on.
    process.stdout.write(`NOTE org scope owned by Kilo-Org/cloud (${names(observed.org).length} names ignored)\n`)
  }

  // A non-production environment is not a migration scope: its secrets are ignored, whatever they
  // are. An environment in neither list that holds a secret is not ignored, so it fails as EXTRA.
  const nonProduction = new Set(list.nonProduction)
  const environments = new Set([...Object.keys(list.environments), ...Object.keys(observed.envs)])
  for (const environment of [...environments].sort()) {
    if (nonProduction.has(environment)) continue
    const seen = names(observed.envs[environment] ?? []).filter(
      (name) => !(environment === "step1-export" && name === "STEP1_WRITER_TOKEN"),
    )
    compare(`env:${environment}`, list.environments[environment] ?? [], seen)
  }

  for (const problem of problems) process.stdout.write(`${problem}\n`)
  return problems.length === 0 ? 0 : 1
}

async function main(env = process.env, argv = process.argv.slice(2)) {
  const write = (line) => process.stdout.write(`${line}\n`)

  // The preflight needs no run-time credential or scope: handle it before any other input.
  if (argv[0] === "--check-scopes") {
    try {
      return checkScopes(readScopeList(readFileSync(COMMITTED_LIST, "utf8")), argv[1])
    } catch {
      write("::error::--check-scopes needs the committed list and an observed names file")
      return 1
    }
  }

  let list
  try {
    list = readScopeList(readFileSync(env.SCOPE_LIST ?? "", "utf8"))
  } catch {
    write("::error::the committed name list is missing or invalid; nothing was sent")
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

  let scopeNames
  let orgNames = []
  let scope
  try {
    scopeNames = namesFor(list, environmentName)
    orgNames = environmentName === null && env.COPY_ORG === "true" ? list.org : []
    scope = scopePath({ repositoryId: env.SCOPE_REPOSITORY_ID ?? "", environmentId })
  } catch {
    write("::error::the scope is invalid or not in the committed list; nothing was sent")
    return 1
  }

  // Only the listed names are read. The workflow passes each as its own env entry.
  const secrets = {}
  for (const name of [...scopeNames, ...orgNames]) {
    if (typeof env[name] === "string" && env[name] !== "") secrets[name] = env[name]
  }

  const { receipts, counts, complete, failing } = await exportScope({
    repositoryId: env.SCOPE_REPOSITORY_ID,
    environmentId,
    names: scopeNames,
    orgNames,
    secrets,
    accessToken: env[WRITER_TOKEN_NAME],
    log: write,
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
