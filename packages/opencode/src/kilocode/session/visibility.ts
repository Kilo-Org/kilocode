import type { Auth } from "@/auth"
import type { Config } from "@/config/config"
import { createBearerHttpClient } from "@/kilocode/cloud/http"
import { resolveKiloApiOrigin } from "@/kilocode/cloud/origin"
import { readBoundedJson } from "@/kilocode/cloud/response-json"
import * as ManagedPermission from "@/kilocode/permission/managed-context"
import type { SessionID } from "@/session/schema"
import { NotFoundError, type Storage } from "@/storage/storage"
import type { SessionVisibility } from "@opencode-ai/schema/kilocode/session-visibility"
import { Effect } from "effect"
import { createHash } from "node:crypto"
import z from "zod"

const Org = z
  .guid()
  .transform((id) => id.toLowerCase())
  .nullable()
const Record = z.object({ organization: Org })
const Mixed = z.object({ mixed: z.literal(true) })
const Empty = z.strictObject({})
const Cloud = z.object({ session_id: z.string(), organization_id: Org })
const Envelope = z.object({ result: z.object({ data: z.union([Cloud, z.object({ json: Cloud })]) }) })
const unavailable = { status: "unavailable" } as const
const key = (id: SessionID) => ["session-visibility", createHash("sha256").update(id).digest("hex")]
const uncertain = new Set<SessionID>()

type State =
  | { kind: "known"; organization: string | null }
  | { kind: "missing" }
  | { kind: "unresolved" }
  | { kind: "mixed" }
  | { kind: "unreadable" }

const inspect = (storage: Storage.Interface, id: SessionID): Effect.Effect<State> =>
  storage.read<unknown>(key(id)).pipe(
    Effect.match({
      onSuccess: (raw): State => {
        if (uncertain.has(id) || Mixed.safeParse(raw).success) return { kind: "mixed" }
        const parsed = Record.safeParse(raw)
        if (parsed.success) return { kind: "known", organization: parsed.data.organization }
        // Legacy 7.9.0 records persisted `{ organization: undefined }` as `{}`.
        if (Empty.safeParse(raw).success) return { kind: "unresolved" }
        return { kind: "unreadable" }
      },
      onFailure: (err): State => {
        if (uncertain.has(id)) return { kind: "mixed" }
        return NotFoundError.isInstance(err) ? { kind: "missing" } : { kind: "unreadable" }
      },
    }),
  )

const write = (
  storage: Storage.Interface,
  id: SessionID,
  payload: { organization: string | null } | { mixed: true },
) =>
  storage.write(key(id), payload).pipe(
    Effect.tap(() => Effect.sync(() => uncertain.delete(id))),
    Effect.tapError((err) =>
      Effect.sync(() => {
        uncertain.add(id)
      }).pipe(Effect.andThen(Effect.logWarning("Could not persist session visibility scope", { id, error: err._tag }))),
    ),
  )

const persist = (
  storage: Storage.Interface,
  id: SessionID,
  payload: { organization: string | null } | { mixed: true },
) => write(storage, id, payload).pipe(Effect.catch(() => Effect.void))

export const organization = (storage: Storage.Interface, id: SessionID) =>
  inspect(storage, id).pipe(Effect.map((state) => (state.kind === "known" ? state.organization : undefined)))

// Keep trusted scope out of the publicly writable session metadata and raw export.
export const remember = (storage: Storage.Interface, id: SessionID, organization: string | null | undefined) => {
  // Skip unresolved scopes so we never persist `{}` or clobber a recorded org scope.
  if (organization === undefined) return Effect.void
  return persist(storage, id, { organization })
}

// Permanently hide totals for mixed-scope or untrusted imported sessions so observe() cannot repair them.
// Propagates storage write failures so callers can abort before committing an unmarked session.
export const redact = (storage: Storage.Interface, id: SessionID) => write(storage, id, { mixed: true })

// Propagate trusted scope or permanent redaction from a parent/source session to a derived child or fork.
export const inherit = Effect.fn("SessionVisibility.inherit")(function* (
  storage: Storage.Interface,
  source: SessionID,
  target: SessionID,
) {
  const state = yield* inspect(storage, source)
  if (state.kind === "known") {
    yield* remember(storage, target, state.organization)
    return state.organization
  }
  if (state.kind === "mixed" || state.kind === "unreadable") {
    yield* redact(storage, target)
  }
  return undefined
})

export const capture = (auth: Auth.Interface, cfg: Config.Interface) => ManagedPermission.sessionOrganization(auth, cfg)

