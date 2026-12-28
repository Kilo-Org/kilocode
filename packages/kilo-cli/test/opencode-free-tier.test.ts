import { expect, test } from "bun:test"
import { createRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

type CatalogModel = { id: string; providerID: string; cost: { input: number }[] }

const free = (model: CatalogModel) => !model.cost.some((cost) => cost.input > 0)
const ids = (models: CatalogModel[], providerID: string, filter: (model: CatalogModel) => boolean = () => true) =>
  models
    .filter((model) => model.providerID === providerID && filter(model))
    .map((model) => model.id)
    .sort()

// Listing paid Kilo models before sign-in is a product decision: see packages/kilo-plugin/src/gateway/anonymous.ts.
test("a signed-out host advertises free and paid Kilo models but no uncredentialed OpenCode models", async () => {
  const { models } = await catalog({})
  expect(ids(models, "kilo")).toEqual(["anthropic/claude-paid", "kilo-auto/free"])
  expect(ids(models, "opencode")).toEqual([])
  expect(ids(models, "opencode-go")).toEqual([])
}, 10_000)

test("an explicit OpenCode key keeps the paid OpenCode models and removes the free tier", async () => {
  const { models } = await catalog({
    config: { providers: { opencode: { settings: { apiKey: "test-opencode-key" } } } },
  })
  expect(ids(models, "opencode").length).toBeGreaterThan(0)
  expect(ids(models, "opencode", free)).toEqual([])
}, 30_000)

async function catalog(input: { config?: unknown }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-opencode-free-"))
  const gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      Response.json({
        data: [
          {
            id: "anthropic/claude-paid",
            name: "Paid",
            context_length: 1000,
            isFree: false,
            pricing: { prompt: "0.000003", completion: "0.000015" },
          },
          { id: "kilo-auto/free", name: "Free", context_length: 1000, isFree: true },
        ],
      }),
  })
  // An empty account store and a local Gateway: neither the developer's sign-in nor the network decides the result.
  const env: Record<string, string | undefined> = {
    HOME: directory,
    LOCALAPPDATA: directory,
    USERPROFILE: directory,
    XDG_DATA_HOME: directory,
    KILO_CLI_UTS_ENVIRONMENT: "development",
    KILO_CLI_UTS_DEV_GATEWAY: `${gateway.url.origin}/api/v1`,
    KILO_CLI_UTS_DEV_ISSUER: undefined,
    KILO_CLI_UTS_DEV_PROFILE: undefined,
    KILO_API_URL: undefined,
    OPENCODE_API_KEY: undefined,
    KILO_ORG_ID: undefined,
    KILO_ORGANIZATION_ID: undefined,
  }
  const saved = Object.keys(env).map((name) => [name, process.env[name]] as const)
  const apply = (entries: readonly (readonly [string, string | undefined])[]) => {
    for (const [name, value] of entries) {
      if (value === undefined) delete process.env[name]
      if (value !== undefined) process.env[name] = value
    }
  }
  apply(Object.entries(env))
  try {
    return await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            createRoutes(
              {
                password: "secret",
                database: { path: ":memory:" },
                models: { fetch: false },
                fs: { filewatcher: false },
                config: {
                  directory,
                  project: false,
                  ...(input.config ? { content: JSON.stringify(input.config) } : {}),
                },
              },
              () => [],
              KiloHost.overrides,
            ).pipe(Layer.provide(HttpServer.layerServices)),
          )
          const handler = Context.get(context, HttpRouter.HttpRouter)
            .asHttpEffect()
            .pipe(HttpEffect.toWebHandlerWith(context))
          const get = (route: string) =>
            Effect.promise(async () => {
              const url = new URL(route, "http://kilo.local")
              url.searchParams.set("location[directory]", directory)
              const response = await handler(
                new Request(url, { headers: { authorization: `Basic ${btoa("opencode:secret")}` } }),
              )
              return (await response.json()).data
            })
          yield* loadPlugins(context, directory)
          // The managed catalog loads behind activation.
          let models: CatalogModel[] = yield* get("/api/model")
          for (let i = 0; i < 200 && !models.some((model) => model.providerID === "kilo"); i++) {
            yield* Effect.sleep("25 millis")
            models = yield* get("/api/model")
          }
          return {
            models,
            fallback: (yield* get("/api/model/default")) as CatalogModel | undefined,
          }
        }),
      ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
    )
  } finally {
    apply(saved)
    gateway.stop(true)
    await rm(directory, { recursive: true, force: true })
  }
}
