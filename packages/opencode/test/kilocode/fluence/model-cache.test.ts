import { expect } from "bun:test"
import { Effect, Layer, Ref } from "effect"
import { HttpClient, HttpClientResponse } from "effect/unstable/http"
import { Auth } from "../../../src/auth"
import { ModelCache } from "../../../src/provider/model-cache"
import { TestConfig } from "../../fixture/config"
import { testEffect } from "../../lib/effect"

type Hit = { readonly url: string; readonly auth: string | null }

const emptyAuth = Layer.mock(Auth.Service)({
  get: () => Effect.succeed(undefined),
})

const it = testEffect(Layer.empty)

function makeLayer(
  hits: Ref.Ref<Hit[]>,
  opts?: {
    cfg?: ReturnType<typeof TestConfig.layer>
    access?: Layer.Layer<Auth.Service>
    status?: number
    payload?: unknown
  },
) {
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const header = request.headers["authorization"] ?? null
      yield* Ref.update(hits, (list) => [...list, { url: request.url, auth: header }])
      const status = opts?.status ?? 200
      if (status < 200 || status >= 300) {
        return HttpClientResponse.fromWeb(request, new Response("error", { status }))
      }
      const payload = opts?.payload ?? {
        object: "list",
        data: [
          {
            id: "anthropic/claude-sonnet-4.6",
            name: "Anthropic: Claude Sonnet 4.6",
            owned_by: "Anthropic",
            context_length: 1_000_000,
            max_output_tokens: 128_000,
            protocols: ["chat/completions"],
            pricing: {
              input: "1.666800000",
              output: "8.334000000",
              cache_read: "0.166680000",
              cache_write: "2.083500000",
            },
            tools: true,
            reasoning: true,
          },
          {
            id: "cloudflare/clairic",
            name: "Clairic",
            context_length: 65536,
            max_output_tokens: 4096,
            protocols: ["systemone"],
          },
        ],
      }
      return HttpClientResponse.fromWeb(request, Response.json(payload))
    }),
  )

  return Layer.fresh(ModelCache.layer).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
    Layer.provide(opts?.cfg ?? TestConfig.layer()),
    Layer.provide(opts?.access ?? emptyAuth),
    Layer.provide(ModelCache.kiloModelsLayer),
  )
}

it.live("fetches Fluence models keyless without an Authorization header", () =>
  Effect.gen(function* () {
    const prevKey = process.env.FLUENCE_API_KEY
    const prevUrl = process.env.FLUENCE_BASE_URL
    delete process.env.FLUENCE_API_KEY
    delete process.env.FLUENCE_BASE_URL
    try {
      const hits = yield* Ref.make<Hit[]>([])
      const models = yield* ModelCache.Service.use((cache) => cache.fetch("fluence")).pipe(
        Effect.provide(makeLayer(hits)),
      )

      expect(Object.keys(models)).toEqual(["anthropic/claude-sonnet-4.6"])
      expect(models["anthropic/claude-sonnet-4.6"]?.cost).toEqual({
        input: 1.6668,
        output: 8.334,
        cache_read: 0.16668,
        cache_write: 2.0835,
      })
      expect(yield* Ref.get(hits)).toEqual([{ url: "https://api.fluence.cloud/v1/models", auth: null }])
    } finally {
      if (prevKey === undefined) delete process.env.FLUENCE_API_KEY
      else process.env.FLUENCE_API_KEY = prevKey
      if (prevUrl === undefined) delete process.env.FLUENCE_BASE_URL
      else process.env.FLUENCE_BASE_URL = prevUrl
    }
  }),
)

it.live("attaches Bearer token and respects custom baseURL for Fluence", () =>
  Effect.gen(function* () {
    const hits = yield* Ref.make<Hit[]>([])
    const access = Layer.mock(Auth.Service)({
      get: (id) => Effect.succeed(id === "fluence" ? { type: "api" as const, key: "fl-secret-key" } : undefined),
    })
    const cfg = TestConfig.layer({
      get: () =>
        Effect.succeed({
          provider: {
            fluence: {
              options: {
                baseURL: "https://fluence.example.test/v1/",
              },
            },
          },
        }),
    })

    const prevKey = process.env.FLUENCE_API_KEY
    const prevUrl = process.env.FLUENCE_BASE_URL
    delete process.env.FLUENCE_API_KEY
    delete process.env.FLUENCE_BASE_URL
    try {
      const models = yield* ModelCache.Service.use((cache) => cache.fetch("fluence")).pipe(
        Effect.provide(makeLayer(hits, { cfg, access })),
      )

      expect(Object.keys(models)).toEqual(["anthropic/claude-sonnet-4.6"])
      expect(yield* Ref.get(hits)).toEqual([
        { url: "https://fluence.example.test/v1/models", auth: "Bearer fl-secret-key" },
      ])
    } finally {
      if (prevKey === undefined) delete process.env.FLUENCE_API_KEY
      else process.env.FLUENCE_API_KEY = prevKey
      if (prevUrl === undefined) delete process.env.FLUENCE_BASE_URL
      else process.env.FLUENCE_BASE_URL = prevUrl
    }
  }),
)

it.live("returns empty map when Fluence /v1/models returns non-2xx", () =>
  Effect.gen(function* () {
    const hits = yield* Ref.make<Hit[]>([])
    const models = yield* ModelCache.Service.use((cache) =>
      cache.fetch("fluence", { baseURL: "https://fluence.err.test/v1" }),
    ).pipe(Effect.provide(makeLayer(hits, { status: 503 })))

    expect(models).toEqual({})
    expect((yield* Ref.get(hits)).map((hit) => hit.url)).toEqual(["https://fluence.err.test/v1/models"])
  }),
)
