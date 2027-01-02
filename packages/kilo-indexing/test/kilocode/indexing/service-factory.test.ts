import { describe, expect, test, mock, beforeEach } from "bun:test"
import path from "path"
import { mockEmbeddingsCreate, openAIMockFactory } from "./embedders/__helpers__/openai-mock"
import {
  MAX_BATCH_TOKENS,
  MAX_ITEM_TOKENS,
  OLLAMA_EMBEDDER_REQUEST_TIMEOUT_MS,
  REMOTE_EMBEDDER_VALIDATION_TIMEOUT_MS,
} from "../../../src/indexing/constants"
import type { EmbeddingTransport } from "../../../src/indexing/interfaces/config"
import type { AvailableEmbedders, IEmbedder } from "../../../src/indexing/interfaces/embedder"

mock.module("openai", openAIMockFactory)
import { CodeIndexServiceFactory } from "../../../src/indexing/service-factory"
import { CodeIndexConfigManager } from "../../../src/indexing/config-manager"
import { CacheManager } from "../../../src/indexing/cache-manager"

const workspacePath = "/tmp/ws"
const cacheDirectory = "/tmp/cache"

function createFactory(
  input?: Partial<ConstructorParameters<typeof CodeIndexConfigManager>[0]>,
  transport?: EmbeddingTransport,
) {
  const cfg = new CodeIndexConfigManager({
    enabled: true,
    embedderProvider: "openai",
    openAiKey: "sk-test",
    ...input,
  })

  const cache = {} as CacheManager

  return new CodeIndexServiceFactory(cfg, workspacePath, cache, cacheDirectory, undefined, transport)
}

function createEmbedder(name: AvailableEmbedders): IEmbedder {
  return {
    async createEmbeddings() {
      return { embeddings: [] }
    },
    async validateConfiguration() {
      return { valid: true }
    },
    get embedderInfo() {
      return { name }
    },
  }
}

