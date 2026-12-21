// kilocode_change - new file

/**
 * Unit and stream tests for the secret-redaction filter used by v2-port-tracker.
 *
 * Run: node .github/v2-port/redact-stream.test.mjs
 */

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { redactEnvSecrets } from "./lib.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REDACT_STREAM = path.join(HERE, "redact-stream.mjs")

let failed = 0
function check(label, fn) {
  try {
    fn()
    console.log(`ok - ${label}`)
  } catch (err) {
    failed++
    console.error(`not ok - ${label}: ${err.message}`)
  }
}

check("redactEnvSecrets scrubs secret-named env values longest-first and ignores short values", () => {
  const prev = { ...process.env }
  try {
    process.env.TEST_SHORT_TOKEN = "short77"
    process.env.TEST_PREFIX_KEY = "secret-value-1234"
    process.env.TEST_LONGER_KEY = "secret-value-1234-extended"
    const out = redactEnvSecrets("a=secret-value-1234-extended b=secret-value-1234 c=short77")
    assert.equal(out, "a=*** b=*** c=short77")
  } finally {
    for (const k of ["TEST_SHORT_TOKEN", "TEST_PREFIX_KEY", "TEST_LONGER_KEY"]) {
      if (prev[k] === undefined) delete process.env[k]
      else process.env[k] = prev[k]
    }
  }
})

check("redact-stream.mjs redacts KILO_API_KEY across multi-line and trailing-line stdin", () => {
  const token = "kilo-test-secret-token-987654321"
  const res = spawnSync(process.execPath, [REDACT_STREAM], {
    encoding: "utf8",
    input: `line1 ${token}\nline2 ok\nfinal ${token}`,
    env: { ...process.env, KILO_API_KEY: token },
  })
  assert.equal(res.status, 0, res.stderr)
  assert.equal(res.stdout, "line1 ***\nline2 ok\nfinal ***")
})

if (failed > 0) {
  console.error(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log("\nredact-stream: all checks passed")
