import { describe, expect, test } from "bun:test"
import { clearReasoningEffort, withAuto } from "../../src/kilocode/provider/auto-variant"

describe("withAuto", () => {
  test("appends auto after effort variants", () => {
    expect(withAuto({ low: {}, high: {} })).toEqual({ low: {}, high: {}, auto: {} })
  })

  test("leaves toggle-only variants unchanged", () => {
    const variants = { instant: {}, thinking: {} }
    expect(withAuto(variants)).toBe(variants)
  })

  test("leaves empty variants unchanged", () => {
    const variants = {}
    expect(withAuto(variants)).toBe(variants)
  })

  test("keeps an existing auto entry", () => {
    const variants = { low: {}, auto: {} }
    expect(withAuto(variants)).toBe(variants)
  })

  test("drops auto when no effort variant remains", () => {
    expect(withAuto({ auto: {} })).toEqual({})
  })
})

describe("clearReasoningEffort", () => {
  test("removes forced effort keys and keeps summaries", () => {
    const options: Record<string, any> = {
      reasoningEffort: "medium",
      reasoning_effort: "high",
      effort: "high",
      reasoning: { effort: "high", summary: "auto" },
      thinkingConfig: { includeThoughts: true, thinkingLevel: "high" },
      reasoningConfig: { type: "adaptive", maxReasoningEffort: "high" },
      reasoningSummary: "auto",
      include: ["reasoning.encrypted_content"],
    }

    clearReasoningEffort(options)

    expect(options).toEqual({
      reasoning: { summary: "auto" },
      thinkingConfig: { includeThoughts: true },
      reasoningConfig: { type: "adaptive" },
      reasoningSummary: "auto",
      include: ["reasoning.encrypted_content"],
    })
  })

  test("leaves unrelated options alone", () => {
    const options = { temperature: 0.2, reasoningSummary: "auto" }
    clearReasoningEffort(options)
    expect(options).toEqual({ temperature: 0.2, reasoningSummary: "auto" })
  })
})
