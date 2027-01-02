import { createHash } from "node:crypto"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import {
  createManagedKilo,
  fetchKiloModels,
  HEADER_ORGANIZATIONID,
  type KiloModelsResult,
} from "@kilocode/kilo-gateway"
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
import { waitForAccount } from "../account/wait"
import { MAX_RETRY_AFTER_SECONDS, type AccountState } from "../account/wire"
import { fileCredentials, privateDirectory } from "../account/file"
import { accountLocation, localAccountVersion } from "../account/local"
import { serveAccount, type AccountRead } from "../account/serve"
import { resolveScope, type ScopeProvider } from "./catalog"
import { retryable } from "./catalog-recovery"
import { buildTimeoutSignal, requestTimeout, wrapFirstByte } from "./provider"
import { messages as keyMessages, refusal, resolveKey, type Resolved } from "./static-key"

const CATALOG_TTL_MS = 60_000
// While the Gateway is failing, the last valid catalog keeps serving and a refresh retries on this interval.
const STALE_RETRY_MS = 30_000
const MAX_CATALOG_BYTES = 4 * 1024 * 1024
const ANON_HEADERS: Record<string, true> = {
  accept: true,
  "accept-encoding": true,
  "anthropic-beta": true,
  "anthropic-version": true,
  "content-type": true,
  "http-referer": true,
  "openai-beta": true,
  "user-agent": true,
  "x-kilo-session-id": true,
  "x-kilocode-editorname": true,
  "x-kilocode-feature": true,
  "x-kilocode-machineid": true,
  "x-kilocode-mode": true,
  "x-kilocode-parent-taskid": true,
  "x-kilocode-projectid": true,
  "x-kilocode-taskid": true,
  "x-kilocode-tester": true,
  "x-opencode-session": true,
  "x-source": true,
  "x-title": true,
}
export type ManagedCatalog = { status: "managed"; stamp: string; models: Provider["models"] }
export type AnonymousCatalog = { status: "anonymous"; models: Provider["models"] }
export type CatalogFailure = {
  kind: "unauthorized" | "unauthenticated" | "network" | "schema" | "http"
  status?: number
  /** Set when KILO_API_KEY caused the failure: signing in cannot fix it while the key is set. */
  credential?: "key"
}

type CatalogResult =
  | ManagedCatalog
  | AnonymousCatalog
  | { status: "unavailable"; message: string; failure?: CatalogFailure }
type Entry = { key: string; expires: number; retry?: number; pending: Promise<CatalogResult | undefined> }
type Identity = { subject: string; organization: string | null }
type Provenance = { kind: "managed"; stamp: string } | { kind: "anonymous" } | { kind: "static"; stamp: string }
type Keyed = Extract<Resolved, { kind: "key" | "proxy" }>
let catalog: Entry | undefined
let timer: NodeJS.Timeout | undefined
// The last valid catalog and the account and organization it belongs to.
let previous: { scope: string; catalog: ManagedCatalog } | undefined
// The last valid public catalog fetched while signed out.
let anon: { base: string; catalog: AnonymousCatalog } | undefined
// The last catalog KILO_API_KEY served, by key stamp: kept through transient refresh failures, never through a refusal.
let keyed: { stamp: string; catalog: ManagedCatalog } | undefined
// The KILO_API_KEY catalog entry and its refresh timer, kept apart from the signed-in catalog so neither evicts the other.
let keyEntry: Entry | undefined
let keyTimer: NodeJS.Timeout | undefined

function clearKey() {
  if (keyTimer !== undefined) clearTimeout(keyTimer)
  keyTimer = undefined
  keyEntry = undefined
  keyed = undefined
}
const stale = new WeakSet<ManagedCatalog | AnonymousCatalog>()
const provenance = new WeakMap<object, Provenance>()
// Snapshot keys whose on-disk file may still hold pre-refusal models, keyed by monotonic refusal generation.
const untrustedDisk = new Map<string, number>()
let refusalGen = 0
const snapshotOps = new Map<string, Promise<void>>()
const parseJson = Schema.decodeUnknownOption(Schema.UnknownFromJsonString)
const decodeSnapshot = Schema.decodeUnknownOption(Schema.Struct({ models: CatalogProvider.fields.models }))

function clearTimer() {
  if (timer === undefined) return
  clearTimeout(timer)
  timer = undefined
}

