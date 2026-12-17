// The decision that keeps the Kilo profile in step with the server account. It is pure, so the timing-sensitive
// cases the Profile view depends on are tested without a server or a webview.
import type { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"

export type ProfileData = {
  profile: KiloGatewayRpc.Profile
  balance: KiloGatewayRpc.Balance | null
  kiloPass: KiloGatewayRpc.KiloPass
  /** Signed in, but a reconnect still owes the legacy token removal; the view offers a retry that never re-enrolls. */
  cleanupPending?: boolean
}

export type ProfileStatus = "expired" | "unavailable" | "reconnect"

export type ProfileRead =
  | { kind: "ok"; data: ProfileData }
  | { kind: "signedOut" }
  | { kind: "reconnect" }
  | { kind: "expired" }
  | { kind: "unavailable" }

export interface ProfileRpc {
  authStatus: () => Promise<KiloGatewayRpc.AuthStatus>
  profile: () => Promise<KiloGatewayRpc.Profile>
  balance: () => Promise<KiloGatewayRpc.Balance | null>
  kiloPass: () => Promise<KiloGatewayRpc.KiloPass>
}

export type AccountAction = "none" | "hold" | "refresh" | "clear"

function isUnauthorized(error: unknown) {
  return typeof error === "object" && error !== null && "type" in error && error.type === "unauthorized"
}

/** A managed status that is neither signed in nor confirmed signed out: an enrollment or revocation in flight. */
function nonterminal(auth: KiloGatewayRpc.AuthStatus) {
  return auth.uts?.state === "pending" || auth.uts?.state === "failed"
}

type AccountRead =
  | { ok: true; value: KiloGatewayRpc.AuthStatus }
  | { ok: false; outcome: Extract<ProfileRead, { kind: "unavailable" | "reconnect" | "signedOut" | "expired" }> }

async function readAccount(rpc: ProfileRpc): Promise<AccountRead> {
  try {
    const value = await rpc.authStatus()
    // An inactive managed grant was rejected by the issuer (expired or revoked), not a transient outage.
    if (value.uts?.state === "failed" && value.uts.reason === "inactive") {
      return { ok: false, outcome: { kind: "expired" } }
    }
    // A managed pending/failed status (for example a revocation still pending) reports authenticated:false
    // without being a confirmed sign-out: the account may still exist, so the read is unavailable, not signed out.
    if (nonterminal(value)) return { ok: false, outcome: { kind: "unavailable" } }
    if (!value.authenticated) {
      // Only a confirmed managed sign-out (an explicit null version) may clear the shown account. A signed-out
      // status without one means the stored handle has no usable record yet: the account is unreadable, not gone.
      const confirmed = value.uts === undefined || (value.uts.state === "signed_out" && value.uts.version === null)
      if (!confirmed) return { ok: false, outcome: { kind: "unavailable" } }
      // A stored legacy row with no managed account is the guided Reconnect every client offers.
      return { ok: false, outcome: { kind: value.legacyAccount ? "reconnect" : "signedOut" } }
    }
    return { ok: true, value }
  } catch (error) {
    return { ok: false, outcome: { kind: isUnauthorized(error) ? "signedOut" : "unavailable" } }
  }
}

/** The account framing of a managed status; the wire type is a narrower union of these same fields. */
type ManagedStatus = { state: string; version?: string | null; cleanupPending?: boolean; reason?: string }

function cleanupPending(status: ManagedStatus | undefined) {
  return status?.state === "signed_in" && status.cleanupPending === true
}

/** Legacy identity framing: a changed key after a read means the snapshot belongs to another account. */
function accountKey(auth: KiloGatewayRpc.AuthStatus) {
  return auth.identity ?? `org:${auth.organizationID ?? ""}:${auth.method ?? ""}`
}

/**
 * Read the Kilo profile and classify failures so the UI can tell a rejected
 * OAuth login ("expired") apart from nobody being signed in ("signedOut"), a
 * legacy-only account that must reconnect ("reconnect"), and a temporary outage
 * ("unavailable"). An API-key or env login rejected with `unauthorized` maps to
 * "signedOut", not "expired".
 */
export async function readProfile(rpc: ProfileRpc): Promise<ProfileRead> {
  for (let read = 0; read < 2; ++read) {
    const auth = await readAccount(rpc)
    if (!auth.ok) return auth.outcome
    if (auth.value.uts !== undefined) {
      const managed = await readManagedProfile(rpc, auth.value.uts)
      if (managed === undefined) continue
      return managed
    }
    const profile = await rpc.profile().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    if (profile.ok) {
      // The profile is a snapshot already in transit: the server fence cannot invalidate it, so the CLI's
      // current account decides. A failed recheck proves nothing and must not approve the snapshot from the
      // initial reading; a different account now signed in means re-read for that account instead.
      const latest = await rpc.authStatus().then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      )
      if (!latest.ok) return isUnauthorized(latest.error) ? { kind: "signedOut" } : { kind: "unavailable" }
      if (latest.value.uts !== undefined || profile.value.accountVersion !== undefined) continue
      if (!latest.value.authenticated) return { kind: "signedOut" }
      if (accountKey(latest.value) !== accountKey(auth.value)) continue
      const confirmed = await confirmSnapshot(rpc, profile.value)
      if (confirmed === undefined) continue
      return confirmed
    }
    if (!isUnauthorized(profile.error)) return { kind: "unavailable" }
    if (auth.value.method !== "oauth") return { kind: "signedOut" }
    const latest = await rpc.authStatus().catch(() => auth.value)
    if (latest.uts !== undefined) continue
    return latest.authenticated && latest.method === "oauth" ? { kind: "expired" } : { kind: "signedOut" }
  }
  return { kind: "unavailable" }
}

