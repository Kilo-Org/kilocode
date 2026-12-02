import { afterEach, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Effect } from "effect"
import { Env } from "@/env"
import { Plugin } from "@/plugin/index"
import { Provider } from "@/provider/provider"
import { disposeAllInstances } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"
import { profile, profilePath } from "../fixture/client-context"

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
    const calls: string[] = []
    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            const url = new URL(request.url)
            const path = url.pathname + url.search
            calls.push(path)
            if (request.headers.get("authorization") !== "Bearer kilo-key") return new Response(null, { status: 401 })
            if (path === profilePath) return profile("oauth/small-model")
            if (path === "/api/openrouter/models") {
              return Response.json({ data: [{ id: "kilo-auto/small", name: "Kilo Auto Small", context_length: 4096 }] })
            }
            return new Response(null, { status: 404 })
          },
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    )
    for (const key of ["KILO_API_KEY", "KILO_ORG_ID", "KILO_AUTH_CONTENT", "KILO_API_URL", "KILO_CONFIG_CONTENT"]) {
      yield* clearEnv(key)
    }
    process.env.KILO_API_URL = server.url.origin
    process.env.KILO_CONFIG_CONTENT = JSON.stringify({
      provider: { kilo: { options: { baseURL: `${server.url.origin}/api` } } },
    })
    const model = yield* Provider.use.getSmallModel(ProviderV2.ID.make("test-provider"))
    expect(model).toMatchObject({ providerID: "kilo", id: "kilo-auto/small" })
    expect(calls).toEqual([profilePath, "/api/openrouter/models"])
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
