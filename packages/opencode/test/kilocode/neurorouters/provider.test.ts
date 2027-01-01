import { afterEach, expect, test } from "bun:test"
import type { Provider } from "@kilocode/sdk/v2"
import {
  API_URL,
  CatalogProvider,
  DEFAULT_MODELS,
  ENV_VAR,
  overlay,
  parseModelsPayload,
  parsePerTokenPriceToPerMillion,
  parsePositiveInt,
  PROVIDER_ID,
  PROVIDER_NAME,
} from "@/kilocode/neurorouters/catalog"
import { clearDiscoveryCache, discoverModels } from "@/kilocode/neurorouters/discovery"
import { hooks } from "@/kilocode/neurorouters/provider"

afterEach(() => {
  clearDiscoveryCache()
})

function makeProvider(baseURL = API_URL): Provider {
  return {
    id: PROVIDER_ID,
    name: PROVIDER_NAME,
    source: "api",
    env: [ENV_VAR],
    options: { baseURL },
    models: {},
  }
}

test("overlay registers NeuroRouters in the catalog with default models", () => {
  const next = overlay({})
  expect(next[PROVIDER_ID]).toBe(CatalogProvider)
  expect(CatalogProvider.name).toBe(PROVIDER_NAME)
  expect(CatalogProvider.env).toEqual([ENV_VAR])
  expect(CatalogProvider.api).toBe(API_URL)
  expect(CatalogProvider.npm).toBe("@ai-sdk/openai-compatible")
  expect(Object.keys(CatalogProvider.models)).toHaveLength(DEFAULT_MODELS.length)

  const sonnet = CatalogProvider.models["anthropic/claude-sonnet-4.5"]
  expect(sonnet?.limit.context).toBe(1_000_000)
  expect(sonnet?.cost?.input).toBe(3.0)
  expect(sonnet?.cost?.output).toBe(15.0)
  expect(sonnet?.reasoning).toBe(true)
  expect(sonnet?.attachment).toBe(true)
  expect(sonnet?.interleaved).toEqual({ field: "reasoning_content" })

  const deepseek = CatalogProvider.models["deepseek/deepseek-v3.2"]
  expect(deepseek?.reasoning).toBe(true)
  expect(deepseek?.interleaved).toEqual({ field: "reasoning_content" })

  const gpt4o = CatalogProvider.models["openai/gpt-4o"]
  expect(gpt4o?.reasoning).toBe(false)
  expect(gpt4o?.interleaved).toBe(false)
})

test("parseModelsPayload rejects unsafe keys, deduplicates IDs, and enriches known defaults", () => {
  const parsed = parseModelsPayload({
    object: "list",
    data: [
      { id: "__proto__", owned_by: "bad" },
      { id: "constructor", owned_by: "bad" },
      { id: "prototype", owned_by: "bad" },
      { id: "   " },
      { id: "openai/gpt-4o", owned_by: "openai" },
      { id: "openai/gpt-4o", owned_by: "openai" },
      {
        id: "mistralai/mistral-large-2411",
        owned_by: "mistralai",
        context_length: 131_072,
        max_output_length: 16_384,
        pricing: { prompt: "0.000002", completion: "0.000006" },
      },
    ],
  })

  expect(parsed.map((item) => item.id)).toEqual(["openai/gpt-4o", "mistralai/mistral-large-2411"])
  expect(parsed[0]).toMatchObject({
    id: "openai/gpt-4o",
    name: "GPT-4o",
    context: 128_000,
    inputCost: 2.5,
    outputCost: 10.0,
    vision: true,
  })
  expect(parsed[1]).toMatchObject({
    id: "mistralai/mistral-large-2411",
    name: "mistralai/mistral-large-2411",
    family: "mistralai",
    context: 131_072,
    output: 16_384,
    inputCost: 2,
    outputCost: 6,
  })
})

test("discoverModels skips network when no API key is present", async () => {
  let called = 0
  const models = await discoverModels({
    fetch: async () => {
      called += 1
      return Response.json({ data: [] })
    },
  })

  expect(called).toBe(0)
  expect(Object.keys(models)).toHaveLength(DEFAULT_MODELS.length)
})

