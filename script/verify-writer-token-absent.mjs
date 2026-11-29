#!/usr/bin/env node
// Confirms STEP1_WRITER_TOKEN is absent from every environment it was installed in. Each check is an
// explicit status check: the environment secret endpoint must answer HTTP 404. Anything else (the
// secret still exists, or the read failed another way) fails the script.
//
//   node script/verify-writer-token-absent.mjs

import { execFileSync } from "node:child_process"

const REPOSITORY = "Kilo-Org/kilocode"
const ENVIRONMENTS = ["step1-export"]

let failed = false
for (const environment of ENVIRONMENTS) {
  try {
    execFileSync(
      "gh",
      ["api", `repos/${REPOSITORY}/environments/${environment}/secrets/STEP1_WRITER_TOKEN`, "--silent"],
      { stdio: ["ignore", "pipe", "pipe"] },
    )
    process.stdout.write(`present ${environment}\n`)
    failed = true
  } catch (error) {
    const detail = String(error.stderr ?? error.message)
    if (/\b404\b|Not Found/.test(detail)) {
      process.stdout.write(`absent ${environment}\n`)
    } else {
      process.stdout.write(`error ${environment}\n`)
      failed = true
    }
  }
}
process.exitCode = failed ? 1 : 0
