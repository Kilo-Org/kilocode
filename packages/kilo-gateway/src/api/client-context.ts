import { createHash } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { z } from "zod"
import type { KilocodeProfile } from "../types.js"
import { HEADER_ORGANIZATIONID } from "./constants.js"

const TTL = 30_000
const TIMEOUT = 3_000
const CAPACITY = 128
const CONCURRENCY = 32
const BYTES = 256 * 1024

const id = z
  .string()
  .min(1)
  .refine((value) => !/[^\w-]/.test(value))
const org = z.object({ id, name: z.string() })
const enrollment = z.object({ id, managed: z.boolean() })
const available = z.union([
  z.object({ organizations: z.array(enrollment), lockedOrganizationId: z.null() }),
  z.object({
    organizations: z.array(enrollment),
    lockedOrganizationId: id,
    lockedOrganization: z.object({ name: z.string(), status: z.enum(["available", "access_blocked"]) }),
  }),
])
const envelope = z.object({ clientContext: z.object({ status: z.string() }).loose() })
const profile = z.object({
  user: z.object({
    id: z
      .string()
      .min(1)
      .refine((value) => !/[\s\p{Cc}]/u.test(value)),
    email: z.string().nullish(),
    name: z.string().nullish(),
  }),
  organizations: z.array(org.extend({ role: z.string() })).optional(),
  selectedOrganizationId: id.nullish(),
  hasPersonalAccount: z.boolean(),
})
const conflict = z.object({
  code: z.literal("ORGANIZATION_LOCK_CONFLICT"),
  error: z.string().optional(),
  organizations: z.array(org).optional(),
})
const conflictMessage =
  "More than one organization restricts this account to exclusive use. Ask an administrator of one of those organizations to remove the restriction or arrange your removal from the organization."

type Unavailable = "context_unavailable" | "context_invalid" | "credential_rejected"

export type ClientContextState =
  | ({ status: "available"; hasPersonalAccount: boolean } & z.infer<typeof available>)
  | { status: "locked_elsewhere"; reason: "locked_elsewhere"; message: string }
  | { status: "conflict"; reason: "lock_conflict"; message: string; organizations?: { id: string; name: string }[] }
  | { status: "unavailable"; reason: Unavailable; message: string }

export type ClientContextReason = Exclude<ClientContextState, { status: "available" }>["reason"]

export type ClientContextResult = {
  state: ClientContextState
  profile?: KilocodeProfile
  account?: string
  expiresAt: number
}

type Input = { origin: string; token: string; scope?: string; refresh?: boolean }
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

async function json(response: Response) {
  if (!response.body || Number(response.headers.get("content-length")) > BYTES) {
    void response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const reader = response.body.getReader()
  try {
    const bytes = new Uint8Array(BYTES)
    let length = 0
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      if (length + chunk.value.byteLength > BYTES) return undefined
      bytes.set(chunk.value, length)
      length += chunk.value.byteLength
    }
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length))) as unknown
    } catch {
      return undefined
    }
  } finally {
    void reader.cancel().catch(() => undefined)
  }
}

