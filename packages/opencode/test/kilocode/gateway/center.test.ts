import { describe, expect, test } from "bun:test"
import { mkdtemp } from "fs/promises"
import { tmpdir } from "os"
import path from "path"
import { open } from "@/kilocode/gateway/center"

async function scratch() {
  return mkdtemp(path.join(tmpdir(), "kilo-gateway-"))
}

describe("gateway center", () => {
  test("admit records a call and decrements the remaining quota", async () => {
    const gw = await open({ dir: await scratch(), now: () => 1000 })
    const first = await gw.admit({ tier: "kilo-auto/free", key: "ip:fp" })
    expect(first.allowed).toBe(true)
    expect(first.remaining).toBe(29)
    const after = await gw.verdict("kilo-auto/free", "ip:fp")
    expect(after.remaining).toBe(29)
  })

  test("admit blocks once a tier window is full", async () => {
    const gw = await open({ dir: await scratch(), now: () => 0 })
    for (let i = 0; i < 30; i++) {
      expect((await gw.admit({ tier: "kilo-auto/free", key: "k" })).allowed).toBe(true)
    }
    const blocked = await gw.admit({ tier: "kilo-auto/free", key: "k" })
    expect(blocked.allowed).toBe(false)
    if (blocked.allowed) throw new Error("unreachable")
    expect(blocked.retryAfterMs).toBeGreaterThan(0)
  })

  test("idempotency keys deduplicate admits", async () => {
    const gw = await open({ dir: await scratch(), now: () => 1000 })
    await gw.admit({ tier: "kilo-auto/free", key: "k", idem: "req-1" })
    const dup = await gw.admit({ tier: "kilo-auto/free", key: "k", idem: "req-1" })
    expect(dup.duplicate).toBe(true)
    expect((await gw.verdict("kilo-auto/free", "k")).remaining).toBe(29)
  })

  test("the circuit breaker isolates a failing provider", async () => {
    const gw = await open({ dir: await scratch(), now: () => 1000 })
    expect(await gw.enter("p")).toBe(true)
    await gw.fail("p")
    await gw.fail("p")
    await gw.fail("p")
    expect(await gw.enter("p")).toBe(false)
    await gw.succeed("p")
    expect(await gw.enter("p")).toBe(true)
  })

  test("canary notes flag a downgraded model", async () => {
    const gw = await open({ dir: await scratch(), now: () => 1000 })
    await gw.note({ model: "m", expect: "sig", got: "other", at: 1 })
    expect(await gw.healthy("m")).toBe(true)
    await gw.note({ model: "m", expect: "sig", got: "other", at: 2 })
    expect(await gw.healthy("m")).toBe(false)
    expect((await gw.downgraded()).map((item) => item.model)).toEqual(["m"])
  })
})
