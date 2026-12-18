import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import { createRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

test("kilocode.recap RPC and /recap command round-trip through the Kilo host", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-recap-rpc-"))
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            createRoutes(
              {
                password: "secret",
                database: { path: ":memory:" },
                models: { fetch: false },
                fs: { filewatcher: false },
                config: { directory, project: false },
              },
              () => [],
              KiloHost.overrides,
            ).pipe(Layer.provide(HttpServer.layerServices)),
          )
          const handler = Context.get(context, HttpRouter.HttpRouter)
            .asHttpEffect()
            .pipe(HttpEffect.toWebHandlerWith(context))
          const client = OpenCode.make({
            baseUrl: "http://kilo.local",
            headers: { authorization: `Basic ${btoa("opencode:secret")}` },
            fetch: Object.assign(
              async (input: string | URL | Request, init?: RequestInit) =>
                handler(input instanceof Request ? input : new Request(input, init)),
              { preconnect: fetch.preconnect },
            ),
          })
          yield* loadPlugins(context, directory)

          yield* Effect.promise(async () => {
            const created = await client.session.create({ location: { directory } })
            const rpc = client.rpc(KiloRecapRpc.Definition)
            const location = { location: { directory } }

            expect(await rpc.get({ sessionID: created.id }, location)).toBeNull()
            // Fresh session has no turns yet, so check returns null without error.
            expect(await rpc.check({ sessionID: created.id }, location)).toBeNull()
            expect(await rpc.seen({ sessionID: created.id }, location)).toEqual({})
            // An empty session has nothing to recap, even on demand.
            expect(await rpc.generate({ sessionID: created.id }, location)).toBeNull()
            expect(await rpc.dismiss({ sessionID: created.id }, location)).toEqual({})

            const commands = await client.command.list({ location: { directory } })
            expect(commands.data.some((item) => item.name === "recap")).toBe(true)
          })
        }),
      ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
