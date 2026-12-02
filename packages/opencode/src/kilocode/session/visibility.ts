import type { Auth } from "@/auth"
import type { Config } from "@/config/config"
import { createBearerHttpClient } from "@/kilocode/cloud/http"
import { resolveKiloApiOrigin } from "@/kilocode/cloud/origin"
import { readBoundedJson } from "@/kilocode/cloud/response-json"
import * as ManagedPermission from "@/kilocode/permission/managed-context"
import type { SessionID } from "@/session/schema"
import type { Storage } from "@/storage/storage"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import type { SessionVisibility } from "@opencode-ai/schema/kilocode/session-visibility"
import { Effect } from "effect"
import { createHash } from "node:crypto"
import z from "zod"

const Org = z
  .guid()
  .transform((id) => id.toLowerCase())
  .nullable()
const Record = z.object({ organization: Org })
const Cloud = z.object({ session_id: z.string(), organization_id: Org })
const Envelope = z.object({ result: z.object({ data: z.union([Cloud, z.object({ json: Cloud })]) }) })
const unavailable = { status: "unavailable" } as const
const key = (id: SessionID) => ["session-visibility", createHash("sha256").update(id).digest("hex")]
const uncertain = new Set<SessionID>()

export const organization = (storage: Storage.Interface, id: SessionID) =>
  storage.read<unknown>(key(id)).pipe(
    Effect.match({
      onSuccess: (raw) => (uncertain.has(id) ? undefined : Record.safeParse(raw).data?.organization),
      onFailure: () => undefined,
    }),
  )

// Keep trusted scope out of the publicly writable session metadata and raw export.
export const remember = (storage: Storage.Interface, id: SessionID, organization: string | null | undefined) =>
  storage.write(key(id), { organization }).pipe(
    Effect.tap(() => Effect.sync(() => uncertain.delete(id))),
    Effect.catch((err) => {
      uncertain.add(id)
      return Effect.logWarning("Could not persist session visibility scope", { id, error: err._tag })
    }),
  )

export const capture = (auth: Auth.Interface, cfg: Config.Interface) => ManagedPermission.sessionOrganization(auth, cfg)

export const forget = (storage: Storage.Interface, id: SessionID) =>
  storage.remove(key(id)).pipe(Effect.catch(() => remember(storage, id, undefined)))

export const observe = Effect.fn("SessionVisibility.observe")(function* (
  id: SessionID,
  storage: Storage.Interface,
  auth: Auth.Interface,
  cfg: Config.Interface,
) {
  const saved = yield* organization(storage, id)
  if (saved === undefined || saved === (yield* capture(auth, cfg))) return
  // One stored total cannot be safely shown once it mixes scopes.
  yield* remember(storage, id, undefined)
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
  const orgs = new Set(yield* Effect.forEach(ids, (id) => organization(storage, id), { concurrency: 16 }))
  if (orgs.has(undefined)) return unavailable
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
  id: string,
  auth: Auth.Interface,
  cfg: Config.Interface,
) {
  const credential = Effect.gen(function* () {
    if (usesManagedKiloAccount()) return undefined
    const info = yield* auth.get("kilo").pipe(Effect.result)
    if (info._tag === "Failure") return undefined
    // Hosted history uses the saved Cloud credential, not a configured inference key.
    const saved = info.success
    return saved?.type === "oauth" ? saved.access : saved?.type === "api" ? saved.key : undefined
  })
  const bearer = yield* credential
  if (typeof bearer !== "string" || !bearer.trim() || /\s|\p{Cc}/u.test(bearer)) return unavailable
  const org = yield* cloudScope(id, bearer)
  if ((yield* credential) !== bearer) return unavailable
  const result = yield* decide(org, auth, cfg, bearer)
  return (yield* credential) === bearer ? result : unavailable
})