// Undefined signals a transient result; malformed or authoritative refusals do not retry.
async function request(url: URL, headers: Headers, scope: string | undefined, abort: AbortSignal) {
  try {
    const response = await fetch(url, {
      headers,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([abort, AbortSignal.timeout(TIMEOUT)]),
    })
    if (response.redirected || (response.status !== 200 && response.status !== 409)) {
      void response.body?.cancel().catch(() => undefined)
      if (response.redirected) return unavailable("context_invalid")
      if (response.status === 401 || response.status === 403) return unavailable("credential_rejected")
      if (response.status === 408 || response.status === 429 || response.status >= 500) return undefined
      return unavailable("context_invalid")
    }

    const data = await json(response)
    if (response.status === 409) {
      const parsed = conflict.safeParse(data)
      if (!parsed.success) return unavailable("context_invalid")
      return {
        state: {
          status: "conflict",
          reason: "lock_conflict",
          message: (!scope && parsed.data.error) || conflictMessage,
          ...(!scope && parsed.data.organizations ? { organizations: parsed.data.organizations } : {}),
        },
        expiresAt: Date.now(),
      } satisfies ClientContextResult
    }

    const parsed = envelope.safeParse(data)
    if (!parsed.success) return unavailable("context_invalid")
    const context = parsed.data.clientContext
    if (context.status === "unavailable") return undefined
    if (context.status === "locked_elsewhere") {
      return {
        state: {
          status: "locked_elsewhere",
          reason: "locked_elsewhere",
          message:
            "This account is restricted to an organization outside this credential's scope. Sign in with an account-level Kilo credential.",
        },
        expiresAt: Date.now(),
      } satisfies ClientContextResult
    }
    const state = available.safeParse(context)
    const info = profile.safeParse(data)
    if (context.status !== "available" || !state.success || !info.success) return unavailable("context_invalid")

    const orgs = new Map(state.data.organizations.map((org) => [org.id, org.managed]))
    if (
      orgs.size !== state.data.organizations.length ||
      (state.data.lockedOrganizationId === null && "lockedOrganization" in context) ||
      (state.data.lockedOrganizationId !== null && orgs.get(state.data.lockedOrganizationId) !== true) ||
      (scope && [...orgs.keys(), ...(info.data.organizations ?? []).map((org) => org.id)].some((id) => id !== scope))
    ) {
      return unavailable("context_invalid")
    }
    return {
      state: { status: "available", ...state.data, hasPersonalAccount: info.data.hasPersonalAccount },
      account: info.data.user.id,
      profile: {
        email: info.data.user.email ?? "",
        name: info.data.user.name ?? undefined,
        organizations: info.data.organizations,
        selectedOrganizationId: info.data.selectedOrganizationId ?? undefined,
        hasPersonalAccount: info.data.hasPersonalAccount,
      },
      expiresAt: Date.now() + TTL,
    } satisfies ClientContextResult
  } catch {
    return undefined
  }
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

/** Resolve against a trusted API origin; pass scope only for an intrinsically bound credential.
 * Successful results are immutable, and their identity changes on revalidation.
 */
export async function resolveClientContext(input: Input): Promise<ClientContextResult> {
  const url = URL.parse(input.origin)
  if (
    !url ||
    /[^\x21-\x7e]/.test(input.origin) ||
    !/^https?:\/\/[^/?#\\%@\s]+\/?$/i.test(input.origin) ||
    url.hostname.endsWith(".") ||
    (url.protocol !== "https:" && !/^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(url.hostname)) ||
    !input.token ||
    /[^\x21-\x7e]/.test(input.token) ||
    (input.scope !== undefined && !id.safeParse(input.scope).success)
  ) {
    return unavailable("context_invalid")
  }

  const token = hash(input.token)
  const scope = input.scope?.toLowerCase()
  const key = hash(JSON.stringify([url.origin, token, scope]))
  const pending = flights.get(key)
  if (pending) {
    const result = await pending.result
    if (pending.abort.signal.aborted || (result.state.status === "available" && cache.get(key)?.result !== result)) {
      return unavailable("context_unavailable")
    }
    return result
  }

  const prior = cache.get(key)
  const now = Date.now()
  if (
    prior &&
    !input.refresh &&
    now >= prior.result.expiresAt - TTL &&
    now < prior.result.expiresAt &&
    performance.now() < prior.deadline
  ) {
    return prior.result
  }
  cache.delete(key)
  if (active.size >= CONCURRENCY) return unavailable("context_unavailable")

  const endpoint = new URL("/api/profile?client_context=v1", url)
  const headers = new Headers({ Authorization: `Bearer ${input.token}`, Accept: "application/json" })
  if (scope !== undefined) headers.set(HEADER_ORGANIZATIONID, scope)
  const abort = new AbortController()
  const result = Promise.resolve().then(async () => {
    if (abort.signal.aborted) return unavailable("context_unavailable")
    const first = await request(endpoint, headers, scope, abort.signal)
    if (first) return first
    await sleep(100, undefined, { signal: abort.signal }).catch(() => undefined)
    if (abort.signal.aborted) return unavailable("context_unavailable")
    return (await request(endpoint, headers, scope, abort.signal)) ?? unavailable("context_unavailable")
  })
  const flight = { token, abort, result }
  flights.set(key, flight)
  active.add(flight)
  try {
    const value = freeze(await result)
    // An invalidated request cannot cache or publish even if its response raced the abort.
    if (abort.signal.aborted) return unavailable("context_unavailable")
    if (value.state.status === "available") {
      cache.set(key, { token, result: value, deadline: performance.now() + TTL })
      if (cache.size > CAPACITY) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
    }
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
