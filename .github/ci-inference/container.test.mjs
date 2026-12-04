// kilocode_change - new file
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const CONTAINER = fileURLToPath(new URL("./container.mjs", import.meta.url))

test("the verification container has no network, credentials or writable host mount", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ci-inference-container-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, "workspace", "packages", "kilo-docs"), { recursive: true })
  const workspace = fs.realpathSync(path.join(root, "workspace"))
  const log = path.join(root, "docker.json")
  const bin = path.join(root, "bin")
  fs.mkdirSync(bin)
  fs.writeFileSync(
    path.join(bin, "docker"),
    `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env }))\n`,
    { mode: 0o755 },
  )
  fs.writeFileSync(path.join(bin, "bun"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })

  const run = spawnSync(process.execPath, [CONTAINER, "--verify-docs"], {
    cwd: workspace,
    encoding: "utf8",
    env: {
      PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
      GITHUB_WORKSPACE: workspace,
      CI_INFERENCE_SOURCE: "legacy",
      KILO_API_KEY: "fixture-legacy-key",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture-oidc-token",
    },
  })
  assert.equal(run.status, 0, run.stderr)
  const { argv, env } = JSON.parse(fs.readFileSync(log, "utf8"))
  assert.equal(argv[argv.indexOf("--network") + 1], "none")
  assert.equal(Object.keys(env).some((key) => /TOKEN|KILO_|ACTIONS_/.test(key)), false)
  const binds = argv.flatMap((arg, i) => (arg === "--mount" ? [argv[i + 1]] : []))
  assert.ok(binds.includes(`type=bind,src=${workspace},dst=${workspace},readonly`))
  assert.ok(binds.every((mount) => mount.endsWith(",readonly")))
  assert.ok(!argv.some((arg) => arg.includes("KILO_API_KEY") || arg.includes("ACTIONS_ID_TOKEN")))
})
