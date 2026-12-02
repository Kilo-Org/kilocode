#!/usr/bin/env node
// Writes the observed.json that the step-1 exporter's preflight compares with the committed lists:
// { repo, org, envs: { <every environment>: [name] } }, names only, no values.
//
//   node script/observe-github-scopes.mjs > observed.json
//   node script/github-secrets-export.mjs --check-scopes observed.json
//
// It asks the API for every environment (not only the committed ones), so an environment that gained
// a secret without a committed list shows up as EXTRA and fails the check. Any failed read, the
// organization list included, exits non-zero: the operator gets an org-admin read before dispatch and
// the preflight does not pass without it.

import { execFileSync } from "node:child_process"

const REPOSITORY = "Kilo-Org/kilocode"

function gh(args) {
  try {
    return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  } catch (error) {
    const detail = String(error.stderr ?? error.message)
      .trim()
      .split("\n")
      .at(-1)
    process.stderr.write(`ERROR: gh ${args.join(" ")} failed: ${detail}\n`)
    process.exit(1)
  }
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
  gh(["api", "--paginate", `repos/${REPOSITORY}/environments`, "--jq", ".environments[].name"]),
)
const repo = secretNames()
const envs = {}
for (const environment of environments) envs[environment] = secretNames(["--env", environment])
const org = names(
  gh(["api", "--paginate", `orgs/${REPOSITORY.split("/")[0]}/actions/secrets`, "--jq", ".secrets[].name"]),
)

process.stdout.write(`${JSON.stringify({ repo, org, envs }, null, 2)}\n`)
