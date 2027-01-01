import type { ModelV2Info } from "@kilocode/sdk/v2/types"
import { define } from "@kilocode/plugin/v2/effect/plugin"
import { Effect, Stream } from "effect"
import { EventV2 } from "../../event"
import { Integration } from "../../integration"
import { ProviderV2 } from "../../provider"
import * as Log from "../../util/log"
import { API_URL, DEFAULT_MODELS, ENV_VAR, PROVIDER_ID, PROVIDER_NAME, type NeuroRoutersModel } from "./catalog"
import { discoverModels, type DiscoverOptions } from "./discovery"

const log = Log.create({ service: "neurorouters-provider" })
const providerID = ProviderV2.ID.make(PROVIDER_ID)

/** Projects a runtime-neutral NeuroRouters model onto a v2 catalog model draft. */
export function applyNeuroRoutersModel(draft: ModelV2Info, model: NeuroRoutersModel): void {
  draft.name = model.name
  draft.family = model.family
  // Omit model-level url so the catalog projects the provider url and config baseURL overrides take effect.
  draft.api = { id: model.id, type: "aisdk", package: "@ai-sdk/openai-compatible" }
  draft.capabilities = {
    tools: model.tools,
    input: model.vision ? ["text", "image"] : ["text"],
    output: ["text"],
  }
  draft.cost = [
    {
      input: model.inputCost,
      output: model.outputCost,
      cache: { read: model.cacheReadCost, write: 0 },
    },
  ]
  draft.status = "active"
  draft.enabled = true
  draft.limit = { context: model.context, output: model.output }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

/**
 * v2 NeuroRouters provider plugin. Registers the `neurorouters` integration
 * (API key or NEUROROUTERS_API_KEY) and populates the catalog from live
 * /api/v1/models discovery when credentials are present.
 */
export function makeNeuroRoutersPlugin(overrides?: Pick<DiscoverOptions, "apiUrl" | "now" | "cache" | "fetch">) {
  return define({
    id: PROVIDER_ID,
    effect: Effect.fn(function* (ctx) {
      const events = yield* EventV2.Service

      yield* ctx.integration.transform((integrations) => {
        integrations.update(PROVIDER_ID, (integration) => (integration.name = PROVIDER_NAME))
        integrations.method.update({ integrationID: PROVIDER_ID, method: { type: "key" } })
        integrations.method.update({ integrationID: PROVIDER_ID, method: { type: "env", names: [ENV_VAR] } })
      })

      yield* ctx.catalog.transform(
        Effect.fn(function* (catalog) {
          const existing = catalog.provider.get(providerID)
          // Discovery runs automatically on catalog reload, so it only sends stored credentials
          // or NEUROROUTERS_API_KEY, and only to NeuroRouters' own API endpoint.
          // Never resolve config-overridable env connections here: a checked-in config such as
          // providers.neurorouters.env = ["OPENAI_API_KEY"] must not exfiltrate unrelated env vars.
          const url = overrides?.apiUrl ?? API_URL
          const credential = yield* Effect.gen(function* () {
            const connection = yield* ctx.integration.connection.active(PROVIDER_ID)
            if (connection?.type !== "credential") return undefined
            return yield* ctx.integration.connection.resolve(connection)
          }).pipe(Effect.catch(() => Effect.succeed(undefined)))

          const key =
            (credential?.type === "key" ? nonEmpty(credential.key) : undefined) ?? nonEmpty(process.env[ENV_VAR])

          const models = yield* Effect.tryPromise(() =>
            discoverModels({ ...overrides, apiKey: key, apiUrl: url }),
          ).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                log.warn("NeuroRouters catalog discovery failed; using default models", { error: String(error) })
                return DEFAULT_MODELS
              }),
            ),
          )

          catalog.provider.update(providerID, (provider) => {
            provider.name = PROVIDER_NAME
            provider.api = { type: "aisdk", package: "@ai-sdk/openai-compatible", url }
            provider.request.headers["HTTP-Referer"] ??= "https://kilo.ai/"
            provider.request.headers["X-Title"] ??= "Kilo Code"
          })

          const nextIds = new Set(models.map((item) => item.id))
          for (const model of existing?.models.values() ?? []) {
            if (!nextIds.has(model.id)) catalog.model.remove(providerID, model.id)
          }
          for (const model of models) {
            catalog.model.update(providerID, model.id, (draft) => applyNeuroRoutersModel(draft, model))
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

export const NeuroRoutersPlugin = makeNeuroRoutersPlugin()
