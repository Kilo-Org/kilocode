import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { KilocodeModelState } from "@/kilocode/config/model-state"
import { readManagedCatalog } from "@/kilocode/provider/uts-gateway"
import { Effect, Schema } from "effect"
import z from "zod"
import { CloudAuth } from "./auth"
import { ModelSchema, ModeSchema } from "./contracts"

const Defaults = z.object({ defaultModel: z.string().min(1) })

export namespace CloudDefaults {
  const COMPATIBLE = new Set(["code", "plan", "debug", "orchestrator", "ask", "build", "architect"])

  export interface Input {
    readonly mode?: string
    readonly model?: string
  }

  export interface Resolved {
    readonly mode: string
    readonly model: string
  }

  export interface Deps {
    readonly env?: CloudAuth.Environment
    /** The managed Kilo model IDs; undefined when the catalog is unavailable. */
    readonly models?: () => Promise<ReadonlySet<string> | undefined>
    /** The account's default model, used when nothing configured matches the catalog. */
    readonly defaultModel?: () => Promise<string | undefined>
  }

  export class ResolutionError extends Schema.TaggedErrorClass<ResolutionError>()("CloudDefaultsResolutionError", {
    kind: Schema.Literals(["mode", "model"]),
    message: Schema.String,
  }) {}

  const mode = Effect.fn("CloudDefaults.mode")(function* (
    service: Agent.Interface,
    value: string | undefined,
    fallback: string | undefined,
  ) {
    if (value !== undefined) {
      if (!ModeSchema.safeParse(value).success || !COMPATIBLE.has(value)) {
        return yield* Effect.fail(
          new ResolutionError({ kind: "mode", message: `Cloud Agent mode is unavailable: ${value}` }),
        )
      }
      const info = yield* service.get(value)
      if (info && (info.mode === "subagent" || info.hidden === true)) {
        return yield* Effect.fail(
          new ResolutionError({ kind: "mode", message: `Cloud Agent mode is unavailable: ${value}` }),
        )
      }
      return { name: value, info }
    }

    const info = yield* service.get(fallback ?? "code")
    if (info && COMPATIBLE.has(info.name) && info.mode !== "subagent" && info.hidden !== true) {
      return { name: info.name, info }
    }
    const base = yield* service.get("code")
    if (base && (base.mode === "subagent" || base.hidden === true)) {
      return yield* Effect.fail(new ResolutionError({ kind: "mode", message: "Cloud Agent mode is unavailable: code" }))
    }
    return { name: "code", info: base }
  })

  function ref(value: { readonly providerID: string; readonly modelID: string } | undefined) {
    return value ? `${value.providerID}/${value.modelID}` : undefined
  }

  function normalize(value: string) {
    return value.startsWith("kilo/") ? value.slice("kilo/".length) : value
  }

  /** A best-effort probe: an unavailable source is a missing value, never a command failure. */
  function attempt<A>(run: () => Promise<A>): Effect.Effect<A | undefined> {
    return Effect.tryPromise({ try: run, catch: () => undefined }).pipe(Effect.catch(() => Effect.succeed(undefined)))
  }

  function attemptSync<A>(run: () => A): Effect.Effect<A | undefined> {
    return Effect.try({ try: run, catch: () => undefined }).pipe(Effect.catch(() => Effect.succeed(undefined)))
  }

  const managedModels = Effect.fn("CloudDefaults.models")(function* (deps: Deps) {
    if (deps.models) return yield* attempt(deps.models)
    // Cloud Agents run as the signed-in account, so their models come from its catalog, never from KILO_API_KEY.
    const catalog = yield* attempt(() => readManagedCatalog())
    if (catalog?.status !== "managed") return undefined
    return new Set(Object.keys(catalog.models))
  })

  const webDefault = Effect.fn("CloudDefaults.defaultModel")(function* (deps: Deps) {
    if (deps.defaultModel) return yield* attempt(deps.defaultModel)
    const env = deps.env ?? process.env
    const origin = yield* attemptSync(() => CloudAuth.hostedOrigin("web", env))
    if (origin === undefined) return undefined
    const response = yield* attempt(() =>
      globalThis.fetch(`${origin}/api/defaults`, { redirect: "error", signal: AbortSignal.timeout(10_000) }),
    )
    if (!response?.ok) return undefined
    const body = yield* attempt(() => response.json() as Promise<unknown>)
    return Defaults.safeParse(body).data?.defaultModel
  })

  export const resolve = Effect.fn("CloudDefaults.resolve")(function* (input: Input = {}, deps: Deps = {}) {
    const config = yield* Config.Service
    const cfg = yield* config.get()
    const service = yield* Agent.Service
    const selected = yield* mode(service, input.mode, cfg.default_agent ?? undefined)
    const available = yield* managedModels(deps)
    if (available === undefined) {
      return yield* Effect.fail(
        new ResolutionError({ kind: "model", message: "The Kilo model catalog is unavailable; try again" }),
      )
    }

    if (input.model !== undefined) {
      const explicit = normalize(input.model)
      if (!ModelSchema.safeParse(explicit).success || !available.has(explicit)) {
        return yield* Effect.fail(
          new ResolutionError({ kind: "model", message: `Cloud Agent model is unavailable: ${input.model}` }),
        )
      }
      return { mode: selected.name, model: explicit } satisfies Resolved
    }

    const saved = yield* Effect.promise(() => KilocodeModelState.get())
    const candidates = [
      ref(selected.info?.model),
      ref(saved.model[selected.name]),
      cfg.model ?? undefined,
      ...saved.recent.map(ref),
    ]
    for (const value of candidates) {
      if (!value) continue
      const candidate = normalize(value)
      if (!ModelSchema.safeParse(candidate).success) continue
      if (!available.has(candidate)) continue
      return { mode: selected.name, model: candidate } satisfies Resolved
    }

    const fallback = yield* webDefault(deps)
    if (fallback !== undefined && ModelSchema.safeParse(fallback).success && available.has(fallback)) {
      return { mode: selected.name, model: fallback } satisfies Resolved
    }

    return yield* Effect.fail(
      new ResolutionError({ kind: "model", message: "The Kilo model catalog has no available default model" }),
    )
  })
}
