export * as SdkPlugins from "./sdk.js"

import type { Plugin } from "@opencode/plugin/effect/plugin"
import { Context, Effect, Layer } from "effect"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Bus } from "../bus.js"
import type { Generation } from "../plugin.js"

export const Updated = Bus.ephemeral({ type: "sdk.plugin.updated", schema: {} })

/**
 * Holds the plugins an embedder (the `@opencode/sdk` host) contributes,
 * so the application loader can add them on every Location boot through its
 * ordinary generation path. Registration publishes an unlocated update so every booted Location
 * reloads its plugin generation from the shared store.
 *
 * Each host-global layer owns one private store. Location graphs reuse that
 * layer through Effect's memoization, so separate hosts remain isolated while
 * every Location in one host sees the same registrations.
 */
// kilocode_change start - replace a host-owned plugin group as a single generation
export type Registration = { readonly plugin: Plugin; readonly phase?: "post" }
export class Host extends Context.Service<Host, {
  readonly configure: (plugins: readonly Registration[]) => Effect.Effect<void>
}>()("@opencode/SdkPlugins/Host") {}
// kilocode_change end

export interface Interface {
  readonly register: (plugin: Plugin, options?: { readonly phase?: "post" }) => Effect.Effect<void> // kilocode_change(agent) seam - optional phase
  readonly all: (phase?: "post") => readonly Generation[] // kilocode_change(agent) seam - no phase: before the internal post plugins
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SdkPlugins") {}

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const plugins = new Map<string, Generation>()
    const phases = new Map<string, "post" | undefined>() // kilocode_change(agent) seam - phase per plugin ID
    let host = new Map<string, { generation: Generation; phase?: "post" }>() // kilocode_change
    let revision = 0
    const service = Service.of({
      register: (plugin, options /* kilocode_change(agent) seam - optional phase */) =>
        Effect.sync(() => {
          plugins.set(plugin.id, { ...plugin, revision: String(++revision), source: { type: "sdk" } })
          phases.set(plugin.id, options?.phase) // kilocode_change(agent) seam - remember the phase
        }).pipe(Effect.andThen(bus.publish(Updated, {}, { global: true })), Effect.asVoid),
      // kilocode_change start
      all: (phase) => [
        ...[...host.values()].filter((item) => item.phase === phase && !plugins.has(item.generation.id)).map((item) => item.generation),
        ...[...plugins.values()].filter((plugin) => phases.get(plugin.id) === phase),
      ],
      // kilocode_change end
    })
    // kilocode_change start
    const group = Host.of({
      configure: (next) =>
        Effect.sync(() => {
          const previous = host
          host = new Map(next.map(({ plugin, phase }) => {
            const old = previous.get(plugin.id)
            const generation: Generation = old?.generation.effect === plugin.effect
              ? old.generation
              : { ...plugin, revision: String(++revision), source: { type: "sdk" } }
            return [plugin.id, { generation, phase }]
          }))
        }).pipe(Effect.andThen(bus.publish(Updated, {}, { global: true })), Effect.asVoid),
    })
    return Context.make(Service, service).pipe(Context.add(Host, group))
    // kilocode_change end
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Bus.node] })
