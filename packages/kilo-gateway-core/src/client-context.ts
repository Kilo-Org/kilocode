export * as KiloClientContext from "./client-context.js"

import { Option, Schema } from "effect"
import { createHash } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { KiloHeaders } from "./headers.js"
import { readBoundedJson } from "./bounded-json.js"

// Port of v1 `packages/kilo-gateway/src/api/client-context.ts`, adapted to Effect Schema (this package has no Zod
// dependency) with identical wire, caching, single-flight, and validation semantics.

const TTL = 30_000
const TIMEOUT = 3_000
const CAPACITY = 128
const CONCURRENCY = 32
const BYTES = 256 * 1024

const id = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter((value: string) => !/[^\w-]/.test(value) || "Invalid identifier"),
)
const org = Schema.Struct({ id, name: Schema.String })
const enrollment = Schema.Struct({ id, managed: Schema.Boolean })
const available = Schema.Union([
  Schema.Struct({ organizations: Schema.Array(enrollment), lockedOrganizationId: Schema.Null }),
  Schema.Struct({
    organizations: Schema.Array(enrollment),
    lockedOrganizationId: id,
    lockedOrganization: Schema.Struct({
      name: Schema.String,
      status: Schema.Literals(["available", "access_blocked"]),
    }),
  }),
])
const envelope = Schema.Struct({ clientContext: Schema.Struct({ status: Schema.String }) })
const profileBody = Schema.Struct({
  user: Schema.Struct({
    id: Schema.String.check(
      Schema.isMinLength(1),
      Schema.makeFilter((value: string) => !/[\s\p{Cc}]/u.test(value) || "Invalid account identifier"),
    ),
    email: Schema.optionalKey(Schema.NullOr(Schema.String)),
    name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  organizations: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id, name: Schema.String, role: Schema.String })),
  ),
  selectedOrganizationId: Schema.optionalKey(Schema.NullOr(id)),
  hasPersonalAccount: Schema.Boolean,
})
const conflict = Schema.Struct({
  code: Schema.Literal("ORGANIZATION_LOCK_CONFLICT"),
  error: Schema.optionalKey(Schema.String),
  organizations: Schema.optionalKey(Schema.Array(org)),
})
const conflictMessage =
  "More than one organization restricts this account to exclusive use. Ask an administrator of one of those organizations to remove the restriction or arrange your removal from the organization."

const decodeId = Schema.decodeUnknownOption(id)
const decodeAvailable = Schema.decodeUnknownOption(available)
const decodeEnvelope = Schema.decodeUnknownOption(envelope)
const decodeProfile = Schema.decodeUnknownOption(profileBody)
const decodeConflict = Schema.decodeUnknownOption(conflict)


type Unavailable = "context_unavailable" | "context_invalid" | "credential_rejected"

export type Available = typeof available.Type

export type ClientContextState =
  | ({ status: "available"; hasPersonalAccount: boolean } & Available)
  | { status: "locked_elsewhere"; reason: "locked_elsewhere"; message: string }
  | { status: "conflict"; reason: "lock_conflict"; message: string; organizations?: { id: string; name: string }[] }
  | { status: "unavailable"; reason: Unavailable; message: string }

export type ClientContextReason = Exclude<ClientContextState, { status: "available" }>["reason"]

/** The picker profile projected from `/api/profile`, matching v1 `KilocodeProfile`. */
export interface Profile {
  readonly email: string
  readonly name?: string
  readonly organizations?: readonly { readonly id: string; readonly name: string; readonly role: string }[]
  readonly selectedOrganizationId?: string
  readonly hasPersonalAccount?: boolean
}

export interface ClientContextResult {
  readonly state: ClientContextState
  readonly profile?: Profile
  readonly account?: string
  readonly expiresAt: number
}

export type ClientContextFetch = (url: URL, init: RequestInit) => Promise<Response>

export interface ClientContextInput {
  readonly origin: string
  readonly token: string
  readonly scope?: string
  readonly refresh?: boolean
  readonly fetch?: ClientContextFetch
}

type Entry = { token: string; result: ClientContextResult; deadline: number }
type Flight = { token: string; abort: AbortController; result: Promise<ClientContextResult> }

const cache = new Map<string, Entry>()
const flights = new Map<string, Flight>()
const active = new Set<Flight>()
const messages = {
  context_unavailable: "Kilo account context is temporarily unavailable. Try again shortly.",
  context_invalid: "Kilo could not verify the account context. Check the configured Kilo API origin and try again.",
  credential_rejected:
    "This credential cannot resolve Kilo account context. Sign in with a supported Kilo account credential.",
} satisfies Record<Unavailable, string>