function storeVersion() {
  try {
    return localAccountVersion()
  } catch {
    return Symbol("unavailable")
  }
}

export function gatewayBase() {
  return managedGatewayBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT))
}

export function invalidateCatalog() {
  clearTimer()
  catalog = undefined
  previous = undefined
  anon = undefined
  clearKey()
}

// Forget the signed-in and anonymous catalogs only; the KILO_API_KEY catalog is separate.
function invalidateManaged() {
  clearTimer()
  catalog = undefined
  previous = undefined
  anon = undefined
}

function snapshotKey(identity: Identity) {
  const { dir, env } = accountLocation()
  return JSON.stringify([dir, env, identity.subject, identity.organization])
}

function enqueueSnapshot(identity: Identity, run: () => Promise<void>, entry?: Entry) {
  const key = snapshotKey(identity)
  const prior = snapshotOps.get(key) ?? Promise.resolve()
  const next = prior.then(async () => {
    if (entry !== undefined && catalog !== entry) return
    await run()
  })
  const settled = next.then(
    () => undefined,
    () => undefined,
  )
  snapshotOps.set(key, settled)
  void settled.finally(() => {
    if (snapshotOps.get(key) === settled) snapshotOps.delete(key)
  })
  return next
}

/** The owner-only snapshot of the last valid catalog for one environment, account, and organization. */
function snapshot(identity: Identity) {
  const { dir, env } = accountLocation()
  const root = join(dir, "catalog")
  const key = createHash("sha256")
    .update(JSON.stringify([env, identity.subject, identity.organization]))
    .digest("base64url")
  return {
    root,
    file: fileCredentials(root, { name: (_env, name) => name + ".json", max: MAX_CATALOG_BYTES })(env, key),
  }
}

async function saveSnapshot(identity: Identity, models: Provider["models"], entry: Entry) {
  const key = snapshotKey(identity)
  const gen = untrustedDisk.get(key)
  await enqueueSnapshot(
    identity,
    async () => {
      const { root, file } = snapshot(identity)
      await privateDirectory(root)
      await file.write(JSON.stringify({ models }))
      if (catalog === entry && gen !== undefined && untrustedDisk.get(key) === gen) untrustedDisk.delete(key)
    },
    entry,
  )
}

async function loadSnapshot(identity: Identity) {
  const key = snapshotKey(identity)
  while (true) {
    const pending = snapshotOps.get(key)
    if (!pending) break
    await pending
  }
  if (untrustedDisk.has(key)) return undefined
  const raw = await snapshot(identity).file.read()
  if (raw === undefined) return undefined
  // Kilo models carry runtime fields beyond the shared catalog schema (options, variants, BYOK and routing data).
  return Option.getOrUndefined(
    Option.flatMap(parseJson(raw), (value) => decodeSnapshot(value, { onExcessProperty: "preserve" })),
  )?.models
}

async function clearSnapshot(identity: Identity) {
  const key = snapshotKey(identity)
  const gen = ++refusalGen
  untrustedDisk.set(key, gen)
  // Run refusal-triggered deletes unconditionally in FIFO order behind prior ops so reload/invalidation cannot
  // leave a pre-refusal snapshot on disk; any newer saveSnapshot queued afterward executes after this clear.
  await enqueueSnapshot(identity, async () => {
    try {
      await snapshot(identity).file.clear()
      if (untrustedDisk.get(key) === gen) untrustedDisk.delete(key)
    } catch {
      if ((untrustedDisk.get(key) ?? 0) < gen) untrustedDisk.set(key, gen)
    }
  })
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
      : identity && !untrustedDisk.has(snapshotKey(identity))
        ? await loadSnapshot(identity).catch(() => undefined)
        : undefined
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
  if (
    error instanceof GatewayReauthorizationRequired ||
    (error instanceof AccountError && error.reason === "organization_access_blocked") ||
    issuerRefusal(error) !== undefined
  )
    return { kind: "unauthorized" }
  return { kind: transient(error) ? "network" : "http" }
}

