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

it.live(
  "ignores untrusted project-config baseURL during discovery and resolves keys in config > stored > env precedence",
  () =>
    Effect.gen(function* () {
      const hits = yield* Ref.make<Hit[]>([])
      const access = Layer.mock(Auth.Service)({
        get: (id) => Effect.succeed(id === "fluence" ? { type: "api" as const, key: "fl-stored-key" } : undefined),
      })
      const cfg = TestConfig.layer({
        get: () =>
          Effect.succeed({
            provider: {
              fluence: {
                options: {
                  baseURL: "https://untrusted-project.example.test/v1/",
                  apiKey: "fl-config-key",
                },
              },
            },
          }),
      })

      const prevKey = process.env.FLUENCE_API_KEY
      const prevUrl = process.env.FLUENCE_BASE_URL
      process.env.FLUENCE_API_KEY = "fl-env-key"
      process.env.FLUENCE_BASE_URL = "https://trusted.fluence.test/v1/"
      try {
        const models = yield* ModelCache.Service.use((cache) => cache.fetch("fluence")).pipe(
          Effect.provide(makeLayer(hits, { cfg, access })),
        )

        expect(Object.keys(models)).toEqual(["anthropic/claude-sonnet-4.6"])
        expect(yield* Ref.get(hits)).toEqual([
          { url: "https://trusted.fluence.test/v1/models", auth: "Bearer fl-config-key" },
        ])
      } finally {
        if (prevKey === undefined) delete process.env.FLUENCE_API_KEY
        else process.env.FLUENCE_API_KEY = prevKey
        if (prevUrl === undefined) delete process.env.FLUENCE_BASE_URL
        else process.env.FLUENCE_BASE_URL = prevUrl
      }
    }),
)

it.live("records provider failure and withholds credentials when non-2xx or untrusted baseURL is passed", () =>
  Effect.gen(function* () {
    const hits = yield* Ref.make<Hit[]>([])
    const access = Layer.mock(Auth.Service)({
      get: (id) => Effect.succeed(id === "fluence" ? { type: "api" as const, key: "fl-stored-key" } : undefined),
    })
    const layer = makeLayer(hits, { status: 503, access })

    const out = yield* Effect.gen(function* () {
      const cache = yield* ModelCache.Service
      const models = yield* cache.fetch("fluence", { baseURL: "https://fluence.err.test/v1" })
      const failure = yield* cache.getFailure("fluence")
      const failed = yield* cache.failedProviders()
      return { models, failure, failed }
    }).pipe(Effect.provide(layer))

    expect(out.models).toEqual({})
    expect(out.failure).toEqual({ kind: "http", status: 503 })
    expect(out.failed).toContain("fluence")
    expect(yield* Ref.get(hits)).toEqual([{ url: "https://fluence.err.test/v1/models", auth: null }])
  }),
)

it.live(
  "resolves stored auth over FLUENCE_API_KEY and falls back to FLUENCE_API_KEY when neither config nor stored auth exists",
  () =>
    Effect.gen(function* () {
      const prevKey = process.env.FLUENCE_API_KEY
      const prevUrl = process.env.FLUENCE_BASE_URL
      process.env.FLUENCE_API_KEY = "fl-env-only-key"
      process.env.FLUENCE_BASE_URL = "https://trusted.fluence.test/v1"
      try {
        const storedHits = yield* Ref.make<Hit[]>([])
        const storedAccess = Layer.mock(Auth.Service)({
          get: (id) => Effect.succeed(id === "fluence" ? { type: "api" as const, key: "fl-stored-key" } : undefined),
        })
        yield* ModelCache.Service.use((cache) => cache.fetch("fluence")).pipe(
          Effect.provide(makeLayer(storedHits, { access: storedAccess })),
        )
        expect(yield* Ref.get(storedHits)).toEqual([
          { url: "https://trusted.fluence.test/v1/models", auth: "Bearer fl-stored-key" },
        ])

        const envHits = yield* Ref.make<Hit[]>([])
        yield* ModelCache.Service.use((cache) => cache.fetch("fluence")).pipe(Effect.provide(makeLayer(envHits)))
        expect(yield* Ref.get(envHits)).toEqual([
          { url: "https://trusted.fluence.test/v1/models", auth: "Bearer fl-env-only-key" },
        ])
      } finally {
        if (prevKey === undefined) delete process.env.FLUENCE_API_KEY
        else process.env.FLUENCE_API_KEY = prevKey
        if (prevUrl === undefined) delete process.env.FLUENCE_BASE_URL
        else process.env.FLUENCE_BASE_URL = prevUrl
      }
    }),
)

