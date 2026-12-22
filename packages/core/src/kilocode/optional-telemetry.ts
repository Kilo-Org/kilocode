import { Context, Fiber } from "effect"

export interface Permit {
  readonly current: () => boolean
  readonly check: (signal?: AbortSignal) => Promise<boolean>
}

export const Scope = Context.Reference<Permit | null>("@kilo/OptionalTelemetryScope", { defaultValue: () => null })

export const current = () => Fiber.getCurrent()?.getRef(Scope) ?? null
