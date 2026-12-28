import type { CloudAuth } from "@/kilocode/cloud/auth"
import { Context, Effect, Layer } from "effect"
import { provider as cloud } from "./kilo-cloud"
import { create, type Registry } from "./registry"

export * from "./types"
export { create as createRegistry, type Registry } from "./registry"
export * as KiloCloud from "./kilo-cloud"

export namespace SessionHost {
  export interface Interface {
    readonly registry: Registry
  }

  export class Service extends Context.Service<Service, Interface>()("@kilocode/SessionHost") {}

  export interface Options {
    readonly env?: CloudAuth.Environment
    readonly fetch?: typeof globalThis.fetch
    readonly account?: CloudAuth.LoadHostedAccount
  }

  export const layer = (options: Options = {}) =>
    Layer.effect(
      Service,
      Effect.sync(() => ({ registry: create([cloud(options)]) })),
    )
}
