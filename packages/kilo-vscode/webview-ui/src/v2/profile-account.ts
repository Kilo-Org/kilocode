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

type ManagedStatus = { state: string; cleanupPending?: boolean }

function nonterminal(status: ManagedStatus | undefined) {
  return status?.state === "pending" || status?.state === "failed"
}

function cleanupPending(status: ManagedStatus | undefined) {
  return status?.state === "signed_in" && status.cleanupPending === true
}

async function readAccount(rpc: ProfileRpc) {
  try {
    const value = await rpc.authStatus()
    if (nonterminal(value.uts)) return { ok: false, outcome: { kind: "unavailable" } } as const
    if (!value.authenticated)
      return { ok: false, outcome: { kind: value.legacyAccount ? "reconnect" : "signedOut" } } as const
    return { ok: true, value } as const
  } catch (error) {
    return { ok: false, outcome: { kind: isUnauthorized(error) ? "signedOut" : "unavailable" } } as const
  }
}

/**
 * The identity a profile snapshot belongs to, from the auth reading that framed it. The v2 wire has no
 * account version, so this is the strongest available key: a changed key after the read means the snapshot
 * belongs to a replaced account and must be re-read, never published.
 */
function accountKey(auth: KiloGatewayRpc.AuthStatus) {
  if (auth.uts?.state === "signed_in") return `uts:${auth.uts.displayName}`
  return auth.identity ?? `org:${auth.organizationID ?? ""}:${auth.method ?? ""}`
}

/**
 * Read the Kilo profile and classify failures so the UI can tell a rejected
 * OAuth login ("expired") apart from nobody being signed in ("signedOut") and
 * from a temporary outage ("unavailable"). An API-key or env login rejected
 * with `unauthorized` maps to "signedOut", not "expired".
 */
export async function readProfile(rpc: ProfileRpc): Promise<ProfileRead> {
  while (true) {
    const auth = await readAccount(rpc)
    if (!auth.ok) return auth.outcome
    const profile = await rpc.profile().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    if (profile.ok) {
      // The profile is a snapshot already in transit: the server fence cannot invalidate it, so the CLI's
      // current account decides. A failed recheck proves nothing and must not approve the snapshot from the
      // initial reading; a different account now signed in means re-read for that account instead.
      const latest = await readAccount(rpc)
      if (!latest.ok) return latest.outcome
      if (accountKey(latest.value) !== accountKey(auth.value)) continue
      const confirmed = await confirmSnapshot(rpc, profile.value)
      if (confirmed === undefined) continue
      if (confirmed.kind !== "ok") return confirmed
      return {
        kind: "ok",
        data: {
          ...confirmed.data,
          ...(cleanupPending(latest.value.uts) ? { cleanupPending: true } : {}),
        },
      }
    }
    if (!isUnauthorized(profile.error)) return { kind: "unavailable" }
    if (auth.value.method !== "oauth") return { kind: "signedOut" }
    const latest = await rpc.authStatus().catch(() => auth.value)
    return latest.authenticated && latest.method === "oauth" ? { kind: "expired" } : { kind: "signedOut" }
  }
}

/** The account a profile belongs to: its email and the organization its balance and Kilo Pass are scoped by. */
function sameAccount(a: KiloGatewayRpc.Profile, b: KiloGatewayRpc.Profile) {
  return a.email === b.email && a.organizationID === b.organizationID
}

/**
 * Confirm one profile snapshot against the account's own identity (email and organization). The framing key
 * can collide (two accounts sharing a display name, or one org and method), so it cannot approve the snapshot
 * alone: a second profile read, produced after the recheck, must agree on the identity, and that confirmed
 * snapshot is the one published. The batch is not atomic either: its balance can be produced after a swap
 * its profiles predate, so a final profile read, produced after every part of the batch returned, must still
 * name the same account, or the whole batch is discarded (`undefined`: re-read for the replacing account).
 *
 * Residual until the M235 snapshot version reaches this wire: profile and balance are separate RPCs, so a
 * same-email, same-organization grant replacement, or an A→B→A sequence inside one batch span, cannot be
 * distinguished from an unchanged account here. The later host repin matches explicit status/profile/balance
 * versions instead (absent = unknown, with this identity confirmation as the older-CLI fallback).
 */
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
  if (!sameAccount(confirm.value, snapshot)) return undefined
  const guard = await rpc.profile().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  if (!guard.ok) return isUnauthorized(guard.error) ? { kind: "signedOut" } : { kind: "unavailable" }
  if (!sameAccount(guard.value, confirm.value)) return undefined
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
  shown: { profile: { organizationID: string | null }; cleanupPending?: boolean } | null | undefined,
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
  // A nonterminal managed reading is not a sign-out reading: keep the shown account without escalating the hold.
  if (nonterminal(current?.uts)) return "none"
  if (current?.authenticated) {
    return shown &&
      shown.profile.organizationID === current.organizationID &&
      status === undefined &&
      Boolean(shown.cleanupPending) === cleanupPending(current.uts)
      ? "none"
      : "refresh"
  }
  if (current?.legacyAccount) return "refresh"
  if (shown === null && status === undefined) return "none"
  return held ? "clear" : "hold"
}