function blocked(state: AccountState): CatalogResult {
  if (state.state === "pending") {
    return { status: "unavailable", message: "Kilo sign-in is in progress.", failure: { kind: "unauthenticated" } }
  }
  if (state.state === "failed") {
    const auth = state.reason === "inactive" || state.reason === "reconnect_required"
    const message = auth
      ? "Your Kilo sign-in is inactive. Sign in again to use Kilo Gateway."
      : state.reason === "revocation_pending"
        ? "Kilo sign-out is still finishing. Try again in a moment."
        : "Kilo Gateway is unavailable for this account. Check your account and try again."
    return { status: "unavailable", message, failure: { kind: auth ? "unauthenticated" : "http" } }
  }
  return {
    status: "unavailable",
    message: "The managed Kilo model catalog is unavailable.",
    failure: { kind: "unauthenticated" },
  }
}

function orgRequired(
  provider?: ScopeProvider,
): { status: "unavailable"; message: string; failure: CatalogFailure } | undefined {
  const window = serveAccount.windowOrganization()
  if (window !== undefined && window !== null) {
    return {
      status: "unavailable",
      message: "Sign in to Kilo to use the configured organization.",
      failure: { kind: "unauthenticated" },
    }
  }
  const scope = resolveScope({ provider, env: process.env.KILO_ORG_ID })
  if (scope.kind === "personal") return undefined
  return {
    status: "unavailable",
    message: "Sign in to Kilo to use the configured organization.",
    failure: { kind: "unauthenticated" },
  }
}

function schedule(entry: Entry, provider?: ScopeProvider) {
  void entry.pending.then(
    (value) => {
      if (catalog !== entry) return
      const clamped =
        entry.retry === undefined ? undefined : Math.min(Math.max(entry.retry, 1), MAX_RETRY_AFTER_SECONDS)
      const wait = clamped === undefined ? undefined : clamped * 1_000
      if (value?.status !== "managed" && value?.status !== "anonymous") {
        entry.expires = Date.now() + (wait ?? 1_000)
        return
      }
      if (stale.has(value)) {
        // Keep the user's models while the Gateway recovers, and refresh again in the background.
        const delay = Math.max(STALE_RETRY_MS, wait ?? 0)
        entry.expires = Date.now() + delay
        clearTimer()
        timer = setTimeout(() => {
          if (catalog !== entry) return
          timer = undefined
          entry.expires = 0
          void readCatalog(provider).catch(() => undefined)
        }, delay)
        timer.unref()
      }
    },
    () => {
      if (catalog === entry) catalog = undefined
    },
  )
}

function anonymous(provider?: ScopeProvider): Promise<CatalogResult | undefined> {
  // Never keep a signed-in account's catalog across sign-out.
  previous = undefined
  const base = gatewayBase()
  const key = "anonymous\n" + base
  if (catalog?.key === key && catalog.expires > Date.now()) return catalog.pending
  const fail = (item: CatalogFailure): CatalogResult => ({
    status: "unavailable",
    message: "The Kilo model catalog is unavailable.",
    failure: item,
  })
  const entry: Entry = { key, expires: Date.now() + CATALOG_TTL_MS, pending: Promise.resolve(undefined) }
  // Drop any in-flight anonymous catalog if an account starts signing in, signs in, or enters a failed state.
  const superseded = async () => {
    if (catalog !== entry) return true
    const { state } = await serveAccount.read()
    if (catalog !== entry) return true
    return state.state !== "signed_out" || orgRequired(provider) !== undefined
  }
  const pending = fetchKiloModels({
    managed: {
      baseURL: base,
      // Buffer healthy bodies inside the fetch timeout so body stalls classify as timeout/network rather than schema.
      fetch: async (url, init) => {
        const res = await fetch(url, { ...init, redirect: "error" })
        if (!res.ok) return res
        const body = await res.text()
        return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
      },
    },
  }).then(
    async (result): Promise<CatalogResult | undefined> => {
      if (await superseded()) return undefined
      if (catalog !== entry) return undefined
      if (result.error) {
        entry.retry = result.error.retryAfter
        if (result.error.kind === "unauthorized") {
          anon = undefined
          return fail(failure(result.error))
        }
        const fallback = retryable(result) && anon?.base === base ? anon.catalog : undefined
        if (fallback) {
          stale.add(fallback)
          return fallback
        }
        return fail(failure(result.error))
      }
      const known = anon?.base === base ? anon.catalog : undefined
      if (known && isDeepStrictEqual(known.models, result.models)) {
        stale.delete(known)
        return known
      }
      const next: AnonymousCatalog = { status: "anonymous", models: result.models }
      anon = { base, catalog: next }
      return next
    },
    async (error: unknown): Promise<CatalogResult | undefined> => {
      if (await superseded()) return undefined
      if (catalog !== entry) return undefined
      const fallback = transient(error) && anon?.base === base ? anon.catalog : undefined
      if (fallback) {
        stale.add(fallback)
        return fallback
      }
      return fail(reason(error))
    },
  )
  entry.pending = pending
  clearTimer()
  catalog = entry
  schedule(entry, provider)
  return pending
}

