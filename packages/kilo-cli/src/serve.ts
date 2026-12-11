// kilo_mirror: packages/cli/src/commands/handlers/serve.ts
// Mirror of packages/cli/src/commands/handlers/serve.ts (v2.2.6). The only difference: the server gets the Kilo overrides.
import { Commands } from "@opencode/cli/commands/commands"
import { Runtime } from "@opencode/cli/framework/runtime"
import { ServerProcess } from "./server-process"
import { Effect, Option } from "effect"
import { KiloHost } from "./host"
import { scopeServeOrganization } from "./account/managed-window"

export default Runtime.handler(
  Commands.commands.serve,
  Effect.fnUntraced(function* (input) {
    if (input.service && input.stdio) return yield* Effect.fail(new Error("--service and --stdio cannot be combined"))
    // `--org` scopes this server process to one organization (a UUID, or `personal`); the shared account store
    // keeps only the signed-in identity. An explicit invalid value fails: it must never bill another scope.
    yield* Effect.try({
      try: () => scopeServeOrganization(Option.getOrUndefined(input.org)),
      catch: (error) => (error instanceof Error ? error : new Error(String(error))),
    })
    return yield* ServerProcess.run({
      mode: input.service ? "service" : input.stdio ? "stdio" : "default",
      hostname: Option.getOrUndefined(input.hostname),
      port: Option.getOrUndefined(input.port),
      cors: input.cors.length > 0 ? input.cors : undefined,
      overrides: KiloHost.overrides,
      managedReconnect: KiloHost.managed,
    })
  }),
)
