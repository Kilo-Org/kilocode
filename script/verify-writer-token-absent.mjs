#!/usr/bin/env node
// Confirms STEP1_WRITER_TOKEN is absent from every environment it was installed in.
//
//   node script/verify-writer-token-absent.mjs
//
// For each environment it first reads the environment's secret names (which also proves this account
// can see them) and requires STEP1_WRITER_TOKEN not to be there, then asks the single-secret endpoint
// with `gh api -i` and requires the HTTP status line to be 404. Anything else fails.

import { execFileSync } from "node:child_process"

const REPOSITORY = "Kilo-Org/kilocode"
const ENVIRONMENTS = ["step1-export"]
const NAME = "STEP1_WRITER_TOKEN"

function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
}

let failed = false
for (const environment of ENVIRONMENTS) {
  let listed
  try {
    listed = gh(["secret", "list", "-R", REPOSITORY, "--env", environment, "--json", "name", "--jq", ".[].name"])
  } catch (error) {
    const detail = String(error.stderr ?? error.message)
      .trim()
      .split("\n")
      .at(-1)
    process.stdout.write(`error ${environment} list: ${detail}\n`)
    failed = true
    continue
  }
  if (
    listed
      .split("\n")
      .map((line) => line.trim())
      .includes(NAME)
  ) {
    process.stdout.write(`present ${environment}\n`)
    failed = true
    continue
  }
  let headers
  try {
    headers = gh(["api", "-i", `repos/${REPOSITORY}/environments/${environment}/secrets/${NAME}`])
  } catch (error) {
    headers = String(error.stdout ?? error.message)
  }
  const status = headers.split("\n").find((line) => /^HTTP\//.test(line.trim()))
  if (status !== undefined && /\s404(\s|$)/.test(status)) {
    process.stdout.write(`absent ${environment}\n`)
  } else {
    process.stdout.write(`error ${environment} status=${(status ?? "none").trim()}\n`)
    failed = true
  }
}
process.exitCode = failed ? 1 : 0