export const forget = (storage: Storage.Interface, id: SessionID) =>
  storage.remove(key(id)).pipe(
    Effect.tap(() => Effect.sync(() => uncertain.delete(id))),
    Effect.catch(() => persist(storage, id, { mixed: true })),
  )

export const observe = Effect.fn("SessionVisibility.observe")(function* (
  id: SessionID,
  storage: Storage.Interface,
  auth: Auth.Interface,
  cfg: Config.Interface,
) {
  if (uncertain.has(id)) {
    // Retry persisting a previously failed redaction so it survives process restart.
    yield* persist(storage, id, { mixed: true })
    return
  }
  const state = yield* inspect(storage, id)
  if (state.kind === "mixed" || state.kind === "unreadable") return
  const current = yield* capture(auth, cfg)
  if (state.kind === "missing" || state.kind === "unresolved") {
    if (current !== undefined) yield* remember(storage, id, current)
    return
  }
  if (current === undefined || state.organization === current) return
  // One stored total cannot be safely shown once it mixes scopes.
  yield* persist(storage, id, { mixed: true })
})

export const cloudScope = Effect.fn("SessionVisibility.cloudScope")(function* (id: string, bearer: string) {
  const result = yield* Effect.tryPromise(async () => {
    const input = new URLSearchParams({ input: JSON.stringify({ session_id: id }) })
    const response = await createBearerHttpClient({ origin: resolveKiloApiOrigin(), apiKey: bearer }).request({
      method: "GET",
      path: `/api/trpc/cliSessionsV2.get?${input}`,
      headers: { accept: "application/json" },
      timeoutMs: 5_000,
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return undefined
    }
    const parsed = Envelope.safeParse(await readBoundedJson(response, 256 * 1024))
    if (!parsed.success) return undefined
    const data = parsed.data.result.data
    const row = "json" in data ? data.json : data
    return row.session_id === id ? row.organization_id : undefined
  }).pipe(Effect.result)
  return result._tag === "Success" ? result.success : undefined
})

export const decide = Effect.fn("SessionVisibility.decide")(function* (
  org: string | null | undefined,
  auth: Auth.Interface,
  cfg: Config.Interface,
  bearer?: string,
): Effect.fn.Return<SessionVisibility> {
  if (org === null) return { status: "visible" }
  if (org === undefined) return unavailable
  const policy = yield* ManagedPermission.resolve(auth, cfg, org)
  if (policy.status !== "active" && policy.status !== "disabled") return unavailable
  if (policy.organization !== org || policy.expiresAt <= Date.now()) return unavailable
  if (bearer !== undefined && !policy.matchesBearer(bearer)) return unavailable
  if (policy.status === "active" && policy.policy.policy.client_configuration?.hide_session_dollar_values === true) {
    return { status: "restricted" }
  }
  return { status: "visible", expiresAt: policy.expiresAt }
})

export const forSessions = Effect.fn("SessionVisibility.forSessions")(function* (
  ids: readonly SessionID[],
  storage: Storage.Interface,
  auth: Auth.Interface,
  cfg: Config.Interface,
): Effect.fn.Return<SessionVisibility> {
  // Evaluate sessions with no recorded scope (pre-7.9.0 or legacy `{}`) against the
  // current account on read without persisting, so read paths (UI view / `kilo stats`)
  // show cost without permanently stamping legacy org or pre-PR imported sessions as
  // personal. `observe()` persists the scope once the session actually runs a turn.
  // Mixed/unreadable records stay unavailable.
  const states = yield* Effect.forEach(ids, (id) => inspect(storage, id), { concurrency: 16 })
  if (states.some((state) => state.kind === "mixed" || state.kind === "unreadable")) return unavailable
  const orgs = new Set<string | null>(
    states.flatMap((state) => (state.kind === "known" ? [state.organization] : [])),
  )
  if (states.some((state) => state.kind === "missing" || state.kind === "unresolved")) {
    const current = yield* capture(auth, cfg)
    if (current === undefined) return unavailable
    orgs.add(current)
  }
  const results = yield* Effect.forEach(orgs, (org) => decide(org, auth, cfg), { concurrency: 4 })
  if (results.some((item) => item.status === "restricted")) return { status: "restricted" }
  if (results.some((item) => item.status === "unavailable")) return unavailable
  const expiresAt = results.reduce(
    (expiry, item) => Math.min(expiry, item.status === "visible" ? (item.expiresAt ?? Infinity) : Infinity),
    Infinity,
  )
  return Number.isFinite(expiresAt) ? { status: "visible", expiresAt } : { status: "visible" }
})

export const forCloud = Effect.fn("SessionVisibility.forCloud")(function* (
  _id: string,
  _auth: Auth.Interface,
  _cfg: Config.Interface,
) {
  return unavailable
})
