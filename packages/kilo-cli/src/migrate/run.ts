// `kilo migrate`: the move to Kilo v2 from a terminal or a script. It reaches the server like any other client (the
// background service, `--standalone` or `--server`) and drives the `kilocode.migration` RPC through ./flow.
import { confirm, isCancel, log, select, text } from "@clack/prompts"
import { Runtime } from "@opencode/cli/framework/runtime"
import { ServerConnection } from "@opencode/cli/services/server-connection"
import { ClientError, OpenCode, isServiceUnavailableError, isUnauthorizedError } from "@opencode/client"
import { Service } from "@opencode/client/effect/service"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { Effect, Option, Schema } from "effect"
import { EOL } from "node:os"
import { MigrateFlow } from "./flow"
import { MigrateCommand } from "./migrate"

export default Runtime.handler(
  MigrateCommand,
  Effect.fn("kilo.migrate")(function* (input) {
    const parsed = MigrateFlow.parse(
      { sessions: Option.getOrUndefined(input.sessions), backup: Option.getOrUndefined(input.backup), yes: input.yes },
      Date.now(),
    )
    if ("error" in parsed) {
      process.stderr.write(`${parsed.error}${EOL}`)
      process.exitCode = 1
      return
    }
    const server = yield* ServerConnection.resolve()
    const client = OpenCode.make({ baseUrl: server.endpoint.url, headers: Service.headers(server.endpoint) })
    const rpc = client.rpc(KiloMigrationRpc.Definition)
    // Any Location reaches the same machine-wide service.
    const options = { location: { directory: process.cwd() } }
    const api: MigrateFlow.Api = {
      inspect: (request) => call(() => rpc.inspect(request, options)),
      status: () => call(() => rpc.status({}, options)),
      start: (request) => call(() => rpc.start(request, options)),
      resume: (request = {}) => call(() => rpc.resume(request, options)),
      report: () => call(() => rpc.report({}, options)),
    }
    process.exitCode = yield* Effect.promise(() => MigrateFlow.migrate(api, parsed.flags, terminal()))
  }),
)

/** Calls the server and turns its errors into what the flow handles: ask again, a refusal of the contract, or other. */
function call<A>(run: () => Promise<A>) {
  return run().catch((error: unknown) => {
    throw classify(error)
  })
}

const Space = Schema.decodeUnknownOption(Schema.Struct({ required: Schema.Number, available: Schema.Number }))
const Programs = Schema.decodeUnknownOption(Schema.Array(Schema.String))

function classify(error: unknown) {
  if (isUnauthorizedError(error)) return error
  // The connection dropped (the server starts again on `kilo.db` during the move) or the server is not ready yet.
  if (error instanceof ClientError || isServiceUnavailableError(error)) return new MigrateFlow.Retry("away")
  if (typeof error !== "object" || error === null || !("type" in error) || typeof error.type !== "string") return error
  const message = "message" in error && typeof error.message === "string" ? error.message : error.type
  const data = "data" in error ? error.data : undefined
  // Plugins load asynchronously: the migration plugin of this Location may not be registered yet.
  if (error.type === "rpc.unavailable") return new MigrateFlow.Retry("unavailable")
  if (error.type === "insufficient_space") {
    const space = Option.getOrUndefined(Space(data))
    if (space) return new MigrateFlow.Refused({ type: "insufficient_space", ...space })
  }
  if (error.type === "v1_running")
    return new MigrateFlow.Refused({ type: "v1_running", programs: Option.getOrElse(Programs(data), () => []) })
  if (error.type === "invalid_choice") return new MigrateFlow.Refused({ type: "invalid_choice", message })
  const plain = (["no_v1_data", "already_started", "not_resumable", "not_ready"] as const).find(
    (type) => type === error.type,
  )
  if (plain) return new MigrateFlow.Refused({ type: plain })
  return new MigrateFlow.Refused({ type: "failed", message })
}

/** The terminal: questions only when stdin and stdout are a terminal, progress on one line there. */
function terminal(): MigrateFlow.Io {
  const tty = process.stdin.isTTY === true && process.stdout.isTTY === true
  const answer = <A>(value: A | symbol) => (isCancel(value) ? undefined : value)
  const line = { open: false }
  const end = () => {
    if (line.open) process.stdout.write(EOL)
    line.open = false
  }
  return {
    out: (message) => {
      end()
      process.stdout.write(`${message}${EOL}`)
    },
    warn: (message) => {
      end()
      if (tty) return log.warn(message)
      process.stdout.write(`${message}${EOL}`)
    },
    error: (message) => {
      end()
      process.stderr.write(`${message}${EOL}`)
    },
    progress: (message) => {
      if (!tty) return process.stdout.write(`${message}${EOL}`)
      process.stdout.write(`\r\u001b[2K${message}`)
      line.open = true
    },
    ask: tty
      ? {
          select: async (message, options) => answer(await select({ message, options: [...options] })),
          text: async (message, validate) =>
            answer(await text({ message, validate: (value) => validate(value ?? "") })),
          confirm: async (message, initial) => answer(await confirm({ message, initialValue: initial })),
        }
      : undefined,
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
  }
}
