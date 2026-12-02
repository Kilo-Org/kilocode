// kilocode_change - new file
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const CONTAINER = fileURLToPath(new URL("./container.mjs", import.meta.url))

test("the agent container mounts the workspace .github scripts and .git metadata read-only over the read-write mount", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ci-inference-container-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  fs.mkdirSync(path.join(root, "workspace", ".github"), { recursive: true })
  fs.mkdirSync(path.join(root, "workspace", ".git"), { recursive: true })
  const workspace = fs.realpathSync(path.join(root, "workspace"))
  const prefix = path.join(root, "npm-prefix")
  fs.mkdirSync(prefix)

  // container.mjs spawns docker with a minimal env, so the stub gets its log
  // path baked in rather than from the environment.
  const log = path.join(root, "docker-argv.json")
  const bin = path.join(root, "bin")
  fs.mkdirSync(bin)
  fs.writeFileSync(
    path.join(bin, "docker"),
    `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)))\n`,
    { mode: 0o755 },
  )
  fs.writeFileSync(path.join(bin, "npm"), `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(prefix)} + "\\n")\n`, {
    mode: 0o755,
  })

  const run = spawnSync(process.execPath, [CONTAINER, "run", "hello"], {
    cwd: workspace,
    encoding: "utf8",
    env: {
      PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
      GITHUB_WORKSPACE: workspace,
      CI_INFERENCE_SOURCE: "legacy",
      KILO_CONFIG_CONTENT: "{}",
    },
  })
  assert.equal(run.status, 0, run.stderr)

  const argv = JSON.parse(fs.readFileSync(log, "utf8"))
  const rwMount = argv.indexOf(`${workspace}:${workspace}`)
  assert.notEqual(rwMount, -1, "workspace is mounted read-write")
  for (const dir of [".github", ".git"]) {
    const roMount = argv.indexOf(`${workspace}/${dir}:${workspace}/${dir}:ro`)
    assert.notEqual(roMount, -1, `workspace ${dir} is mounted read-only`)
    assert.ok(roMount > rwMount, `the read-only ${dir} overlay is applied after the read-write workspace mount`)
    assert.equal(argv[roMount - 1], "--volume")
  }
})