function unavailable(reason: Unavailable): ClientContextResult {
  return { state: { status: "unavailable", reason, message: messages[reason] }, expiresAt: Date.now() }
}

function freeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

// `null` means the response can be read; `undefined` signals a transient result that can retry.
function statusFailure(response: Response): ClientContextResult | undefined | null {
  if (!response.redirected && (response.status === 200 || response.status === 409)) return null
  void response.body?.cancel().catch(() => undefined)
  if (response.redirected) return unavailable("context_invalid")
  if (response.status === 401 || response.status === 403) return unavailable("credential_rejected")
  if (response.status === 408 || response.status === 429 || response.status >= 500) return undefined
  return unavailable("context_invalid")
}

function conflictResult(data: unknown, scope: string | undefined): ClientContextResult {
  const parsed = decodeConflict(data)
  if (Option.isNone(parsed)) return unavailable("context_invalid")
  return {
    state: {
      status: "conflict",
      reason: "lock_conflict",
      message: (!scope && parsed.value.error) || conflictMessage,
      ...(!scope && parsed.value.organizations
        ? { organizations: parsed.value.organizations.map((item) => ({ id: item.id, name: item.name })) }
        : {}),
    },
    expiresAt: Date.now(),
  }
}

function lockedElsewhereResult(): ClientContextResult {
  return {
    state: {
      status: "locked_elsewhere",
      reason: "locked_elsewhere",
      message:
        "This account is restricted to an organization outside this credential's scope. Sign in with an account-level Kilo credential.",
    },
    expiresAt: Date.now(),
  }
}

function invalidAvailable(
  state: Available,
  context: unknown,
  scope: string | undefined,
  profileOrgs: readonly { id: string }[] | undefined,
) {
  const orgs = new Map(state.organizations.map((item) => [item.id, item.managed]))
  if (orgs.size !== state.organizations.length) return true
  const hasLockedField = typeof context === "object" && context !== null && "lockedOrganization" in context
  if (state.lockedOrganizationId === null && hasLockedField) return true
  if (state.lockedOrganizationId !== null && orgs.get(state.lockedOrganizationId) !== true) return true
  if (!scope) return false
  return [...orgs.keys(), ...(profileOrgs ?? []).map((item) => item.id)].some((item) => item !== scope)
}

function availableResult(data: unknown, scope: string | undefined): ClientContextResult {
  const parsed = decodeEnvelope(data)
  if (Option.isNone(parsed)) return unavailable("context_invalid")
  const status = parsed.value.clientContext.status
  if (status === "locked_elsewhere") return lockedElsewhereResult()
  const context =
    typeof data === "object" && data !== null && "clientContext" in data ? data.clientContext : undefined
  const state = decodeAvailable(context)
  const info = decodeProfile(data)
  if (status !== "available" || Option.isNone(state) || Option.isNone(info)) return unavailable("context_invalid")
  if (invalidAvailable(state.value, context, scope, info.value.organizations)) return unavailable("context_invalid")
  return {
    state: { status: "available", ...state.value, hasPersonalAccount: info.value.hasPersonalAccount },
    account: info.value.user.id,
    profile: {
      email: info.value.user.email ?? "",
      ...(info.value.user.name != null ? { name: info.value.user.name } : {}),
      ...(info.value.organizations ? { organizations: info.value.organizations } : {}),
      ...(info.value.selectedOrganizationId != null
        ? { selectedOrganizationId: info.value.selectedOrganizationId }
        : {}),
      hasPersonalAccount: info.value.hasPersonalAccount,
    },
    expiresAt: Date.now() + TTL,
  }
}

function envelopeStatus(data: unknown) {
  const parsed = decodeEnvelope(data)
  return Option.isNone(parsed) ? undefined : parsed.value.clientContext.status
}

