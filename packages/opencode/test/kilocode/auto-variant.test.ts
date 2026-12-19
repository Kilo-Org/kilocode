import { describe, expect, test } from "bun:test"
import { autoDisabled, clearReasoningEffort, withAuto } from "../../src/kilocode/provider/auto-variant"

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

  test("does not re-add auto when config disabled it", () => {
    expect(withAuto({ low: {}, auto: {} }, true)).toEqual({ low: {} })
  })

  test("keeps adaptive Bedrock thinking enabled without forcing an effort", () => {
    const variants = {
      low: { reasoningConfig: { type: "adaptive", maxReasoningEffort: "low", display: "summarized" } },
      high: { reasoningConfig: { type: "adaptive", maxReasoningEffort: "high", display: "summarized" } },
    }

    expect(withAuto(variants)).toEqual({
      ...variants,
      auto: { reasoningConfig: { type: "adaptive", display: "summarized" } },
    })
    expect(variants.low.reasoningConfig.maxReasoningEffort).toBe("low")
  })

  test("keeps native Anthropic adaptive thinking with its display", () => {
    const variants = {
      low: { thinking: { type: "adaptive", display: "summarized" }, effort: "low" },
      high: { thinking: { type: "adaptive", display: "summarized" }, effort: "high" },
    }

    expect(withAuto(variants)).toEqual({
      ...variants,
      auto: { thinking: { type: "adaptive", display: "summarized" } },
    })
    expect(variants.low.effort).toBe("low")
  })

  test("keeps SAP adaptive thinking and drops only the effort", () => {
    const variants = {
      high: {
        modelParams: { thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "high" } },
      },
    }

    expect(withAuto(variants)).toEqual({
      ...variants,
      auto: { modelParams: { thinking: { type: "adaptive", display: "summarized" } } },
    })
  })

  test("keeps auto empty for budget-based Bedrock variants", () => {
    const variants = {
      high: { reasoningConfig: { type: "enabled", budgetTokens: 16_000, maxReasoningEffort: "high" } },
      max: { reasoningConfig: { type: "enabled", budgetTokens: 16_000, maxReasoningEffort: "max" } },
    }

    expect(withAuto(variants).auto).toEqual({})
  })
})

describe("autoDisabled", () => {
  test("detects a disabled auto entry", () => {
    expect(autoDisabled({ auto: { disabled: true } })).toBe(true)
  })

  test("detects a null delete sentinel", () => {
    expect(autoDisabled({ auto: null })).toBe(true)
  })

  test("ignores other variants and enabled auto", () => {
    expect(autoDisabled({ auto: { disabled: false }, low: { disabled: true } })).toBe(false)
    expect(autoDisabled({ low: { disabled: true } })).toBe(false)
    expect(autoDisabled(undefined)).toBe(false)
  })
})

describe("clearReasoningEffort", () => {
  test("returns options without forced effort keys but keeps summaries", () => {
    const options = {
      reasoningEffort: "medium",
      reasoning_effort: "high",
      effort: "high",
      reasoning: { effort: "high", summary: "auto" },
      thinkingConfig: { includeThoughts: true, thinkingLevel: "high" },
      reasoningConfig: { type: "adaptive", maxReasoningEffort: "high" },
      reasoningSummary: "auto",
      include: ["reasoning.encrypted_content"],
    }

    expect(clearReasoningEffort(options)).toEqual({
      reasoning: { summary: "auto" },
      thinkingConfig: { includeThoughts: true },
      reasoningConfig: { type: "adaptive" },
      reasoningSummary: "auto",
      include: ["reasoning.encrypted_content"],
    })
  })

  test("does not mutate the original or its nested objects", () => {
    const reasoning = { effort: "high", summary: "auto" }
    const thinkingConfig = { includeThoughts: true, thinkingLevel: "high" }
    const reasoningConfig = { type: "adaptive", maxReasoningEffort: "high" }
    const options = { reasoning, thinkingConfig, reasoningConfig }

    const result = clearReasoningEffort(options)

    expect(options).toEqual({
      reasoning: { effort: "high", summary: "auto" },
      thinkingConfig: { includeThoughts: true, thinkingLevel: "high" },
      reasoningConfig: { type: "adaptive", maxReasoningEffort: "high" },
    })
    expect(result.reasoning).not.toBe(reasoning)
    expect(result.thinkingConfig).not.toBe(thinkingConfig)
    expect(result.reasoningConfig).not.toBe(reasoningConfig)
  })

  test("leaves unrelated options alone", () => {
    const options = { temperature: 0.2, reasoningSummary: "auto" }
    expect(clearReasoningEffort(options)).toEqual({ temperature: 0.2, reasoningSummary: "auto" })
  })
})
