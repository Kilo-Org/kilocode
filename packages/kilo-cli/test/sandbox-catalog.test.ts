import { expect, test } from "bun:test"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Session } from "@opencode/core/session"
import { SessionContext } from "@opencode/core/session/context"
import { Tool } from "@opencode/core/tool"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { createRoutes } from "@opencode/server/routes"
import { Context, Effect, Layer, References, Schema } from "effect"
import { HttpServer } from "effect/http"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

test("full Code Mode keeps only wrapped local fallback tools native in network-restricted sessions", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-sandbox-catalog-")))
  const directory = path.join(root, "repo")
  try {
    await Bun.write(path.join(directory, "placeholder.txt"), "catalog fixture")
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const layer = yield* Layer.build(
            createRoutes(
              {
                database: { path: ":memory:" },
                models: { fetch: false },
                fs: { filewatcher: false },
                config: {
                  directory: path.join(root, "global"),
                  project: false,
                  content: JSON.stringify({ experimental: { full_codemode: true }, sandbox: { network: "deny" } }),
                },
              },
              () => [],
              KiloHost.overrides,
            ).pipe(Layer.provide(HttpServer.layerServices)),
          )
          yield* loadPlugins(layer, directory)
          const location = Location.Ref.make({ directory: AbsolutePath.make(directory) })
          const sessions = Context.get(layer, Session.Service)
          yield* Effect.gen(function* () {
            const context = yield* SessionContext.Service
            const registry = yield* Tool.Service
            yield* registry.transform((editor) => {
              editor.add({
                name: "catalog",
                description: "Inert MCP catalog fixture",
                input: Schema.Struct({}),
                options: { namespace: "probe", codemode: false, mcp: true },
                execute: () => Effect.die(new Error("Catalog inspection should not execute tools")),
              })
            })

            const open = yield* sessions.create({
              location,
              metadata: { "kilocode.sandbox": { enabled: false, version: 0 } },
            })
            const restricted = yield* sessions.create({
              location,
              metadata: { "kilocode.sandbox": { enabled: true, version: 0 } },
            })
            const denied = yield* sessions.create({
              location,
              metadata: restricted.metadata,
              permissions: [{ action: "shell", resource: "*", effect: "deny" }],
            })

            const allowedTools = (yield* context.select(open.id)).tools
            const allowedNames = allowedTools.definitions.map((tool) => tool.name)
            expect(allowedTools.codeModeCatalog).toBeDefined()
            expect(allowedNames).toContain("execute")
            expect(allowedNames).toContain("probe_catalog")
            expect(allowedNames).not.toContain("shell")

            const restrictedTools = (yield* context.select(restricted.id)).tools
            expect(restrictedTools.codeModeCatalog).toBeUndefined()
            const names = restrictedTools.definitions.map((tool) => tool.name)
            expect(names).toContain("shell")
            expect(names).toContain("read")
            const newlyNative = names.filter((name) => !allowedNames.includes(name))
            expect(newlyNative.every((name) => ["shell", "read", "edit", "write", "patch"].includes(name))).toBe(true)
            for (const blocked of ["execute", "search", "probe_catalog"])
              expect(names).not.toContain(blocked)
            expect(names.some((id) => id.endsWith("_mcp_resource") || id.endsWith("_mcp_resources"))).toBe(false)
            expect((yield* context.select(denied.id)).tools.definitions.map((tool) => tool.name)).not.toContain("shell")
            expect((yield* context.select(open.id)).tools.codeModeCatalog).toBeDefined()
          }).pipe(Effect.provide(Context.get(layer, LocationServiceMap.Service).get(location)))
        }),
      ).pipe(Effect.provideService(References.MinimumLogLevel, "Error")),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
