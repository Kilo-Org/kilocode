// kilocode_change - new file
import { Config } from "@/config/config"
import { Auth } from "@/auth"
import { ModelCache } from "./model-cache"
import * as Core from "@opencode-ai/core/models-dev"
import { Context, Effect, Layer } from "effect"
import { AI_SDK_PROVIDERS, KILO_OPENROUTER_BASE, PROMPTS, resolveKiloAiGatewayBase } from "@kilocode/kilo-gateway"
import { overlay } from "@/kilocode/anaconda-desktop/provider"
import { compatible, organization, token } from "@/kilocode/provider/catalog"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder" // kilocode_change
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode" // kilocode_change
import { resolve, type PolicyState } from "@/kilocode/permission/managed-context"
import { gatewayURL } from "@/kilocode/provider/managed-inference"
import * as UtsGateway from "@/kilocode/provider/uts-gateway"

export const Model = Core.Model
export type Model = Core.Model
export const Provider = Core.Provider
export type Provider = Core.Provider
export const CatalogModelStatus = Core.CatalogModelStatus
export type CatalogModelStatus = Core.CatalogModelStatus

export type Member =
  | { status: "personal" }
  | { status: "unavailable"; message?: string }
  | { status: "member"; scope: string; stamp: string; models: Provider["models"] }
  | UtsGateway.ManagedCatalog

export interface Interface extends Core.Interface {
  readonly get: (scoped?: Member) => ReturnType<Core.Interface["get"]>
  readonly member: (policy?: PolicyState) => Effect.Effect<Member>
  readonly getFailure: ModelCache.Interface["getFailure"]
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ModelsDev") {}

function baseURL(url: string | undefined) {
  if (!url) return undefined
  const base = url.replace(/\/+$/, "")
  if (base.includes("/openrouter")) return base
  if (base.endsWith("/api")) return `${base}/openrouter`
  return `${base}/api/openrouter`
}

export const layer: Layer.Layer<Service, never, Core.Service | Config.Service | Auth.Service | ModelCache.Service> =
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const core = yield* Core.Service
      const config = yield* Config.Service
      const auth = yield* Auth.Service
      const cache = yield* ModelCache.Service

      const member = Effect.fn("ModelsDev.member")(function* (known?: PolicyState): Effect.fn.Return<Member> {
        const cfg = yield* config.get()
        if (
          cfg.disabled_providers?.includes("kilo") ||
          (cfg.enabled_providers && !cfg.enabled_providers.includes("kilo"))
        )
          return { status: "unavailable" }
        if (usesManagedKiloAccount()) {
          return (yield* Effect.promise(() => UtsGateway.readCatalog())) ?? { status: "unavailable" }
        }
        const policy = known ?? (yield* resolve(auth, config))
        if (policy.status === "personal" || policy.status === "unavailable") return { status: policy.status }
        const info = yield* auth.get("kilo").pipe(Effect.orElseSucceed(() => undefined))
        const bearer = token(cfg.provider?.kilo?.options, info)
        const url = `${resolveKiloAiGatewayBase()}/organizations/${policy.organization}`
        if (!bearer || !policy.matchesBearer(bearer) || !gatewayURL(URL.parse(url))) return { status: "unavailable" }
        const models = yield* cache
          .fetch("kilo", {
            baseURL: url,
            kilocodeOrganizationId: policy.organization,
            kilocodeToken: bearer,
            memberOnly: true,
            policyStamp: policy.stamp,
          })
          .pipe(Effect.orElseSucceed(() => ({})))
        const current = yield* resolve(auth, config)
        if ((current.status !== "active" && current.status !== "disabled") || current.stamp !== policy.stamp)
          return { status: "unavailable" }
        return { status: "member", scope: policy.scope, stamp: policy.stamp, models }
      })

      const get = Effect.fn("ModelsDev.get")(function* (known?: Member) {
        const providers = overlay(yield* core.get())
        const fallback = providers.kilo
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

        if (!allowed) {
          yield* addApertis()
          return providers
        }

        const scoped = known ?? (yield* member())
        if (usesManagedKiloAccount()) {
          if (scoped.status === "managed") providers.kilo = {
            id: "kilo", name: "Kilo Gateway", env: [], api: UtsGateway.gatewayBase(),
            npm: "@kilocode/kilo-gateway", models: scoped.models,
          }
          yield* addApertis()
          return providers
        }
        const models =
          scoped.status === "member"
            ? scoped.models
            : scoped.status === "unavailable"
              ? {}
              : yield* Effect.gen(function* () {
                  const opts = cfg.provider?.kilo?.options
                  const info = yield* auth.get("kilo").pipe(Effect.option)
                  if (info._tag === "None") return {}
                  const org = organization(opts, info.value)
                  // An organization selected after the policy read must not reach the personal fallback.
                  if (org) return {}
                  const url = baseURL(opts?.baseURL)
                  const fetch = url ? { baseURL: url } : {}
                  if (!compatible({ ...fetch, kilocodeToken: token(opts, info.value) })) return {}
                  const fetched = yield* cache.fetch("kilo", fetch).pipe(Effect.orElseSucceed(() => ({})))
                  if ((yield* resolve(auth, config)).status !== "personal") return {}
                  if (Object.keys(fetched).length > 0) return fetched
                  yield* cache.refresh("kilo", fetch).pipe(Effect.ignore, Effect.forkDetach)
                  return fallback?.models ?? {}
                })
        providers.kilo = {
          id: "kilo",
          name: "Kilo Gateway",
          env: ["KILO_API_KEY"],
          api: KILO_OPENROUTER_BASE.endsWith("/") ? KILO_OPENROUTER_BASE : `${KILO_OPENROUTER_BASE}/`,
          npm: "@kilocode/kilo-gateway",
          models,
        }
        yield* addApertis()
        return providers
      })

      return Service.of({ get, member, refresh: core.refresh, getFailure: cache.getFailure })
    }),
  )

export const defaultLayer: Layer.Layer<Service> = Layer.suspend(() => AppNodeBuilder.build(node)) // kilocode_change - build from the LayerNode graph

export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [Core.node, Config.node, Auth.node, ModelCache.node],
})

export { AI_SDK_PROVIDERS, PROMPTS }
export * as ModelsDev from "./models"
