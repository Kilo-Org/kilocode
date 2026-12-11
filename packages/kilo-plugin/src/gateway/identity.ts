export * as GatewayIdentity from "./identity.js"

import { KiloMachine, KiloProject } from "@kilocode/gateway-core"
import { Effect } from "effect"

// The project and machine IDs of the Gateway attribution headers, resolved once per plugin instance. The first
// lookup is stored before it settles, so concurrent first requests share it: on a first run they would otherwise
// each generate and send a different telemetry ID. The `KILO_MACHINE_ID` override is read on every call.
export function make(directory: string, dataDir: string) {
  let project: Promise<string | undefined> | undefined
  let machine: Promise<string | undefined> | undefined
  return {
    projectID: Effect.promise(() => (project ??= Effect.runPromise(KiloProject.resolve(directory)))),
    machineID: Effect.suspend(() => {
      const override = process.env.KILO_MACHINE_ID?.trim()
      if (override) return Effect.succeed(override)
      return Effect.promise(() => (machine ??= Effect.runPromise(KiloMachine.get(dataDir))))
    }),
  }
}
