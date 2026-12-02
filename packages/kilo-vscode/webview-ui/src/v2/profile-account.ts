// The decision that keeps the Kilo profile in step with the server account. It is pure, so the timing-sensitive
// cases the Profile view depends on are tested without a server or a webview.
import type { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"

export type ProfileData = {
  profile: KiloGatewayRpc.Profile
  balance: KiloGatewayRpc.Balance | null
  kiloPass: KiloGatewayRpc.KiloPass
}

export type ProfileStatus = "expired" | "unavailable"

export type ProfileRead =
  | { kind: "ok"; data: ProfileData }
  | { kind: "signedOut" }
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

/** Legacy identity framing, never used to approve a managed snapshot. */
function accountKey(auth: KiloGatewayRpc.AuthStatus) {
  return auth.identity ?? `org:${auth.organizationID ?? ""}:${auth.method ?? ""}`
}

/**
 * Read the Kilo profile and classify failures so the UI can tell a rejected
 * OAuth login ("expired") apart from nobody being signed in ("signedOut") and
 * from a temporary outage ("unavailable"). An API-key or env login rejected
 * with `unauthorized` maps to "signedOut", not "expired".
 */
export async function readProfile(rpc: ProfileRpc): Promise<ProfileRead> {
  for (let read = 0; read < 2; ++read) {
    const auth = await rpc.authStatus().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    if (!auth.ok) return isUnauthorized(auth.error) ? { kind: "signedOut" } : { kind: "unavailable" }
    if (auth.value.uts !== undefined) {
      const managed = await readManagedProfile(rpc, auth.value.uts)
      if (managed === undefined) continue
      return managed
    }
    if (!auth.value.authenticated) return { kind: "signedOut" }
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
  if (status.state === "signed_out" && status.version === null) return { kind: "signedOut" }
  if (status.state !== "signed_in" || typeof status.version !== "string") return { kind: "unavailable" }
  const [profile, balance] = await Promise.all([rpc.profile().catch(() => undefined), rpc.balance().catch(() => null)])
  const latest = await rpc.authStatus().then(
    (current) => current.uts,
    () => undefined,
  )
  if (latest?.state === "signed_out" && latest.version === null) return { kind: "signedOut" }
  if (latest?.state !== "signed_in" || typeof latest.version !== "string") return { kind: "unavailable" }
  if (latest.version !== status.version) return undefined
  if (typeof profile?.accountVersion !== "string" || (balance && typeof balance.accountVersion !== "string"))
    return { kind: "unavailable" }
  if (profile.accountVersion !== status.version || (balance && balance.accountVersion !== status.version))
    return undefined
  return { kind: "ok", data: { profile, balance, kiloPass: null } }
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
  shown: { profile: { organizationID: string | null; accountVersion?: string } } | null | undefined,
  current:
    | { authenticated: boolean; organizationID: string | null; uts?: { state: string; version?: string | null } }
    | undefined,
  held: boolean,
  status?: ProfileStatus,
): AccountAction {
  if (shown === undefined) return "none"
  const managed = current?.uts
  if (managed) return managedAction(managed, shown?.profile, status !== undefined)
  if (current?.authenticated) {
    const matches =
      shown && shown.profile.accountVersion === undefined && shown.profile.organizationID === current.organizationID
    return matches && status === undefined ? "none" : "refresh"
  }
  if (shown === null && status === undefined) return "none"
  return held ? "clear" : "hold"
}

function managedAction(
  managed: { state: string; version?: string | null },
  shown: { accountVersion?: string } | undefined,
  stale: boolean,
): AccountAction {
  if (managed.state === "signed_out") return managed.version === null && (shown || stale) ? "clear" : "none"
  if (managed.state !== "signed_in") return "none"
  return typeof managed.version === "string" && shown?.accountVersion === managed.version && !stale ? "none" : "refresh"
}
