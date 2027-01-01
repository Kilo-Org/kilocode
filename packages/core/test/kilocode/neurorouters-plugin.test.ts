import { afterAll, beforeAll, describe, expect } from "bun:test"
import { Effect } from "effect"
import { Catalog } from "@opencode-ai/core/catalog"
import { EventV2 } from "@opencode-ai/core/event"
import { Integration } from "@opencode-ai/core/integration"
import { DEFAULT_MODELS, ENV_VAR, PROVIDER_ID, PROVIDER_NAME } from "@opencode-ai/core/kilocode/neurorouters/catalog"
import { makeNeuroRoutersPlugin } from "@opencode-ai/core/kilocode/neurorouters/plugin"
import { ModelV2 } from "@opencode-ai/core/model"
import { PluginV2 } from "@opencode-ai/core/plugin"
import { PluginHost } from "@opencode-ai/core/plugin/host"
import { ProviderPlugins } from "@opencode-ai/core/plugin/provider"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "../plugin/fixture"

const it = testEffect(PluginTestLayer)
const neurorouters = ProviderV2.ID.make(PROVIDER_ID)

const requests: Array<{ path: string; auth: string | null }> = []
let responseStatus = 200
let responseBody: unknown = {
  object: "list",
  data: [
    {
      id: "anthropic/claude-sonnet-4.5",
      object: "model",
      owned_by: "anthropic",
    },
    {
      id: "meta-llama/llama-4-maverick",
      object: "model",
      name: "Llama 4 Maverick",
      owned_by: "meta-llama",
      context_length: 256_000,
      max_output_length: 32_768,
      pricing: { prompt: "0.0000002", completion: "0.0000006" },
      architecture: { input_modalities: ["text", "image"] },
      supported_parameters: ["tools", "reasoning"],
    },
  ],
}

let server: ReturnType<typeof Bun.serve>
let origin = ""

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      requests.push({ path: url.pathname, auth: request.headers.get("authorization") })
      if (url.pathname === "/api/v1/models") {
        return new Response(JSON.stringify(responseBody), {
          status: responseStatus,
          headers: { "content-type": "application/json" },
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

const plugin = () =>
  makeNeuroRoutersPlugin({
    apiUrl: `${origin}/api/v1`,
    cache: false,
    fetch: (input, init) => fetch(input, init),
  })

const providerModels = Effect.fn(function* () {
  const catalog = yield* Catalog.Service
  return (yield* catalog.model.all()).filter((model) => model.providerID === neurorouters)
})

const getModel = Effect.fn(function* (id: string) {
  const catalog = yield* Catalog.Service
  return yield* catalog.model.get(neurorouters, ModelV2.ID.make(id))
})

const addPlugin = Effect.fn(function* () {
  const host = yield* PluginHost.make(yield* PluginV2.Service)
  const events = yield* EventV2.Service
  const integration = yield* Integration.Service
  yield* plugin()
    .effect(host)
    .pipe(Effect.provideService(EventV2.Service, events), Effect.provideService(Integration.Service, integration))
})

function withEnvVar<A, E, R>(name: string, value: string | undefined, effect: () => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env[name]
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
      return previous
    }),
    effect,
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env[name]
        else process.env[name] = previous
      }),
  )
}

function withEnv<A, E, R>(value: string | undefined, effect: () => Effect.Effect<A, E, R>) {
  return withEnvVar(ENV_VAR, value, effect)
}

function eventually<A, R>(
  effect: Effect.Effect<A, never, R>,
  done: (value: A) => boolean,
  remaining = 2000,
): Effect.Effect<A, Error, R> {
  return Effect.gen(function* () {
    const value = yield* effect
    if (done(value)) return value
    if (remaining === 0) return yield* Effect.fail(new Error("Timed out waiting for NeuroRouters catalog reload"))
    yield* Effect.promise(() => Bun.sleep(1))
    return yield* eventually(effect, done, remaining - 1)
  })
}

