import { afterEach, expect, test } from "bun:test"
import type { Provider } from "@kilocode/sdk/v2"
import {
  API_URL,
  CatalogProvider,
  DEFAULT_MODELS,
  ENV_VAR,
  overlay,
  parseModelsPayload,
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
})