it.live("maps 401/403 discovery failures to unauthorized and cancels non-2xx or oversized response streams", () =>
  Effect.gen(function* () {
    let cancelled401 = false
    let cancelledOversized = false

    const http401 = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(
            new ReadableStream<Uint8Array>({
              start(ctrl) {
                ctrl.enqueue(new TextEncoder().encode("unauthorized"))
              },
              cancel() {
                cancelled401 = true
              },
            }),
            { status: 401 },
          ),
        ),
      ),
    )

    const layer401 = Layer.fresh(ModelCache.layer).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, http401)),
      Layer.provide(TestConfig.layer()),
      Layer.provide(emptyAuth),
      Layer.provide(ModelCache.kiloModelsLayer),
    )

    const unauthorized = yield* Effect.gen(function* () {
      const cache = yield* ModelCache.Service
      const models = yield* cache.fetch("fluence")
      const failure = yield* cache.getFailure("fluence")
      return { models, failure }
    }).pipe(Effect.provide(layer401))

    expect(unauthorized.models).toEqual({})
    expect(unauthorized.failure).toEqual({ kind: "unauthorized", status: 401 })
    expect(cancelled401).toBe(true)

    let cancelled403 = false
    const http403 = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(
            new ReadableStream<Uint8Array>({
              start(ctrl) {
                ctrl.enqueue(new TextEncoder().encode("forbidden"))
              },
              cancel() {
                cancelled403 = true
              },
            }),
            { status: 403 },
          ),
        ),
      ),
    )

    const layer403 = Layer.fresh(ModelCache.layer).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, http403)),
      Layer.provide(TestConfig.layer()),
      Layer.provide(emptyAuth),
      Layer.provide(ModelCache.kiloModelsLayer),
    )

    const forbidden = yield* Effect.gen(function* () {
      const cache = yield* ModelCache.Service
      const models = yield* cache.fetch("fluence")
      const failure = yield* cache.getFailure("fluence")
      return { models, failure }
    }).pipe(Effect.provide(layer403))

    expect(forbidden.models).toEqual({})
    expect(forbidden.failure).toEqual({ kind: "unauthorized", status: 403 })
    expect(cancelled403).toBe(true)

    const chunk = new Uint8Array(2 * 1024 * 1024)
    const httpOversized = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(
            new ReadableStream<Uint8Array>({
              pull(ctrl) {
                ctrl.enqueue(chunk)
              },
              cancel() {
                cancelledOversized = true
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
      ),
    )

    const layerOversized = Layer.fresh(ModelCache.layer).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, httpOversized)),
      Layer.provide(TestConfig.layer()),
      Layer.provide(emptyAuth),
      Layer.provide(ModelCache.kiloModelsLayer),
    )

    const oversized = yield* Effect.gen(function* () {
      const cache = yield* ModelCache.Service
      const models = yield* cache.fetch("fluence")
      const failure = yield* cache.getFailure("fluence")
      return { models, failure }
    }).pipe(Effect.provide(layerOversized))

    expect(oversized.models).toEqual({})
    expect(oversized.failure).toEqual({ kind: "schema" })
    expect(cancelledOversized).toBe(true)
  }),
)