// Undefined signals a transient result; malformed or authoritative refusals do not retry.
async function request(
  send: ClientContextFetch,
  url: URL,
  headers: Headers,
  scope: string | undefined,
  abort: AbortSignal,
) {
  try {
    const response = await send(url, {
      headers,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([abort, AbortSignal.timeout(TIMEOUT)]),
    })
    const failure = statusFailure(response)
    if (failure !== null) return failure
    const data = await readBoundedJson(response, BYTES)
    if (response.status === 409) return conflictResult(data, scope)
    if (envelopeStatus(data) === "unavailable") return undefined
    return availableResult(data, scope)
  } catch {
    return undefined
  }
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

function validOrigin(input: ClientContextInput, url: URL | null): url is URL {
  if (!url) return false
  if (/[^\x21-\x7e]/.test(input.origin)) return false
  if (!/^https?:\/\/[^/?#\\%@\s]+\/?$/i.test(input.origin)) return false
  if (url.hostname.endsWith(".")) return false
  if (url.protocol !== "https:" && !/^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(url.hostname)) return false
  return true
}

function validInput(input: ClientContextInput, url: URL | null): url is URL {
  if (!validOrigin(input, url)) return false
  if (!input.token || /[^\x21-\x7e]/.test(input.token)) return false
  return input.scope === undefined || Option.isSome(decodeId(input.scope))
}

async function pendingResult(key: string, pending: Flight): Promise<ClientContextResult> {
  const result = await pending.result
  if (pending.abort.signal.aborted) return unavailable("context_unavailable")
  if (result.state.status === "available" && cache.get(key)?.result !== result)
    return unavailable("context_unavailable")
  return result
}

function freshCached(key: string, refresh?: boolean) {
  const prior = cache.get(key)
  if (!prior || refresh) return undefined
  const now = Date.now()
  if (now < prior.result.expiresAt - TTL || now >= prior.result.expiresAt) return undefined
  return performance.now() < prior.deadline ? prior.result : undefined
}

function remember(key: string, token: string, value: ClientContextResult) {
  if (value.state.status !== "available") return
  cache.set(key, { token, result: value, deadline: performance.now() + TTL })
  if (cache.size <= CAPACITY) return
  const oldest = cache.keys().next().value
  if (oldest !== undefined) cache.delete(oldest)
}

function contextHeaders(input: ClientContextInput, scope: string | undefined) {
  const headers = new Headers({ Authorization: `Bearer ${input.token}`, Accept: "application/json" })
  if (scope !== undefined) headers.set(KiloHeaders.HEADER_ORGANIZATION, scope)
  return headers
}

async function runRequest(
  input: ClientContextInput,
  url: URL,
  scope: string | undefined,
  abort: AbortController,
): Promise<ClientContextResult> {
  if (abort.signal.aborted) return unavailable("context_unavailable")
  const endpoint = new URL("/api/profile?client_context=v1", url)
  const headers = contextHeaders(input, scope)
  const send = input.fetch ?? fetch
  const first = await request(send, endpoint, headers, scope, abort.signal)
  if (first) return first
  await sleep(100, undefined, { signal: abort.signal }).catch(() => undefined)
  if (abort.signal.aborted) return unavailable("context_unavailable")
  return (await request(send, endpoint, headers, scope, abort.signal)) ?? unavailable("context_unavailable")
}

/** Resolve against a trusted API origin; pass scope only for an intrinsically bound credential.
 * Successful results are immutable, and their identity changes on revalidation.
 */
export async function resolveClientContext(input: ClientContextInput): Promise<ClientContextResult> {
  const url = URL.parse(input.origin)
  if (!validInput(input, url)) return unavailable("context_invalid")
  const token = hash(input.token)
  const scope = input.scope?.toLowerCase()
  const key = hash(JSON.stringify([url.origin, token, scope]))
  const pending = flights.get(key)
  if (pending) return pendingResult(key, pending)
  const cached = freshCached(key, input.refresh)
  if (cached) return cached
  cache.delete(key)
  if (active.size >= CONCURRENCY) return unavailable("context_unavailable")
  const abort = new AbortController()
  const result = Promise.resolve().then(() => runRequest(input, url, scope, abort))
  const flight = { token, abort, result }
  flights.set(key, flight)
  active.add(flight)
  try {
    const value = freeze(await result)
    // An invalidated request cannot cache or publish even if its response raced the abort.
    if (abort.signal.aborted) return unavailable("context_unavailable")
    remember(key, token, value)
    return value
  } finally {
    active.delete(flight)
    if (flights.get(key) === flight) flights.delete(key)
  }
}

/** Drop all cached and pending outcomes for this bearer, regardless of origin or scope. */
export function invalidateClientContext(token: string) {
  const digest = hash(token)
  for (const [key, entry] of cache) {
    if (entry.token === digest) cache.delete(key)
  }
  for (const [key, flight] of flights) {
    if (flight.token !== digest) continue
    flights.delete(key)
    flight.abort.abort()
  }
}
