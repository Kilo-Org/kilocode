import { afterEach, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Effect } from "effect"
import { Env } from "@/env"
import { Plugin } from "@/plugin/index"
import { Provider } from "@/provider/provider"
import { disposeAllInstances } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"

const originalEnv = new Map<string, string | undefined>()

const rememberEnv = (key: string) => {
  if (!originalEnv.has(key)) originalEnv.set(key, process.env[key])
}

const clearEnv = (key: string) =>
  Effect.gen(function* () {
    rememberEnv(key)
    delete process.env[key]
    yield* Env.use.remove(key)
  })

afterEach(async () => {
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  originalEnv.clear()
  await disposeAllInstances()
})

const it = testEffect(LayerNode.compile(LayerNode.group([Provider.node, Env.node, Plugin.node])))

it.instance(
  "getSmallModel returns undefined without kilo credentials when model IDs lack family metadata",
  Effect.gen(function* () {
    for (const key of ["KILO_API_KEY", "KILO_AUTH_CONTENT", "KILO_CONFIG_CONTENT"]) {
      yield* clearEnv(key)
    }
    const model = yield* Provider.use.getSmallModel(ProviderV2.ID.make("test-provider"))
    expect(model).toBeUndefined()
  }),
  {
    config: {
      provider: {
        "test-provider": {
          name: "Test Provider",
          npm: "@ai-sdk/openai-compatible",
          models: {
            "gpt-5-nano": { release_date: "2026-01-01" },
          },
          options: { apiKey: "test-key" },
        },
        kilo: null,
      },
    },
  },
)

it.instance(
  "getSmallModel falls back to Kilo auto when the kilo provider is configured",
  Effect.gen(function* () {
    const model = yield* Provider.use.getSmallModel(ProviderV2.ID.make("test-provider"))
    expect(model).toMatchObject({ providerID: "kilo", id: "kilo-auto/small" })
  }),
  {
    config: {
      provider: {
        "test-provider": {
          name: "Test Provider",
          npm: "@ai-sdk/openai-compatible",
          models: {
            "gpt-5-nano": { release_date: "2026-01-01" },
          },
          options: { apiKey: "test-key" },
        },
        kilo: {
          options: { apiKey: "kilo-key" },
        },
      },
    },
  },
)

it.instance(
  "getModel suggests the exact qualified Kilo model without switching providers",
  Effect.gen(function* () {
    const kilo = ProviderV2.ID.make("kilo")
    const direct = ProviderV2.ID.make("test-direct")
    const model = ModelV2.ID.make("model")
    for (const provider of [ProviderV2.ID.make("test-missing"), direct]) {
      const id = ModelV2.ID.make(`${provider}/${model}`)
      expect(yield* Provider.use.getModel(kilo, id)).toMatchObject({ providerID: kilo, id })
      const error = yield* Provider.use.getModel(provider, model).pipe(Effect.flip)
      expect(error.suggestions).toEqual([`kilo/${id}`])
      expect(error.message).toContain(`Did you mean: kilo/${id}?`)
    }

    const other = ModelV2.ID.make("other")
    expect(yield* Provider.use.getModel(direct, other)).toMatchObject({ providerID: direct, id: other })
    const error = yield* Provider.use.getModel(direct, ModelV2.ID.make("unknown")).pipe(Effect.flip)
    expect(error.suggestions ?? []).not.toContain("kilo/test-direct/unknown")
  }),
  {
    config: {
      provider: {
        "test-direct": {
          name: "Test Direct",
          npm: "@ai-sdk/openai-compatible",
          models: { other: { name: "Other" } },
          options: { apiKey: "test-key" },
        },
        kilo: {
          options: { apiKey: "kilo-key" },
          models: {
            "test-missing/model": { name: "Missing provider model" },
            "test-direct/model": { name: "Direct provider model" },
            "test-direct/other": { name: "Other" },
          },
        },
      },
    },
  },
)
