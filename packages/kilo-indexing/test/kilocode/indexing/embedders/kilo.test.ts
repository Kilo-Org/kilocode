import { beforeEach, describe, expect, mock, test } from "bun:test"
import { mockEmbeddingsCreate, openAIMockFactory, setOpenAIConstructorHook } from "./__helpers__/openai-mock"

mock.module("openai", openAIMockFactory)

import { KiloEmbedder, KILO_INDEXING_FEATURE } from "../../../../src/indexing/embedders/kilo"

describe("KiloEmbedder", () => {
  beforeEach(() => {
    mockEmbeddingsCreate.mockReset()
    setOpenAIConstructorHook(undefined)
  })

  test("uses Kilo Gateway headers and configured embedding model", async () => {
    const seen: unknown[] = []
    setOpenAIConstructorHook((cfg) => seen.push(cfg))
    mockEmbeddingsCreate.mockResolvedValue({
      data: [{ embedding: [0.1, 0.2] }],
      usage: { prompt_tokens: 1, total_tokens: 1 },
    })

    const embedder = new KiloEmbedder({
      apiKey: "kilo-token",
      organizationId: "org_123",
      modelId: "mistralai/mistral-embed-2312",
    })

    await embedder.createEmbeddings(["hello"])

    expect(seen[0]).toEqual({
      baseURL: "https://ai-gateway.kilo.ai/api/v1/",
      apiKey: "kilo-token",
      defaultHeaders: {
        "X-KILOCODE-FEATURE": KILO_INDEXING_FEATURE,
        "X-KILOCODE-ORGANIZATIONID": "org_123",
      },
    })
    expect(mockEmbeddingsCreate).toHaveBeenCalledWith({
      input: ["hello"],
      model: "mistralai/mistral-embed-2312",
      encoding_format: "base64",
    })
  })

  test("normalizes custom gateway base URLs", () => {
    const seen: unknown[] = []
    setOpenAIConstructorHook((cfg) => seen.push(cfg))

    new KiloEmbedder({
      apiKey: "kilo-token",
      baseUrl: "https://example.test/api/openrouter/",
      modelId: "mistralai/mistral-embed-2312",
    })

    expect((seen[0] as { baseURL: string }).baseURL).toBe("https://example.test/api/gateway/")
  })

  // The Gateway answers one embeddings route for every model, so a refusal names the model, not a broken URL.
  test("reports an unavailable model for a 404 instead of an invalid endpoint", async () => {
    mockEmbeddingsCreate.mockRejectedValue(
      Object.assign(new Error("Model mistralai/mistral-embed-2312 not found"), { status: 404 }),
    )

    const embedder = new KiloEmbedder({
      apiKey: "kilo-token",
      modelId: "mistralai/mistral-embed-2312",
    })

    expect(await embedder.validateConfiguration()).toEqual({
      valid: false,
      error: "The specified embedding model is not available.",
    })
  })

  test("keeps a pinned managed base URL verbatim instead of the legacy gateway rewrite", () => {
    const seen: unknown[] = []
    setOpenAIConstructorHook((cfg) => seen.push(cfg))
    new KiloEmbedder({
      apiKey: "managed-token",
      baseUrl: "https://staging-app.kilo.ai/api/v1",
      pinned: true,
      modelId: "mistralai/mistral-embed-2312",
    })
    expect((seen[0] as { baseURL: string }).baseURL).toBe("https://staging-app.kilo.ai/api/v1/")
  })

  test("fails the request closed when the token provider answers nothing or throws", async () => {
    const configs: { fetch?: typeof fetch }[] = []
    setOpenAIConstructorHook((cfg) => configs.push(cfg as { fetch?: typeof fetch }))
    let answer: () => Promise<string | undefined> = async () => undefined
    new KiloEmbedder({
      apiKey: "managed-account",
      tokenProvider: () => answer(),
      modelId: "mistralai/mistral-embed-2312",
    })
    const transport = configs[0]?.fetch
    if (!transport) throw new Error("expected the embedder to install a reminting transport")
    let fetches = 0
    const original = globalThis.fetch
    globalThis.fetch = (async () => {
      fetches++
      return Response.json({ data: [] })
    }) as typeof fetch
    try {
      await expect(transport("https://gateway.example.invalid/embeddings", { method: "POST" })).rejects.toThrow(
        "The Kilo Gateway bearer is unavailable for this embedding request.",
      )
      answer = async () => {
        throw new Error("mint failed")
      }
      await expect(transport("https://gateway.example.invalid/embeddings", { method: "POST" })).rejects.toThrow(
        "The Kilo Gateway bearer is unavailable for this embedding request.",
      )
    } finally {
      globalThis.fetch = original
    }
    // A failed mint must never fall back to the starting bearer, so the request never reached the network.
    expect(fetches).toBe(0)
  })

  test("mints a fresh bearer at every embedding HTTP request when a token provider is set", async () => {
    const configs: { fetch?: typeof fetch }[] = []
    setOpenAIConstructorHook((cfg) => configs.push(cfg as { fetch?: typeof fetch }))
    let mints = 0
    new KiloEmbedder({
      apiKey: "stale-token",
      tokenProvider: async () => `fresh-${++mints}`,
      modelId: "mistralai/mistral-embed-2312",
    })
    const transport = configs[0]?.fetch
    if (!transport) throw new Error("expected the embedder to install a reminting transport")
    const seen: (string | null)[] = []
    const original = globalThis.fetch
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("authorization"))
      return Response.json({ data: [] })
    }) as typeof fetch
    try {
      await transport("https://gateway.example.invalid/embeddings", {
        method: "POST",
        headers: { authorization: "Bearer stale-token", "api-key": "stale-token" },
      })
      await transport("https://gateway.example.invalid/embeddings", {
        method: "POST",
        headers: { authorization: "Bearer stale-token" },
      })
    } finally {
      globalThis.fetch = original
    }
    expect(mints).toBe(2)
    expect(seen).toEqual(["Bearer fresh-1", "Bearer fresh-2"])
  })
})
