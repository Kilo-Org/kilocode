import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Catalog } from "@opencode-ai/core/catalog"
import { PluginV2 } from "@opencode-ai/core/plugin"
import { PluginHost } from "@opencode-ai/core/plugin/host"
import { ProviderPlugins } from "@opencode-ai/core/plugin/provider"
import { CloudWisePlugin } from "@opencode-ai/core/plugin/provider/cloudwise"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

const addPlugin = Effect.fn(function* () {
  const plugin = yield* PluginV2.Service
  const host = yield* PluginHost.make(plugin)
  yield* CloudWisePlugin.effect(host)
})

describe("CloudWisePlugin", () => {
  it.effect("is registered", () =>
    Effect.sync(() => expect(ProviderPlugins.map((item) => item.id)).toContain(PluginV2.ID.make("cloudwise"))),
  )

  it.effect("names the provider and applies Kilo headers", () =>
    Effect.gen(function* () {
      const catalog = yield* Catalog.Service
      yield* catalog.transform((catalog) => {
        catalog.provider.update(ProviderV2.ID.make("cloudwise"), (provider) => {
          provider.api = {
            type: "aisdk",
            package: "@ai-sdk/openai-compatible",
            url: "https://api-us.cloudwise.ai/api/v1",
          }
          provider.request = { headers: { Existing: "value" }, body: {} }
        })
      })
      yield* addPlugin()

      const provider = yield* catalog.provider.get(ProviderV2.ID.make("cloudwise"))
      expect(provider?.name).toBe("CloudWise MaaS")
      expect(provider?.request.headers).toEqual({
        Existing: "value",
        "HTTP-Referer": "https://kilo.ai/",
        "X-Title": "Kilo Code",
        "X-Source": "kilo",
      })
    }),
  )

  it.effect("leaves a disabled provider untouched", () =>
    Effect.gen(function* () {
      const catalog = yield* Catalog.Service
      yield* catalog.transform((catalog) => {
        catalog.provider.update(ProviderV2.ID.make("cloudwise"), (provider) => {
          provider.disabled = true
          provider.api = {
            type: "aisdk",
            package: "@ai-sdk/openai-compatible",
            url: "https://api-us.cloudwise.ai/api/v1",
          }
        })
      })
      yield* addPlugin()

      expect((yield* catalog.provider.get(ProviderV2.ID.make("cloudwise")))?.request.headers).toEqual({})
    }),
  )

  it.effect("ignores openai-compatible providers on another host", () =>
    Effect.gen(function* () {
      const catalog = yield* Catalog.Service
      yield* catalog.transform((catalog) => {
        catalog.provider.update(ProviderV2.ID.make("someothergateway"), (provider) => {
          provider.api = {
            type: "aisdk",
            package: "@ai-sdk/openai-compatible",
            url: "https://somewhere.example/v1",
          }
        })
      })
      yield* addPlugin()

      expect((yield* catalog.provider.get(ProviderV2.ID.make("someothergateway")))?.request.headers).toEqual({})
    }),
  )
})
