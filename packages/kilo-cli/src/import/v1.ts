import { Runtime } from "@opencode/cli/framework/runtime"
import { Effect } from "effect"
import { EOL } from "node:os"
import { KiloBinary } from "../binary"
import { MigrateCopy } from "../migrate/copy"
import { ImportCommand } from "./import"

/**
 * `kilo import v1` no longer imports: the Kilo server moves a Kilo v1 install (`kilo migrate` and the welcome screens).
 * It stays as a refusal only while VS Code's startup offer still runs it; Plan step 13 removes both.
 */
export default Runtime.handler(
  ImportCommand.commands.v1,
  Effect.fn("kilo.import.v1")(function* () {
    yield* Effect.sync(() => {
      process.stderr.write(`${MigrateCopy.text("cli.import.v1.moved", { command: `${KiloBinary} migrate` })}${EOL}`)
      process.exitCode = 1
    })
  }),
)