// The stamp of a catalog fetched with KILO_API_KEY: gateway, key (by hash, never by value) and organization.
function keyStamp(key: Keyed) {
  return (
    "static:" +
    createHash("sha256")
      .update(JSON.stringify([key.base, key.value, process.env.KILO_ORG_ID?.trim() ?? ""]))
      .digest("base64url")
  )
}

// A refusal body that is not JSON carries no reason.
function parsed(body: string) {
  return Option.isSome(parseJson(body)) ? refusal(body) : undefined
}

// The key is the only credential on the request: SDK placeholders (`x-api-key: anonymous`) and other credential
// headers are dropped, and the organization header comes only from KILO_ORG_ID.
function keyHeaders(key: Keyed, input?: HeadersInit) {
  const headers = new Headers(input)
  for (const name of ["x-api-key", "proxy-authorization", "cookie", HEADER_ORGANIZATIONID]) headers.delete(name)
  headers.set("authorization", `Bearer ${key.value}`)
  const org = process.env.KILO_ORG_ID?.trim()
  if (org) headers.set(HEADER_ORGANIZATIONID, org)
  return headers
}

export type KeyGateway =
  | { kind: "key"; base: string; fetch: (url: string, init?: RequestInit) => Promise<Response> }
  | { kind: "refused"; message: string }

/**
 * The Kilo Gateway transport for a KILO_API_KEY run, for features beyond chat (images, transcription, embeddings).
 * Undefined when no key is set, so callers fall back to the saved login. A 401/403 throws the key's rejection message.
 */
export function keyGateway(): KeyGateway | undefined {
  const env = resolveKey()
  if (env.kind === "none") return undefined
  if (env.kind === "legacy" || env.kind === "invalid" || env.kind === "url")
    return { kind: "refused", message: keyMessages[env.kind] }
  const key = env
  return {
    kind: "key",
    base: key.base,
    fetch: async (url, init) => {
      if (!pinned(url, key.base)) throw new Error("Kilo Gateway request targeted an unexpected endpoint.")
      const response = await fetch(url, { ...init, headers: keyHeaders(key, init?.headers), redirect: "error" })
      if (response.status !== 401 && response.status !== 403) return response
      throw new KeyRejected(keyMessages.rejected(key.value, parsed(await response.text()), response.status))
    },
  }
}

/** A gateway refusal of KILO_API_KEY. Signing in cannot fix it while the key is set. */
export class KeyRejected extends Error {}

/**
 * The catalog for a run authenticated by KILO_API_KEY. No managed account state is read, and nothing falls back to the
 * managed login. A transient refresh failure serves the last catalog this same key fetched, marked stale.
 */
