import { describe, expect, it } from "bun:test"
import { command } from "../../tests/managed-policy-e2e/suite"

const stubborn = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'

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

  it("escalates aborted commands that ignore SIGTERM", async () => {
    const controller = new AbortController()
    const started = Date.now()
    const pending = command(process.execPath, ["-e", stubborn], { signal: controller.signal })
    setTimeout(() => controller.abort(), 100)
    let failed = false
    try {
      await pending
    } catch {
      failed = true
    }
    expect(failed).toBe(true)
    expect(Date.now() - started).toBeLessThan(6_000)
  })

  it("bounds commands with a timeout and kills stubborn processes", async () => {
    const started = Date.now()
    const result = await command(process.execPath, ["-e", stubborn], { timeout: 100, allowFailure: true })
    expect(typeof result.exit).toBe("number")
    expect(Date.now() - started).toBeLessThan(6_000)
  })
})
