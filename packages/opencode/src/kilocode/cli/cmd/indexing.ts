import path from "path"
import { Effect } from "effect"
import { cmd } from "@/cli/cmd/cmd"
import { CliError, effectCmd } from "@/cli/effect-cmd"
import { UI } from "@/cli/ui"
import { errorMessage } from "@/util/error"

const clear = effectCmd({
  command: "clear",
  describe: "delete workspace indexing data (a full re-index will be required)",
  builder: (yargs) => yargs.option("workspace", { type: "string", describe: "workspace path (defaults to cwd)" }),
  instance: false,
  handler: Effect.fn("Cli.indexing.clear")(function* (args) {
    yield* Effect.tryPromise({
      try: async () =>
        (await import("@/kilocode/indexing")).KiloIndexing.clear(path.resolve(args.workspace ?? process.cwd())),
      catch: (err) => new CliError({ message: `Failed to clear indexing data: ${errorMessage(err)}` }),
    })
    UI.println("Indexing data cleared. A full re-index will be required.")
  }),
})

export const IndexingCommand = cmd({
  command: "indexing",
  describe: "manage codebase indexing data",
  builder: (yargs) => yargs.command(clear).demandCommand(),
  async handler() {},
})