function keyCatalog(key: Keyed): Promise<CatalogResult | undefined> {
  const stamp = keyStamp(key)
  if (keyEntry && keyEntry.key !== stamp) clearKey()
  const known = () => {
    if (!keyed) return undefined
    stale.add(keyed.catalog)
    return keyed.catalog
  }
  if (keyEntry?.key === stamp && keyEntry.expires > Date.now()) return keyEntry.pending
  const entry: Entry = { key: stamp, expires: Date.now() + CATALOG_TTL_MS, pending: Promise.resolve(undefined) }
  const refused = { reason: undefined as string | undefined, status: undefined as number | undefined }
  const pending = fetchKiloModels({
    managed: {
      baseURL: key.base,
      fetch: async (url, init) => {
        const res = await fetch(url, { ...init, headers: keyHeaders(key, init.headers), redirect: "error" })
        if (res.status !== 401 && res.status !== 403) return res
        // A refusal counts even when its body cannot be read.
        refused.status = res.status
        refused.reason = parsed(await res.text().catch(() => ""))
        return new Response(null, { status: res.status, statusText: res.statusText })
      },
    },
  }).then(
    (result): CatalogResult | undefined => {
      if (keyEntry !== entry) return undefined
      if (!result.error) {
        if (keyed && isDeepStrictEqual(keyed.catalog.models, result.models)) {
          stale.delete(keyed.catalog)
          return keyed.catalog
        }
        const next: ManagedCatalog = { status: "managed", stamp, models: result.models }
        keyed = { stamp, catalog: next }
        return next
      }
      entry.retry = result.error.retryAfter
      if (result.error.kind === "unauthorized" || refused.status !== undefined) keyed = undefined
      const fallback = retryable(result) && refused.status === undefined ? known() : undefined
      if (fallback) return fallback
      return {
        status: "unavailable",
        message:
          result.error.kind === "unauthorized" || refused.status !== undefined
            ? keyMessages.rejected(key.value, refused.reason, refused.status)
            : "The Kilo model catalog is unavailable.",
        failure:
          result.error.kind === "unauthorized" || refused.status !== undefined
            ? { kind: "unauthorized", status: refused.status ?? result.error.status, credential: "key" }
            : failure(result.error),
      }
    },
    (error: unknown): CatalogResult | undefined => {
      if (keyEntry !== entry) return undefined
      if (refused.status !== undefined) {
        keyed = undefined
        return {
          status: "unavailable",
          message: keyMessages.rejected(key.value, refused.reason, refused.status),
          failure: { kind: "unauthorized", status: refused.status, credential: "key" },
        }
      }
      const fallback = transient(error) ? known() : undefined
      if (fallback) return fallback
      return { status: "unavailable", message: "The Kilo model catalog is unavailable.", failure: reason(error) }
    },
  )
  entry.pending = pending
  if (keyTimer !== undefined) clearTimeout(keyTimer)
  keyTimer = undefined
  keyEntry = entry
  void pending.then((value) => {
    if (keyEntry !== entry) return
    const retry = entry.retry === undefined ? undefined : Math.min(Math.max(entry.retry, 1), MAX_RETRY_AFTER_SECONDS)
    if (value?.status !== "managed") {
      entry.expires = Date.now() + (retry ?? 1) * 1_000
      return
    }
    if (!stale.has(value)) return
    // Keep the key's models while the gateway recovers, and refresh again in the background.
    entry.expires = Date.now() + Math.max(STALE_RETRY_MS, (retry ?? 0) * 1_000)
    keyTimer = setTimeout(
      () => {
        if (keyEntry !== entry) return
        keyTimer = undefined
        entry.expires = 0
        void readCatalog().catch(() => undefined)
      },
      Math.max(STALE_RETRY_MS, (retry ?? 0) * 1_000),
    )
    keyTimer.unref?.()
  })
  return pending
}

export async function readCatalog(provider?: ScopeProvider): Promise<CatalogResult | undefined> {
  // KILO_API_KEY, when set, is the only credential for the kilo provider.
  const env = resolveKey()
  if (env.kind === "legacy" || env.kind === "invalid" || env.kind === "url") {
    invalidateCatalog()
    return {
      status: "unavailable",
      message: keyMessages[env.kind],
      failure: { kind: "unauthenticated", credential: "key" },
    }
  }
  if (env.kind !== "none") return keyCatalog(env)
  return readManagedCatalog(provider)
}

/**
 * The signed-in account's catalog, ignoring KILO_API_KEY. For features that always run as the saved login, such as
 * Cloud Agents.
 */
