// kilo_mirror: packages/cli/src/commands/handlers/serve.ts
// Mirror of packages/cli/src/commands/handlers/serve.ts (v2.2.6). The only difference: the server gets the Kilo overrides.
import { Commands } from "@opencode/cli/commands/commands"
import { Runtime } from "@opencode/cli/framework/runtime"
import { ServerProcess } from "./server-process"
import { Effect, Option } from "effect"
import { KiloHost } from "./host"

export default Runtime.handler(
  Commands.commands.serve,
  Effect.fnUntraced(function* (input) {
    if (input.service && input.stdio) return yield* Effect.fail(new Error("--service and --stdio cannot be combined"))
    // `--org` scopes this server process to one organization (a UUID, or `personal`); the shared account store
    // keeps only the signed-in identity. An invalid value leaves the shared selection in charge.
    if (input.org !== undefined) {
      const org =
        input.org === "personal"
          ? "personal"
          : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.org)
            ? input.org.toLowerCase()
            : undefined
      if (org !== undefined) {
        process.env.KILO_ORGANIZATION_SCOPE = "window"
        process.env.KILO_ORGANIZATION_ID = org
      }
    }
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
