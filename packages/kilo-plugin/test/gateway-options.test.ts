import { expect, test } from "bun:test"
import { GatewayOptions } from "../src/gateway/options"

test.each([
  {
    name: "an effort-only model keeps provider thinking enabled",
    layers: [{ reasoning: { enabled: true } }, { reasoning: { effort: "low" } }],
    thinking: "adaptive",
  },
  {
    name: "an effort-only variant keeps earlier thinking enabled",
    layers: [{ reasoning: { enabled: true } }, {}, { reasoning: { effort: "low" } }],
    thinking: "adaptive",
  },
  {
    name: "explicit false still disables thinking",
    layers: [{ reasoning: { enabled: true } }, { reasoning: { enabled: false, effort: "low" } }],
    thinking: "disabled",
  },
  {
    name: "native thinking remains authoritative in its layer",
    layers: [{ reasoning: { enabled: true }, thinking: { type: "disabled" } }],
    thinking: "disabled",
  },
  {
    name: "effort alone does not opt out of native thinking defaults",
    layers: [{ reasoning: { effort: "low" } }],
    thinking: undefined,
  },
])("Anthropic shared options: $name", ({ layers, thinking }) => {
  expect(GatewayOptions.request("anthropic", layers).thinking).toEqual(thinking ? { type: thinking } : undefined)
})

test.each([
  { reasoning: { effort: "low" }, thinkingConfig: { includeThoughts: true, thinkingLevel: "LOW" } },
  { reasoning: { effort: " Medium " }, thinkingConfig: { includeThoughts: true, thinkingLevel: "MEDIUM" } },
  { reasoning: { effort: "XHigh" }, thinkingConfig: { includeThoughts: true, thinkingLevel: "HIGH" } },
  { reasoning: { effort: "max" }, thinkingConfig: { includeThoughts: true, thinkingLevel: "HIGH" } },
  { reasoning: { effort: "NONE" }, thinkingConfig: { includeThoughts: false, thinkingBudget: 0 } },
  { reasoning: { enabled: false, effort: "high" }, thinkingConfig: { includeThoughts: false, thinkingBudget: 0 } },
  { reasoning: { max_tokens: 0 }, thinkingConfig: { includeThoughts: false, thinkingBudget: 0 } },
  { reasoning: { max_tokens: 2048 }, thinkingConfig: { includeThoughts: true, thinkingBudget: 2048 } },
  { reasoning: { max_tokens: -5 }, thinkingConfig: undefined },
  { reasoning: { max_tokens: 100.5, enabled: true }, thinkingConfig: { includeThoughts: true } },
  { reasoning: { effort: "" }, thinkingConfig: undefined },
])("Gemini shared options: $reasoning", ({ reasoning, thinkingConfig }) => {
  expect(Object.entries(GatewayOptions.lower("google", { reasoning })).find(([key]) => key === "thinkingConfig")?.[1]).toEqual(
    thinkingConfig,
  )
})

test("a malformed shared budget does not block Anthropic lowering", () => {
  expect(GatewayOptions.lower("anthropic", { reasoning: { enabled: true, max_tokens: null }, verbosity: "low" })).toMatchObject({
    thinking: { type: "adaptive" },
    effort: "low",
  })
})
