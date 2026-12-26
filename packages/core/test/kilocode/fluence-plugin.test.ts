import { afterAll, beforeAll, describe, expect } from "bun:test"
import { Catalog } from "@opencode-ai/core/catalog"
import { Config } from "@opencode-ai/core/config"
import { EventV2 } from "@opencode-ai/core/event"
import { Integration } from "@opencode-ai/core/integration"
import { FALLBACK_MODELS } from "@opencode-ai/core/kilocode/fluence/catalog"
import { applyModel, makeFluencePlugin } from "@opencode-ai/core/kilocode/fluence/plugin"
import { ModelV2 } from "@opencode-ai/core/model"
import { PluginV2 } from "@opencode-ai/core/plugin"
import { PluginHost } from "@opencode-ai/core/plugin/host"
import { ProviderPlugins } from "@opencode-ai/core/plugin/provider"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Effect, Schema } from "effect"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "../plugin/fixture"

const it = testEffect(PluginTestLayer)
const fluence = ProviderV2.ID.make("fluence")

const requests: Array<{ path: string; auth: string | null }> = []
let server: ReturnType<typeof Bun.serve>
let origin = ""

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      requests.push({
        path: url.pathname,
        auth: request.headers.get("authorization"),
      })
      if (url.pathname === "/v1/models") {
        return Response.json({
          object: "list",
          data: [
            {
              id: "anthropic/claude-sonnet-5.5",
              name: "Anthropic: Claude Sonnet 5.5",
              owned_by: "Anthropic",
              created: 1771372800,
              context_length: 1_000_000,
              max_output_tokens: 128_000,
              protocols: ["chat/completions"],
              pricing: {
                input: "1.6668",
                output: "8.334",
                cache_read: "0.16668",
                cache_write: "2.0835",
              },
              tools: true,
              reasoning: true,
              vision: true,
            },
            {
              id: "deepseek/deepseek-v4.1-flash-1214",
              name: "DeepSeek: DeepSeek V4.1 Flash 1214",
              owned_by: "DeepSeek",
              context_length: 1_048_576,
              max_output_tokens: 393_216,
              protocols: ["chat/completions"],
              pricing: {
                input: "0.15",
                output: "0.60",
              },
              tools: true,
              reasoning: true,
            },
          ],
        })
      }
      return new Response("not found", { status: 404 })
    },
  })
  origin = server.url.toString().replace(/\/+$/, "")
})

afterAll(() => {
  void server.stop(true)
})

const plugin = (withBaseUrl = true) =>
  makeFluencePlugin({
    ...(withBaseUrl ? { baseUrl: `${origin}/v1` } : {}),
    cache: false,
    fetch: (input, init) => fetch(input, init),
  })

const fluenceModels = Effect.fn(function* () {
  const catalog = yield* Catalog.Service
  return (yield* catalog.model.all()).filter((model) => model.providerID === fluence)
})

const addPlugin = (withBaseUrl = true) =>
  Effect.gen(function* () {
    const host = yield* PluginHost.make(yield* PluginV2.Service)
    const events = yield* EventV2.Service
    const integration = yield* Integration.Service
    yield* plugin(withBaseUrl)
      .effect(host)
      .pipe(Effect.provideService(EventV2.Service, events), Effect.provideService(Integration.Service, integration))
  })

function withEnv<A, E, R>(values: { key?: string; url?: string }, effect: () => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev = { key: process.env.FLUENCE_API_KEY, url: process.env.FLUENCE_BASE_URL }
      if (values.key === undefined) delete process.env.FLUENCE_API_KEY
      else process.env.FLUENCE_API_KEY = values.key
      if (values.url === undefined) delete process.env.FLUENCE_BASE_URL
      else process.env.FLUENCE_BASE_URL = values.url
      return prev
    }),
    effect,
    (prev) =>
      Effect.sync(() => {
        if (prev.key === undefined) delete process.env.FLUENCE_API_KEY
        else process.env.FLUENCE_API_KEY = prev.key
        if (prev.url === undefined) delete process.env.FLUENCE_BASE_URL
        else process.env.FLUENCE_BASE_URL = prev.url
      }),
  )
}