async function readManagedProfile(
  rpc: ProfileRpc,
  status: KiloGatewayRpc.ManagedAuthStatus,
): Promise<ProfileRead | undefined> {
  if (status.state === "signed_out") return status.version === null ? { kind: "signedOut" } : { kind: "unavailable" }
  if (status.state === "failed" && status.reason === "inactive") return { kind: "expired" }
  if (status.state !== "signed_in") return { kind: "unavailable" }
  // A cleanup-pending grant has not published the version that fences its snapshot yet.
  if (typeof status.version !== "string")
    return status.cleanupPending === true ? readPendingCleanup(rpc) : { kind: "unavailable" }
  const [profile, balance] = await Promise.all([rpc.profile().catch(() => undefined), rpc.balance().catch(() => null)])
  const latest = await rpc.authStatus().then(
    (current) => current.uts,
    () => undefined,
  )
  return fenceSnapshot(latest, status.version, profile, balance)
}

/**
 * Approve one version-fenced snapshot against the latest managed reading: a sign-out wins, an unavailable or a
 * replaced status discards the snapshot (`undefined`), and an unchanged one publishes with its cleanup warning.
 */
function fenceSnapshot(
  latest: KiloGatewayRpc.ManagedAuthStatus | undefined,
  version: string,
  profile: KiloGatewayRpc.Profile | undefined,
  balance: KiloGatewayRpc.Balance | null,
): ProfileRead | undefined {
  if (latest?.state === "signed_out" && latest.version === null) return { kind: "signedOut" }
  if (latest?.state === "failed" && latest.reason === "inactive") return { kind: "expired" }
  if (latest?.state !== "signed_in" || typeof latest.version !== "string") return { kind: "unavailable" }
  if (latest.version !== version) return undefined
  if (typeof profile?.accountVersion !== "string" || (balance && typeof balance.accountVersion !== "string"))
    return { kind: "unavailable" }
  if (profile.accountVersion !== version || (balance && balance.accountVersion !== version)) return undefined
  return {
    kind: "ok",
    data: {
      profile,
      balance,
      kiloPass: null,
      ...(latest.cleanupPending === true ? { cleanupPending: true } : {}),
    },
  }
}

/** The identity-confirmed fallback for a cleanup-pending grant whose snapshot version is not known yet. */
async function readPendingCleanup(rpc: ProfileRpc): Promise<ProfileRead | undefined> {
  const profile = await rpc.profile().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  if (!profile.ok) return isUnauthorized(profile.error) ? { kind: "signedOut" } : { kind: "unavailable" }
  const confirmed = await confirmSnapshot(rpc, profile.value)
  if (confirmed === undefined) return undefined
  if (confirmed.kind !== "ok") return confirmed
  return { kind: "ok", data: { ...confirmed.data, cleanupPending: true } }
}

/** The account a profile belongs to: its email and the organization its balance and Kilo Pass are scoped by. */
function sameAccount(a: KiloGatewayRpc.Profile, b: KiloGatewayRpc.Profile) {
  return a.email === b.email && a.organizationID === b.organizationID
}

