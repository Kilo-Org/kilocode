import { createHash, generateKeyPairSync } from "node:crypto"
import type { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import {
  AccountError,
  client,
  type AutoRoutingPurpose,
  type ClientContextResult,
  type Display,
  type Environment,
  type GatewayMint,
  type Grant,
  type OrganizationFlow,
  type PolicyGrant,
  SignInRefusedError,
} from "./uts"
import { accountLocation } from "./location"
import {
  accountMetadata,
  withAccountStore,
  type AccountMetadata,
  type CleanupReason,
  type LegacyCleanup,
  type PolicyRevocations,
} from "./store"

export type ManagedFailure =
  | "already_signed_in"
  | "account_busy"
  | "account_mismatch"
  | "cancelled"
  | "cleanup_pending"
  | "denied"
  | "expired"
  | "inactive"
  | "invalid_request"
  | "not_available_in_this_mode"
  | "rate_limited"
  | "reauthorize_required"
  | "revocation_pending"
  | "sign_in_in_progress"
  | "store_unavailable"
  | "unavailable"

export type ManagedStatus =
  | { state: "signed_out"; version?: null }
  | { state: "pending" }
  | {
      state: "signed_in"
      displayName: string
      version: string
      cleanupPending?: true
      /** Default or remembered organization from login that still needs interactive (SSO) approval. */
      pendingOrganizationID?: string
    }
  | { state: "failed"; reason: ManagedFailure; retryAfterSeconds?: number }

/** One coherent snapshot: status, account version, display name, and organization from the same generation. */
export type ManagedStatusSnapshot =
  | { state: "signed_out"; version?: null; organizationID: null }
  | { state: "pending"; organizationID: null }
  | {
      state: "signed_in"
      displayName: string
      version: string
      organizationID: string | null
      /** Who inference bills (`accountIdentityFor`); stable across store rewrites of the same account. */
      identity: string
      cleanupPending?: true
      /** Default or remembered organization from login that still needs interactive (SSO) approval. */
      pendingOrganizationID?: string
    }
  | { state: "failed"; reason: ManagedFailure; organizationID: null; retryAfterSeconds?: number }

export type ManagedAccountIdentity = { email: string; name: string | null }

export type ManagedCompletion =
  | { displayName: string; accountVersion: string; confirmationRequired?: false }
  | { displayName: string; confirmationRequired: true; account: ManagedAccountIdentity }

export type ManagedAuthorization = {
  url: string
  instructions: string
  expiresAt?: number
  complete: () => Promise<ManagedCompletion>
  /**
   * Present for a reconnect whose prior identity is unknown: publishes the held, profile-verified grant of this
   * exact attempt. A stale attempt, cancel or mismatch rejects and publishes nothing.
   */
  confirm?: () => Promise<{ displayName: string; accountVersion: string }>
  cancel: () => void
}

export type ManagedProfile = { email: string; name: string | null }
export type ManagedBalance = { balance: number; isDepleted: boolean; scope?: "personal" | "organization" }
export type ManagedOrganization = { id: string; name: string; role?: string; managed?: boolean }

export type ManagedOrganizations = {
  accountVersion: string
  profile: ManagedProfile | undefined
  organizations: ManagedOrganization[]
  /** The locally selected organization (policy grant), or null for the personal account. */
  selectedOrganizationId: string | null
  /** Alias of `selectedOrganizationId`, from the same snapshot as `accountVersion` and `profile`. */
  organizationID: string | null
  /** The selected organization's name even when it is not in `organizations`. */
  organizationName?: string
  /** The issuer context the snapshot was read from. */
  contextStatus?: "available" | "unavailable" | "conflict" | "locked_elsewhere" | "credential_rejected"
  hasPersonalAccount: boolean
  lockedOrganizationId: string | null
  lockedOrganization?: { name: string; status: "available" | "access_blocked" }
  context: ClientContextResult
}

export type ManagedOrganizationInteraction = {
  display?: Display
  open?: (url: string) => Promise<unknown>
  /**
   * `false` marks a caller that must never open a browser or device flow (startup, background sync, catalog
   * reload): only the cached policy grant and the silent `/token` org mint may resolve the organization.
   * Omitted means an explicit user action, which may fall back to interactive authorization.
   */
  interactive?: boolean
  /**
   * How an interactive authorization reaches the user. `auto` resolves to the device flow on a host without a local
   * browser (SSH, headless Linux, VS Code Remote) and otherwise falls back to it when the browser cannot run.
   * Omitted keeps the legacy choice: browser only, with the device fallback when `display` is set.
   */
  flow?: OrganizationFlow
}

export type ManagedPolicyToken = {
  access: string
  expiresAt: number
  origin: string
  organization: string
  accountVersion: string
}

/**
 * A reconnect is the guided first UTS sign-in of an account that already exists in an older CLI state. The caller
 * starts one only after it has detected that existing account; this module never touches those old files. A known
 * prior subject must match the fresh issuer profile or the grant is revoked. When no subject was verified locally,
 * the fresh grant stays non-active after `complete()` shows the account, until the host calls `confirm()` for that
 * exact attempt.
 */
export type ManagedReconnect = { flow: "device" | "loopback" }

export type ManagedSetOrganizationResult = {
  organization: string | null
  accountVersion: string
  /** The new selection committed durably, but revoking a previous policy grant is still pending. */
  revocationPending?: true
}

/** The device challenge of an organization switch waiting for the user's approval in their own browser. */
export type ManagedOrganizationChallenge = {
  kind: "device"
  url: string
  code: string
  completeUrl?: string
  expiresAt?: number
}

/** The first step of a challenge-aware switch: done at once, or waiting on the returned attempt's challenge. */
export type ManagedOrganizationStart =
  | { status: "completed"; result: ManagedSetOrganizationResult }
  | ({ status: "pending"; attemptID: string } & ManagedOrganizationChallenge)

export type ManagedAccount = {
  authorize(flow: "device" | "loopback", signal: AbortSignal): Promise<ManagedAuthorization>
  reconnect(request: ManagedReconnect, signal: AbortSignal): Promise<ManagedAuthorization>
  status(signal: AbortSignal): Promise<ManagedStatus>
  /** Atomic `(state, version, displayName, organizationID)` from one coherent snapshot. */
  statusSnapshot(signal?: AbortSignal): Promise<ManagedStatusSnapshot>
  profile(signal: AbortSignal): Promise<ManagedProfile & { accountVersion: string }>
  balance(signal: AbortSignal): Promise<ManagedBalance & { accountVersion: string }>
  sessionSyncPolicy(signal: AbortSignal): Promise<KiloGatewayRpc.SessionSyncPolicy>
  gatewayBase(): string
  /** The pinned Kilo API origin a managed bearer may target (never a configured or environment server). */
  managedApiBase(): string
  /** The pinned auto-routing worker origin for this environment, or undefined where it has no receiver. */
  managedAutoRoutingBase(): string | undefined
  managedGatewayBase(): string
  /**
   * Mints the bearer for exactly this request and returns the handle that evicts that exact mint; a late refusal
   * never discards a newer bearer for the same account.
   */
  authorizeGateway(accountVersion: string, request: Request, signal: AbortSignal): Promise<{ refuse(): Promise<void> }>
  /** Performs one Gateway request for this account version, routing it to the selected organization when one is set. */
  gatewayFetch(accountVersion: string, url: string, init: RequestInit): Promise<Response>
  /** The locally selected organization UUID, or null for the personal account / a signed-out account. */
  organization(): Promise<string | null>
  organizations(refresh?: boolean, signal?: AbortSignal): Promise<ManagedOrganizations>
  /**
   * Selects an organization by acquiring (loopback PKCE), journaling, and publishing its policy grant, or clears
   * the selection for `null` without revoking any cached per-org policy grant. Returns the new account version;
   * when the new selection committed but retiring an orphaned grant is pending, `revocationPending` is set.
   */
  setOrganization(
    org: string | null,
    signal?: AbortSignal,
    expectedVersion?: string,
    interaction?: ManagedOrganizationInteraction,
  ): Promise<ManagedSetOrganizationResult>
  /**
   * Starts a switch that may need the user's approval: a switch that needs none completes in this call; otherwise
   * it returns the challenge at once while the one active attempt keeps running until `completeOrganization`.
   */
  startOrganization(
    org: string | null,
    expectedVersion?: string,
    options?: { flow?: OrganizationFlow },
    signal?: AbortSignal,
  ): Promise<ManagedOrganizationStart>
  /** Waits for the pending attempt; aborting `signal` cancels it. An unknown or replaced attempt is `expired`. */
  completeOrganization(attemptID: string, signal?: AbortSignal): Promise<ManagedSetOrganizationResult>
  /** Cancels the active attempt (only that one when `attemptID` is given). */
  cancelOrganization(attemptID?: string): void
  policyToken(signal?: AbortSignal, options?: { fresh?: boolean }): Promise<ManagedPolicyToken>
  autoRoutingToken(
    accountVersion: string,
    purpose: AutoRoutingPurpose,
    signal?: AbortSignal,
  ): Promise<{ access: string; expiresAt: number; accountVersion: string }>
  autoRoutingFetch(accountVersion: string, url: string, init: RequestInit): Promise<Response>
  autoRouting(accountVersion: string, url: string, init: RequestInit): Promise<Response>
  /**
   * D312: retries only the removal of the exact persisted legacy Kilo row(s) after a verified publish. It never
   * enrolls or touches the managed grant, and it is idempotent while a cleanup is already pending.
   */
  retryLegacyCleanup(signal: AbortSignal): Promise<void>
  logout(signal: AbortSignal): Promise<void>
}

export class ManagedAccountError extends Error {
  constructor(
    readonly reason: ManagedFailure,
    readonly retryAfterSeconds?: number,
    message?: string,
    /** Why this refusal happened, for the client's fixed copy; never a provider's text. */
    readonly detail?: ManagedDetail,
    /** Positively identified transient issuer/transport failure (never set on auth refusals or unknown errors). */
    readonly transient?: boolean,
  ) {
    super(message ?? "Kilo managed account operation failed")
    this.name = "ManagedAccountError"
  }
}

/**
 * The allowlisted details a refusal can carry: an organization selection's, or `grant_limit` when the issuer refused
 * sign-in because the account holds too many active grants. Each maps to fixed user-facing copy in the plugin, so a
 * driver or issuer string never reaches the UI; `reason` stays the closed failure code every caller already handles.
 */
export type ManagedDetail =
  | "locked_organization_access_blocked"
  | "organization_locked"
  | "personal_account_disabled"
  | "organization_unknown"
  | "policy_unavailable"
  | "organization_access_blocked"
  | "grant_limit"
  | "browser_unavailable"

/** A refusal that also names its detail, for the user-facing copy of one organization selection. */
export function organizationRefusal(reason: ManagedFailure, detail: ManagedDetail) {
  return new ManagedAccountError(reason, undefined, undefined, detail)
}

export type StoredAccountRecord =
  | { phase: "enrolling"; key: string }
  | { phase: "verifying"; grant: Grant }
  | { phase: "active"; grant: Grant; policy?: PolicyGrant }
  | { phase: "revoking"; refresh: string; policy?: PolicyGrant }

export interface AccountStore {
  metadata(): Promise<AccountMetadata>
  fenceRevocation(): Promise<void>
  read(signal?: AbortSignal): Promise<StoredAccountRecord | undefined>
  write(record: StoredAccountRecord, signal?: AbortSignal, legacyCleanup?: LegacyCleanup): Promise<string>
  clear(signal?: AbortSignal, completed?: CleanupReason): Promise<void>
  clearCleanupPending(): Promise<void>
  rememberPolicy?(policy: PolicyGrant, publicationVersion?: string): Promise<void>
  acknowledgePolicy?(sid: string): Promise<void>
  cachePolicy?(policy: PolicyGrant): Promise<void>
  cachedPolicy?(org: string, grant: Grant, signal?: AbortSignal): Promise<PolicyGrant | undefined>
  evictPolicy?(org: string, sid: string): Promise<void>
  windowOrganization?(sub: string): { org: string | null } | undefined
  rememberWindowOrganization?(sub: string, org: string | null): void
  clearWindowOrganization?(): void
  /** Last confirmed organization for this subject, kept across sign-out so re-login restores it. */
  rememberedOrganization?(sub: string): { org: string | null } | undefined
  rememberAccountOrganization?(sub: string, org: string | null): void
  windowSessionOrganization?(window: string, sub: string, sid: string): { org: string | null } | undefined
  rememberWindowSessionOrganization?(window: string, sub: string, sid: string, org: string | null): void
  policyRevocations?(
    signal: AbortSignal,
    options?: { fallback?: PolicyGrant; except?: string; retiring?: boolean },
  ): Promise<PolicyRevocations>
}

export type ProfileSession = { profile: ManagedProfile; expiresAt: number }

export interface AccountClient {
  acquire(
    kind: "browser" | "device",
    key: string,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
  ): Promise<Grant>
  status(grant: Grant, signal: AbortSignal): Promise<boolean>
  profile(grant: Grant, signal: AbortSignal): Promise<ManagedProfile>
  profileSession(grant: Grant, signal: AbortSignal, beforeSend?: () => void | Promise<void>): Promise<ProfileSession>
  balance(
    grant: Grant,
    signal: AbortSignal,
    beforeSend?: () => void | Promise<void>,
    policy?: PolicyGrant & { silent?: boolean },
  ): Promise<ManagedBalance>
  sessionSyncPolicy?(
    grant: Grant,
    policy: PolicyGrant,
    signal: AbortSignal,
    check: () => Promise<void>,
  ): Promise<KiloGatewayRpc.SessionSyncPolicy>
  authorizeGateway(
    grant: Grant,
    request: Request,
    signal: AbortSignal,
    beforeSend: () => Promise<void>,
    organization?: string,
  ): Promise<GatewayMint>
  invalidate?(grant: Grant, mint: GatewayMint): void
  revoke(refresh: string, signal: AbortSignal): Promise<void>
  forget(refresh?: string): void
  acquirePolicy?(
    org: string,
    grant: Grant,
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
    receive: (policy: PolicyGrant, authorized: boolean) => Promise<void>,
    flow?: OrganizationFlow,
  ): Promise<PolicyGrant>
  /**
   * Mints an organization policy grant at `/token` from the primary grant, without any browser. The result reuses
   * the primary refresh/sid/key and must never be journaled or revoked separately. `undefined` means the issuer
   * needs interaction (SSO) or predates silent minting; a non-member throws `OrganizationAccessBlockedError`.
   */
  silentPolicy?(org: string, grant: Grant, signal: AbortSignal): Promise<PolicyGrant | undefined>
  /**
   * `silent` names a grant that shares the primary refresh (a silent org mint): its access token is always minted
   * at `/token` with `org`, never by a plain refresh that would issue an org-less token. `fresh` skips any cached
   * bearer.
   */
  policy?(
    grant: PolicyGrant,
    signal: AbortSignal,
    options?: { fresh?: boolean; silent?: boolean },
  ): Promise<{ access: string; expiresAt: number; origin: string }>
  policyToken?(
    grant: PolicyGrant,
    signal: AbortSignal,
    options?: { fresh?: boolean; silent?: boolean },
  ): Promise<{ access: string; expiresAt: number; origin: string }>
  clientContext?(grant: Grant, signal: AbortSignal, refresh?: boolean): Promise<ClientContextResult>
  organizations?(grant: Grant, signal: AbortSignal, refresh?: boolean): Promise<ClientContextResult>
  gateway?(
    grant: Grant,
    url: string,
    init: RequestInit,
    signal: AbortSignal,
    check: () => void | Promise<void>,
  ): Promise<Response>
  autoRouting?(
    grant: Grant,
    url: string,
    init: RequestInit,
    signal: AbortSignal,
    check: () => void | Promise<void>,
  ): Promise<Response>
  autoRoutingToken?(
    grant: Grant,
    purpose: AutoRoutingPurpose,
    signal: AbortSignal,
  ): Promise<{ access: string; expiresAt: number }>
}

export type LocalAccount = {
  run: <T>(work: (store: AccountStore, oauth: AccountClient) => Promise<T>) => Promise<T>
  handle: () => Promise<AccountMetadata>
}

export function createLocalAccount(): LocalAccount {
  let shared: { env: Environment; oauth: AccountClient } | undefined
  // The standalone command and this controller share the directory and custody selection (`accountLocation`).
  return {
    run: (work) => {
      const { env, dir } = accountLocation()
      if (shared?.env !== env) shared = { env, oauth: client(env) }
      return withAccountStore(dir, env, (store) => work(store, shared!.oauth))
    },
    handle: () => {
      const { env, dir } = accountLocation()
      return accountMetadata(dir, env)
    },
  }
}

export function classify(error: unknown): ManagedFailure {
  if (error instanceof ManagedAccountError) return error.reason
  if (error instanceof SignInRefusedError) return "denied"
  if (typeof error === "object" && error !== null && "reason" in error && error.reason === "reauthorize_required")
    return "reauthorize_required"
  if (error instanceof Error && error.name === "AbortError") return "cancelled"
  if (!(error instanceof AccountError)) return "unavailable"
  const message = error.message
  if (/does not accept UTS|not available|unavailable in staging|not available in this environment/i.test(message))
    return "not_available_in_this_mode"
  if (/already exists|already signed/i.test(message)) return "already_signed_in"
  if (/Another Kilo account operation|multiple matching|account changed/i.test(message)) return "account_busy"
  if (/cancelled/i.test(message)) return "cancelled"
  if (/denied|did not authorize|could not authorize this account/i.test(message)) return "denied"
  if (/expired/i.test(message)) return "expired"
  if (/inactive|invalid_grant/i.test(message)) return "inactive"
  if (/revocation|sign-out is pending|sign-out cleanup/i.test(message)) return "revocation_pending"
  if (/credential|keyring|secret|account store|account directory|gdbus|secret-tool|not private|unlock/i.test(message))
    return "store_unavailable"
  return "unavailable"
}

export function deviceKey() {
  return generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
}

export function accountVersionFor(handle: string) {
  // Hash only the random record pointer, never the grant. The result is for equality, not lookup or ordering.
  return createHash("sha256").update("kilo:v2:managed-account:").update(handle).digest("base64url")
}

/**
 * The billing identity of a signed-in account: environment, issuer subject and selected organization. Every store
 * write changes the handle (and `accountVersionFor`), but only a sign-in to another account or an organization switch
 * changes this. For equality only; the subject never leaves the digest.
 */
export function accountIdentityFor(input: { environment: string; sub: string; organizationID: string | null }) {
  return createHash("sha256")
    .update("kilo:v2:managed-identity:")
    .update(JSON.stringify([input.environment, input.sub, input.organizationID ?? "personal"]))
    .digest("base64url")
}

export type Failure = { reason: ManagedFailure; retryAfterSeconds?: number }

export type Attempt =
  | { kind: "idle"; failure?: Failure }
  | { kind: "sign_in"; revision: number; controller: AbortController }
  | {
      kind: "confirm"
      revision: number
      controller: AbortController
      grant: Grant
      session: ProfileSession
      displayName: string
      legacyCleanup: LegacyCleanup | undefined
      publishing: boolean
    }
  | { kind: "sign_out"; promise: Promise<void> }

export type ActiveAccount = {
  oauth: AccountClient
  grant: Grant
  handle: string
  accountVersion: string
  policy?: PolicyGrant
}
export type CachedAccount = ActiveAccount & { session?: ProfileSession }

/** Revokes the grant of a failed enrollment, or clears the bare enrolling marker when no grant exists. */
export async function discardEnrollment(
  store: AccountStore,
  oauth: AccountClient,
  held: { grant: Grant | undefined; durable: boolean; enrolling: boolean },
) {
  if (held.grant) {
    const grant = held.grant
    await store.fenceRevocation().catch(() => undefined)
    let durable = held.durable
    if (!durable) {
      try {
        await store.write({ phase: "revoking", refresh: grant.refresh })
        durable = true
      } catch {
        // No durable slot exists; the issuer call below is the only cleanup left.
      }
    }
    try {
      await oauth.revoke(grant.refresh, AbortSignal.timeout(10_000))
    } catch {
      if (durable) await store.write({ phase: "revoking", refresh: grant.refresh }).catch(() => undefined)
      throw new ManagedAccountError("revocation_pending")
    }
    try {
      await store.clear(undefined, "issuer_revoked")
    } catch {
      throw new ManagedAccountError("revocation_pending")
    }
    if (!durable) throw new ManagedAccountError("store_unavailable")
    return
  }
  if (held.enrolling) await store.clear(undefined, "enrollment_abandoned").catch(() => undefined)
}

/**
 * Revokes journaled policy grants. A row whose refresh is the primary account grant's (an older build journaled a
 * silent mint) is only acknowledged: revoking it would sign the account out.
 */
export async function revokePolicyGrants(
  pending: PolicyRevocations,
  oauth: AccountClient,
  signal: AbortSignal,
  acknowledge: (sid: string) => Promise<void>,
  primary?: string,
) {
  let failed = pending.failed
  for (const { refresh, sid } of pending.grants) {
    try {
      if (refresh !== primary) {
        await oauth.revoke(refresh, signal)
        oauth.forget(refresh)
      }
      await acknowledge(sid)
    } catch {
      failed = true
    }
  }
  if (failed) throw new ManagedAccountError("revocation_pending")
  return pending.recovery
}

export async function revokeStoredPolicies(
  store: AccountStore,
  oauth: AccountClient,
  signal: AbortSignal,
  fallback?: PolicyGrant,
  primary?: string,
) {
  const pending: PolicyRevocations = store.policyRevocations
    ? await store.policyRevocations(signal, { fallback })
    : {
        grants: fallback ? [{ sid: fallback.sid, refresh: fallback.refresh }] : [],
        recovery: "complete",
        failed: false,
      }
  return revokePolicyGrants(
    pending,
    oauth,
    signal,
    async (sid) => {
      await store.acknowledgePolicy?.(sid)
    },
    primary,
  )
}

function revocationTargets(record: StoredAccountRecord | undefined) {
  if (!record || record.phase === "enrolling") return { refresh: undefined, policy: undefined, fence: false }
  if (record.phase === "verifying") return { refresh: record.grant.refresh, policy: undefined, fence: true }
  const refresh = record.phase === "active" ? record.grant.refresh : record.refresh
  const policy = record.policy?.refresh !== refresh ? record.policy : undefined
  return { refresh, policy, fence: record.phase === "active" }
}

/**
 * The durable half of sign-out, run under the store lock: preserve any active organization choice for re-login,
 * fence, revoke the primary grant (and any non-silent policy grant) at the issuer, then clear. A silent live
 * policy shares the primary refresh, revoked here once.
 */
export async function signOutAccount(store: AccountStore, oauth: AccountClient, signal: AbortSignal) {
  const record: StoredAccountRecord | undefined = await store.read(signal)
  const livePolicy = record?.phase === "active" || record?.phase === "revoking" ? record.policy : undefined
  if (livePolicy && store.rememberedOrganization?.(livePolicy.sub) === undefined) {
    store.rememberAccountOrganization?.(livePolicy.sub, livePolicy.org)
  }
  const { refresh, policy, fence } = revocationTargets(record)
  if (fence && refresh) {
    // Durable metadata fence before the issuer call and before the native write, so a
    // failed native write still leaves another process reading this grant as revoking.
    await store.fenceRevocation()
    try {
      await store.write({ phase: "revoking", refresh, ...(policy ? { policy } : {}) }, signal)
    } catch {
      // The fence is durable; continue to the issuer revocation.
    }
  }
  oauth.forget()
  if (refresh) {
    try {
      await oauth.revoke(refresh, signal)
    } catch {
      throw new ManagedAccountError("revocation_pending")
    }
  }
  const recovery = await revokeStoredPolicies(store, oauth, signal, policy, refresh)
  if (recovery !== "complete") throw new ManagedAccountError("revocation_pending")
  const completed =
    record?.phase === "enrolling" ? "enrollment_abandoned" : refresh ? "issuer_revoked" : undefined
  await store.clear(signal, completed)
}
