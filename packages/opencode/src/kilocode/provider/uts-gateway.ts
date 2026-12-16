import { createHash } from "node:crypto"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { createManagedKilo, fetchKiloModels, type KiloModelsResult } from "@kilocode/kilo-gateway"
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
import type { AccountState } from "../account/wire"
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
export type AnonymousCatalog = { status: "anonymous"; models: Provider["models"] }
export type CatalogFailure = {
  kind: "unauthorized" | "unauthenticated" | "network" | "schema" | "http"
  status?: number
}

type CatalogResult =
  | ManagedCatalog
  | AnonymousCatalog
  | { status: "unavailable"; message: string; failure?: CatalogFailure }
type Identity = { subject: string; organization: string | null }
type Provenance = { kind: "managed"; stamp: string } | { kind: "anonymous" }
let catalog: { key: string; expires: number; pending: Promise<CatalogResult | undefined> } | undefined
// The last valid catalog and the account and organization it belongs to.
let previous: { scope: string; catalog: ManagedCatalog } | undefined
// The last valid public catalog fetched while signed out.
let anon: { base: string; catalog: AnonymousCatalog } | undefined
let problem: CatalogFailure | undefined
const stale = new WeakSet<ManagedCatalog | AnonymousCatalog>()
const provenance = new WeakMap<Model, Provenance>()
const parseJson = Schema.decodeUnknownOption(Schema.UnknownFromJsonString)
const decodeSnapshot = Schema.decodeUnknownOption(Schema.Struct({ models: CatalogProvider.fields.models }))

export function gatewayBase() {
  return managedGatewayBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT))
}

export function catalogFailure() {
  return problem
}

export function invalidateCatalog() {
  catalog = undefined
  previous = undefined
  anon = undefined
  problem = undefined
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

function failure(error: NonNullable<KiloModelsResult["error"]>): CatalogFailure {
  return {
    kind: error.kind,
    ...(error.status == null ? {} : { status: error.status }),
  }
}

function reason(error: unknown): CatalogFailure {
  if (error instanceof GatewayReauthorizationRequired || issuerRefusal(error) !== undefined)
    return { kind: "unauthorized" }
  return { kind: transient(error) ? "network" : "http" }
}

function blocked(state: AccountState): CatalogResult {
  if (state.state === "pending") {
    const failure: CatalogFailure = { kind: "unauthenticated" }
    problem = failure
    return { status: "unavailable", message: "Kilo sign-in is in progress.", failure }
  }
  if (state.state === "failed") {
    const auth = state.reason === "inactive" || state.reason === "reconnect_required"
    const failure: CatalogFailure = { kind: auth ? "unauthenticated" : "http" }
    problem = failure
    const message = auth
      ? "Your Kilo sign-in is inactive. Sign in again to use Kilo Gateway."
      : state.reason === "revocation_pending"
        ? "Kilo sign-out is still finishing. Try again in a moment."
        : "Kilo Gateway is unavailable for this account. Check your account and try again."
    return { status: "unavailable", message, failure }
  }
  const failure: CatalogFailure = { kind: "unauthenticated" }
  problem = failure
  return { status: "unavailable", message: "The managed Kilo model catalog is unavailable.", failure }
}

function schedule(entry: { key: string; expires: number; pending: Promise<CatalogResult | undefined> }) {
  void entry.pending.then(
    (value) => {
      if (catalog !== entry) return
      if (value?.status !== "managed" && value?.status !== "anonymous") {
        entry.expires = Date.now() + 1_000
        return
      }
      if (stale.has(value)) {
        // Keep the user's models while the Gateway recovers, and refresh again in the background.
        entry.expires = Date.now() + STALE_RETRY_MS
        setTimeout(() => void readCatalog().catch(() => undefined), STALE_RETRY_MS).unref()
      }
    },
    () => {
      if (catalog === entry) catalog = undefined
    },
  )
}

function anonymous(): Promise<CatalogResult | undefined> {
  // Never keep a signed-in account's catalog across sign-out.
  previous = undefined
  const base = gatewayBase()
  const key = "anonymous\n" + base
  if (catalog?.key === key && catalog.expires > Date.now()) return catalog.pending
  const fail = (failure: CatalogFailure): CatalogResult => {
    problem = failure
    return { status: "unavailable", message: "The Kilo model catalog is unavailable.", failure }
  }
  // Drop any in-flight anonymous catalog if an account starts signing in, signs in, or enters a failed state.
  const superseded = async () => {
    if (catalog?.pending !== pending) return true
    const { state } = await serveAccount.read()
    if (catalog?.pending !== pending) return true
    return state.state !== "signed_out"
  }
  const pending = fetchKiloModels({
    managed: { baseURL: base, fetch: (url, init) => fetch(url, { ...init, redirect: "error" }) },
  }).then(
    async (result): Promise<CatalogResult | undefined> => {
      if (await superseded()) return undefined
      if (result.error) {
        const fallback = retryable(result) && anon?.base === base ? anon.catalog : undefined
        if (catalog?.pending !== pending) return undefined
        if (fallback) {
          stale.add(fallback)
          problem = undefined
          return fallback
        }
        return fail(failure(result.error))
      }
      const known = anon?.base === base ? anon.catalog : undefined
      if (known && isDeepStrictEqual(known.models, result.models)) {
        stale.delete(known)
        problem = undefined
        return known
      }
      const next: AnonymousCatalog = { status: "anonymous", models: result.models }
      anon = { base, catalog: next }
      problem = undefined
      return catalog?.pending === pending ? next : undefined
    },
    async (error: unknown): Promise<CatalogResult | undefined> => {
      if (await superseded()) return undefined
      const fallback = transient(error) && anon?.base === base ? anon.catalog : undefined
      if (catalog?.pending !== pending) return undefined
      if (fallback) {
        stale.add(fallback)
        problem = undefined
        return fallback
      }
      return fail(reason(error))
    },
  )
  const entry = { key, expires: Date.now() + CATALOG_TTL_MS, pending }
  catalog = entry
  schedule(entry)
  return pending
}

export async function readCatalog(): Promise<CatalogResult | undefined> {
  const { state } = await serveAccount.read()
  if (state.state === "signed_out") return anonymous()
  if (state.state !== "signed_in" || state.version === undefined) {
    invalidateCatalog()
    return blocked(state)
  }
  anon = undefined
  const stamp = state.version
  const identity = serveAccount.identity(stamp)
  // A catalog belongs to the account and organization it was fetched for; the stamp also moves with store writes.
  const scope = identity ? JSON.stringify([identity.subject, identity.organization]) : stamp
  const key = stamp + "\n" + scope
  if (catalog?.key === key && catalog.expires > Date.now()) return catalog.pending
  const unavailable = (failure: CatalogFailure, error?: unknown): CatalogResult => {
    problem = failure
    return {
      status: "unavailable",
      message:
        error instanceof GatewayReauthorizationRequired ? error.message : "The managed Kilo model catalog is unavailable.",
      failure,
    }
  }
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
        if (fallback) {
          problem = undefined
          return fallback
        }
        return unavailable(failure(result.error))
      }
      const known = previous?.scope === scope ? previous.catalog : undefined
      if (known && known.stamp === stamp && isDeepStrictEqual(known.models, result.models)) {
        stale.delete(known)
        problem = undefined
        return known
      }
      const next: ManagedCatalog = { status: "managed", stamp, models: result.models }
      previous = { scope, catalog: next }
      problem = undefined
      if (identity && !isDeepStrictEqual(known?.models, result.models))
        await saveSnapshot(identity, result.models).catch(() => undefined)
      return catalog?.pending === pending ? next : undefined
    },
    async (error: unknown): Promise<CatalogResult | undefined> => {
      if (await superseded()) return undefined
      const fallback = transient(error) ? await lastValid(stamp, scope, identity) : undefined
      if (catalog?.pending !== pending) return undefined
      if (fallback) {
        problem = undefined
        return fallback
      }
      return unavailable(reason(error), error)
    },
  )
  const entry = { key, expires: Date.now() + CATALOG_TTL_MS, pending }
  catalog = entry
  schedule(entry)
  return pending
}

