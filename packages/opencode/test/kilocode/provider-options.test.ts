import { describe, expect, test } from "bun:test"
import { kiloProviderOptions } from "../../src/kilocode/provider-options"

describe("kiloProviderOptions anthropic thinking", () => {
  test("omits thinking when reasoning is unset so auto can let the provider decide", () => {
    const result = kiloProviderOptions({})
    expect("thinking" in result.anthropic).toBe(false)
  })

  test("uses adaptive thinking when reasoning is enabled", () => {
    const result = kiloProviderOptions({ reasoning: { enabled: true, effort: "high" } })
    expect(result.anthropic.thinking).toEqual({ type: "adaptive" })
    expect(result.openai.reasoningEffort).toBe("high")
  })

  test("disables thinking only when reasoning is explicitly disabled", () => {
    const result = kiloProviderOptions({ reasoning: { enabled: false, effort: "none" } })
    expect(result.anthropic.thinking).toEqual({ type: "disabled" })
  })
})
