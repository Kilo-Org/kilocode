import type { ModelV2Info } from "@kilocode/sdk/v2/types"
import { Effect, Stream } from "effect"
import { Config } from "../../config"
import { EventV2 } from "../../event"
import { Integration } from "../../integration"
import { define } from "@kilocode/plugin/v2/effect/plugin"
import { ProviderV2 } from "../../provider"
import * as Log from "../../util/log"
import { DEFAULT_BASES, PROVIDER_ID, SERVING_URL } from "./catalog"
import { baseEntries, discoverEntries, type DiscoverOptions, type TinkerEntry } from "./discovery"

const log = Log.create({ service: "tinker-provider" })
const providerID = ProviderV2.ID.make(PROVIDER_ID)

function released(date: string): number {
  const time = Date.parse(date)
  return Number.isFinite(time) ? time : 0
}

/** Projects a shared Tinker discovery entry onto a v2 catalog model draft. */
export function applyEntry(draft: ModelV2Info, entry: TinkerEntry): void {
  const base = entry.base
  draft.name = entry.name
  draft.family = base.family
  // No model-level url: the catalog projects the provider url, so a configured baseURL reaches requests.
  draft.api = { id: entry.id, type: "aisdk", package: "@ai-sdk/openai-compatible" }
  draft.capabilities = {
    tools: true,
    input: base.vision ? ["text", "image"] : ["text"],
    output: ["text"],
  }
  // Tinker rejects reasoning_effort values a base model doesn't accept, so each ladder is explicit.
  draft.variants = base.efforts.map((id) => ({ id, headers: {}, body: { reasoning_effort: id } }))
  draft.time.released = released(entry.releaseDate)
  draft.cost = [{ input: base.inputCost, output: base.outputCost, cache: { read: base.cacheCost, write: 0 } }]
  draft.status = "active"
  draft.enabled = true
  draft.limit = { context: base.context, output: base.output }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

type TinkerConfig = { url?: string; key?: string; env?: readonly string[] }

/**
 * Reads `providers.tinker` straight from config documents (last file wins). Provider plugins run
 * before ConfigProviderPlugin, so the catalog draft does not hold config values yet at this point.
 */
function readConfig(entries: readonly Config.Entry[]): TinkerConfig {
  const out: TinkerConfig = {}
  for (const entry of entries) {
    if (entry.type !== "document") continue
    const item = entry.info.providers?.[PROVIDER_ID]
    if (!item) continue
    const url = text(item.api?.url) ?? text(item.request?.body?.baseURL)
    if (url) out.url = url
    const key = text(item.request?.body?.apiKey)
    if (key) out.key = key
    if (item.env?.length) out.env = item.env
  }
  return out
}

/**
 * v2 Tinker Serving provider. Registers the `tinker` integration (API key or
 * TINKER_API_KEY) and fills the catalog from the same shared discovery the v1
 * provider uses. Credentials are read inside the transform so every reload sees
 * the current key, and a reload is triggered when the Tinker connection changes.
 */
export function makeTinkerPlugin(
  overrides?: Pick<DiscoverOptions, "restUrl" | "serverlessUrl" | "now" | "cache" | "fetch">,
) {
  return define({
    id: PROVIDER_ID,
    effect: Effect.fn(function* (ctx) {
      const events = yield* EventV2.Service
      const config = yield* Config.Service

      yield* ctx.integration.transform((integrations) => {
        integrations.update(PROVIDER_ID, (integration) => (integration.name = "Tinker"))
        integrations.method.update({ integrationID: PROVIDER_ID, method: { type: "key" } })
        integrations.method.update({ integrationID: PROVIDER_ID, method: { type: "env", names: ["TINKER_API_KEY"] } })
      })

      yield* ctx.catalog.transform(
        Effect.fn(function* (catalog) {
          const existing = catalog.provider.get(providerID)
          const configured = readConfig(yield* config.entries())
          const url = (configured.url ?? SERVING_URL).replace(/\/+$/, "")
          const credential = yield* Effect.gen(function* () {
            const connection = yield* ctx.integration.connection.active(PROVIDER_ID)
            return connection ? yield* ctx.integration.connection.resolve(connection) : undefined
          }).pipe(Effect.catch(() => Effect.succeed(undefined)))
          const key =
            (credential?.type === "key" ? text(credential.key) : undefined) ??
            configured.key ??
            (configured.env ?? ["TINKER_API_KEY"]).map((name) => text(process.env[name])).find(Boolean)

          const entries = yield* Effect.tryPromise(() =>
            discoverEntries({ apiKey: key, servingUrl: url, ...overrides }),
          ).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                log.warn("Tinker model discovery failed; using base serving models", { error: String(error) })
                return baseEntries(DEFAULT_BASES)
              }),
            ),
          )

          catalog.provider.update(providerID, (provider) => {
            provider.name = "Tinker"
            provider.api = { type: "aisdk", package: "@ai-sdk/openai-compatible", url }
          })

          // Drop checkpoints that disappeared (expired, deleted, or a different key) since the last reload.
          const ids = new Set(entries.map((entry) => entry.id))
          for (const model of existing?.models.values() ?? []) {
            if (!ids.has(model.id)) catalog.model.remove(providerID, model.id)
          }
          for (const entry of entries) {
            catalog.model.update(providerID, entry.id, (draft) => applyEntry(draft, entry))
          }
        }),
      )

      yield* events.subscribe(Integration.Event.ConnectionUpdated).pipe(
        Stream.filter((event) => event.data.integrationID === PROVIDER_ID),
        Stream.runForEach(() => ctx.catalog.reload()),
        Effect.forkScoped({ startImmediately: true }),
      )
    }),
  })
}

export const TinkerPlugin = makeTinkerPlugin()
