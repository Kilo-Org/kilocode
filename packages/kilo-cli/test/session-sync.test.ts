import { expect } from "bun:test"
import { KiloSessionSync } from "@kilocode/kilo-plugin"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { ProjectTable } from "@opencode/core/project/sql"
import { SessionTable } from "@opencode/core/session/sql"
import { Project } from "@opencode/schema/project"
import { Session } from "@opencode/schema/session"
import { AbsolutePath } from "@opencode/schema/schema"
import { SessionProjector } from "@opencode/core/session/projector"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Context, Effect, Layer } from "effect"
import { OpenCode } from "@opencode/client"
import { createRoutes } from "@opencode/server/routes"
import { KiloSessionSyncRpc } from "@opencode/schema/kilocode/session-sync"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { testEffect } from "../../core/test/lib/effect"
import { SessionSync } from "../src/session-sync"
import { Store } from "../src/session-sync/store"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

const it = testEffect(Layer.empty)

const boot = (root: string) =>
  Effect.map(
    Layer.build(
      AppNodeBuilder.build(
        LayerNode.group([SessionSync.node, Database.node, Bus.node, SessionProjector.node, Global.node]),
        [
          Global.node.replace(
            Global.layerWith(
              Object.fromEntries(
                ["home", "data", "cache", "config", "state", "tmp", "bin", "log", "repos"].map((name) => [
                  name,
                  path.join(root, name),
                ]),
              ),
            ),
          ),
          Database.node.replace(Database.configured({ path: path.join(root, "native.sqlite") })),
        ],
      ),
    ),
    (context) => ({ sync: Context.get(context, KiloSessionSync.Service), db: Context.get(context, Database.Service).db }),
  )

const refused = <A>(effect: Effect.Effect<A, { code: string }>) =>
  Effect.flip(effect).pipe(Effect.map((failure) => failure.code))

it.live("the shipped service refuses every transport operation with the typed disabled failure", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(async () => realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-sync-refusal-")))),
      (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
    )
    const { sync } = yield* boot(root)
    expect(yield* refused(sync.enable({ directory: root, organizationID: null }))).toBe("sync_disabled")
    expect(yield* sync.disable({ directory: root })).toMatchObject({ enabled: false })
    expect(yield* sync.status({ directory: root })).toMatchObject({ enabled: false })
    expect(yield* refused(sync.flush({ directory: root }))).toBe("sync_disabled")
  }),
)

it.live("an upgraded opted-in database stops capturing new sessions and can persist opt-out locally", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(async () => realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-sync-upgrade-")))),
      (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
    )
    const create = (db: Store.DB, id: string) => db.insert(SessionTable).values({
      id: Session.ID.make(id), project_id: Project.ID.global, directory: root, slug: id, version: "fixture",
      time_created: 10, time_updated: 20,
    }).run()
    yield* Effect.scoped(Effect.gen(function* () {
      const { db } = yield* boot(root)
      yield* db.insert(ProjectTable).values({ id: Project.ID.global, worktree: AbsolutePath.make(root), sandboxes: [] }).run()
      yield* Store.enable(db, {
        directory: root, destination: "http://127.0.0.1:1", local: true,
        organizationID: null, tenant: { type: "user", id: "fixture" }, userID: "fixture",
      })
      yield* create(db, "ses_before_upgrade")
      expect(yield* db.all("SELECT DISTINCT session_id FROM _kilo_sync_dirty")).toEqual([{ session_id: "ses_before_upgrade" }])
    }))
    yield* Effect.scoped(Effect.gen(function* () {
      const { db, sync } = yield* boot(root)
      yield* create(db, "ses_after_upgrade")
      expect(yield* db.all("SELECT DISTINCT session_id FROM _kilo_sync_dirty")).toEqual([{ session_id: "ses_before_upgrade" }])
      const child = path.join(root, "subfolder")
      yield* Effect.promise(() => mkdir(child))
      const parent = yield* sync.status({ directory: root })
      expect(parent).toMatchObject({ directory: root, enabled: false, sessions: 1 })
      expect(parent.pending).toBeGreaterThan(0)
      expect(yield* sync.status({ directory: child })).toEqual(parent)
      expect(yield* sync.disable({ directory: root })).toMatchObject({ enabled: false })
      expect(JSON.parse(yield* Effect.promise(() => readFile(path.join(root, "config", "kilo2.jsonc"), "utf8")))).toMatchObject({ session_sync: false })
    }))
  }),
)

it.live("the shipped sync RPC saves opt-out without enabling transport", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(async () => realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-sync-rpc-")))),
      (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
    )
    const config = path.join(root, "config")
    const paths = Object.fromEntries(
      ["home", "data", "cache", "config", "state", "tmp", "bin", "log", "repos"].map((name) => [name, path.join(root, name)]),
    )
    const context = yield* Layer.build(createRoutes({
      password: "fixture",
      database: { path: ":memory:" },
      models: { fetch: false },
      fs: { filewatcher: false },
      config: { directory: config, project: false },
    }, () => [], [...KiloHost.overrides, Global.node.replace(Global.layerWith(paths))]).pipe(Layer.provide(HttpServer.layerServices)))
    const request = Context.get(context, HttpRouter.HttpRouter).asHttpEffect().pipe(HttpEffect.toWebHandlerWith(context))
    const client = OpenCode.make({
      baseUrl: "http://127.0.0.1",
      headers: { authorization: "Basic " + btoa("opencode:fixture") },
      fetch: Object.assign(async (input: Request | string | URL, options?: RequestInit) =>
        request(input instanceof Request ? input : new Request(input, options)), { preconnect: fetch.preconnect }),
    }).rpc(KiloSessionSyncRpc.Definition)
    yield* loadPlugins(context, root)
    yield* Effect.promise(async () => {
      const input = { directory: root }
      const options = { location: input }
      expect(await client.status(input, options)).toMatchObject({ enabled: false })
      expect(await client.disable(input, options)).toMatchObject({ enabled: false })
      expect(JSON.parse(await readFile(path.join(config, "kilo2.jsonc"), "utf8"))).toMatchObject({ session_sync: false })
      await expect(client.enable({ ...input, organizationID: null }, options)).rejects.toMatchObject({ data: { code: "sync_disabled" } })
      await expect(client.flush(input, options)).rejects.toMatchObject({ data: { code: "sync_disabled" } })
    })
  }),
)