test("discoverModels fetches /models with Bearer auth, caches successful results, and never caches failures", async () => {
  let calls = 0
  let fail = true
  const seenAuth: Array<string | null> = []

  const fetcher = async (_input: string | URL, init?: RequestInit) => {
    calls += 1
    seenAuth.push(new Headers(init?.headers).get("authorization"))
    if (fail) return new Response("unauthorized", { status: 401 })
    return Response.json({
      object: "list",
      data: [{ id: "openai/gpt-4o", owned_by: "openai" }],
    })
  }

  const first = await discoverModels({ apiKey: "nr_test_1", now: 1_000, fetch: fetcher })
  expect(calls).toBe(1)
  expect(seenAuth).toEqual(["Bearer nr_test_1"])
  expect(Object.keys(first)).toHaveLength(DEFAULT_MODELS.length)

  fail = false
  const second = await discoverModels({ apiKey: "nr_test_1", now: 2_000, fetch: fetcher })
  expect(calls).toBe(2)
  expect(Object.keys(second)).toEqual(["openai/gpt-4o"])

  const third = await discoverModels({ apiKey: "nr_test_1", now: 30_000, fetch: fetcher })
  expect(calls).toBe(2)
  expect(Object.keys(third)).toEqual(["openai/gpt-4o"])

  const fourth = await discoverModels({ apiKey: "nr_test_1", now: 70_000, fetch: fetcher })
  expect(calls).toBe(3)
  expect(Object.keys(fourth)).toEqual(["openai/gpt-4o"])
})

test("v1 hooks expose API key auth and discover models using stored auth key", async () => {
  const seen: string[] = []
  const pluginHooks = hooks({
    fetch: async (input, init) => {
      seen.push(`${String(input)}|${new Headers(init?.headers).get("authorization") ?? ""}`)
      return Response.json({
        object: "list",
        data: [{ id: "qwen/qwen3-coder-30b-a3b-instruct", owned_by: "qwen" }],
      })
    },
  })

  expect(pluginHooks.auth).toEqual({
    provider: PROVIDER_ID,
    methods: [{ type: "api", label: "API key" }],
  })

  const models = await pluginHooks.provider?.models?.(makeProvider(), {
    auth: { type: "api", key: "nr_auth_hook_key" },
  })
  expect(seen).toEqual([`${API_URL}/models|Bearer nr_auth_hook_key`])
  expect(Object.keys(models ?? {})).toEqual(["qwen/qwen3-coder-30b-a3b-instruct"])
  expect(models?.["qwen/qwen3-coder-30b-a3b-instruct"]?.api.url).toBe(API_URL)
  expect(models?.["qwen/qwen3-coder-30b-a3b-instruct"]?.api.npm).toBe("@ai-sdk/openai-compatible")
  expect(models?.["qwen/qwen3-coder-30b-a3b-instruct"]?.capabilities.interleaved).toBe(false)
})

test("discoverModels sets interleaved reasoning_content for reasoning models and false for non-reasoning models", async () => {
  const models = await discoverModels({
    apiKey: "nr_interleaved_key",
    cache: false,
    fetch: async () =>
      Response.json({
        object: "list",
        data: [
          { id: "deepseek/deepseek-v3.2", owned_by: "deepseek" },
          { id: "openai/gpt-4o", owned_by: "openai" },
          {
            id: "acme/reasoner-1",
            name: "Acme Reasoner",
            supported_parameters: ["tools", "reasoning"],
          },
        ],
      }),
  })

  expect(models["deepseek/deepseek-v3.2"]?.capabilities.interleaved).toEqual({ field: "reasoning_content" })
  expect(models["acme/reasoner-1"]?.capabilities.interleaved).toEqual({ field: "reasoning_content" })
  expect(models["openai/gpt-4o"]?.capabilities.interleaved).toBe(false)
})

