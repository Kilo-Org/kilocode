import type { Auth } from "@/auth"
import type { Config } from "@/config/config"
import { managedAccountOperation } from "@/kilocode/account/http"
import { serveAccount } from "@/kilocode/account/serve"
import * as ManagedPermission from "@/kilocode/permission/managed-context"
import { SessionHost } from "@/kilocode/session-hosting"
import { readAuthorizedTenant } from "@/kilocode/session-hosting/authorized"
import type { SessionID } from "@/session/schema"
import type { Storage } from "@/storage/storage"
import { decodeCloudSessionResult } from "@kilocode/kilo-gateway"
import type { SessionVisibility } from "@opencode-ai/schema/kilocode/session-visibility"
import { Effect } from "effect"
import { createHash } from "node:crypto"
import z from "zod"

const Org = z
  .guid()
  .transform((id) => id.toLowerCase())
  .nullable()
const Record = z.object({ organization: Org })
const CloudSession = z.object({ session_id: z.string(), organization_id: Org })
const unavailable = { status: "unavailable" } as const
const accessWindowMs = 60_000
const hostedBudget = "3 seconds"
const key = (id: SessionID) => ["session-visibility", createHash("sha256").update(id).digest("hex")]
const uncertain = new Set<SessionID>()
const contextRevision = () =>
  Effect.try({
    try: () => `${serveAccount.revision()}:${serveAccount.windowScope()}`,
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined))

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
  const owner = ManagedPermission.attribution(policy)
  if (owner && !owner.current()) return unavailable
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

const cloudHistory = Effect.fn("SessionVisibility.cloudHistory")(function* (id: string) {
  const result = yield* managedAccountOperation((account, signal) =>
    account.readSessions([{ procedure: "cliSessionsV2.get", input: { session_id: id } }], signal),
  ).pipe(Effect.result)
  if (result._tag === "Failure") return undefined
  const decoded = yield* Effect.try({
    try: () => decodeCloudSessionResult(result.success.results.at(0)),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined))
  const session = CloudSession.safeParse(decoded)
  if (!session.success || session.data.session_id !== id) return undefined
  const organization = result.success.organization === null ? null : result.success.organization.toLowerCase()
  if (session.data.organization_id !== organization) return undefined
  return {
    organization,
    expiresAt: Date.now() + accessWindowMs,
    check: result.success.check,
  }
})

export const forCloud = Effect.fn("SessionVisibility.forCloud")(function* (
  id: string,
  auth: Auth.Interface,
  cfg: Config.Interface,
) {
  yield* Effect.tryPromise({ try: () => serveAccount.settleWindow(), catch: () => undefined }).pipe(
    Effect.orElseSucceed(() => undefined),
  )
  const before = yield* contextRevision()
  const host = yield* SessionHost.Service
  const hosted = yield* readAuthorizedTenant(host.registry.providers, id).pipe(
    Effect.timeoutOrElse({ duration: hostedBudget, orElse: () => Effect.succeed(undefined) }),
  )
  const access = hosted ?? (yield* cloudHistory(id))
  if (!access) return unavailable
  const result = yield* decide(access.organization, auth, cfg)
  if (result.status === "unavailable") return unavailable
  const after = yield* contextRevision()
  if (after !== before) return unavailable
  if (access.check) {
    const current = yield* Effect.try({
      try: () => {
        access.check?.()
        return true
      },
      catch: () => false,
    }).pipe(Effect.orElseSucceed(() => false))
    if (!current) return unavailable
  }
  if (result.status === "restricted") return result
  const expiresAt = result.expiresAt === undefined ? access.expiresAt : Math.min(result.expiresAt, access.expiresAt)
  return { status: "visible", expiresAt } as const
})
