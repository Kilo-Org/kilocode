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
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { testEffect } from "../../core/test/lib/effect"
import { SessionSync } from "../src/session-sync"
import { Store } from "../src/session-sync/store"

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
    const root = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "kilo-sync-refusal-")))
    try {
      const { sync } = yield* boot(root)
      expect(yield* refused(sync.enable({ directory: root, organizationID: null }))).toBe("sync_disabled")
      expect(yield* sync.disable({ directory: root })).toMatchObject({ enabled: false })
      expect(yield* sync.status({ directory: root })).toMatchObject({ enabled: false })
      expect(yield* refused(sync.flush({ directory: root }))).toBe("sync_disabled")
    } finally {
      yield* Effect.promise(() => rm(root, { recursive: true, force: true }))
    }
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
      expect(yield* sync.disable({ directory: root })).toMatchObject({ enabled: false })
      expect(JSON.parse(yield* Effect.promise(() => readFile(path.join(root, "config", "kilo2.jsonc"), "utf8")))).toMatchObject({ session_sync: false })
    }))
  }),
)