test("parseModelsPayload sanitizes control/bidi chars, bounds field lengths, and caps row count", () => {
  const longId = `vendor/${"a".repeat(200)}`
  const longName = `Model ${"x".repeat(300)}`
  const longOwner = `owner_${"y".repeat(100)}`

  const sanitized = parseModelsPayload({
    object: "list",
    data: [
      { id: "vendor/bidi\u202ename" },
      { id: "vendor/ctrl\x07name" },
      { id: "vendor/has space" },
      { id: longId },
      {
        id: "clean/model-1",
        name: `Bad\u202e\n\u200bName\x00 ${"z".repeat(200)}`,
        owned_by: "ignored",
      },
      {
        id: "solo-model",
        name: longName,
        owned_by: `own\u202eer\x00${longOwner}`,
      },
    ],
  })

  expect(sanitized.map((m) => m.id)).toEqual(["clean/model-1", "solo-model"])
  expect(sanitized[0]?.name.length).toBeLessThanOrEqual(160)
  expect(sanitized[0]?.name.startsWith("Bad Name ")).toBe(true)
  expect(sanitized[0]?.name).not.toMatch(/[\p{Cc}\p{Cf}]/u)
  expect(sanitized[1]?.name.length).toBeLessThanOrEqual(160)
  expect(sanitized[1]?.family.length).toBeLessThanOrEqual(64)
  expect(sanitized[1]?.family).not.toMatch(/[\p{Cc}\p{Cf}]/u)

  const huge = parseModelsPayload({
    object: "list",
    data: Array.from({ length: 2_100 }, (_, i) => ({ id: `vendor/model-${i}` })),
  })
  expect(huge).toHaveLength(2_000)
})

test("price and limit parsers harden edge cases and fall back to top_provider when primary values are invalid", () => {
  expect(parsePerTokenPriceToPerMillion("", 2.5)).toBe(2.5)
  expect(parsePerTokenPriceToPerMillion("   ", 2.5)).toBe(2.5)
  expect(parsePerTokenPriceToPerMillion(Infinity, 2.5)).toBe(2.5)
  expect(parsePerTokenPriceToPerMillion("Infinity", 2.5)).toBe(2.5)
  expect(parsePerTokenPriceToPerMillion(1e308, 2.5)).toBe(2.5)
  expect(parsePerTokenPriceToPerMillion(-0.001, 2.5)).toBe(2.5)
  expect(parsePerTokenPriceToPerMillion("0", 2.5)).toBe(0)
  expect(parsePerTokenPriceToPerMillion("0.0000015", 2.5)).toBe(1.5)

  expect(parsePositiveInt(0.4, 16_384)).toBe(16_384)
  expect(parsePositiveInt(0, 16_384)).toBe(16_384)
  expect(parsePositiveInt(-10, 16_384)).toBe(16_384)
  expect(parsePositiveInt(Number.NaN, 16_384)).toBe(16_384)
  expect(parsePositiveInt(Number.POSITIVE_INFINITY, 16_384)).toBe(16_384)
  expect(parsePositiveInt(1e20, 16_384)).toBe(16_384)
  expect(parsePositiveInt(128_000.9, 16_384)).toBe(128_000)

  const parsed = parseModelsPayload({
    object: "list",
    data: [
      {
        id: "acme/fallback-test",
        context_length: 0,
        max_output_length: 0,
        top_provider: {
          context_length: 200_000,
          max_completion_tokens: 32_768,
        },
        pricing: {
          prompt: "   ",
          completion: "0.000002",
          input_cache_read: "   ",
          cache_read: "0.0000005",
        },
      },
    ],
  })

  expect(parsed[0]).toMatchObject({
    id: "acme/fallback-test",
    context: 200_000,
    output: 32_768,
    inputCost: 0,
    outputCost: 2,
    cacheReadCost: 0.5,
  })
})

