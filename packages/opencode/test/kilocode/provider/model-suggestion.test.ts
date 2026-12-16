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

afterEach(async () => {
  await disposeAllInstances()
})

const it = testEffect(LayerNode.compile(LayerNode.group([Provider.node, Env.node, Plugin.node])))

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