describe("CodeIndexServiceFactory", () => {
  beforeEach(() => {
    mockEmbeddingsCreate.mockReset()
  })

  test("creates an OpenAI-compatible embedder without an API key", () => {
    const factory = createFactory({
      embedderProvider: "openai-compatible",
      openAiKey: undefined,
      openAiCompatibleBaseUrl: "http://localhost:1234/v1",
    })

    expect(factory.createEmbedder().embedderInfo).toEqual({ name: "openai-compatible" })
  })

  test("passes configured dimension to OpenAI-compatible embed requests", async () => {
    const factory = createFactory({
      embedderProvider: "openai-compatible",
      openAiKey: undefined,
      openAiCompatibleBaseUrl: "http://localhost:1234/v1",
      openAiCompatibleApiKey: "compat-test",
      modelId: "custom-embed",
      modelDimension: 4096,
    })

    const testEmbedding = new Float32Array(4096).fill(0.25)
    const base64String = Buffer.from(testEmbedding.buffer).toString("base64")

    mockEmbeddingsCreate.mockResolvedValue({
      data: [{ embedding: base64String }],
      usage: { prompt_tokens: 1, total_tokens: 1 },
    })

    const embedder = factory.createEmbedder()
    await embedder.createEmbeddings(["hello"])

    expect(mockEmbeddingsCreate).toHaveBeenCalledWith({
      input: ["hello"],
      model: "custom-embed",
      encoding_format: "base64",
      dimensions: 4096,
    })
  })

  test("leaves OpenAI-compatible dimensions unset when no override is configured", async () => {
    const factory = createFactory({
      embedderProvider: "openai-compatible",
      openAiKey: undefined,
      openAiCompatibleBaseUrl: "http://localhost:1234/v1",
      openAiCompatibleApiKey: "compat-test",
      modelId: "custom-embed",
    })

    const testEmbedding = new Float32Array([0.25, 0.5])
    const base64String = Buffer.from(testEmbedding.buffer).toString("base64")

    mockEmbeddingsCreate.mockResolvedValue({
      data: [{ embedding: base64String }],
      usage: { prompt_tokens: 1, total_tokens: 1 },
    })

    const embedder = factory.createEmbedder()
    await embedder.createEmbeddings(["hello"])

    expect(mockEmbeddingsCreate).toHaveBeenCalledWith({
      input: ["hello"],
      model: "custom-embed",
      encoding_format: "base64",
    })
  })

  test("lets SDK-backed embedders own validation timeouts", async () => {
    const original = globalThis.setTimeout
    const timer = mock((...args: Parameters<typeof setTimeout>) => original(...args))
    globalThis.setTimeout = timer

    try {
      const factory = createFactory()
      const providers = [
        "openai",
        "openrouter",
        "openai-compatible",
        "kilo",
        "gemini",
        "mistral",
        "vercel-ai-gateway",
      ] satisfies AvailableEmbedders[]

      for (const provider of providers) {
        await expect(factory.validateEmbedder(createEmbedder(provider))).resolves.toEqual({ valid: true })
      }

      expect(timer).not.toHaveBeenCalled()
    } finally {
      globalThis.setTimeout = original
    }
  })

  test("retains factory deadlines for non-SDK embedders", async () => {
    const original = globalThis.setTimeout
    const timer = mock((...args: Parameters<typeof setTimeout>) => original(...args))
    globalThis.setTimeout = timer

    try {
      const factory = createFactory()

      await factory.validateEmbedder(createEmbedder("voyage"))
      await factory.validateEmbedder(createEmbedder("bedrock"))
      await factory.validateEmbedder(createEmbedder("ollama"))

      expect(timer.mock.calls.map((call) => call[1])).toEqual([
        REMOTE_EMBEDDER_VALIDATION_TIMEOUT_MS,
        REMOTE_EMBEDDER_VALIDATION_TIMEOUT_MS,
        OLLAMA_EMBEDDER_REQUEST_TIMEOUT_MS,
      ])
    } finally {
      globalThis.setTimeout = original
    }
  })

  test("uses default LanceDB directory when config is unset", () => {
    const factory = createFactory({ vectorStoreProvider: "lancedb", lancedbVectorStoreDirectory: undefined })

    const store = factory.createVectorStore() as unknown as { dbPath: string }

    expect(store).toBeDefined()
    expect(store.dbPath).toContain(path.join(cacheDirectory, "lancedb"))
  })

  test("uses explicit LanceDB directory when configured", () => {
    const dir = path.join(process.cwd(), "tmp", "custom-lancedb")
    const factory = createFactory({ vectorStoreProvider: "lancedb", lancedbVectorStoreDirectory: dir })

    const store = factory.createVectorStore() as unknown as { dbPath: string }

    expect(store.dbPath).toContain(dir)
  })

  test("requires a Valkey URL for the Valkey vector store", () => {
    const factory = createFactory({ vectorStoreProvider: "valkey", valkeyUrl: undefined })

    expect(() => factory.createVectorStore()).toThrow("Valkey URL is required.")
  })

  test("passes configured dimension to Ollama embed requests", async () => {
    const fn = mock(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ embeddings: [[0.1, 0.2]] }),
      } as Response),
    ) as unknown as typeof fetch
    const prev = global.fetch
    global.fetch = fn

    try {
      const factory = createFactory({
        embedderProvider: "ollama",
        openAiKey: undefined,
        ollamaBaseUrl: "http://localhost:11434",
        modelId: "mxbai-embed-large",
        modelDimension: 1024,
      })

      const embedder = factory.createEmbedder()
      await embedder.createEmbeddings(["hello"])

      const calls = (fn as unknown as { mock: { calls: Array<[string, RequestInit | undefined]> } }).mock.calls
      const req = calls[0]?.[1]
      if (!req || typeof req.body !== "string") throw new Error("Missing Ollama embed request body")
      const body = JSON.parse(req.body)

      expect(body.model).toBe("mxbai-embed-large")
      expect(body.input).toEqual(["hello"])
      expect(body.dimensions).toBe(1024)
    } finally {
      global.fetch = prev
    }
  })

  test("leaves Ollama dimensions unset when no override is configured", async () => {
    const fn = mock(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ embeddings: [[0.1, 0.2]] }),
      } as Response),
    ) as unknown as typeof fetch
    const prev = global.fetch
    global.fetch = fn

    try {
      const factory = createFactory({
        embedderProvider: "ollama",
        openAiKey: undefined,
        ollamaBaseUrl: "http://localhost:11434",
        modelId: "mxbai-embed-large",
      })

      const embedder = factory.createEmbedder()
      await embedder.createEmbeddings(["hello"])

      const calls = (fn as unknown as { mock: { calls: Array<[string, RequestInit | undefined]> } }).mock.calls
      const req = calls[0]?.[1]
      if (!req || typeof req.body !== "string") throw new Error("Missing Ollama embed request body")
      const body = JSON.parse(req.body)

      expect(body.model).toBe("mxbai-embed-large")
      expect(body.input).toEqual(["hello"])
      expect("dimensions" in body).toBe(false)
    } finally {
      global.fetch = prev
    }
  })

  test("passes configured dimension to OpenRouter embed requests", async () => {
    const factory = createFactory({
      embedderProvider: "openrouter",
      openAiKey: undefined,
      openRouterApiKey: "or-test",
      modelId: "openai/text-embedding-3-small",
      modelDimension: 1024,
    })

    const testEmbedding = new Float32Array([0.25, 0.5])
    const base64String = Buffer.from(testEmbedding.buffer).toString("base64")

    mockEmbeddingsCreate.mockResolvedValue({
      data: [
        {
          embedding: base64String,
        },
      ],
      usage: {
        prompt_tokens: 1,
        total_tokens: 1,
      },
    })

    const embedder = factory.createEmbedder()

    await embedder.createEmbeddings(["hello"])

    expect(mockEmbeddingsCreate).toHaveBeenCalledWith({
      input: ["hello"],
      model: "openai/text-embedding-3-small",
      encoding_format: "float",
      dimensions: 1024,
    })
  })

  test("creates vector store for OpenRouter Gemini embedding preview", () => {
    const factory = createFactory({
      embedderProvider: "openrouter",
      openAiKey: undefined,
      openRouterApiKey: "or-test",
      modelId: "google/gemini-embedding-2-preview",
      vectorStoreProvider: "lancedb",
    })

    const store = factory.createVectorStore() as unknown as { vectorSize: number }

    expect(store).toBeDefined()
    expect(store.vectorSize).toBe(3072)
  })

  test("uses configured dimension before static model metadata for vector stores", () => {
    const factory = createFactory({
      embedderProvider: "openrouter",
      openAiKey: undefined,
      openRouterApiKey: "or-test",
      modelId: "openai/text-embedding-3-small",
      modelDimension: 1024,
      vectorStoreProvider: "lancedb",
    })

    const store = factory.createVectorStore() as unknown as { vectorSize: number }

    expect(store).toBeDefined()
    expect(store.vectorSize).toBe(1024)
  })

  test("creates Kilo embedder with Cloud-provided model", async () => {
    const factory = createFactory({
      embedderProvider: "kilo",
      openAiKey: undefined,
      kiloApiKey: "kilo-token",
      kiloOrganizationId: "org_123",
      modelId: "mistralai/mistral-embed-2312",
      modelDimension: 1024,
    })

    mockEmbeddingsCreate.mockResolvedValue({
      data: [{ embedding: Array.from({ length: 1024 }, () => 0.25) }],
      usage: { prompt_tokens: 1, total_tokens: 1 },
    })

    const embedder = factory.createEmbedder()
    await embedder.createEmbeddings(["hello"])

    expect(embedder.embedderInfo).toEqual({ name: "kilo" })
    expect(mockEmbeddingsCreate).toHaveBeenCalledWith({
      input: ["hello"],
      model: "mistralai/mistral-embed-2312",
      encoding_format: "base64",
      dimensions: 1024,
    })
  })

  test("dispatches each token-budget batch and the dimension fallback through the managed transport", async () => {
    const requests: { dimensions?: number; size: number }[] = []
    const factory = createFactory({
      embedderProvider: "kilo",
      modelId: "mistralai/mistral-embed-2312",
      modelDimension: 1,
    }, {
      async managed(body) {
        const { input, dimensions } = JSON.parse(body)
        requests.push({ dimensions, size: input.length })
        if (dimensions) return new Response("dimensions unsupported", { status: 400 })
        return Response.json({ data: input.map(() => ({ embedding: [0.25] })) })
      },
    })

    const firstBatch = Math.floor(MAX_BATCH_TOKENS / MAX_ITEM_TOKENS)
    const texts = Array.from({ length: firstBatch + 1 }, () => "a".repeat(MAX_ITEM_TOKENS * 4))
    const result = await factory.createEmbedder().createEmbeddings(texts)
    expect(result.embeddings).toEqual(texts.map(() => [0.25]))
    expect(requests).toEqual([
      { dimensions: 1, size: firstBatch },
      { dimensions: undefined, size: firstBatch },
      { dimensions: undefined, size: 1 },
    ])
    expect(mockEmbeddingsCreate).not.toHaveBeenCalled()
  })
})
