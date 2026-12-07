import { describe, expect, test } from "bun:test"
import { DEFAULT, allow, backoff, blank, pass, probe, retryDelay, state, trip } from "@/kilocode/gateway/breaker"

describe("gateway breaker", () => {
  test("opens after the threshold and blocks", () => {
    const t0 = 10_000
    let b = blank("p")
    b = trip(b, t0)
    b = trip(b, t0)
    b = trip(b, t0)
    expect(state(b, t0)).toBe("open")
    expect(allow(b, t0)).toBe(false)
  })

  test("half-opens after the cooldown and admits a limited probe", () => {
    const t0 = 0
    let b = blank("p")
    b = trip(b, t0)
    b = trip(b, t0)
    b = trip(b, t0)
    const later = t0 + DEFAULT.cooldownMs
    expect(state(b, later)).toBe("half-open")
    expect(allow(b, later)).toBe(true)
    b = probe(b, later)
    expect(allow(b, later)).toBe(false)
  })

  test("a success closes the circuit", () => {
    const b = pass(trip(blank("p"), 0))
    expect(state(b, 0)).toBe("closed")
    expect(allow(b, 0)).toBe(true)
  })

  test("backoff doubles and caps", () => {
    expect(backoff(0)).toBe(500)
    expect(backoff(1)).toBe(1000)
    expect(backoff(2)).toBe(2000)
    expect(backoff(20)).toBe(30_000)
  })

  test("retryDelay honours Retry-After", () => {
    expect(retryDelay({ retryAfterMs: 1234, attempt: 5 })).toBe(1234)
    expect(retryDelay({ attempt: 3 })).toBe(4000)
    expect(retryDelay({ retryAfterMs: 999_999, attempt: 0 })).toBe(30_000)
  })
})
