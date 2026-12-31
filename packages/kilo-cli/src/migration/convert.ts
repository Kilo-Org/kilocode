// Runs the conversion (./engine) on the session store of a move the user confirmed. It opens the store on its own
// connection, which applies v2's schema migrations and the import of v1's `auth.json` if no server did yet, so it
// refuses unless `v2-install.json` says the move is past its backup: before that, `kilo.db` and `auth.json` must stay
// byte for byte as v1 left them.
export * as MigrationConvert from "./convert"

import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Project } from "@opencode/core/project"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Effect, Layer, References } from "effect"
import { KiloDatabase } from "../database"
import { MigrationEngine } from "./engine"
import { MigrationFailure } from "./failure"

export type Input = Omit<MigrationEngine.Options, "onProgress"> & {
  /** The Kilo data folder, which holds `v2-install.json`. */
  readonly data: string
  /** The session store to convert: the file the store gate opens for this build. */
  readonly store: string
  readonly onProgress?: (progress: MigrationEngine.Progress) => void | Promise<void>
  /** Stops the run at its next step; what it converted so far stays, and the next run carries on. */
  readonly signal?: AbortSignal
}

/** The states in which the store holds a confirmed move that still has sessions to convert. */
const converting = new Set<KiloMigrationRpc.State>(["restarting", "converting"])

export async function run(input: Input): Promise<MigrationEngine.Result> {
  requireConverting(input.data)
  const { data, store, signal, onProgress, ...options } = input
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          AppNodeBuilder.build(LayerNode.group([Project.node, Database.node, FSUtil.node, Global.node]), [
            Database.node.replace(Database.configured({ path: store })),
            Global.node.replace(Global.layerWith({ data })),
          ]),
        )
        return yield* MigrationEngine.run({
          ...options,
          onProgress: onProgress && ((progress) => Effect.promise(async () => onProgress(progress))),
        }).pipe(Effect.provide(context))
      }),
      // Only warnings reach the log, not an INFO line for every schema migration.
    ).pipe(Effect.provideService(References.MinimumLogLevel, "Warn")),
    { signal },
  )
}

/**
 * Refuses unless the user confirmed the move and any backup passed: `v2-install.json` says `restarting` or `converting`,
 * or `failed` during one of them.
 */
export function requireConverting(data: string) {
  const install = KiloDatabase.readInstall(data)
  if (install.kind === "missing")
    throw new MigrationFailure("not_converting", "The move to Kilo v2 has not been confirmed, so the store stays as it is.")
  if (install.kind === "unreadable")
    throw new MigrationFailure("install_record_unreadable", `${install.file} is not a valid Kilo v2 install record.`)
  const migration = install.record.migration
  const during = migration.state === "failed" ? migration.error?.during : migration.state
  if (during && converting.has(during)) return
  throw new MigrationFailure("not_converting", `The move to Kilo v2 is ${migration.state}, not at its conversion step.`)
}
