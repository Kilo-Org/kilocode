#!/usr/bin/env node
// Writes the observed.json that the step-1 exporter's preflight compares with the committed lists:
// { repo, org, envs: { <every environment>: [name] } }, names only, no values.
//
//   node script/observe-github-scopes.mjs > observed.json
//   node script/github-secrets-export.mjs --check-scopes observed.json
//
// It asks the API for every environment (not only the committed ones), so an environment that gained
// a secret without a committed list shows up as EXTRA and fails the check. The organization list need
// an org admin; when that read is refused the committed org list is written instead and a WARNING
// says that org coverage is unverified.

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const REPOSITORY = "Kilo-Org/kilocode"
const COMMITTED = fileURLToPath(new URL("./github-secret-scopes.json", import.meta.url))

function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8" })
}

function names(output) {
  return [
    ...new Set(
      output
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ].sort()
}

function secretNames(extra = []) {
  return names(gh(["secret", "list", "-R", REPOSITORY, ...extra, "--json", "name", "--jq", ".[].name"]))
}

const environments = names(
  gh(["api", `repos/${REPOSITORY}/environments`, "--paginate", "--jq", ".environments[].name"]),
)
const repo = secretNames()
const envs = {}
for (const environment of environments) envs[environment] = secretNames(["--env", environment])

let org = []
try {
  org = names(gh(["api", `orgs/${REPOSITORY.split("/")[0]}/actions/secrets`, "--jq", ".secrets[].name"]))
} catch {
  org = JSON.parse(readFileSync(COMMITTED, "utf8")).org ?? []
  process.stderr.write(
    "WARNING: the organization secret list needs an org admin; org coverage is unverified, the committed org list is written instead\n",
  )
}

process.stdout.write(`${JSON.stringify({ repo, org, envs }, null, 2)}\n`)
