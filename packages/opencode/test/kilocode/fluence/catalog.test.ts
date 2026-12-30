import { describe, expect, test } from "bun:test"
import {
  API_KEYS_URL,
  BASE_URL,
  buildProvider,
  CatalogProvider,
  discoverModels,
  DOCS_URL,
  ENV_KEY,
  FALLBACK_MODELS,
  MAX_RESPONSE_BYTES,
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

describe("discoverModels", () => {
  const samplePayload = {
    object: "list",
    data: [
      {
        id: "openai/gpt-5.4",
        name: "OpenAI: GPT-5.4",
        context_length: 1_050_000,
        max_output_tokens: 128_000,
        protocols: ["chat/completions"],
        pricing: { input: "1.389", output: "8.334", cache_read: "0.1389", cache_write: "1.389" },
        tools: true,
        reasoning: true,
        vision: true,
      },
    ],
  }

  test("caches live models within TTL, refreshes after expiry, and evicts entries beyond the cache bound", async () => {
    const calls: Array<{ url: string; auth: string | null }> = []
    const fetcher = async (input: string | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      calls.push({ url: String(input), auth: headers.get("authorization") })
      return Response.json(samplePayload)
    }

    const base = "https://cache-ttl.fluence.test/v1/"
    const first = await discoverModels({ baseUrl: base, apiKey: "fl-ttl-key", now: 1_000, fetch: fetcher })
    expect(Object.keys(first)).toEqual(["openai/gpt-5.4"])
    expect(first["openai/gpt-5.4"]?.attachment).toBe(true)
    expect(calls).toEqual([{ url: "https://cache-ttl.fluence.test/v1/models", auth: "Bearer fl-ttl-key" }])

    const cached = await discoverModels({ baseUrl: base, apiKey: "fl-ttl-key", now: 30_000, fetch: fetcher })
    expect(cached).toBe(first)
    expect(calls).toHaveLength(1)

    await discoverModels({ baseUrl: base, apiKey: "fl-ttl-key", now: 62_000, fetch: fetcher })
    expect(calls).toHaveLength(2)

    // Populate > 16 distinct keys to verify bounded cache eviction forces re-fetch of the oldest entry.
    for (let i = 0; i < 17; i++) {
      await discoverModels({
        baseUrl: `https://evict-${i}.fluence.test/v1`,
        apiKey: `key-${i}`,
        now: 70_000,
        fetch: fetcher,
      })
    }
    const countAfterFill = calls.length
    await discoverModels({
      baseUrl: "https://evict-0.fluence.test/v1",
      apiKey: "key-0",
      now: 71_000,
      fetch: fetcher,
    })
    expect(calls.length).toBe(countAfterFill + 1)
  })

  test("deduplicates concurrent in-flight requests for the same baseUrl and apiKey", async () => {
    let count = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetcher = async () => {
      count += 1
      await gate
      return Response.json(samplePayload)
    }

    const p1 = discoverModels({
      baseUrl: "https://dedup.fluence.test/v1",
      apiKey: "fl-same",
      cache: false,
      fetch: fetcher,
    })
    const p2 = discoverModels({
      baseUrl: "https://dedup.fluence.test/v1",
      apiKey: "fl-same",
      cache: false,
      fetch: fetcher,
    })
    release()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(count).toBe(1)
    expect(Object.keys(r1)).toEqual(["openai/gpt-5.4"])
    expect(r2).toEqual(r1)
  })

  test("cancels response streams and throws on non-2xx status, oversized payloads, or malformed responses", async () => {
    let cancelledHttp = false
    const errFetcher = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(new TextEncoder().encode("fail"))
          },
          cancel() {
            cancelledHttp = true
          },
        }),
        { status: 502 },
      )

    await expect(
      discoverModels({ baseUrl: "https://err.fluence.test/v1", cache: false, fetch: errFetcher }),
    ).rejects.toThrow("HTTP 502")
    expect(cancelledHttp).toBe(true)

    let cancelledHeader = false
    const headerOversizedFetcher = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          cancel() {
            cancelledHeader = true
          },
        }),
        { status: 200, headers: { "content-length": String(MAX_RESPONSE_BYTES + 1024) } },
      )

    await expect(
      discoverModels({ baseUrl: "https://big-hdr.fluence.test/v1", cache: false, fetch: headerOversizedFetcher }),
    ).rejects.toThrow("maximum response size")
    expect(cancelledHeader).toBe(true)

    let cancelledStream = false
    const bigChunk = new Uint8Array(2 * 1024 * 1024)
    const streamOversizedFetcher = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(ctrl) {
            ctrl.enqueue(bigChunk)
          },
          cancel() {
            cancelledStream = true
          },
        }),
        { status: 200 },
      )

    await expect(
      discoverModels({ baseUrl: "https://big-stream.fluence.test/v1", cache: false, fetch: streamOversizedFetcher }),
    ).rejects.toThrow("maximum response size")
    expect(cancelledStream).toBe(true)

    await expect(
      discoverModels({
        baseUrl: "https://bad-json.fluence.test/v1",
        cache: false,
        fetch: async () => new Response("not-json", { status: 200 }),
      }),
    ).rejects.toThrow()

    await expect(
      discoverModels({
        baseUrl: "https://bad-schema.fluence.test/v1",
        cache: false,
        fetch: async () => Response.json({ data: "not-an-array" }),
      }),
    ).rejects.toThrow("expected schema")
  })
})
