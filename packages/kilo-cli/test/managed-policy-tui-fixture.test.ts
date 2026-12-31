import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cleanupFixture, setupFixture } from "../script/managed-policy/fixture"
import type { ManagedPolicyFixture } from "@kilocode/kilo-e2e/managed-policy/fixture"

function tempRoot() {
  return mkdtempSync(join(tmpdir(), "kilo-fixture-test-"))
}

describe("CLI/TUI fixture lifecycle", () => {
  test("rejects git init failure with stderr and removes the temp directory", async () => {
    const root = tempRoot()
    mkdirSync(join(root, "workspace"), { recursive: true })
    await expect(
      setupFixture(
        { policy: { kind: "document" } },
        {
          makeTempDir: () => root,
          gitInit: () => ({ exitCode: 128, stderr: "fatal: not a git dir" }),
        },
      ),
    ).rejects.toThrow("git init failed in fixture workspace (exit 128): fatal: not a git dir")
    expect(existsSync(root)).toBe(false)
  })

  test("removes the temp directory when fixture startup fails", async () => {
    const root = tempRoot()
    await expect(
      setupFixture(
        { policy: { kind: "document" } },
        {
          makeTempDir: () => root,
          gitInit: () => ({ exitCode: 0, stderr: "" }),
          startFixture: () => {
            throw new Error("fixture failed to bind")
          },
        },
      ),
    ).rejects.toThrow("fixture failed to bind")
    expect(existsSync(root)).toBe(false)
  })

  test("cleans up both the fixture and temp directory", () => {
    const root = tempRoot()
    let stopped = 0
    cleanupFixture({
      root,
      fixture: {
        stop() {
          stopped++
        },
      },
    })
    expect(stopped).toBe(1)
    expect(existsSync(root)).toBe(false)
    expect(() => cleanupFixture(undefined)).not.toThrow()
  })

  test("stops a started fixture when setup fails before returning the context", async () => {
    const root = tempRoot()
    let stopped = 0
    const fixture = {
      stop() {
        stopped++
      },
      setProfile() {},
      setPolicy() {},
      setScript() {},
      env: {},
      workspace: join(root, "workspace"),
      home: join(root, "home"),
    } as unknown as ManagedPolicyFixture // SAFETY: setupFixture only calls the methods stubbed here before login fails
    await expect(
      setupFixture(
        { policy: { kind: "document" } },
        {
          makeTempDir: () => root,
          gitInit: () => ({ exitCode: 0, stderr: "" }),
          startFixture: () => fixture,
          enroll: async () => {
            throw new Error("login failed after fixture start")
          },
        },
      ),
    ).rejects.toThrow("login failed after fixture start")
    expect(stopped).toBe(1)
    expect(existsSync(root)).toBe(false)
  })
})
