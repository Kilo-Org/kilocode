export * as GatewayIdentity from "./identity.js"

import { KiloMachine, KiloProject } from "@kilocode/gateway-core"
import { Effect } from "effect"

// The project and machine IDs of the Gateway attribution headers, resolved once per plugin instance. The
// `KILO_MACHINE_ID` override is read on every call, so it wins over the cached telemetry ID.
export function make(directory: string, dataDir: string) {
  let projectID: string | null | undefined
  let machineID: string | null | undefined
  return {
    projectID: Effect.gen(function* () {
      if (projectID !== undefined) return projectID ?? undefined
      const resolved = yield* KiloProject.resolve(directory)
      projectID = resolved ?? null
      return resolved
    }),
    machineID: Effect.gen(function* () {
      const override = process.env.KILO_MACHINE_ID?.trim()
      if (override) return override
      if (machineID !== undefined) return machineID ?? undefined
      const resolved = yield* KiloMachine.get(dataDir)
      machineID = resolved ?? null
      return resolved
    }),
  }
}
