import { createHash } from "node:crypto"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { createManagedKilo, fetchKiloModels } from "@kilocode/kilo-gateway"
import { Provider as CatalogProvider } from "@opencode-ai/core/models-dev"
import { APICallError } from "ai"
import { Option, Schema } from "effect"
import type { Model } from "@/provider/provider"
import type { Provider } from "@/provider/models"
import {
  AccountError,
  environment,
  GatewayReauthorizationRequired,
  issuerRefusal,
  managedGatewayBase,
} from "../account/uts"
import { fileCredentials, privateDirectory } from "../account/file"
import { accountLocation } from "../account/local"
import { serveAccount } from "../account/serve"
import { retryable } from "./catalog-recovery"
import { buildTimeoutSignal, requestTimeout, wrapFirstByte } from "./provider"

const CATALOG_TTL_MS = 60_000
// While the Gateway is failing, the last valid catalog keeps serving and a refresh retries on this interval.
const STALE_RETRY_MS = 30_000
const MAX_CATALOG_BYTES = 4 * 1024 * 1024
export type ManagedCatalog = { status: "managed"; stamp: string; models: Provider["models"] }

type CatalogResult = ManagedCatalog | { status: "unavailable"; message: string }
type Identity = { subject: string; organization: string | null }
let catalog: { key: string; expires: number; pending: Promise<CatalogResult | undefined> } | undefined
// The last valid catalog and the account and organization it belongs to.
let previous: { scope: string; catalog: ManagedCatalog } | undefined
const stale = new WeakSet<ManagedCatalog>()
const versions = new WeakMap<Model, string>()
const parseJson = Schema.decodeUnknownOption(Schema.UnknownFromJsonString)
const decodeSnapshot = Schema.decodeUnknownOption(Schema.Struct({ models: CatalogProvider.fields.models }))

export function gatewayBase() {
  return managedGatewayBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT))
}

export function invalidateCatalog() {
  catalog = undefined
  previous = undefined
}

/** The owner-only snapshot of the last valid catalog for one environment, account, and organization. */
function snapshot(identity: Identity) {
  const { dir, env } = accountLocation()
  const root = join(dir, "catalog")
  const key = createHash("sha256")
    .update(JSON.stringify([env, identity.subject, identity.organization]))
    .digest("base64url")
  return { root, file: fileCredentials(root, { name: (_env, name) => name + ".json", max: MAX_CATALOG_BYTES })(env, key) }
}

async function saveSnapshot(identity: Identity, models: Provider["models"]) {
  const { root, file } = snapshot(identity)
  await privateDirectory(root)
  await file.write(JSON.stringify({ models }))
}

async function loadSnapshot(identity: Identity) {
  const raw = await snapshot(identity).file.read()
  if (raw === undefined) return undefined
  // Kilo models carry runtime fields beyond the shared catalog schema (options, variants, BYOK and routing data).
  return Option.getOrUndefined(
    Option.flatMap(parseJson(raw), (value) => decodeSnapshot(value, { onExcessProperty: "preserve" })),
  )?.models
}

// A refresh that failed for a reason that can pass: the network, a timeout, throttling, or a Gateway 5xx. An issuer
// refusal of the Gateway credential is not one.
function transient(error: unknown) {
  if (error instanceof GatewayReauthorizationRequired || issuerRefusal(error) !== undefined) return false
  if (error instanceof AccountError) return ["unavailable", "rate_limited", "account_busy"].includes(error.reason)
  if (error instanceof TypeError) return true
  // A DOMException from another realm can fail `instanceof Error`, so the timeout is recognized by its name.
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  )
}

async function lastValid(stamp: string, scope: string, identity: Identity | undefined) {
  const models =
    previous?.scope === scope
      ? previous.catalog.models
      : identity && (await loadSnapshot(identity).catch(() => undefined))
  if (!models) return undefined
  const result: ManagedCatalog = { status: "managed", stamp, models }
  stale.add(result)
  return result
}

export async function readCatalog(): Promise<CatalogResult | undefined> {
  const { state } = await serveAccount.read()
  if (state.state !== "signed_in" || state.version === undefined) {
    invalidateCatalog()
    return undefined
  }
  const stamp = state.version
  const identity = serveAccount.identity(stamp)
  // A catalog belongs to the account and organization it was fetched for; the stamp also moves with store writes.
  const scope = identity ? JSON.stringify([identity.subject, identity.organization]) : stamp
  const key = stamp + "\n" + scope
  if (catalog?.key === key && catalog.expires > Date.now()) return catalog.pending
  const unavailable = (error?: unknown): CatalogResult => ({
    status: "unavailable",
    message:
      error instanceof GatewayReauthorizationRequired ? error.message : "The managed Kilo model catalog is unavailable.",
  })
  // A fetch superseded by an account, organization, or reload change publishes nothing, not even a fallback.
  // A transient account-read failure is not a supersession, so the stale-catalog fallback still applies.
  const superseded = async () => {
    if (catalog?.pending !== pending) return true
    const { state: current } = await serveAccount.read()
    if (catalog?.pending !== pending) return true
    if (current.state === "failed" && ["unavailable", "rate_limited", "account_busy"].includes(current.reason))
      return false
    return current.state !== "signed_in" || current.version !== stamp
  }
  const pending = fetchKiloModels({
    managed: { baseURL: gatewayBase(), fetch: (url, init) => serveAccount.gateway(stamp, url, init) },
  }).then(
    async (result): Promise<CatalogResult | undefined> => {
      if (await superseded()) return undefined
      if (result.error) {
        const fallback = retryable(result) ? await lastValid(stamp, scope, identity) : undefined
        if (catalog?.pending !== pending) return undefined
        return fallback || unavailable()
      }
      const known = previous?.scope === scope ? previous.catalog : undefined
      if (known?.stamp === stamp && isDeepStrictEqual(known.models, result.models)) return known
      const next: ManagedCatalog = { status: "managed", stamp, models: result.models }
      previous = { scope, catalog: next }
      if (identity && !isDeepStrictEqual(known?.models, result.models))
        await saveSnapshot(identity, result.models).catch(() => undefined)
      return catalog?.pending === pending ? next : undefined
    },
    async (error: unknown): Promise<CatalogResult | undefined> => {
      if (await superseded()) return undefined
      const fallback = transient(error) ? await lastValid(stamp, scope, identity) : undefined
      if (catalog?.pending !== pending) return undefined
      return fallback || unavailable(error)
    },
  )
  const entry = { key, expires: Date.now() + CATALOG_TTL_MS, pending }
  catalog = entry
  void pending.then(
    (value) => {
      if (catalog !== entry) return
      if (value?.status !== "managed") entry.expires = Date.now() + 1_000
      else if (stale.has(value)) {
        // Keep the user's models while the Gateway recovers, and refresh again in the background.
        entry.expires = Date.now() + STALE_RETRY_MS
        setTimeout(() => void readCatalog().catch(() => undefined), STALE_RETRY_MS).unref()
      }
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
