import { isDeepStrictEqual } from "node:util"
import { createManagedKilo, fetchKiloModels } from "@kilocode/kilo-gateway"
import { APICallError } from "ai"
import type { Model } from "@/provider/provider"
import type { Provider } from "@/provider/models"
import { environment, GatewayReauthorizationRequired, managedGatewayBase } from "../account/uts"
import { serveAccount } from "../account/serve"
import { buildTimeoutSignal, requestTimeout, wrapFirstByte } from "./provider"

const CATALOG_TTL_MS = 60_000
export type ManagedCatalog = { status: "managed"; stamp: string; models: Provider["models"] }

type CatalogResult = ManagedCatalog | { status: "unavailable"; message: string }
let catalog: { stamp: string; expires: number; pending: Promise<CatalogResult | undefined> } | undefined
let previous: ManagedCatalog | undefined
const versions = new WeakMap<Model, string>()

export function gatewayBase() {
  return managedGatewayBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT))
}

export function invalidateCatalog() {
  catalog = undefined
  previous = undefined
}

export async function readCatalog(): Promise<CatalogResult | undefined> {
  const { state } = await serveAccount.read()
  if (state.state !== "signed_in" || state.version === undefined) {
    invalidateCatalog()
    return undefined
  }
  const stamp = state.version
  if (catalog?.stamp === stamp && catalog.expires > Date.now()) return catalog.pending
  const pending = fetchKiloModels({
    managed: { baseURL: gatewayBase(), fetch: (url, init) => serveAccount.gateway(stamp, url, init) },
  }).then(
    async ({ models, error }): Promise<CatalogResult | undefined> => {
      const { state: current } = await serveAccount.read()
      if (current.state !== "signed_in" || current.version !== stamp || catalog?.pending !== pending) return undefined
      if (error) return { status: "unavailable", message: "The managed Kilo model catalog is unavailable." }
      if (previous?.stamp === stamp && isDeepStrictEqual(previous.models, models)) return previous
      return (previous = { status: "managed", stamp, models })
    },
    (error: unknown): CatalogResult => ({
      status: "unavailable",
      message:
        error instanceof GatewayReauthorizationRequired
          ? error.message
          : "The managed Kilo model catalog is unavailable.",
    }),
  )
  const entry = { stamp, expires: Date.now() + CATALOG_TTL_MS, pending }
  catalog = entry
  void pending.then(
    (value) => {
      if (value?.status !== "managed" && catalog === entry) entry.expires = Date.now() + 1_000
    },
    () => {
      if (catalog === entry) catalog = undefined
    },
  )
  return pending
}

export function recordModel(model: Model, version: string) {
  versions.set(model, version)
}

/** The verified account projection a catalog model was recorded under, if any. */
export function modelVersion(model: Model) {
  return versions.get(model)
}

export function languageModel(model: Model, denyTraining: boolean, options: Record<string, unknown> = model.options) {
  const stamp = versions.get(model)
  if (stamp === undefined) throw new Error("Select a Kilo model from the signed-in account’s catalog.")
  const gateway = createManagedKilo({
    baseURL: gatewayBase(),
    dataCollection:
      denyTraining || process.env.KILO_DATA_COLLECTION === "deny"
        ? "deny"
        : process.env.KILO_DATA_COLLECTION === "allow"
          ? "allow"
          : undefined,
    fetch: async (input, init) => {
      const req = new Request(input, init)
      // Preserve the non-managed request guards: one configured deadline bounds the connection phase, then the
      // remaining deadline bounds the first response byte. They are combined with the caller's cancellation.
      const timeout = buildTimeoutSignal(options)
      const deadlineMs = requestTimeout(options)
      const firstByte = deadlineMs === undefined ? undefined : new AbortController()
      const signals = [req.signal, timeout.signal, firstByte?.signal].filter(
        (signal): signal is AbortSignal => signal !== undefined,
      )
      const signal = signals.length === 1 ? signals[0]! : AbortSignal.any(signals)
      const guarded = () => timeout.signal?.aborted === true || firstByte?.signal.aborted === true
      try {
        const response = await serveAccount.gateway(stamp, req.url, {
          method: req.method,
          body: req.body,
          headers: req.headers,
          signal,
        })
        timeout.clear()
        const remaining = deadlineMs === undefined ? undefined : deadlineMs - Date.now()
        return remaining !== undefined && firstByte ? wrapFirstByte(response, Math.max(remaining, 1), firstByte) : response
      } catch (cause) {
        timeout.clear()
        if (req.signal.aborted || guarded()) throw cause
        throw new APICallError({
          message:
            cause instanceof GatewayReauthorizationRequired
              ? cause.message
              : "Kilo Gateway is unavailable for this sign-in. Check your account and try again.",
          url: req.url,
          requestBodyValues: undefined,
          isRetryable: false,
        })
      }
    },
  })
  const language =
    model.ai_sdk_provider === "anthropic"
      ? gateway.anthropic(model.api.id)
      : model.ai_sdk_provider === "openai"
        ? gateway.openai(model.api.id)
        : model.ai_sdk_provider === "openai-compatible"
          ? gateway.openaiCompatible(model.api.id)
          : gateway.languageModel(model.api.id)
  if (typeof language === "string" || language.specificationVersion !== "v3") {
    throw new Error("Kilo Gateway returned an unsupported language model.")
  }
  return language
}
