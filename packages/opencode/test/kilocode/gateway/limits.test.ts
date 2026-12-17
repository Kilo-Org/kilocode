import { describe, expect, test } from "bun:test"
import { DAY, HOUR, MINUTE, TIERS, check, record } from "@/kilocode/gateway/limits"

const free = TIERS["kilo-auto/free"]
const bot = TIERS["kilo-auth-bot"]

describe("gateway limits", () => {
  test("free tier allows 30 per hour then blocks until the window rolls", () => {
    const t0 = 1_000_000
    let events: number[] = []
    for (let i = 0; i < 29; i++) events = record(events, t0, free)
    const before = check(events, free, t0)
    expect(before.allowed).toBe(true)
    expect(before.remaining).toBe(1)
    events = record(events, t0, free)
    const blocked = check(events, free, t0)
    expect(blocked.allowed).toBe(false)
    if (blocked.allowed) throw new Error("unreachable")
    expect(blocked.retryAfterMs).toBe(HOUR)
    expect(check(events, free, t0 + HOUR + 1).allowed).toBe(true)
  })

  test("free tier is also capped by the daily window", () => {
    const t0 = 1_000_000
    const events = [
      ...Array.from({ length: 90 }, (_, i) => t0 - HOUR * 2 - (90 - i)),
      ...Array.from({ length: 10 }, (_, i) => t0 - (10 - i)),
    ]
    const v = check(events, free, t0)
    expect(v.allowed).toBe(false)
    if (v.allowed) throw new Error("unreachable")
    expect(v.reason).toBe("window")
    expect(v.retryAfterMs).toBeGreaterThan(HOUR)
    expect(v.retryAfterMs).toBeLessThan(DAY)
  })

  test("anonymous bot tier enforces a cooldown between calls", () => {
    const t0 = 5_000
    const events = record([], t0, bot)
    const soon = check(events, bot, t0 + MINUTE)
    expect(soon.allowed).toBe(false)
    if (soon.allowed) throw new Error("unreachable")
    expect(soon.reason).toBe("cooldown")
    expect(soon.retryAfterMs).toBe(9 * MINUTE)
    expect(check(events, bot, t0 + 10 * MINUTE).allowed).toBe(true)
  })

  test("anonymous bot tier caps calls per day", () => {
    const t0 = 0
    let events: number[] = []
    let at = t0
    for (let i = 0; i < 3; i++) {
      events = record(events, at, bot)
      at += 10 * MINUTE
    }
    const v = check(events, bot, at)
    expect(v.allowed).toBe(false)
    expect(v.reason).toBe("window")
  })

  test("kilo-pro has no windows", () => {
    const v = check([], TIERS["kilo-pro"], 1_000)
    expect(v.allowed).toBe(true)
    expect(v.remaining).toBe(Number.POSITIVE_INFINITY)
  })
})
