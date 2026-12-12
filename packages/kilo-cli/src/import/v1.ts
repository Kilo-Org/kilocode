import { Runtime } from "@opencode/cli/framework/runtime"
import { Global } from "@opencode/util/global"
import { Effect, Option } from "effect"
import { existsSync, statSync } from "node:fs"
import { EOL } from "node:os"
import path from "node:path"
import { KiloDatabase } from "../database"
import { KiloV1Store } from "../v1-store"
import { copyConfig } from "./config"
import { ImportCommand } from "./import"
import { cutoff } from "./since"

/**
 * `kilo import v1`: the manual import of a Kilo v1 store into the selected Kilo v2 store. Without a v2 store file it
 * copies, converts and links a new one; with one it adds the v1 sessions that store does not have yet. It refuses a
 * target that is itself a v1 store (which is never migrated in place here) and a source that is the target. `--since`
 * limits the copy to one time window and the parent and child sessions of every session in it, and `--config` also
 * copies a v1 global config directory. Kilo v2 shares v1's data and config directories, so the defaults name the
 * selected store and config directory themselves, and only `--from` names another store.
 */
export default Runtime.handler(
  ImportCommand.commands.v1,
  Effect.fn("kilo.import.v1")(
    function* (input) {
      const global = yield* Global.Service
      const from = Option.getOrUndefined(input.from)
      const source = from
        ? existsSync(from) && statSync(from).isDirectory()
          ? path.join(from, "kilo.db")
          : from
        : KiloDatabase.v1Store(global.data)
      const since = Option.getOrUndefined(input.since)
      const window = yield* Effect.try({
        try: () => (since === undefined ? undefined : cutoff(since)),
        catch: asError,
      })
      if (input.config) {
        const config = path.join(path.dirname(Global.Path.config), "kilo")
        const copied = existsSync(config) ? copyConfig(config, Global.Path.config) : []
        process.stdout.write(
          path.resolve(config) === path.resolve(Global.Path.config)
            ? `Kilo v2 reads the Kilo v1 config in ${config} in place, so there is nothing to copy.${EOL}`
            : copied.length === 0
              ? `No Kilo v1 config to copy from ${config}.${EOL}`
              : `Copied the Kilo v1 config ${copied.join(", ")} from ${config} to ${Global.Path.config}.${EOL}`,
        )
      }
      // The host selected the store before this command started (./database). While the v1 store has not moved to
      // v2 the host gives the server an in-memory store, which keeps nothing to import into.
      const file = process.env.OPENCODE_DB
      if (file === KiloDatabase.memory)
        return yield* Effect.fail(
          new Error(
            `${KiloDatabase.v1Store(global.data)} has not moved to Kilo v2 yet, so there is no Kilo v2 session store to import into.`,
          ),
        )
      if (!file) return yield* Effect.fail(new Error("No Kilo v2 session store file is selected."))
      if (path.resolve(source) === path.resolve(file))
        return yield* Effect.fail(
          new Error(`${source} is the Kilo v2 session store itself. Pass --from with another Kilo v1 kilo.db file.`),
        )
      if (!existsSync(source) || !KiloV1Store.isV1Store(source))
        return yield* Effect.fail(
          new Error(`No Kilo v1 session store at ${source}. Pass --from with the kilo.db file or its data directory.`),
        )
      if (KiloV1Store.isKiloV1Store(file))
        return yield* Effect.fail(
          new Error(
            `${file} is a Kilo v1 session store, and the import never migrates it in place: v1 could no longer read it. Point KILO_DB at another file.`,
          ),
        )
      const started = Date.now()
      const scope = window === undefined ? "" : ` (updated since ${new Date(window).toISOString().slice(0, 10)})`
      const progress = (done: number, total: number) =>
        process.stderr.write(`Importing Kilo v1 sessions ${done}/${total}${EOL}`)
      if (existsSync(file)) {
        process.stderr.write(`Importing the Kilo v1 sessions of ${source} into ${file}${EOL}`)
        const added = yield* Effect.tryPromise({
          try: () => KiloDatabase.mergeV1({ store: source, file, data: global.data, since: window, progress }),
          catch: asError,
        })
        return process.stdout.write(
          `Imported ${added} new Kilo v1 sessions${scope} from ${source} to ${file} in ${Date.now() - started} ms. Sessions already in the Kilo v2 store were kept as they are, and ${source} is unchanged.${EOL}`,
        )
      }
      const result = yield* Effect.tryPromise({
        try: () =>
          KiloDatabase.importV1({
            store: source,
            file,
            data: global.data,
            since: window,
            log: (line) => process.stderr.write(`${line}${EOL}`),
            onStart: () => process.stderr.write(`Importing the Kilo v1 sessions of ${source}${EOL}`),
            progress,
          }),
        catch: asError,
      })
      // Another process took the lock and created the store while this one waited, so its sessions are the result.
      if (result.skipped)
        return process.stdout.write(
          `Another import created ${file} first, so this run imported nothing. It holds that run's sessions.${EOL}`,
        )
      process.stdout.write(
        `Imported ${result.imported} Kilo v1 sessions${scope} from ${source} to ${file} in ${Date.now() - started} ms. ${source} is unchanged.${EOL}`,
      )
    },
    Effect.catch((error) =>
      Effect.sync(() => {
        process.stderr.write(`${error.message}${EOL}`)
        process.exitCode = 1
      }),
    ),
  ),
)

function asError(cause: unknown) {
  return cause instanceof Error ? cause : new Error(String(cause))
}
