import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Flag } from "@opencode-ai/core/flag/flag"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { ModelsDev } from "../../../src/provider/models"
import { Provider } from "../../../src/provider/provider"
import { it } from "../../lib/effect"

it.instance(
  "connects Fluence via FLUENCE_API_KEY and loads live models from configured baseURL",
  Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            const url = new URL(req.url)
            if (url.pathname === "/api.json") return Response.json({})
            if (url.pathname !== "/v1/models") return new Response("not found", { status: 404 })
            return Response.json({
              object: "list",
              data: [
                {
                  id: "deepseek/deepseek-v3.2",
                  name: "DeepSeek: DeepSeek V3.2",
                  owned_by: "DeepSeek",
                  context_length: 163_840,
                  max_output_tokens: 65_536,
                  protocols: ["chat/completions"],
                  pricing: {
                    input: "0.155568000",
                    output: "0.233352000",
                    cache_read: "0.015556800",
                    cache_write: "0.155568000",
                  },
                  tools: true,
                  reasoning: true,
                },
              ],
            })
          },
        }),
      ),
      (srv) => Effect.sync(() => srv.stop(true)),
    )

    const prev = {
      key: process.env.FLUENCE_API_KEY,
      url: process.env.FLUENCE_BASE_URL,
      modelsUrl: Flag.KILO_MODELS_URL,
      modelsPath: Flag.KILO_MODELS_PATH,
      disabled: Flag.KILO_DISABLE_MODELS_FETCH,
    }

    yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        process.env.FLUENCE_API_KEY = "fl-test-key"
        process.env.FLUENCE_BASE_URL = `${server.url.origin}/v1`
        Flag.KILO_MODELS_URL = server.url.origin
        Flag.KILO_MODELS_PATH = undefined
        Flag.KILO_DISABLE_MODELS_FETCH = false
      }),
      () =>
        Effect.gen(function* () {
          const provider = yield* Provider.Service
          const list = yield* provider.list()
          const fluence = list[ProviderV2.ID.make("fluence")]
          expect(fluence).toBeDefined()
          expect(fluence?.name).toBe("Fluence")
          expect(fluence?.source).toBe("env")
          expect(fluence?.key).toBe("fl-test-key")

          const model = fluence?.models["deepseek/deepseek-v3.2"]
          expect(model).toBeDefined()
          expect(model?.api.url).toBe(`${server.url.origin}/v1`)
          expect(model?.api.npm).toBe("@ai-sdk/openai-compatible")
          expect(model?.cost).toEqual({
            input: 0.155568,
            output: 0.233352,
            cache: {
              read: 0.0155568,
              write: 0.155568,
            },
          })
          expect(model?.limit).toEqual({ context: 163_840, input: undefined, output: 65_536 })
          expect(model?.capabilities.toolcall).toBe(true)
          expect(model?.capabilities.reasoning).toBe(true)
        }).pipe(Effect.provide(Layer.merge(AppNodeBuilder.build(ModelsDev.node), AppNodeBuilder.build(Provider.node)))),
      () =>
        Effect.sync(() => {
          Flag.KILO_MODELS_URL = prev.modelsUrl
          Flag.KILO_MODELS_PATH = prev.modelsPath
          Flag.KILO_DISABLE_MODELS_FETCH = prev.disabled
          if (prev.key === undefined) delete process.env.FLUENCE_API_KEY
          else process.env.FLUENCE_API_KEY = prev.key
          if (prev.url === undefined) delete process.env.FLUENCE_BASE_URL
          else process.env.FLUENCE_BASE_URL = prev.url
        }),
    )
  }),
  { config: { enabled_providers: ["fluence"] } },
)

it.instance(
  "respects disabled_providers for Fluence",
  Effect.gen(function* () {
    const prev = {
      key: process.env.FLUENCE_API_KEY,
      disabled: Flag.KILO_DISABLE_MODELS_FETCH,
    }
    yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        process.env.FLUENCE_API_KEY = "fl-test-key"
        Flag.KILO_DISABLE_MODELS_FETCH = true
      }),
      () =>
        Effect.gen(function* () {
          const provider = yield* Provider.Service
          const list = yield* provider.list()
          expect(list[ProviderV2.ID.make("fluence")]).toBeUndefined()
        }).pipe(Effect.provide(Layer.merge(AppNodeBuilder.build(ModelsDev.node), AppNodeBuilder.build(Provider.node)))),
      () =>
        Effect.sync(() => {
          Flag.KILO_DISABLE_MODELS_FETCH = prev.disabled
          if (prev.key === undefined) delete process.env.FLUENCE_API_KEY
          else process.env.FLUENCE_API_KEY = prev.key
        }),
    )
  }),
  { config: { disabled_providers: ["kilo", "apertis", "fluence"] } },
)
