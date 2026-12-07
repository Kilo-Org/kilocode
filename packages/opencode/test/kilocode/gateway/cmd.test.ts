import { describe, expect, test } from "bun:test"
import { mkdtemp } from "fs/promises"
import { tmpdir } from "os"
import path from "path"
import { handleAllow, handleCanary, handleProvider, handleReset, handleStatus } from "@/kilocode/cli/cmd/gateway"

const T0 = Date.UTC(2026, 11, 1, 0, 0)

async function scratch() {
  return mkdtemp(path.join(tmpdir(), "kilo-gateway-cmd-"))
}

function capture() {
  const lines: string[] = []
  return { out: (line: string) => lines.push(line), lines }
}

describe("gateway commands", () => {
  test("status lists tiers and empty registries as JSON", async () => {
    const dir = await scratch()
    const out = capture()
    await handleStatus({ dir, json: true, now: () => T0, out: out.out })
    const result = JSON.parse(out.lines.join(""))
    expect(result.tiers["kilo-auto/free"].windows[0].max).toBe(30)
    expect(result.breakers).toEqual([])
    expect(result.downgraded).toEqual([])
  })

  test("allow reports a verdict and rejects an unknown tier", async () => {
    const dir = await scratch()
    const ok = capture()
    await handleAllow({ tier: "kilo-auto/free", key: "ip:fp", dir, json: true, now: () => T0, out: ok.out })
    expect(JSON.parse(ok.lines.join("")).allowed).toBe(true)

    const bad = capture()
    await handleAllow({ tier: "nope", key: "ip:fp", dir, now: () => T0, out: bad.out })
    expect(process.exitCode).toBe(1)
    expect(bad.lines.join("")).toContain("tier must be")
    process.exitCode = 0
  })

  test("canary flags a downgrade after two mismatches", async () => {
    const dir = await scratch()
    await handleCanary({ model: "m", expect: "sig", got: "other", dir, now: () => T0, out: capture().out })
    const first = capture()
    await handleCanary({ model: "m", expect: "sig", got: "other", dir, json: true, now: () => T0, out: first.out })
    expect(JSON.parse(first.lines.join("")).active).toBe(true)

    const status = capture()
    await handleStatus({ dir, json: true, now: () => T0, out: status.out })
    expect(JSON.parse(status.lines.join("")).downgraded.map((item: { model: string }) => item.model)).toEqual(["m"])
  })

  test("provider records a failure then a success", async () => {
    const dir = await scratch()
    const failed = capture()
    await handleProvider({ provider: "p", error: "boom", dir, json: true, now: () => T0, out: failed.out })
    expect(JSON.parse(failed.lines.join("")).failures).toBe(1)

    const healed = capture()
    await handleProvider({ provider: "p", ok: true, dir, json: true, now: () => T0, out: healed.out })
    expect(JSON.parse(healed.lines.join("")).failures).toBe(0)
  })

  test("reset clears gateway state", async () => {
    const dir = await scratch()
    await handleProvider({ provider: "p", dir, now: () => T0, out: capture().out })
    await handleReset({ dir, json: true, now: () => T0, out: capture().out })
    const status = capture()
    await handleStatus({ dir, json: true, now: () => T0, out: status.out })
    expect(JSON.parse(status.lines.join("")).breakers).toEqual([])
  })
})
