import type { ModelV2Info } from "@kilocode/sdk/v2/types"
import { define } from "@kilocode/plugin/v2/effect/plugin"
import { Effect, Option, Stream } from "effect"
import { Config } from "../../config"
import { EventV2 } from "../../event"
import { Integration } from "../../integration"
import type { Model } from "../../models-dev"
import { ProviderV2 } from "../../provider"
import * as Log from "../../util/log"
import {
  BASE_URL,
  discoverModels,
  ENV_KEY,
  ENV_URL,
  FALLBACK_MODELS,
  PROVIDER_ID,
  type DiscoverOptions,
} from "./catalog"

const log = Log.create({ service: "fluence-provider" })
const providerID = ProviderV2.ID.make(PROVIDER_ID)

function released(date: string): number {
  const time = Date.parse(date)
  return Number.isFinite(time) ? time : 0
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function configuredKey(entries: readonly Config.Entry[]): string | undefined {
  let settingsKey: string | undefined
  let bodyKey: string | undefined
  for (const entry of entries) {
    if (entry.type !== "document") continue
    const item = entry.info.providers?.[PROVIDER_ID]
    if (!item) continue
    if (item.api !== undefined) {
      settingsKey = item.api.type === "aisdk" && item.api.settings ? text(item.api.settings.apiKey) : undefined
    }
    if (item.request?.body !== undefined && Object.hasOwn(item.request.body, "apiKey")) {
      bodyKey = text(item.request.body.apiKey)
    }
  }
  return bodyKey ?? settingsKey
}

/** Projects a parsed Fluence catalog model onto a v2 catalog model draft. */
export function applyModel(draft: ModelV2Info, model: Model): void {
  const vision = model.attachment === true || model.modalities?.input.includes("image") === true
  draft.name = model.name
  draft.family = model.family ?? ""
  // Leave model-level url unset so the catalog projects the provider url (which user config may override for inference).
  draft.api = { id: model.id, type: "aisdk", package: "@ai-sdk/openai-compatible" }
  draft.capabilities = {
    tools: model.tool_call,
    input: vision ? ["text", "image"] : ["text"],
    output: ["text"],
  }
  draft.time.released = released(model.release_date)
  draft.cost = [
    {
      input: model.cost?.input ?? 0,
      output: model.cost?.output ?? 0,
      cache: {
        read: model.cost?.cache_read ?? 0,
        write: model.cost?.cache_write ?? 0,
      },
    },
  ]
  draft.status = "active"
  draft.enabled = true
  draft.limit = {
    context: model.limit.context,
    output: model.limit.output,
  }
}

/**
 * v2 Fluence provider plugin. Registers the `fluence` integration (API key or
 * FLUENCE_API_KEY) and populates the catalog from the shared Fluence parser.
 * Automatic discovery resolves keys in `stored credential > FLUENCE_API_KEY > config apiKey`
 * order (matching SessionRunnerModel), ignores config-supplied `providers.fluence.env`
 * names, and only sends credentials to the default or FLUENCE_BASE_URL endpoint.
 */
export function makeFluencePlugin(overrides?: Pick<DiscoverOptions, "baseUrl" | "now" | "cache" | "fetch">) {
  return define({
    id: PROVIDER_ID,
    effect: Effect.fn(function* (ctx) {
      const events = yield* EventV2.Service
      const configOpt = yield* Effect.serviceOption(Config.Service)

      yield* ctx.integration.transform((integrations) => {
        integrations.update(PROVIDER_ID, (integration) => (integration.name = "Fluence"))
        integrations.method.update({ integrationID: PROVIDER_ID, method: { type: "key" } })
        integrations.method.update({ integrationID: PROVIDER_ID, method: { type: "env", names: [ENV_KEY] } })
      })

      yield* ctx.catalog.transform(
        Effect.fn(function* (catalog) {
          const existing = catalog.provider.get(providerID)
          const envUrl = text(process.env[ENV_URL])
          const url = overrides?.baseUrl ?? envUrl ?? BASE_URL
          const configKey = Option.isSome(configOpt)
            ? yield* configOpt.value.entries().pipe(
                Effect.map(configuredKey),
                Effect.catch(() => Effect.succeed(undefined)),
              )
            : undefined
          const credential = yield* Effect.gen(function* () {
            const connection = yield* ctx.integration.connection.active(PROVIDER_ID)
            return connection?.type === "credential" ? yield* ctx.integration.connection.resolve(connection) : undefined
          }).pipe(Effect.catch(() => Effect.succeed(undefined)))
          const storedKey = credential?.type === "key" ? text(credential.key) : undefined
          const key = storedKey ?? text(process.env[ENV_KEY]) ?? configKey

          const discovered = key
            ? yield* Effect.tryPromise(() => discoverModels({ ...overrides, apiKey: key, baseUrl: url })).pipe(
                Effect.catch((error) =>
                  Effect.sync(() => {
                    log.warn("Fluence model discovery failed; using fallback catalog", { error: String(error) })
                    return FALLBACK_MODELS
                  }),
                ),
              )
            : FALLBACK_MODELS
          const models = Object.keys(discovered).length > 0 ? discovered : FALLBACK_MODELS

          catalog.provider.update(providerID, (provider) => {
            provider.name = "Fluence"
            provider.api = { type: "aisdk", package: "@ai-sdk/openai-compatible", url }
          })

          const ids = new Set(Object.keys(models))
          for (const model of existing?.models.values() ?? []) {
            if (!ids.has(model.id)) catalog.model.remove(providerID, model.id)
          }
          for (const model of Object.values(models)) {
            catalog.model.update(providerID, model.id, (draft) => applyModel(draft, model))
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

export const FluencePlugin = makeFluencePlugin()
