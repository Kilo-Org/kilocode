import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  allocatePort,
  assertOwnership,
  cdpConfig,
  cdpTimeoutFailure,
  cleanupMessage,
  displayPaths,
  fallbackResults,
  finalizeResults,
  launchFailure,
  outcomeMessage,
  ownershipFailure,
  portBusy,
  processExitFailure,
  staleDisplayFailure,
  tail,
  verifyFailure,
} from "../../tests/managed-policy-e2e/diagnostics"
import { SetupError } from "../../tests/managed-policy-e2e/errors"

describe("VS Code managed-policy diagnostics", () => {
  it("reads optional CDP port and timeout overrides and rejects invalid values", () => {
    expect(cdpConfig({})).toEqual({ port: undefined, timeout: 60_000 })
    expect(cdpConfig({ KILO_E2E_CDP_PORT: "9222", KILO_E2E_CDP_TIMEOUT_MS: "1500" })).toEqual({
      port: 9222,
      timeout: 1500,
    })
    expect(() => cdpConfig({ KILO_E2E_CDP_PORT: "0" })).toThrow(SetupError)
    expect(() => cdpConfig({ KILO_E2E_CDP_PORT: "70000" })).toThrow("KILO_E2E_CDP_PORT")
    expect(() => cdpConfig({ KILO_E2E_CDP_TIMEOUT_MS: "fast" })).toThrow("KILO_E2E_CDP_TIMEOUT_MS")
  })

  it("allocates a free CDP port and reports an occupied override distinctly", async () => {
    const free = await allocatePort()
    expect(free).toBeGreaterThan(0)
    expect(await allocatePort(free)).toBe(free)

    const server = createServer()
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("no address")
    try {
      await allocatePort(address.port).then(
        () => {
          throw new Error("expected occupied port to fail")
        },
        (error: unknown) => {
          expect(error).toBeInstanceOf(SetupError)
          expect((error as Error).message).toBe(portBusy(address.port))
        },
      )
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it("produces distinct launch-failure and CDP-timeout diagnostics with tails and logs", () => {
    const launch = launchFailure({
      port: 9222,
      exit: 1,
      log: "/artifacts/chat-matrix.log",
      output: "x".repeat(900) + "libgtk failed",
    })
    expect(launch).toContain("VS Code exited before CDP became available on port 9222")
    expect(launch).toContain("exit 1")
    expect(launch).toContain("/artifacts/chat-matrix.log")
    expect(launch).toContain("libgtk failed")

    const timeout = cdpTimeoutFailure({
      port: 9222,
      timeout: 2_500,
      error: new Error("ECONNREFUSED"),
      log: "/artifacts/chat-matrix.log",
      output: "boot output",
    })
    expect(timeout).toContain("Timed out after 2500ms")
    expect(timeout).toContain("http://127.0.0.1:9222")
    expect(timeout).toContain("still running")
    expect(timeout).toContain("ECONNREFUSED")
    expect(timeout).toContain("boot output")
    expect(timeout).not.toBe(launch)
  })

  it("trims and truncates diagnostic tails", () => {
    expect(tail("  hello\n")).toBe("hello")
    expect(tail("", 10)).toBe("")
    expect(tail("abcdefghij", 4)).toBe("...ghij")
  })

  it("formats stale display locks and display process exits with paths and output", () => {
    expect(displayPaths(":99")).toEqual({ lock: "/tmp/.X99-lock", socket: "/tmp/.X11-unix/X99" })
    expect(displayPaths(":99.0")).toEqual({ lock: "/tmp/.X99-lock", socket: "/tmp/.X11-unix/X99" })
    expect(displayPaths("localhost:99")).toBeUndefined()
    const stale = staleDisplayFailure({ display: ":99", lock: "/tmp/.X99-lock", socket: "/tmp/.X11-unix/X99" })
    expect(stale).toContain("/tmp/.X99-lock")
    expect(stale).toContain("DISPLAY=:99")
    const exit = processExitFailure({
      name: "Xvfb",
      detail: "display :99 was ready",
      code: 1,
      output: "Fatal server error: Server is already active",
    })
    expect(exit).toContain("Xvfb exited before display :99 was ready (exit 1)")
    expect(exit).toContain("Server is already active")
  })

  it("uses distinct failed, blocked, and cleanup outcome messages", () => {
    expect(outcomeMessage({ failed: 2, blocked: 1 })).toBe("Managed policy E2E failed: 2 scenario(s)")
    expect(outcomeMessage({ failed: 0, blocked: 1 })).toContain("blocked: 1 scenario(s)")
    expect(outcomeMessage({ failed: 0, blocked: 1, allowBlocked: true })).toBeUndefined()
    expect(outcomeMessage({ failed: 0, blocked: 0 })).toBeUndefined()
    expect(cleanupMessage({ status: "failed", detail: "Xvfb did not exit" })).toBe(
      "Managed policy E2E cleanup failed: Xvfb did not exit",
    )
    expect(cleanupMessage({ status: "clean" })).toBeUndefined()
  })

  it("wraps VSIX verification failures with the artifact path and remedy", () => {
    const message = verifyFailure("/tmp/out/kilo.vsix", new Error("end of central directory record not found"))
    expect(message).toContain("/tmp/out/kilo.vsix")
    expect(message).toContain("end of central directory record not found")
    expect(message).toContain("without --no-build")
  })

  it("checks artifact ownership and explains mismatches", () => {
    expect(ownershipFailure("/tmp/out/report.json", 1000, 0)).toContain("owned by uid 0")
    expect(ownershipFailure("/tmp/out/report.json", 1000, 0)).toContain("uid 1000")
    const dir = mkdtempSync(join(tmpdir(), "kilo-owner-test-"))
    try {
      const file = join(dir, "report.json")
      writeFileSync(file, "{}")
      const uid = process.getuid?.()
      if (uid === undefined) {
        expect(() => assertOwnership([file])).not.toThrow()
        return
      }
      expect(() => assertOwnership([file, join(dir, "missing.txt")], uid)).not.toThrow()
      expect(() => assertOwnership([file], uid + 1)).toThrow(SetupError)
      expect(() => assertOwnership([file], uid + 1)).toThrow(ownershipFailure(file, uid + 1, uid))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("fills missing selected scenarios as failed setup cases or interrupted not-run cases", () => {
    const rows = [
      { id: "a", title: "A", group: "G" },
      { id: "b", title: "B", group: "G" },
    ]
    const failed = fallbackResults({
      rows,
      seen: new Set(["a"]),
      interrupted: false,
      error: new SetupError("VS Code exited before CDP"),
    })
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({
      id: "b",
      title: "B",
      group: "G",
      result: "failed",
      attribution: "setup",
      screenshots: [],
    })
    expect(failed[0]?.error).toContain("VS Code exited before CDP")

    const interrupted = fallbackResults({ rows, seen: new Set(), interrupted: true })
    expect(interrupted.map((row) => [row.id, row.result, row.observed])).toEqual([
      ["a", "not_run", "Interrupted before completion"],
      ["b", "not_run", "Interrupted before completion"],
    ])
  })

  it("preserves completed results while finalizing missing selected scenarios", () => {
    const rows = [
      { id: "a", title: "A", group: "G" },
      { id: "b", title: "B", group: "G" },
    ]
    const passed = {
      id: "a",
      title: "A",
      group: "G",
      result: "passed" as const,
      attribution: "n/a",
      expected: "",
      screenshots: [],
      observed: "ok",
    }
    const results = [passed]
    const finalized = finalizeResults({
      rows,
      results,
      interrupted: false,
      error: new SetupError("native launch failed"),
    })
    expect(finalized).toBe(results)
    expect(finalized).toHaveLength(2)
    expect(finalized[0]).toBe(passed)
    expect(finalized[1]).toMatchObject({
      id: "b",
      result: "failed",
      attribution: "setup",
      observed: "Did not run because setup failed",
    })
    expect(finalized[1]?.error).toContain("native launch failed")
  })
})