/** Legacy profile and ancillary reads are bracketed by matching profile identities. */
async function confirmSnapshot(rpc: ProfileRpc, snapshot: KiloGatewayRpc.Profile): Promise<ProfileRead | undefined> {
  const [confirm, balance, kiloPass] = await Promise.all([
    rpc.profile().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
    rpc.balance().catch(() => null),
    rpc.kiloPass().catch(() => null),
  ])
  if (!confirm.ok) return isUnauthorized(confirm.error) ? { kind: "signedOut" } : { kind: "unavailable" }
  if (confirm.value.accountVersion !== undefined || balance?.accountVersion !== undefined) return undefined
  if (!sameAccount(confirm.value, snapshot)) return undefined
  const guard = await rpc.profile().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  if (!guard.ok) return isUnauthorized(guard.error) ? { kind: "signedOut" } : { kind: "unavailable" }
  if (guard.value.accountVersion !== undefined || !sameAccount(guard.value, confirm.value)) return undefined
  return { kind: "ok", data: { profile: confirm.value, balance, kiloPass } }
}

/**
 * The action for the shown profile after a `provider.updated`: `none` keeps it, `hold` keeps an account through a
 * signed-out reading until the next event, `refresh` reloads it, and `clear` drops it.
 *
 * The Gateway publishes this event before it reloads, when its account is empty, so a signed-out reading can also come
 * from a team switch, a token refresh, or a retry. `held` is true after an earlier event held an account through such a
 * reading, which makes the next one a real sign-out.
 */
export function accountAction(
  shown:
    | { profile: { organizationID: string | null; accountVersion?: string }; cleanupPending?: boolean }
    | null
    | undefined,
  current:
    | {
        authenticated: boolean
        organizationID: string | null
        legacyAccount?: boolean
        uts?: ManagedStatus
      }
    | undefined,
  held: boolean,
  status?: ProfileStatus,
): AccountAction {
  if (shown === undefined) return "none"
  const managed = current?.uts
  // "reconnect" is not a stale account state: the offer card already owns that surface.
  const stale = status === "expired" || status === "unavailable"
  if (managed) return managedAction(managed, shown, stale)
  if (current?.authenticated) {
    const matches =
      shown &&
      shown.profile.accountVersion === undefined &&
      shown.profile.organizationID === current.organizationID &&
      Boolean(shown.cleanupPending) === cleanupPending(current.uts)
    return matches && !stale ? "none" : "refresh"
  }
  // A legacy-only account has an offer to reconnect, so a shown sign-out card must follow it.
  if (current?.legacyAccount && shown !== null) return "refresh"
  if (shown === null && !stale && status !== "reconnect") return "none"
  return held ? "clear" : "hold"
}

export function eligible(status: KiloGatewayRpc.AuthStatus | undefined) {
  if (status?.legacyAccount !== true) return false
  const managed = status.uts
  if (managed?.state === "signed_out") return managed.version === null
  if (managed?.state !== "failed") return false
  switch (managed.reason) {
    case "account_mismatch":
    case "cancelled":
    case "denied":
    case "expired":
    case "rate_limited":
      return true
    default:
      return false
  }
}

export function managedBusy(status: KiloGatewayRpc.AuthStatus | undefined) {
  const managed = status?.uts
  return managed?.state === "pending" || (managed?.state === "failed" && managed.reason === "revocation_pending")
}

export function managedInactive(status: KiloGatewayRpc.AuthStatus | undefined) {
  return status?.uts?.state === "failed" && status.uts.reason === "inactive"
}

function managedAction(
  managed: ManagedStatus,
  shown: { profile: { accountVersion?: string }; cleanupPending?: boolean } | null,
  stale: boolean,
): AccountAction {
  if (managed.state === "signed_out") return managed.version === null && (shown || stale) ? "clear" : "none"
  if (managed.state !== "signed_in") return "none"
  const pending = managed.cleanupPending === true
  const shownPending = shown?.cleanupPending === true
  // A change in the owed legacy removal changes the profile card even when the grant version is unchanged.
  if (pending !== shownPending) return "refresh"
  if (typeof managed.version === "string")
    return shown?.profile.accountVersion === managed.version && !stale ? "none" : "refresh"
  // The version is unknown, so it cannot approve the snapshot: only the already-pending cleanup makes it current.
  return shownPending ? "none" : "refresh"
}
