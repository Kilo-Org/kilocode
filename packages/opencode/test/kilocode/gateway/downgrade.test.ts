import { describe, expect, test } from "bun:test"
import { evaluate } from "@/kilocode/gateway/downgrade"

describe("gateway downgrade detection", () => {
  test("a matching canary clears the streak", () => {
    const prev = { model: "m", strikes: 1, expect: "x", got: "y", at: 0, active: false }
    const r = evaluate(prev, { model: "m", expect: "x", got: "x", at: 5 })
    expect(r.strikes).toBe(0)
    expect(r.active).toBe(false)
  })

  test("flags a model only after consecutive mismatches", () => {
    const first = evaluate(undefined, { model: "m", expect: "x", got: "y", at: 1 })
    expect(first.active).toBe(false)
    expect(first.strikes).toBe(1)
    const second = evaluate(first, { model: "m", expect: "x", got: "y", at: 2 })
    expect(second.active).toBe(true)
    expect(second.strikes).toBe(2)
  })

  test("a different model resets the streak", () => {
    const first = evaluate(undefined, { model: "a", expect: "x", got: "y", at: 1 })
    const r = evaluate(first, { model: "b", expect: "x", got: "y", at: 2 })
    expect(r.model).toBe("b")
    expect(r.strikes).toBe(1)
    expect(r.active).toBe(false)
  })
})