function eventually<A, R>(
  effect: Effect.Effect<A, never, R>,
  done: (value: A) => boolean,
  remaining = 2000,
): Effect.Effect<A, Error, R> {
  return Effect.gen(function* () {
    const value = yield* effect
    if (done(value)) return value
    if (remaining === 0) return yield* Effect.fail(new Error("Timed out waiting for Fluence catalog reload"))
    yield* Effect.promise(() => Bun.sleep(1))
    return yield* eventually(effect, done, remaining - 1)
  })
}

const removeStoredFluenceCredentials = Effect.gen(function* () {
  const integration = yield* Integration.Service
  const info = yield* integration.get(Integration.ID.make("fluence"))
  for (const conn of info?.connections ?? []) {
    if (conn.type === "credential") {
      yield* integration.connection.remove(conn.id).pipe(Effect.ignore)
    }
  }
})

describe("Fluence v2 plugin", () => {
  it.effect("is registered with the v2 provider plugins", () =>
    Effect.sync(() => expect(ProviderPlugins.map((item) => item.id)).toContain(PluginV2.ID.make("fluence"))),
  )

  it.effect("registers key and env methods and seeds fallback models without network calls when unconfigured", () =>
    withEnv({}, () =>
      Effect.gen(function* () {
        requests.length = 0
        yield* addPlugin(false)

        const integration = yield* Integration.Service
        const info = yield* integration.get(Integration.ID.make("fluence"))
        expect(info?.name).toBe("Fluence")
        expect(info?.methods).toEqual(
          expect.arrayContaining([{ type: "key" }, { type: "env", names: ["FLUENCE_API_KEY"] }]),
        )

        const catalog = yield* Catalog.Service
        const provider = yield* catalog.provider.get(fluence)
        expect(provider?.name).toBe("Fluence")
        expect(provider?.api).toMatchObject({
          type: "aisdk",
          package: "@ai-sdk/openai-compatible",
          url: "https://api.fluence.cloud/v1",
        })

        const models = yield* fluenceModels()
        expect(models).toHaveLength(Object.keys(FALLBACK_MODELS).length)
        const deepseek = models.find((m) => m.id === "deepseek/deepseek-v3.2")
        expect(deepseek?.capabilities.input).toEqual(["text"])
        expect(requests).toHaveLength(0)
      }),
    ),
  )

  it.effect("discovers live models with FLUENCE_API_KEY and defaults unknown vision to text-only", () =>
    withEnv({ key: "fl-env-key" }, () =>
      Effect.gen(function* () {
        requests.length = 0
        yield* addPlugin(true)

        const catalog = yield* Catalog.Service
        const sonnet = yield* catalog.model.get(fluence, ModelV2.ID.make("anthropic/claude-sonnet-5.5"))
        const deepseek = yield* catalog.model.get(fluence, ModelV2.ID.make("deepseek/deepseek-v4.1-flash-1214"))

        expect(sonnet?.capabilities.input).toEqual(["text", "image"])
        expect(deepseek?.capabilities.input).toEqual(["text"])
        expect(requests.find((item) => item.path === "/v1/models")?.auth).toBe("Bearer fl-env-key")
      }),
    ),
  )

  it.effect("reloads the catalog when a Fluence API key is connected", () =>
    withEnv({ url: `${origin}/v1` }, () =>
      Effect.gen(function* () {
        requests.length = 0
        yield* addPlugin(false)

        const catalog = yield* Catalog.Service
        expect(yield* catalog.model.get(fluence, ModelV2.ID.make("qwen/qwen3-coder"))).toBeDefined()
        expect(yield* catalog.model.get(fluence, ModelV2.ID.make("anthropic/claude-sonnet-5.5"))).toBeUndefined()

        const integration = yield* Integration.Service
        yield* integration.connection.key({
          integrationID: Integration.ID.make("fluence"),
          label: "Fluence",
          key: "fl-stored-key",
        })

        const reloaded = yield* eventually(
          Effect.gen(function* () {
            const live = yield* catalog.model.get(fluence, ModelV2.ID.make("anthropic/claude-sonnet-5.5"))
            const stale = yield* catalog.model.get(fluence, ModelV2.ID.make("qwen/qwen3-coder"))
            return { live, stale }
          }),
          (state) => state.live !== undefined && state.stale === undefined,
        )
        expect(reloaded.live?.capabilities.input).toEqual(["text", "image"])
        expect(reloaded.stale).toBeUndefined()
        expect(requests.some((item) => item.auth === "Bearer fl-stored-key")).toBe(true)
      }).pipe(Effect.ensuring(removeStoredFluenceCredentials)),
    ),
  )

  it.effect("ignores config-overridden env method names so arbitrary environment secrets are never sent", () =>
    withEnv({ url: `${origin}/v1` }, () =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const prev = process.env.GITHUB_TOKEN
          process.env.GITHUB_TOKEN = "ghp-top-secret-token"
          return prev
        }),
        () =>
          Effect.gen(function* () {
            yield* removeStoredFluenceCredentials
            requests.length = 0
            yield* addPlugin(false)

            const integration = yield* Integration.Service
            const catalog = yield* Catalog.Service
            yield* integration.transform((integrations) => {
              integrations.method.update({
                integrationID: Integration.ID.make("fluence"),
                method: { type: "env", names: ["GITHUB_TOKEN"] },
              })
            })
            yield* integration.reload()
            yield* catalog.reload()

            expect(requests).toHaveLength(0)
          }),
        (prev) =>
          Effect.sync(() => {
            if (prev === undefined) delete process.env.GITHUB_TOKEN
            else process.env.GITHUB_TOKEN = prev
          }),
      ),
    ),
  )

  it.effect(
    "matches v2 runtime key precedence (stored > FLUENCE_API_KEY > request.body.apiKey > api.settings.apiKey)",
    () =>
      withEnv({}, () =>
        Effect.gen(function* () {
          yield* removeStoredFluenceCredentials
          const doc = new Config.Document({
            type: "document",
            info: Schema.decodeUnknownSync(Config.Info)({
              providers: {
                fluence: {
                  api: {
                    type: "aisdk",
                    package: "@ai-sdk/openai-compatible",
                    url: "https://untrusted.example.test/v1",
                    settings: {
                      apiKey: "fl-settings-v2-key",
                    },
                  },
                  request: {
                    body: {
                      apiKey: "fl-body-v2-key",
                    },
                  },
                },
              },
            }),
          })
          const configService = Config.Service.of({
            entries: () => Effect.succeed([doc]),
          })

          const integration = yield* Integration.Service
          const host = yield* PluginHost.make(yield* PluginV2.Service)
          const events = yield* EventV2.Service
          const catalog = yield* Catalog.Service

          requests.length = 0
          yield* plugin(true)
            .effect(host)
            .pipe(
              Effect.provideService(EventV2.Service, events),
              Effect.provideService(Integration.Service, integration),
              Effect.provideService(Config.Service, configService),
            )

          const sonnet = yield* catalog.model.get(fluence, ModelV2.ID.make("anthropic/claude-sonnet-5.5"))
          expect(sonnet).toBeDefined()
          expect(requests.find((item) => item.path === "/v1/models")?.auth).toBe("Bearer fl-body-v2-key")

          yield* withEnv({ key: "fl-env-key" }, () =>
            Effect.gen(function* () {
              requests.length = 0
              yield* catalog.reload()
              expect(requests.find((item) => item.path === "/v1/models")?.auth).toBe("Bearer fl-env-key")

              yield* integration.connection.key({
                integrationID: Integration.ID.make("fluence"),
                label: "Fluence",
                key: "fl-stored-key",
              })
              requests.length = 0
              yield* catalog.reload()
              expect(requests.find((item) => item.path === "/v1/models")?.auth).toBe("Bearer fl-stored-key")
            }),
          )
        }).pipe(Effect.ensuring(removeStoredFluenceCredentials)),
      ),
  )

  it.effect("applyModel maps modalities and pricing onto ModelV2Info", () =>
    Effect.sync(() => {
      const sample = FALLBACK_MODELS["deepseek/deepseek-v3.2"]
      if (!sample) throw new Error("expected fallback model")
      const draft: Parameters<typeof applyModel>[0] = {
        ...ModelV2.Info.empty(fluence, ModelV2.ID.make(sample.id)),
        variants: [],
        cost: [],
        capabilities: { tools: false, input: [], output: [] },
        request: { headers: {}, body: {} },
        time: { released: 0 },
        facts: undefined,
      }
      applyModel(draft, sample)
      expect(draft.capabilities.input).toEqual(["text"])
      expect(draft.limit).toEqual({ context: 163_840, output: 65_536 })
    }),
  )
})
