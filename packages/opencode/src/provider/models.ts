// kilocode_change - new file
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { ModelCache } from "./model-cache"
import * as Core from "@opencode-ai/core/models-dev"
import { Context, Effect, Layer } from "effect"
import { AI_SDK_PROVIDERS, PROMPTS } from "@kilocode/kilo-gateway"
import { overlay } from "@/kilocode/anaconda-desktop/provider"
import { overlay as overlayTinker } from "@/kilocode/tinker/provider"
import {
  BASE_URL as FLUENCE_BASE_URL,
  buildProvider as buildFluenceProvider,
  ENV_KEY as FLUENCE_ENV_KEY,
  ENV_URL as FLUENCE_ENV_URL,
  PROVIDER_ID as FLUENCE_ID,
} from "@/kilocode/fluence/catalog"
import { Flag } from "@opencode-ai/core/flag/flag"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder" // kilocode_change
import * as UtsGateway from "@/kilocode/provider/uts-gateway"

export const Model = Core.Model
export type Model = Core.Model
export const Provider = Core.Provider
export type Provider = Core.Provider
export const CatalogModelStatus = Core.CatalogModelStatus
export type CatalogModelStatus = Core.CatalogModelStatus

export type Member =
  | { status: "personal" }
  | { status: "unavailable"; message?: string; failure?: UtsGateway.CatalogFailure }
  | { status: "member"; scope: string; stamp: string; models: Provider["models"] }
  | UtsGateway.ManagedCatalog
  | UtsGateway.AnonymousCatalog

export interface Interface extends Core.Interface {
  readonly get: (scoped?: Member) => ReturnType<Core.Interface["get"]>
  readonly member: () => Effect.Effect<Member> // kilocode_change
  readonly getFailure: ModelCache.Interface["getFailure"]
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ModelsDev") {}

export const layer: Layer.Layer<Service, never, Core.Service | Config.Service | ModelCache.Service | Auth.Service> =
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const core = yield* Core.Service
      const config = yield* Config.Service
      const cache = yield* ModelCache.Service
      const auth = yield* Auth.Service

      const member = Effect.fn("ModelsDev.member")(function* (): Effect.fn.Return<Member> {
        const cfg = yield* config.get()
        if (
          cfg.disabled_providers?.includes("kilo") ||
          (cfg.enabled_providers && !cfg.enabled_providers.includes("kilo"))
        )
          return { status: "unavailable" }
        const raw = cfg.provider?.kilo
        const scope = raw
          ? {
              api: raw.api,
              options: raw.options,
              models:
                raw.models &&
                Object.fromEntries(Object.entries(raw.models).map(([id, item]) => [id, item ?? undefined])),
            }
          : undefined
        return (yield* Effect.promise(() => UtsGateway.readCatalog(scope))) ?? { status: "unavailable" }
      })

      const get = Effect.fn("ModelsDev.get")(function* (known?: Member) {
        const providers = overlayTinker(overlay(yield* core.get()))
        delete providers.kilo

        const cfg = yield* config.get()
        const disabled = new Set(cfg.disabled_providers ?? [])
        const enabled = cfg.enabled_providers ? new Set(cfg.enabled_providers) : undefined
        const allowed = (!enabled || enabled.has("kilo")) && !disabled.has("kilo")
        const apt = cfg.provider?.apertis?.options
        const aptURL = apt?.baseURL ?? "https://api.apertis.ai/v1"
        const aptOpts = apt?.baseURL ? { baseURL: apt.baseURL } : {}

        const addApertis = Effect.fnUntraced(function* () {
          if (providers.apertis) return
          const models = yield* cache.fetch("apertis", aptOpts).pipe(Effect.catch(() => Effect.succeed({})))
          providers.apertis = {
            id: "apertis",
            name: "Apertis",
            env: ["APERTIS_API_KEY"],
            api: aptURL,
            npm: "@ai-sdk/openai-compatible",
            models,
          }
          if (Object.keys(models).length === 0)
            yield* cache.refresh("apertis", aptOpts).pipe(Effect.ignore, Effect.forkDetach)
        })

        const fl = cfg.provider?.[FLUENCE_ID]
        const flURL = fl?.options?.baseURL ?? process.env[FLUENCE_ENV_URL] ?? FLUENCE_BASE_URL
        const flOpts = fl?.options?.baseURL ? { baseURL: fl.options.baseURL } : {}
        const flAllowed = (!enabled || enabled.has(FLUENCE_ID)) && !disabled.has(FLUENCE_ID)

        const addFluence = Effect.fnUntraced(function* () {
          if (providers[FLUENCE_ID]) return
          const cached = yield* cache.get(FLUENCE_ID).pipe(Effect.catch(() => Effect.succeed(undefined)))
          if (Flag.KILO_DISABLE_MODELS_FETCH || !flAllowed) {
            providers[FLUENCE_ID] = buildFluenceProvider(flURL, cached)
            return
          }
          const stored = yield* auth.get(FLUENCE_ID).pipe(Effect.catch(() => Effect.succeed(undefined)))
          const configured = Boolean(stored || fl || process.env[FLUENCE_ENV_KEY] || process.env[FLUENCE_ENV_URL])
          if (!configured) {
            providers[FLUENCE_ID] = buildFluenceProvider(flURL, cached)
            return
          }
          const models = yield* cache.fetch(FLUENCE_ID, flOpts).pipe(Effect.catch(() => Effect.succeed({})))
          providers[FLUENCE_ID] = buildFluenceProvider(flURL, models)
          if (Object.keys(models).length === 0)
            yield* cache.refresh(FLUENCE_ID, flOpts).pipe(Effect.ignore, Effect.forkDetach)
        })

        if (!allowed) {
          yield* addApertis()
          yield* addFluence()
          return providers
        }

        const scoped = known ?? (yield* member())
        if (scoped.status === "managed" || scoped.status === "anonymous")
          providers.kilo = {
            id: "kilo",
            name: "Kilo Gateway",
            env: [],
            api: UtsGateway.gatewayBase(),
            npm: "@kilocode/kilo-gateway",
            models: scoped.models,
          }
        yield* addApertis()
        yield* addFluence()
        return providers
      })

      return Service.of({ get, member, refresh: core.refresh, getFailure: cache.getFailure })
    }),
  )

export const defaultLayer: Layer.Layer<Service> = Layer.suspend(() => AppNodeBuilder.build(node)) // kilocode_change - build from the LayerNode graph

export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [Core.node, Config.node, ModelCache.node, Auth.node],
})

export { AI_SDK_PROVIDERS, PROMPTS }
export * as ModelsDev from "./models"
