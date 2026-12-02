// The managed-account client ships no legacy session-sync transport: every operation that would read a legacy
// credential or reach the old cloud service refuses with the existing typed failure. Only the local capture layer
// remains, so the protocol fixtures that exercised the removed transport are gone with it.
import { expect } from "bun:test"
import { KiloSessionSync } from "@kilocode/kilo-plugin"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { SessionProjector } from "@opencode/core/session/projector"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Context, Effect, Layer } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { testEffect } from "../../core/test/lib/effect"
import { SessionSync } from "../src/session-sync"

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
    (context) => Context.get(context, KiloSessionSync.Service),
  )

const refused = <A>(effect: Effect.Effect<A, { code: string }>) =>
  Effect.flip(effect).pipe(Effect.map((failure) => failure.code))

it.live("the shipped service refuses every transport operation with the typed disabled failure", () =>
  Effect.gen(function* () {
    const root = yield* Effect.promise(() => mkdtemp(path.join(os.tmpdir(), "kilo-sync-refusal-")))
    try {
      const sync = yield* boot(root)
      expect(yield* refused(sync.enable({ directory: root, organizationID: null }))).toBe("sync_disabled")
      expect(yield* refused(sync.disable({ directory: root }))).toBe("sync_disabled")
      expect(yield* refused(sync.status({ directory: root }))).toBe("sync_disabled")
      expect(yield* refused(sync.flush({ directory: root }))).toBe("sync_disabled")
    } finally {
      yield* Effect.promise(() => rm(root, { recursive: true, force: true }))
    }
  }),
)
