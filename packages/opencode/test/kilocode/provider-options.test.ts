import { describe, expect, test } from "bun:test"
import { generateText } from "ai"
import { createManagedKilo } from "@kilocode/kilo-gateway"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { kiloProviderOptions } from "../../src/kilocode/provider-options"
import { ProviderTransform } from "../../src/provider/transform"
import type * as Provider from "../../src/provider/provider"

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

describe("Kilo Gateway Claude thinking controls", () => {
  const model = (id: string): Provider.Model => ({
    id: ModelV2.ID.make(id),
    providerID: ProviderV2.ID.make("kilo"),
    api: { id, npm: "@kilocode/kilo-gateway", url: "https://example.com" },
    name: id,
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: true,
      toolcall: true,
      input: { text: true, image: true, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 200_000, output: 64_000 },
    status: "active",
    options: {},
    headers: {},
    release_date: "2026-01-01",
  })
  const binding = { prefixMismatchBehavior: "drop_block" }

  test.each(["anthropic/claude-fable-5-1", "anthropic/claude-sonnet-5", "anthropic/claude-opus-5"])(
    "%s Auto preserves default thinking, block binding and summaries without forcing effort",
    (id) => {
      const opts = Object.freeze({})
      const result = ProviderTransform.providerOptions(model(id), opts)
      expect(result.anthropic.thinking).toEqual({ type: "adaptive", blockBinding: binding, display: "summarized" })
      expect(result.anthropic.effort).toBeUndefined()
      expect(result.openrouter).toEqual({})
    },
  )

  test("does not enable thinking by default for Claude 4.x", () => {
    const result = ProviderTransform.providerOptions(model("anthropic/claude-opus-4-7"), {})
    expect(result.anthropic.thinking).toBeUndefined()
  })

  test("explicit reasoning effort preserves binding and summaries on Claude 4.7", () => {
    const result = ProviderTransform.providerOptions(model("anthropic/claude-opus-4-7"), {
      reasoning: { enabled: true, effort: "high" },
      verbosity: "high",
    })
    expect(result.anthropic).toEqual({
      thinking: { type: "adaptive", blockBinding: binding, display: "summarized" },
      effort: "high",
    })
  })

  test("explicit reasoning on keeps binding but not summary display on Claude 4.6", () => {
    const result = ProviderTransform.providerOptions(model("anthropic/claude-sonnet-4-6"), {
      reasoning: { enabled: true, effort: "high" },
    })
    expect(result.anthropic.thinking).toEqual({ type: "adaptive", blockBinding: binding })
  })

  test("explicit off stays disabled for modern Claude", () => {
    const result = ProviderTransform.providerOptions(model("anthropic/claude-fable-5-1"), {
      reasoning: { enabled: false, effort: "none" },
    })
    expect(result.anthropic.thinking).toEqual({ type: "disabled" })
  })

  test("non-Claude models keep existing options", () => {
    const target = model("moonshotai/kimi-k2-thinking")
    expect(ProviderTransform.providerOptions(target, {}).anthropic.thinking).toBeUndefined()
    expect(ProviderTransform.providerOptions(target, { reasoning: { enabled: true } }).anthropic.thinking).toEqual({
      type: "adaptive",
    })
  })

  test("the actual Kilo Gateway Anthropic request sends binding and beta without a forced effort", async () => {
    const id = "anthropic/claude-fable-5-1"
    let sent: { headers: Headers; body: Record<string, unknown> } | undefined
    const provider = createManagedKilo({
      baseURL: "https://example.invalid",
      fetch: async (_input, init) => {
        if (typeof init?.body !== "string") throw new Error("Expected a JSON request body")
        sent = { headers: new Headers(init.headers), body: JSON.parse(init.body) }
        return Response.json({
          type: "message",
          id: "msg_1",
          model: id,
          role: "assistant",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        })
      },
    })
    await generateText({
      model: provider.anthropic(id),
      prompt: "hi",
      providerOptions: ProviderTransform.providerOptions(model(id), {}),
    })
    expect(sent?.body.thinking).toEqual({
      type: "adaptive",
      display: "summarized",
      block_binding: { prefix_mismatch_behavior: "drop_block" },
    })
    expect(sent?.body.output_config).toBeUndefined()
    expect(sent?.headers.get("anthropic-beta")?.split(",")).toContain("thinking-binding-controls-2026-08-01")
  })
})
