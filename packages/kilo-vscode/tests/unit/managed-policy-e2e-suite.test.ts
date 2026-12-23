import { describe, expect, it } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { command } from "../../tests/managed-policy-e2e/suite"

const stubborn =
  'const fs = require("node:fs"); process.on("SIGTERM", () => {}); if (process.env.KILO_TEST_READY) fs.writeFileSync(process.env.KILO_TEST_READY, "ready"); setInterval(() => {}, 1000)'

async function waitReady(file: string) {
  const deadline = Date.now() + 5_000
  while (!existsSync(file)) {
    if (Date.now() > deadline) throw new Error("child process never became ready")
    await Bun.sleep(20)
  }
}

describe("VS Code managed-policy command helper", () => {
  it("merges env overrides and supports unsetting inherited variables", async () => {
    const previous = process.env.KILO_LOCAL_BIN_TARGET
    process.env.KILO_LOCAL_BIN_TARGET = "linux-arm64"
    try {
      const unset = await command(
        process.execPath,
        ["-e", 'console.log(process.env.KILO_LOCAL_BIN_TARGET ?? "unset")'],
        {
          env: { KILO_LOCAL_BIN_TARGET: undefined },
        },
      )
      expect(unset.stdout.trim()).toBe("unset")
      const override = await command(
        process.execPath,
        ["-e", 'console.log(process.env.KILO_LOCAL_BIN_TARGET ?? "unset")'],
        { env: { KILO_LOCAL_BIN_TARGET: "darwin-arm64" } },
      )
      expect(override.stdout.trim()).toBe("darwin-arm64")
    } finally {
      if (previous === undefined) delete process.env.KILO_LOCAL_BIN_TARGET
      else process.env.KILO_LOCAL_BIN_TARGET = previous
    }
  })

  it("drains large stdout while waiting for the process to exit", async () => {
    const result = await command(process.execPath, ["-e", 'process.stdout.write("x".repeat(256 * 1024))'], {
      timeout: 5_000,
    })
    expect(result.exit).toBe(0)
    expect(result.stdout.length).toBeGreaterThanOrEqual(256 * 1024)
  })

  it("escalates aborted commands that ignore SIGTERM", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-cmd-ready-"))
    const marker = join(dir, "ready")
    try {
      const controller = new AbortController()
      const pending = command(process.execPath, ["-e", stubborn], {
        signal: controller.signal,
        env: { KILO_TEST_READY: marker },
      })
      await waitReady(marker)
      const started = Date.now()
      controller.abort()
      const outcome = await Promise.race([
        pending.then(
          () => "resolved",
          () => "rejected",
        ),
        Bun.sleep(5_000).then(() => "timeout"),
      ])
      const elapsed = Date.now() - started
      expect(outcome).toBe("rejected")
      expect(elapsed).toBeLessThan(5_000)
      if (process.platform !== "win32") expect(elapsed).toBeGreaterThanOrEqual(1_500)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("bounds commands with a timeout and kills stubborn processes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-cmd-ready-"))
    const marker = join(dir, "ready")
    try {
      const started = Date.now()
      const result = await command(process.execPath, ["-e", stubborn], {
        timeout: 2_000,
        allowFailure: true,
        env: { KILO_TEST_READY: marker },
      })
      const elapsed = Date.now() - started
      expect(typeof result.exit).toBe("number")
      expect(elapsed).toBeLessThan(8_000)
      if (process.platform !== "win32") {
        expect(result.exit).not.toBe(0)
        expect(elapsed).toBeGreaterThanOrEqual(3_200)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