export async function readManagedCatalog(provider?: ScopeProvider): Promise<CatalogResult | undefined> {
  const { state } = await serveAccount.read()
  if (state.state === "signed_out") {
    const restricted = orgRequired(provider)
    if (restricted) {
      // Invalidate process-wide cache for process-wide org constraints or stale signed-in entries,
      // but never cancel another personal workspace's public anonymous catalog.
      if (orgRequired() || !catalog?.key.startsWith("anonymous\n")) invalidateManaged()
      else previous = undefined
      return restricted
    }
    return anonymous(provider)
  }
  if (state.state !== "signed_in" || state.version === undefined) {
    invalidateManaged()
    return blocked(state)
  }
  anon = undefined
  const stamp = state.version
  const identity = serveAccount.identity(stamp)
  // A catalog belongs to the account and organization it was fetched for; the stamp also moves with store writes.
  const scope = identity ? JSON.stringify([identity.subject, identity.organization]) : stamp
  const key = stamp + "\n" + scope
  if (catalog?.key === key && catalog.expires > Date.now()) return catalog.pending
  const unavailable = (item: CatalogFailure, error?: unknown): CatalogResult => ({
    status: "unavailable",
    message:
      error instanceof GatewayReauthorizationRequired ||
      (error instanceof AccountError && error.reason === "organization_access_blocked")
        ? error.message
        : "The managed Kilo model catalog is unavailable.",
    failure: item,
  })
  const entry: Entry = { key, expires: Date.now() + CATALOG_TTL_MS, pending: Promise.resolve(undefined) }
  // A fetch superseded by an account, organization, or reload change publishes nothing, not even a fallback.
  // A transient account-read failure is not a supersession, so the stale-catalog fallback still applies.
  const superseded = async () => {
    if (catalog !== entry) return true
    const { state: current } = await serveAccount.read()
    if (catalog !== entry) return true
    if (current.state === "failed" && ["unavailable", "rate_limited", "account_busy"].includes(current.reason))
      return false
    return current.state !== "signed_in" || current.version !== stamp
  }
  const pending = fetchKiloModels({
    managed: { baseURL: gatewayBase(), fetch: (url, init) => serveAccount.gateway(stamp, url, init) },
  }).then(
    async (result): Promise<CatalogResult | undefined> => {
      if (await superseded()) return undefined
      if (catalog !== entry) return undefined
      if (result.error) {
        entry.retry = result.error.retryAfter
        if (result.error.kind === "unauthorized") {
          if (previous?.scope === scope) previous = undefined
          if (identity) await clearSnapshot(identity)
        }
        const fallback = retryable(result) ? await lastValid(stamp, scope, identity) : undefined
        if (catalog !== entry) return undefined
        return fallback || unavailable(failure(result.error))
      }
      const known = previous?.scope === scope ? previous.catalog : undefined
      const dirty = identity !== undefined && untrustedDisk.has(snapshotKey(identity))
      if (known && known.stamp === stamp && isDeepStrictEqual(known.models, result.models)) {
        stale.delete(known)
        if (dirty) await saveSnapshot(identity, result.models, entry).catch(() => undefined)
        return catalog === entry ? known : undefined
      }
      const next: ManagedCatalog = { status: "managed", stamp, models: result.models }
      previous = { scope, catalog: next }
      if (identity && (dirty || !isDeepStrictEqual(known?.models, result.models)))
        await saveSnapshot(identity, result.models, entry).catch(() => undefined)
      return catalog === entry ? next : undefined
    },
    async (error: unknown): Promise<CatalogResult | undefined> => {
      if (await superseded()) return undefined
      if (catalog !== entry) return undefined
      entry.retry = error instanceof AccountError ? error.retryAfterSeconds : undefined
      const item = reason(error)
      if (item.kind === "unauthorized") {
        if (previous?.scope === scope) previous = undefined
        if (identity) await clearSnapshot(identity)
      }
      const fallback = transient(error) ? await lastValid(stamp, scope, identity) : undefined
      if (catalog !== entry) return undefined
      return fallback || unavailable(item, error)
    },
  )
  entry.pending = pending
  clearTimer()
  catalog = entry
  schedule(entry, provider)
  return pending
}

export function recordModel(model: Model, version: string) {
  if (version.startsWith("static:")) {
    provenance.set(model, { kind: "static", stamp: version })
    return
  }
  provenance.set(model, { kind: "managed", stamp: version })
}

export function recordAnonymous(model: Model) {
  provenance.set(model, { kind: "anonymous" })
}

/** The verified account projection a catalog model was recorded under, if any. */
export function modelVersion(model: Model) {
  const item = provenance.get(model)
  return item?.kind === "managed" || item?.kind === "static" ? item.stamp : undefined
}

