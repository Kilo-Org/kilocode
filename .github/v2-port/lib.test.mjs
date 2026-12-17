// kilocode_change - new file

/**
 * Proves the per-invocation gateway mint: two `kilo run` calls mint two fresh
 * keys, the CLI child never sees the GitHub OIDC request, and a refused mint
 * never launches the CLI. The stub mint and stub kilo make it deterministic.
 *
 * Run: node .github/docs-sync/lib.test.mjs
 */

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { GATEWAY_TOKEN_LIFETIME_MS, MAX_SINGLE_RUN_MS, runKilo } from "./lib.mjs"
import { MODE } from "./agent-policy.mjs"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "docs-sync-lib-test-"))
const bin = path.join(root, "bin")
const dump = path.join(root, "dump.jsonl")
const counter = path.join(root, "mint-counter")
const mint = path.join(root, "mint.sh")
const failMint = path.join(root, "mint-fail.sh")
fs.mkdirSync(bin)
fs.writeFileSync(dump, "")

fs.writeFileSync(
  mint,
  `#!/usr/bin/env bash
set -euo pipefail
n=$(cat "${counter}" 2>/dev/null || echo 0)
n=$((n + 1))
printf '%s' "$n" > "${counter}"
printf '::add-mask::fixture-token-%s\\n' "$n"
printf 'token=fixture-token-%s\\n' "$n" >> "$GITHUB_OUTPUT"
`,
  { mode: 0o755 },
)
fs.writeFileSync(
  failMint,
  `#!/usr/bin/env bash
printf '::error::denied\\n' >&2
exit 1
`,
  { mode: 0o755 },
)
fs.writeFileSync(
  path.join(bin, "kilo"),
  `#!${process.execPath}
const fs = require("node:fs");
process.stderr.write("leak " + (process.env.KILO_API_KEY ?? "none") + "\\n");
fs.appendFileSync(process.env.KILO_DUMP, JSON.stringify({
  key: process.env.KILO_API_KEY ?? null,
  oidcUrl: process.env.ACTIONS_ID_TOKEN_REQUEST_URL ?? null,
  oidcToken: process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ?? null,
}) + "\\n");
process.exit(0);
`,
  { mode: 0o755 },
)

const previous = { ...process.env }
const previousCwd = process.cwd()
process.env.PATH = `${bin}:${previous.PATH}`
process.env.KILO_MINT_SCRIPT = mint
process.env.KILO_DUMP = dump
process.env.KILO_ORG_ID = "9d278969-5453-4ae3-a51f-a8d2274a7b56"
process.env.ACTIONS_ID_TOKEN_REQUEST_URL = "https://oidc.example.test/issuer?audience=sts"
process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = "fixture-oidc-request"
delete process.env.KILO_API_KEY
process.chdir(root)

const calls = () =>
  fs
    .readFileSync(dump, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))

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

check("the single-call cap leaves margin inside the 600 s token", () => {
  assert.equal(GATEWAY_TOKEN_LIFETIME_MS, 600_000, "the UTS CI key lives 600 s")
  assert.equal(MAX_SINGLE_RUN_MS, 540_000, "one kilo run is capped at 9 minutes")
  assert.ok(MAX_SINGLE_RUN_MS < GATEWAY_TOKEN_LIFETIME_MS, "the cap must be shorter than the token")
})

check("each invocation gets a fresh key and never the OIDC request", () => {
  const first = runKilo({ args: ["run", "first"], timeoutMs: 60_000, label: "first", mode: MODE.docsWrite })
  runKilo({ args: ["run", "second"], timeoutMs: 60_000, label: "second", mode: MODE.docsWrite })
  const seen = calls()
  assert.equal(seen.length, 2, "both invocations ran")
  assert.deepEqual(seen.map((call) => call.key), ["fixture-token-1", "fixture-token-2"], "a retry never reuses a key")
  for (const call of seen) {
    assert.equal(call.oidcUrl, null, "the OIDC request URL must not reach the CLI")
    assert.equal(call.oidcToken, null, "the OIDC request token must not reach the CLI")
  }
  assert.ok(!first.stderrTail.includes("fixture-token-1"), "the console tail must redact the minted key")
  const log = fs.readFileSync(path.join(root, "docs-sync-out", "kilo-stderr-first.log"), "utf8")
  assert.ok(!log.includes("fixture-token-1"), "the raw stderr artifact must redact the minted key")
  assert.ok(log.includes("leak ***"), "the leak marker stays visible after redaction")
})

check("a refused mint returns a failed result and never launches the CLI", () => {
  process.env.KILO_MINT_SCRIPT = failMint
  const result = runKilo({ args: ["run", "third"], timeoutMs: 60_000, label: "third", mode: MODE.docsWrite })
  assert.equal(result.ok, false, "a refused mint is a failed attempt, not a crash")
  assert.match(result.stderrTail, /gateway mint failed/, "the failure names the mint error")
  assert.equal(calls().length, 2, "the CLI did not start without a key")
})

process.chdir(previousCwd)
fs.rmSync(root, { recursive: true, force: true })
for (const key of ["KILO_MINT_SCRIPT", "KILO_DUMP", "ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN"]) {
  if (previous[key] === undefined) delete process.env[key]
  else process.env[key] = previous[key]
}

if (failed > 0) {
  console.error(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log("\nlib: all checks passed")
