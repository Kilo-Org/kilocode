import { describe, expect, test } from "bun:test"
import {
  API_KEYS_URL,
  BASE_URL,
  buildProvider,
  CatalogProvider,
  DOCS_URL,
  ENV_KEY,
  FALLBACK_MODELS,
  overlay,
  parseLimit,
  parseModels,
  parsePrice,
  PROVIDER_ID,
  toModel,
} from "../../../src/kilocode/fluence/catalog"

describe("fluence catalog", () => {
  test("parses pricing strings and numbers in USD per 1M tokens", () => {
    expect(parsePrice("1.666800000")).toBe(1.6668)
    expect(parsePrice("0.166680000")).toBe(0.16668)
    expect(parsePrice(2.5)).toBe(2.5)
    expect(parsePrice(0)).toBe(0)
    expect(parsePrice("")).toBe(0)
    expect(parsePrice("-1")).toBe(0)
    expect(parsePrice("invalid")).toBe(0)
    expect(parsePrice(undefined)).toBe(0)
  })

  test("parses positive token limits with fallback", () => {
    expect(parseLimit(262144, 128000)).toBe(262144)
    expect(parseLimit(32768.4, 16384)).toBe(32768)
    expect(parseLimit(0, 128000)).toBe(128000)
    expect(parseLimit(-10, 128000)).toBe(128000)
    expect(parseLimit(undefined, 16384)).toBe(16384)
  })

  test("maps live Fluence /v1/models items, defaults unknown vision to text-only, and enables image when declared", () => {
    const textOnly = toModel({
      id: "anthropic/claude-sonnet-4.6",
      name: "Anthropic: Claude Sonnet 4.6",
      owned_by: "Anthropic",
      created: 1771372800,
      context_length: 200_000,
      max_output_tokens: 64_000,
      protocol_limits: {
        "chat/completions": {
          context_length: 1_000_000,
          max_output_tokens: 128_000,
        },
      },
      protocols: ["chat/completions", "responses", "messages"],
      pricing: {
        input: "1.666800000",
        output: "8.334000000",
        cache_read: "0.166680000",
        cache_write: "2.083500000",
      },
      tools: true,
      reasoning: true,
      structured_output: true,
    })

    expect(textOnly.id).toBe("anthropic/claude-sonnet-4.6")
    expect(textOnly.name).toBe("Anthropic: Claude Sonnet 4.6")
    expect(textOnly.family).toBe("Anthropic")
    expect(textOnly.release_date).toBe("2026-02-18")
    expect(textOnly.tool_call).toBe(true)
    expect(textOnly.reasoning).toBe(true)
    expect(textOnly.attachment).toBe(false)
    expect(textOnly.modalities).toEqual({ input: ["text"], output: ["text"] })
    expect(textOnly.cost).toEqual({
      input: 1.6668,
      output: 8.334,
      cache_read: 0.16668,
      cache_write: 2.0835,
    })
    expect(textOnly.limit).toEqual({
      context: 1_000_000,
      output: 128_000,
    })

    const vision = toModel({
      id: "openai/gpt-5.4",
      architecture: { input_modalities: ["text", "image"] },
    })
    expect(vision.attachment).toBe(true)
    expect(vision.modalities).toEqual({ input: ["text", "image"], output: ["text"] })

    expect(FALLBACK_MODELS["deepseek/deepseek-v3.2"]?.attachment).toBe(false)
    expect(FALLBACK_MODELS["deepseek/deepseek-v3.2"]?.modalities?.input).toEqual(["text"])
    expect(FALLBACK_MODELS["qwen/qwen3-coder"]?.attachment).toBe(false)
    expect(FALLBACK_MODELS["qwen/qwen3-coder"]?.modalities?.input).toEqual(["text"])
  })

  test("filters out non-chat protocols, rolling aliases, blank IDs, and malformed rows individually", () => {
    const models = parseModels({
      data: [
        {
          id: "openai/gpt-5.4",
          name: "OpenAI: GPT-5.4",
          context_length: 1_050_000,
          max_output_tokens: 128_000,
          protocols: ["chat/completions", "responses"],
          pricing: { input: "1.389", output: "8.334", cache_read: "0.1389", cache_write: "1.389" },
          tools: true,
          reasoning: true,
        },
        {
          // Malformed row (created is an invalid object) must not reject valid siblings
          id: "broken/model",
          created: { bad: true },
        },
        {
          id: "~openai/gpt-latest",
          protocols: ["chat/completions"],
        },
        {
          id: "cloudflare/clairic",
          name: "Clairic",
          context_length: 65536,
          max_output_tokens: 4096,
          protocols: ["systemone"],
        },
        {
          id: "   ",
          name: "Blank",
          protocols: ["chat/completions"],
        },
      ],
    })

    expect(Object.keys(models)).toEqual(["openai/gpt-5.4"])
    expect(models["openai/gpt-5.4"]?.limit).toEqual({ context: 1_050_000, output: 128_000 })
  })

  test("builds provider with fallback models and overlays without clobbering existing entry", () => {
    expect(PROVIDER_ID).toBe("fluence")
    expect(BASE_URL).toBe("https://api.fluence.cloud/v1")
    expect(API_KEYS_URL).toBe("https://inference.fluence.cloud/app/keys")
    expect(DOCS_URL).toBe("https://inference.fluence.cloud/docs")
    expect(ENV_KEY).toBe("FLUENCE_API_KEY")

    const built = buildProvider("https://custom.fluence.test/v1")
    expect(built.api).toBe("https://custom.fluence.test/v1")
    expect(built.npm).toBe("@ai-sdk/openai-compatible")
    expect(built.env).toEqual(["FLUENCE_API_KEY"])
    expect(Object.keys(built.models)).toEqual(Object.keys(FALLBACK_MODELS))

    const overlaid = overlay({})
    expect(overlaid.fluence).toEqual(CatalogProvider)

    const existing = { fluence: buildProvider("https://existing.test/v1") }
    expect(overlay(existing)).toBe(existing)
  })
})
