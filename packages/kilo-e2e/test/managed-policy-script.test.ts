import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"

const packageRoot = resolve(import.meta.dir, "..")
const script = "script/managed-policy.ts"

function run(args: string[]) {
  return Bun.spawnSync([process.execPath, script, ...args], {
    cwd: packageRoot,
    stdout: "pipe",
    stderr: "pipe",
  })
}

describe("managed policy manifest script", () => {
  test("rejects stray arguments on every mode", () => {
    for (const args of [
      ["--check", "unexpected"],
      ["--write", "unexpected"],
      ["--snapshot"],
      ["--compare", "a", "b"],
      ["--unknown"],
    ]) {
      const result = run(args)
      expect(result.exitCode).toBe(2)
      expect(new TextDecoder().decode(result.stderr)).toContain("Usage:")
    }
  })

  test("validates the checked-in artifacts", () => {
    const result = run(["--check"])
    expect(result.exitCode).toBe(0)
    expect(new TextDecoder().decode(result.stdout)).toContain("current")
  })
})
