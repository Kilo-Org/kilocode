import { describe, expect, test } from "bun:test"
import { delta, expected, scoreOf } from "@/kilocode/arena/elo"

describe("elo", () => {
  test("equal ratings expect an even match", () => {
    expect(expected(1200, 1200)).toBeCloseTo(0.5, 12)
  })

  test("the higher rating is favored", () => {
    expect(expected(1400, 1200)).toBeGreaterThan(0.5)
    expect(expected(1200, 1400)).toBeLessThan(0.5)
  })

  test("scoreOf maps each outcome", () => {
    expect(scoreOf("A")).toBe(1)
    expect(scoreOf("B")).toBe(0)
    expect(scoreOf("tie")).toBe(0.5)
  })

  test("delta is zero-sum for an even match", () => {
    expect(delta(1200, 1200, 1)).toBe(16)
    expect(delta(1200, 1200, 0)).toBe(-16)
    expect(delta(1200, 1200, 0.5)).toBe(0)
  })

  test("an upset moves more points than a favored win", () => {
    expect(delta(1200, 1600, 1)).toBeGreaterThan(delta(1600, 1200, 1))
  })
})
