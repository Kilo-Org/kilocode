// kilocode_change - new file
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const STAGE = fileURLToPath(new URL("./stage-output.mjs", import.meta.url))

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "ci-inference-stage-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const source = path.join(root, "source")
  const destination = path.join(root, "destination")
  fs.mkdirSync(source)
  const run = (mode, input = source) =>
    spawnSync(process.execPath, [STAGE, mode, input, destination], { encoding: "utf8" })
  return { root, source, destination, run }
}

test("uploads only allowlisted diagnostic logs", (t) => {
  const { root, source, destination, run } = fixture(t)
  fs.writeFileSync(path.join(source, "verify.log"), "verification failed")
  fs.writeFileSync(path.join(root, "local"), "outside")
  fs.symlinkSync(path.join(root, "local"), path.join(source, "unlisted.log"))

  const result = run("logs")
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(fs.readdirSync(destination), ["verify.log"])
  assert.equal(fs.readFileSync(path.join(destination, "verify.log"), "utf8"), "verification failed")
})

test("rejects a linked log or a linked source directory instead of staging its target", (t) => {
  const { root, source, destination, run } = fixture(t)
  fs.writeFileSync(path.join(root, "local"), "outside")
  const alias = path.join(root, "alias")
  fs.symlinkSync(source, alias)
  assert.notEqual(run("logs", alias).status, 0)
  assert.equal(fs.existsSync(destination), false)

  fs.symlinkSync(path.join(root, "local"), path.join(source, "verify.log"))
  assert.notEqual(run("logs").status, 0)
  assert.equal(fs.existsSync(path.join(destination, "verify.log")), false)
})

test("a legitimate agent skip survives, but a linked skip is refused", (t) => {
  const { root, source, destination, run } = fixture(t)
  fs.writeFileSync(path.join(root, "local"), "outside")
  const skip = path.join(source, "skip.txt")
  fs.symlinkSync(path.join(root, "local"), skip)
  assert.notEqual(run("draft").status, 0)
  assert.equal(fs.existsSync(path.join(destination, "skip.txt")), false)

  fs.rmdirSync(destination)
  fs.unlinkSync(skip)
  fs.writeFileSync(skip, "SKIP: only dependencies changed")
  const result = run("draft")
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(path.join(destination, "skip.txt"), "utf8"), "SKIP: only dependencies changed")
})