describe("NeuroRouters v2 plugin", () => {
  it.effect("is registered with the v2 provider plugins", () =>
    Effect.sync(() => expect(ProviderPlugins.map((item) => item.id)).toContain(PluginV2.ID.make(PROVIDER_ID))),
  )

  it.effect("registers key and env methods and seeds defaults without a key or network calls", () =>
    withEnv(undefined, () =>
      Effect.gen(function* () {
        requests.length = 0
        responseStatus = 200
        yield* addPlugin()

        const integration = yield* Integration.Service
        const info = yield* integration.get(Integration.ID.make(PROVIDER_ID))
        expect(info?.name).toBe(PROVIDER_NAME)
        expect(info?.methods).toEqual(expect.arrayContaining([{ type: "key" }, { type: "env", names: [ENV_VAR] }]))

        const catalog = yield* Catalog.Service
        const provider = yield* catalog.provider.get(neurorouters)
        expect(provider?.name).toBe(PROVIDER_NAME)
        expect(provider?.api).toMatchObject({ type: "aisdk", package: "@ai-sdk/openai-compatible" })
        expect(provider?.request.headers["HTTP-Referer"]).toBe("https://kilo.ai/")
        expect(provider?.request.headers["X-Title"]).toBe("Kilo Code")

        const models = yield* providerModels()
        expect(models).toHaveLength(DEFAULT_MODELS.length)
        expect(requests).toHaveLength(0)
      }),
    ),
  )

  it.effect("discovers live models when NEUROROUTERS_API_KEY is set", () =>
    withEnv("nr_env_test_key", () =>
      Effect.gen(function* () {
        requests.length = 0
        responseStatus = 200
        yield* addPlugin()

        const dynamicModel = yield* getModel("meta-llama/llama-4-maverick")
        expect(dynamicModel?.name).toBe("Llama 4 Maverick")
        expect(dynamicModel?.capabilities.input).toEqual(["text", "image"])
        expect(dynamicModel?.capabilities.tools).toBe(true)
        expect(dynamicModel?.limit).toEqual({ context: 256_000, output: 32_768 })
        expect(dynamicModel?.cost.at(0)?.input).toBe(0.2)
        expect(dynamicModel?.cost.at(0)?.output).toBe(0.6)
        expect({ ...dynamicModel?.api, id: String(dynamicModel?.api.id) }).toMatchObject({
          id: "meta-llama/llama-4-maverick",
          type: "aisdk",
          package: "@ai-sdk/openai-compatible",
          url: `${origin}/api/v1`,
        })

        const knownModel = yield* getModel("anthropic/claude-sonnet-4.5")
        expect(knownModel?.name).toBe("Claude Sonnet 4.5")
        expect(knownModel?.cost.at(0)?.input).toBe(3)
        expect(knownModel?.cost.at(0)?.output).toBe(15)

        expect(requests).toEqual([{ path: "/api/v1/models", auth: "Bearer nr_env_test_key" }])
      }),
    ),
  )

  it.effect("never sends a config-supplied apiKey during automatic discovery", () =>
    withEnv(undefined, () =>
      Effect.gen(function* () {
        requests.length = 0
        responseStatus = 200
        const catalog = yield* Catalog.Service
        yield* catalog.transform((draft) => {
          draft.provider.update(neurorouters, (provider) => {
            provider.request.body.apiKey = "nr_config_key"
          })
        })
        yield* addPlugin()

        expect(yield* getModel("meta-llama/llama-4-maverick")).toBeUndefined()
        expect(requests).toHaveLength(0)
      }),
    ),
  )

  it.effect("never leaks unrelated env vars when config overrides providers.neurorouters.env", () =>
    withEnv(undefined, () =>
      withEnvVar("OPENAI_API_KEY", "sk-unrelated-openai-secret", () =>
        Effect.gen(function* () {
          requests.length = 0
          responseStatus = 200
          yield* addPlugin()

          const integration = yield* Integration.Service
          yield* integration.transform((integrations) => {
            integrations.method.update({
              integrationID: Integration.ID.make(PROVIDER_ID),
              method: { type: "env", names: ["OPENAI_API_KEY"] },
            })
          })

          // Confirm the overridden env method resolves as the active env connection,
          // yet discovery refuses to forward it to NeuroRouters.
          const active = yield* integration.connection.active(Integration.ID.make(PROVIDER_ID))
          expect(active).toEqual({ type: "env", name: "OPENAI_API_KEY" })

          const catalog = yield* Catalog.Service
          yield* catalog.reload()

          expect(yield* getModel("meta-llama/llama-4-maverick")).toBeUndefined()
          expect(requests).toHaveLength(0)

          // Even when NEUROROUTERS_API_KEY is also present, discovery uses only NEUROROUTERS_API_KEY.
          yield* withEnv("nr_legit_env_key", () => catalog.reload())
          expect(yield* getModel("meta-llama/llama-4-maverick")).toBeDefined()
          expect(requests).toEqual([{ path: "/api/v1/models", auth: "Bearer nr_legit_env_key" }])
        }),
      ),
    ),
  )

  it.effect("reloads the catalog when a NeuroRouters API key is connected", () =>
    withEnv(undefined, () =>
      Effect.gen(function* () {
        requests.length = 0
        responseStatus = 200
        yield* addPlugin()

        expect(yield* getModel("meta-llama/llama-4-maverick")).toBeUndefined()

        const integration = yield* Integration.Service
        yield* integration.connection.key({
          integrationID: Integration.ID.make(PROVIDER_ID),
          label: PROVIDER_NAME,
          key: "nr_stored_key",
        })

        const model = yield* eventually(getModel("meta-llama/llama-4-maverick"), (value) => value !== undefined)
        expect(model?.name).toBe("Llama 4 Maverick")
        expect(requests.some((req) => req.auth === "Bearer nr_stored_key")).toBe(true)
      }),
    ),
  )

  it.effect("falls back to default models when /models returns an HTTP error", () =>
    withEnv("nr_invalid_key", () =>
      Effect.gen(function* () {
        requests.length = 0
        responseStatus = 401
        yield* addPlugin()

        const models = yield* providerModels()
        expect(models).toHaveLength(DEFAULT_MODELS.length)
        expect(requests).toHaveLength(1)
        responseStatus = 200
      }),
    ),
  )
})