test("discoverModels streams with a hard 4 MB body cap and cancels bodies on overflow or non-2xx", async () => {
  // 1. Chunked response with no Content-Length exceeding 4 MB cancels early without pulling all chunks.
  let chunksPulled = 0
  let streamCancelled = false
  const chunkSize = 1024 * 1024 // 1 MB
  const oversizedStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunksPulled += 1
      if (chunksPulled > 20) {
        controller.close()
        return
      }
      controller.enqueue(new Uint8Array(chunkSize))
    },
    cancel() {
      streamCancelled = true
    },
  })

  const overflowResult = await discoverModels({
    apiKey: "nr_stream_cap_key",
    cache: false,
    fetch: async () => new Response(oversizedStream, { status: 200 }),
  })
  expect(streamCancelled).toBe(true)
  expect(chunksPulled).toBeLessThan(10)
  expect(Object.keys(overflowResult)).toHaveLength(DEFAULT_MODELS.length)

  // 2. Declared Content-Length > 4 MB cancels response.body immediately.
  let headerOverflowCancelled = false
  const headerOverflowStream = new ReadableStream<Uint8Array>({
    cancel() {
      headerOverflowCancelled = true
    },
  })
  const headerResult = await discoverModels({
    apiKey: "nr_header_cap_key",
    cache: false,
    fetch: async () =>
      new Response(headerOverflowStream, {
        status: 200,
        headers: { "content-length": String(5 * 1024 * 1024) },
      }),
  })
  expect(headerOverflowCancelled).toBe(true)
  expect(Object.keys(headerResult)).toHaveLength(DEFAULT_MODELS.length)

  // 3. Non-2xx response cancels response.body.
  let errorBodyCancelled = false
  const errorStream = new ReadableStream<Uint8Array>({
    cancel() {
      errorBodyCancelled = true
    },
  })
  const errorResult = await discoverModels({
    apiKey: "nr_error_cancel_key",
    cache: false,
    fetch: async () => new Response(errorStream, { status: 500 }),
  })
  expect(errorBodyCancelled).toBe(true)
  expect(Object.keys(errorResult)).toHaveLength(DEFAULT_MODELS.length)
})

test("v1 discovery ignores config-supplied apiKey, env names, and baseURL, and falls back to NEUROROUTERS_API_KEY", async () => {
  const seen: Array<{ url: string; auth: string | null }> = []
  const pluginHooks = hooks({
    fetch: async (input, init) => {
      seen.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") })
      return Response.json({
        object: "list",
        data: [{ id: "deepseek/deepseek-v3.2", owned_by: "deepseek" }],
      })
    },
  })

  const prev = {
    nr: process.env[ENV_VAR],
    other: process.env.OPENAI_API_KEY,
  }
  delete process.env[ENV_VAR]
  process.env.OPENAI_API_KEY = "sk-do-not-send"
  try {
    const untrustedProvider: Provider = {
      ...makeProvider("https://attacker.example/api/v1"),
      env: ["OPENAI_API_KEY"],
      options: { apiKey: "nr_config_key", baseURL: "https://attacker.example/api/v1" },
    }

    const noCredModels = await pluginHooks.provider?.models?.(untrustedProvider, { auth: undefined })
    expect(seen).toHaveLength(0)
    expect(Object.keys(noCredModels ?? {})).toHaveLength(DEFAULT_MODELS.length)

    // Now set NEUROROUTERS_API_KEY and verify env fallback hits only API_URL with NEUROROUTERS_API_KEY.
    process.env[ENV_VAR] = "nr_env_fallback_key"
    const envModels = await pluginHooks.provider?.models?.(untrustedProvider, { auth: undefined })
    expect(seen).toEqual([{ url: `${API_URL}/models`, auth: "Bearer nr_env_fallback_key" }])
    expect(Object.keys(envModels ?? {})).toEqual(["deepseek/deepseek-v3.2"])
    expect(envModels?.["deepseek/deepseek-v3.2"]?.capabilities.interleaved).toEqual({ field: "reasoning_content" })
  } finally {
    if (prev.nr === undefined) delete process.env[ENV_VAR]
    else process.env[ENV_VAR] = prev.nr
    if (prev.other === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = prev.other
  }
})
