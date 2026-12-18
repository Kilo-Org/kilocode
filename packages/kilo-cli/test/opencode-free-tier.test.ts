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

test("a signed-out host does not advertise uncredentialed OpenCode or Kilo models", async () => {
  const { models } = await catalog({})
  expect(ids(models, "kilo")).toEqual([])
  expect(ids(models, "opencode")).toEqual([])
  expect(ids(models, "opencode-go")).toEqual([])
}, 10_000)

test("an explicit OpenCode key keeps the paid OpenCode models and removes the free tier", async () => {
  const { models } = await catalog({
    config: { providers: { opencode: { settings: { apiKey: "test-opencode-key" } } } },
  })
  expect(ids(models, "opencode").length).toBeGreaterThan(0)
  expect(ids(models, "opencode", free)).toEqual([])
  expect(ids(models, "kilo")).toEqual([])
}, 30_000)

async function catalog(input: { config?: unknown }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-opencode-free-"))
  const saved = process.env.OPENCODE_API_KEY
  delete process.env.OPENCODE_API_KEY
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
          return {
            models: (yield* get("/api/model")) as CatalogModel[],
            fallback: (yield* get("/api/model/default")) as CatalogModel | undefined,
          }
        }),
      ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
    )
  } finally {
    if (saved === undefined) delete process.env.OPENCODE_API_KEY
    else process.env.OPENCODE_API_KEY = saved
    await rm(directory, { recursive: true, force: true })
  }
}
