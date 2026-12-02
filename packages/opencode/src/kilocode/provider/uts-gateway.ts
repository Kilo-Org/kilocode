import { createManagedKilo, fetchKiloModels, HEADER_ORGANIZATIONID } from "@kilocode/kilo-gateway"
import { APICallError } from "ai"
import type { Model } from "@/provider/provider"
import type { Provider } from "@/provider/models"
import { environment, managedGatewayBase } from "../account/uts"
import { serveAccount } from "../account/serve"

const CATALOG_TTL_MS = 60_000
export type ManagedCatalog = { status: "managed"; stamp: string; models: Provider["models"] }

let catalog: { stamp: string; expires: number; pending: Promise<ManagedCatalog | undefined> } | undefined
const versions = new WeakMap<Model, string>()

export function gatewayBase() {
  return managedGatewayBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT))
}

export async function readCatalog(): Promise<ManagedCatalog | undefined> {
  const { state } = await serveAccount.read()
  if (state.state !== "signed_in" || state.version === undefined) {
    catalog = undefined
    return undefined
  }
  const stamp = state.version
  if (catalog?.stamp === stamp && catalog.expires > Date.now()) return catalog.pending
  const pending = fetchKiloModels({
    managed: { baseURL: gatewayBase(), fetch: (url, init) => serveAccount.gateway(stamp, url, init) },
  }).then(async ({ models, error }) => {
    const { state: current } = await serveAccount.read()
    if (error || current.state !== "signed_in" || current.version !== stamp) return undefined
    return { status: "managed" as const, stamp, models }
  })
  const entry = { stamp, expires: Date.now() + CATALOG_TTL_MS, pending }
  catalog = entry
  void pending.then(
    (value) => {
      if (!value && catalog === entry) entry.expires = Date.now() + 1_000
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

export function languageModel(model: Model, denyTraining: boolean) {
  const stamp = versions.get(model)
  if (stamp === undefined) throw new Error("Select a Kilo model from the signed-in account’s catalog.")
  const gateway = createManagedKilo({
    baseURL: gatewayBase(),
    dataCollection: denyTraining ? "deny" : undefined,
    fetch: async (input, init) => {
      const req = new Request(input, init)
      req.headers.delete(HEADER_ORGANIZATIONID)
      try {
        return await serveAccount.gateway(stamp, req.url, {
          method: req.method,
          body: req.body,
          headers: req.headers,
          signal: req.signal,
        })
      } catch (cause) {
        if (req.signal.aborted) throw cause
        throw new APICallError({
          message: "Kilo Gateway is unavailable for this sign-in. Check your account and try again.",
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