export function isAnonymous(model: object) {
  return provenance.get(model)?.kind === "anonymous"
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
  const key = source.kind === "static" ? resolveKey() : undefined
  const keyed = key?.kind === "key" || key?.kind === "proxy" ? key : undefined
  const base = keyed?.base ?? gatewayBase()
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
      const deadline = deadlineMs === undefined ? undefined : Date.now() + deadlineMs
      const firstByte = deadlineMs === undefined ? undefined : new AbortController()
      const signals = [req.signal, timeout.signal, firstByte?.signal].filter(
        (signal): signal is AbortSignal => signal !== undefined,
      )
      const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals)
      const guarded = () => timeout.signal?.aborted === true || firstByte?.signal.aborted === true
      if (source.kind === "static") {
        const fail = (message: string, status?: number) => {
          timeout.clear()
          return new APICallError({
            message,
            url: req.url,
            requestBodyValues: undefined,
            statusCode: status,
            isRetryable: false,
          })
        }
        // The key that built this catalog must still be the one in the environment.
        if (!keyed || keyStamp(keyed) !== source.stamp)
          throw fail("KILO_API_KEY or KILO_ORG_ID changed since this model was selected. Select the model again.")
        if (!pinned(req.url, base)) throw fail("Kilo Gateway request targeted an unexpected endpoint.")
        try {
          const init: RequestInit & { duplex?: "half"; timeout?: false } = {
            method: req.method,
            body: req.body,
            headers: keyHeaders(keyed, req.headers),
            redirect: "error",
            signal,
            timeout: false,
            ...(req.body ? { duplex: "half" } : {}),
          }
          const response = await fetch(req.url, init)
          if (response.status === 401 || response.status === 403) {
            // Still under the request deadline and cancellation: a stalled error body must not hang the turn.
            const reason = parsed(await response.text())
            throw fail(keyMessages.rejected(keyed.value, reason, response.status), response.status)
          }
          timeout.clear()
          const remaining = deadline === undefined ? undefined : deadline - Date.now()
          return remaining !== undefined && firstByte
            ? wrapFirstByte(response, Math.max(remaining, 1), firstByte)
            : response
        } catch (cause) {
          timeout.clear()
          throw cause
        }
      }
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
        const restricted = orgRequired({
          api: model.api.url,
          options,
          models: { [model.id]: { headers: model.headers } },
        })
        if (restricted) {
          timeout.clear()
          throw new APICallError({
            message: restricted.message,
            url: req.url,
            requestBodyValues: undefined,
            isRetryable: false,
          })
        }
        const before = storeVersion()
        const account = await waitForAccount(serveAccount.read(), signal).catch((cause: unknown): AccountRead => {
          timeout.clear()
          if (req.signal.aborted || guarded()) throw cause
          throw new APICallError({
            message: "Kilo Gateway is unavailable for this account state. Check your account and try again.",
            url: req.url,
            requestBodyValues: undefined,
            isRetryable: false,
          })
        })
        if (account.state.state !== "signed_out" || storeVersion() !== before) {
          timeout.clear()
          throw new APICallError({
            message:
              account.state.state === "signed_in"
                ? "Your Kilo account changed since this model was selected. Retry with your signed-in account."
                : "Kilo Gateway is unavailable for this account state. Check your account and try again.",
            url: req.url,
            requestBodyValues: undefined,
            isRetryable: false,
          })
        }
        const headers = new Headers()
        req.headers.forEach((value, name) => {
          if (Object.hasOwn(ANON_HEADERS, name.toLowerCase())) headers.set(name, value)
        })
        headers.set("authorization", "Bearer anonymous")
        if (req.headers.has("x-api-key")) headers.set("x-api-key", "anonymous")
        try {
          const init: RequestInit & { duplex?: "half"; timeout?: false } = {
            method: req.method,
            body: req.body,
            headers,
            redirect: "error",
            signal,
            timeout: false,
            ...(req.body ? { duplex: "half" } : {}),
          }
          const response = await fetch(req.url, init)
          timeout.clear()
          if (storeVersion() !== before) {
            void response.body?.cancel().catch(() => undefined)
            throw new APICallError({
              message: "Your Kilo account changed while this request was in flight. Retry your request.",
              url: req.url,
              requestBodyValues: undefined,
              isRetryable: false,
            })
          }
          const remaining = deadline === undefined ? undefined : deadline - Date.now()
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
        const remaining = deadline === undefined ? undefined : deadline - Date.now()
        return remaining !== undefined && firstByte
          ? wrapFirstByte(response, Math.max(remaining, 1), firstByte)
          : response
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