export function recordModel(model: Model, version: string) {
  provenance.set(model, { kind: "managed", stamp: version })
}

export function recordAnonymous(model: Model) {
  provenance.set(model, { kind: "anonymous" })
}

/** The verified account projection a catalog model was recorded under, if any. */
export function modelVersion(model: Model) {
  const item = provenance.get(model)
  return item?.kind === "managed" ? item.stamp : undefined
}

function pinned(url: string, base: string) {
  try {
    const target = new URL(url)
    const root = new URL(base.replace(/\/+$/, "") + "/")
    return target.origin === root.origin && target.pathname.startsWith(root.pathname)
  } catch {
    return false
  }
}

export function languageModel(model: Model, denyTraining: boolean, options: Record<string, unknown> = model.options) {
  const source = provenance.get(model)
  if (source === undefined) throw new Error("Select a Kilo model from the active Kilo catalog.")
  const base = gatewayBase()
  const gateway = createManagedKilo({
    baseURL: base,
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
      if (source.kind === "anonymous") {
        if (!pinned(req.url, base)) {
          timeout.clear()
          throw new APICallError({
            message: "Kilo Gateway request targeted an unexpected endpoint.",
            url: req.url,
            requestBodyValues: undefined,
            isRetryable: false,
          })
        }
        const account = await serveAccount.read().catch(() => undefined)
        if (req.signal.aborted || guarded()) {
          timeout.clear()
          throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError")
        }
        if (account?.state.state !== "signed_out") {
          timeout.clear()
          throw new APICallError({
            message:
              account?.state.state === "signed_in"
                ? "Your Kilo account changed since this model was selected. Retry with your signed-in account."
                : "Kilo Gateway is unavailable for this account state. Check your account and try again.",
            url: req.url,
            requestBodyValues: undefined,
            isRetryable: false,
          })
        }
        const headers = new Headers(req.headers)
        headers.delete("x-kilocode-organizationid")
        headers.set("authorization", "Bearer anonymous")
        if (headers.has("x-api-key")) headers.set("x-api-key", "anonymous")
        try {
          const response = await fetch(req.url, {
            method: req.method,
            body: req.body,
            headers,
            redirect: "error",
            signal,
          })
          timeout.clear()
          const remaining = deadlineMs === undefined ? undefined : deadlineMs - Date.now()
          return remaining !== undefined && firstByte
            ? wrapFirstByte(response, Math.max(remaining, 1), firstByte)
            : response
        } catch (cause) {
          timeout.clear()
          throw cause
        }
      }
      try {
        const response = await serveAccount.gateway(source.stamp, req.url, {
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
