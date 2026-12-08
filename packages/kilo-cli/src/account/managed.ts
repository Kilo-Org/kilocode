import { createHash, generateKeyPairSync } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { KiloPermissionPolicy } from "@kilocode/gateway-core"
import {
  AccountError,
  RateLimitError,
  client,
  environment,
  gatewayBaseURL,
  managedApiBase,
  managedAutoRoutingBase,
  managedGatewayBase,
  type AutoRoutingPurpose,
  type ClientContextResult,
  type Display,
  type Environment,
  type GatewayMint,
  type Grant,
  type PolicyGrant,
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
  | "revocation_pending"
  | "sign_in_in_progress"
  | "store_unavailable"
  | "unavailable"

export type ManagedStatus =
  | { state: "signed_out"; version?: null }
  | { state: "pending" }
  | { state: "signed_in"; displayName: string; version: string; cleanupPending?: true }
  | { state: "failed"; reason: ManagedFailure; retryAfterSeconds?: number }

export type ManagedAccountIdentity = { email: string; name: string | null }

export type ManagedCompletion = {
  displayName: string
  /** The issuer-verified account the user recognizes; its subject is compared privately, never exposed. */
  account?: ManagedAccountIdentity
  confirmationRequired?: true
}

export type ManagedAuthorization = {
  url: string
  instructions: string
  expiresAt?: number
  complete: () => Promise<ManagedCompletion>
  /**
   * Present for a reconnect whose prior identity is unknown: publishes the held, profile-verified grant of this
   * exact attempt. A stale attempt, cancel or mismatch rejects and publishes nothing.
   */
  confirm?: () => Promise<{ displayName: string }>
  cancel: () => void
}

export type ManagedProfile = { email: string; name: string | null }
export type ManagedBalance = { balance: number; isDepleted: boolean }
export type ManagedOrganization = { id: string; name: string; role?: string; managed?: boolean }

export type ManagedOrganizations = {
  accountVersion: string
  profile: ManagedProfile | undefined
  organizations: ManagedOrganization[]
  /** The locally selected organization (policy grant), or null for the personal account. */
  selectedOrganizationId: string | null
  hasPersonalAccount: boolean
  lockedOrganizationId: string | null
  lockedOrganization?: { name: string; status: "available" | "access_blocked" }
  context: ClientContextResult
}

export type ManagedOrganizationInteraction = {
  display?: Display
  open?: (url: string) => Promise<unknown>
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

export type ManagedAccount = {
  authorize(flow: "device" | "loopback", signal: AbortSignal): Promise<ManagedAuthorization>
  reconnect(request: ManagedReconnect, signal: AbortSignal): Promise<ManagedAuthorization>
  status(signal: AbortSignal): Promise<ManagedStatus>
  profile(signal: AbortSignal): Promise<ManagedProfile & { accountVersion: string }>
  balance(signal: AbortSignal): Promise<ManagedBalance & { accountVersion: string }>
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
   * the selection for `null` and revokes the prior policy grant. Returns the new account version.
   */
  setOrganization(
    org: string | null,
    signal?: AbortSignal,
    interaction?: ManagedOrganizationInteraction,
  ): Promise<{ organization: string | null; accountVersion: string }>
  policyToken(signal?: AbortSignal): Promise<ManagedPolicyToken>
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
  ) {
    super("Kilo managed account operation failed")
    this.name = "ManagedAccountError"
  }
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
  policyRevocations?(
    signal: AbortSignal,
    options?: { fallback?: PolicyGrant; except?: string; retiring?: boolean },
  ): Promise<PolicyRevocations>
}

type ProfileSession = { profile: ManagedProfile; expiresAt: number }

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
  balance(grant: Grant, signal: AbortSignal, beforeSend?: () => void | Promise<void>): Promise<ManagedBalance>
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
  ): Promise<PolicyGrant>
  policy?(grant: PolicyGrant, signal: AbortSignal): Promise<{ access: string; expiresAt: number; origin: string }>
  policyToken?(grant: PolicyGrant, signal: AbortSignal): Promise<{ access: string; expiresAt: number; origin: string }>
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

function localAccount(): LocalAccount {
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

function classify(error: unknown): ManagedFailure {
  if (error instanceof ManagedAccountError) return error.reason
  if (error instanceof Error && error.name === "AbortError") return "cancelled"
  if (!(error instanceof AccountError)) return "unavailable"
  const message = error.message
  if (/does not accept UTS|not available|unavailable in staging/i.test(message)) return "not_available_in_this_mode"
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

function deviceKey() {
  return generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
}

type Failure = { reason: ManagedFailure; retryAfterSeconds?: number }

type Attempt =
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

type ActiveAccount = {
  oauth: AccountClient
  grant: Grant
  handle: string
  accountVersion: string
  policy?: PolicyGrant
}
type CachedAccount = ActiveAccount & { session?: ProfileSession }

const policyClient = KiloPermissionPolicy.createPolicyClient({ maxAge: 0 })
const policyOs =
  process.platform === "darwin"
    ? "macos"
    : process.platform === "win32"
      ? "windows"
      : process.platform === "linux"
        ? "linux"
        : "other"

export function createManagedAccount(
  local: LocalAccount = localAccount(),
  legacyPresent?: () => Promise<boolean>,
  legacy?: {
    database: string
    ids: () => Promise<string[]>
    remove: (ids: readonly string[]) => Promise<void>
  },
): ManagedAccount {
  let attempt: Attempt = { kind: "idle" }
  let revision = 0
  let generation = 0
  let cached: CachedAccount | undefined
  let retryAt = 0
  let tail = Promise.resolve()

  function queued<T>(work: () => Promise<T>): Promise<T> {
    const next = tail.then(work)
    tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  function current(): Attempt {
    return attempt
  }

  function normalize(error: unknown, signal: AbortSignal) {
    if (error instanceof ManagedAccountError) return error
    if (signal.aborted) return new ManagedAccountError("cancelled")
    if (error instanceof RateLimitError) return new ManagedAccountError("rate_limited", error.retryAfterSeconds)
    return new ManagedAccountError(classify(error))
  }

  function detail(error: ManagedAccountError): Failure {
    return error.retryAfterSeconds === undefined
      ? { reason: error.reason }
      : { reason: error.reason, retryAfterSeconds: error.retryAfterSeconds }
  }

  function ownsRead(owner: Attempt, version: number) {
    return owner === current() && version === generation
  }

  function assertOwner(owner: Attempt, version: number) {
    if (!ownsRead(owner, version)) throw new ManagedAccountError("account_busy")
  }

  async function durableFence(handle: string, owner: Attempt, version: number) {
    assertOwner(owner, version)
    const live = await local.handle()
    assertOwner(owner, version)
    if (live.revoking || live.handle !== handle) throw new ManagedAccountError("account_busy")
  }

  function cachedFor(live: AccountMetadata) {
    if (!live.revoking && cached?.handle === live.handle) return cached
    cached = undefined
  }

  // The issuer just told us this exact grant is dead (`invalid_grant` on a mint). The warm profile session of
  // that same account must not outlive the news: drop it (and this grant's mints) so the next status/profile
  // read revalidates against the issuer instead of reporting a stale signed-in account. Runs even with nothing
  // cached — the oauth client may still hold mints — and bumps the generation so an in-flight read that
  // started before the news cannot write `cached` back (every cache write is owner/generation-checked).
  // Fenced on the durable handle: if another process already published a replacement account (whose first
  // read cleared our cache), this stale rejection must not bump the generation or forget mints under it.
  async function evictInactive(error: unknown, oauth: AccountClient, refresh: string, handle: string) {
    if (classify(error) !== "inactive") return
    if (cached !== undefined && cached.handle !== handle) return
    const live = await local.handle().catch(() => undefined)
    if (live === undefined || live.revoking || live.handle !== handle) return
    if (cached !== undefined && cached.handle !== handle) return
    cached = undefined
    generation++
    oauth.forget(refresh)
  }

  async function snapshot(signal: AbortSignal) {
    return queued(() =>
      local.run(async (store, oauth) => ({
        oauth,
        record: await store.read(signal),
        meta: await store.metadata(),
      })),
    )
  }

  function cooldown() {
    const seconds = Math.min(600, Math.max(1, Math.ceil((retryAt - Date.now()) / 1_000)))
    return new ManagedAccountError("rate_limited", seconds)
  }

  function announce(
    flow: "device" | "loopback",
    signal: AbortSignal,
    challenge: PromiseWithResolvers<{ url: string; instructions: string }>,
  ): Display {
    return (value) => {
      signal.throwIfAborted()
      if (flow === "device" && value.kind !== "device") throw new ManagedAccountError("unavailable")
      if (flow === "loopback" && value.kind !== "browser") throw new ManagedAccountError("unavailable")
      challenge.resolve({
        url: value.url,
        instructions:
          value.kind === "device"
            ? "Open " + value.url + " and enter code: " + value.code
            : "Open " + value.url + " to sign in to your Kilo account.",
      })
    }
  }

  // Revokes the grant of a failed enrollment, or clears the bare enrolling marker when no grant exists.
  async function discard(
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
        // The issuer failed first. Attempt the native replacement record second; if the
        // native store is also unavailable, the canonical metadata fence plus the still
        // readable verifying/active record remain recoverable on restart.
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

  // Enrolls the device or browser flow and publishes the grant, or holds it for an explicit confirmation.
  async function enroll(
    store: AccountStore,
    oauth: AccountClient,
    input: {
      flow: "device" | "loopback"
      signal: AbortSignal
      challenge: PromiseWithResolvers<{ url: string; instructions: string }>
      expected: string | undefined
      reconnect: boolean
    },
  ): Promise<
    | {
        kind: "confirm"
        grant: Grant
        session: ProfileSession
        displayName: string
        account: ManagedAccountIdentity
        legacyCleanup: LegacyCleanup | undefined
      }
    | { kind: "published"; displayName: string }
  > {
    const key = deviceKey()
    let enrolling = false
    let grant: Grant | undefined
    let durable = false
    try {
      await store.write({ phase: "enrolling", key }, input.signal)
      enrolling = true
      const acquired = await oauth.acquire(
        input.flow === "loopback" ? "browser" : "device",
        key,
        announce(input.flow, input.signal, input.challenge),
        async () => {},
        input.signal,
      )
      grant = acquired
      // Persist before the profile wait so a restart or a later logout can always resume
      // revocation from a durable grant, even when the attempt is cancelled here.
      await store.write({ phase: "verifying", grant: acquired })
      durable = true
      input.signal.throwIfAborted()
      const session = await oauth.profileSession(acquired, input.signal, () => input.signal.throwIfAborted())
      input.signal.throwIfAborted()
      const displayName = session.profile.name ?? session.profile.email
      const ids = input.reconnect ? await legacy?.ids() : undefined
      const legacyCleanup = legacy && ids?.length ? { database: legacy.database, ids } : undefined
      if (input.expected === undefined && input.reconnect)
        return {
          kind: "confirm" as const,
          grant: acquired,
          session,
          displayName,
          account: { email: session.profile.email, name: session.profile.name },
          legacyCleanup,
        }
      if (input.expected !== undefined && acquired.sub !== input.expected)
        throw new ManagedAccountError("account_mismatch")
      if (!input.reconnect && (await legacyPresent?.())) throw new ManagedAccountError("account_mismatch")
      const handle = await store.write({ phase: "active", grant: acquired }, input.signal, legacyCleanup)
      // The publish is durable before its old-item cleanup finishes, so re-check cancellation
      // after the write: a cancel that won during cleanup must still transition to revoking.
      input.signal.throwIfAborted()
      cached = { ...activeAccount(oauth, acquired, handle), session }
      return { kind: "published" as const, displayName }
    } catch (error) {
      await discard(store, oauth, { grant, durable, enrolling })
      cached = undefined
      throw error
    }
  }

  async function start(
    rev: number,
    flow: "device" | "loopback",
    signal: AbortSignal,
    challenge: PromiseWithResolvers<{ url: string; instructions: string }>,
    reconnect?: ManagedReconnect,
  ) {
    try {
      const result = await queued(() =>
        local.run(async (store, oauth) => {
          if (rev !== revision) throw new ManagedAccountError("cancelled")
          const record: StoredAccountRecord | undefined = await store.read(signal)
          const meta = await store.metadata()
          if (meta.revoking || record?.phase === "verifying" || record?.phase === "revoking")
            throw new ManagedAccountError("revocation_pending")
          if (record?.phase === "active") throw new ManagedAccountError("already_signed_in")
          // Only a subject this store published after an issuer profile exchange may pin the account. With none, the
          // fresh grant is held non-active until the host confirms the exact attempt it saw.
          const expected = reconnect ? (meta.accountId ?? undefined) : undefined
          return enroll(store, oauth, {
            flow,
            signal,
            challenge,
            expected,
            reconnect: reconnect !== undefined,
          })
        }),
      )
      retryAt = 0
      return result
    } catch (error) {
      const failed = normalize(error, signal)
      if (failed.reason === "rate_limited" && failed.retryAfterSeconds !== undefined)
        retryAt = Date.now() + failed.retryAfterSeconds * 1_000
      if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle", failure: detail(failed) }
      challenge.reject(failed)
      throw failed
    }
  }

  // Revoke this attempt's exact grant; under the store lock, never mutate a newer account or attempt.
  async function revokeHeld(grant: Grant) {
    await queued(() =>
      local.run(async (store, oauth) => {
        const record = await store.read()
        const meta = await store.metadata()
        if (
          meta.handle !== null &&
          !meta.revoking &&
          record?.phase === "verifying" &&
          record.grant.refresh === grant.refresh
        ) {
          await store.fenceRevocation().catch(() => undefined)
          try {
            await store.write({ phase: "revoking", refresh: grant.refresh })
          } catch {
            // The metadata fence is durable; the issuer call below is still the cleanup.
          }
          try {
            await oauth.revoke(grant.refresh, AbortSignal.timeout(10_000))
          } catch {
            throw new ManagedAccountError("revocation_pending")
          }
          await store.clear(undefined, "issuer_revoked")
          return
        }
        // The held grant is no longer the live record. Revoke that exact refresh at the issuer only.
        await oauth.revoke(grant.refresh, AbortSignal.timeout(10_000)).catch(() => undefined)
      }),
    ).catch(() => undefined)
  }

  async function confirmHeld(revisionToConfirm: number, signal: AbortSignal): Promise<{ displayName: string }> {
    const awarded = attempt
    if (awarded.kind !== "confirm" || awarded.revision !== revisionToConfirm || awarded.publishing)
      throw new ManagedAccountError("account_busy")
    awarded.publishing = true
    try {
      await queued(() =>
        local.run(async (store, oauth) => {
          signal.throwIfAborted()
          const record = await store.read(signal)
          const meta = await store.metadata()
          if (meta.revoking || record?.phase !== "verifying" || record.grant.refresh !== awarded.grant.refresh)
            throw new ManagedAccountError("account_busy")
          // Before the store commits its pointer and verified subject together, Cancel wins. After that, sign out.
          const handle = await store.write({ phase: "active", grant: awarded.grant }, signal, awarded.legacyCleanup)
          if (attempt === awarded) {
            cached = { ...activeAccount(oauth, awarded.grant, handle), session: awarded.session }
            attempt = { kind: "idle" }
          }
        }),
      )
      return { displayName: awarded.displayName }
    } catch (error) {
      const failed = normalize(error, signal)
      await revokeHeld(awarded.grant)
      if (attempt === awarded) attempt = { kind: "idle", failure: detail(failed) }
      throw failed
    }
  }

  async function begin(
    flow: "device" | "loopback",
    signal: AbortSignal,
    reconnect?: ManagedReconnect,
  ): Promise<ManagedAuthorization> {
    if (signal.aborted) throw new ManagedAccountError("cancelled")
    if (attempt.kind === "sign_in" || attempt.kind === "confirm") throw new ManagedAccountError("sign_in_in_progress")
    if (attempt.kind === "sign_out") throw new ManagedAccountError("account_busy")
    if (flow === "device" && Date.now() < retryAt) throw cooldown()
    const rev = ++revision
    const controller = new AbortController()
    attempt = { kind: "sign_in", revision: rev, controller }
    const pending = Promise.withResolvers<{ url: string; instructions: string }>()
    const attemptSignal = AbortSignal.any([signal, controller.signal])
    // A publishing confirm observes this signal in the store. An unclaimed hold has no publisher to clean it up.
    attemptSignal.addEventListener(
      "abort",
      () => {
        const value = attempt
        if (value.kind !== "confirm" || value.revision !== rev || value.publishing) return
        attempt = { kind: "idle", failure: { reason: "cancelled" } }
        void revokeHeld(value.grant)
      },
      { once: true },
    )
    const completion = start(rev, flow, attemptSignal, pending, reconnect)
      .then((outcome): ManagedCompletion => {
        if (outcome.kind !== "confirm") return { displayName: outcome.displayName }
        if (attempt.kind !== "sign_in" || attempt.revision !== rev || attemptSignal.aborted) {
          void revokeHeld(outcome.grant)
          throw new ManagedAccountError("cancelled")
        }
        attempt = {
          kind: "confirm",
          revision: rev,
          controller,
          grant: outcome.grant,
          session: outcome.session,
          displayName: outcome.displayName,
          legacyCleanup: outcome.legacyCleanup,
          publishing: false,
        }
        return { displayName: outcome.displayName, account: outcome.account, confirmationRequired: true }
      })
      .finally(() => {
        if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle" }
      })
    // The host may only read the challenge and never await completion; keep that rejection handled.
    void completion.catch(() => undefined)
    let value: { url: string; instructions: string }
    try {
      value = await pending.promise
    } catch (error) {
      const failed = normalize(error, controller.signal)
      if (failed.reason === "rate_limited" && failed.retryAfterSeconds !== undefined)
        retryAt = Date.now() + failed.retryAfterSeconds * 1_000
      if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle", failure: detail(failed) }
      throw failed
    }
    return {
      ...value,
      complete: () => completion,
      confirm: reconnect ? () => confirmHeld(rev, attemptSignal) : undefined,
      cancel: () => {
        if (attempt.kind === "sign_in" && attempt.revision === rev)
          attempt = { kind: "idle", failure: { reason: "cancelled" } }
        controller.abort()
      },
    }
  }

  function attemptStatus(): ManagedStatus | undefined {
    if (current().kind === "sign_in" || current().kind === "confirm") return { state: "pending" }
    if (current().kind === "sign_out") return { state: "failed", reason: "revocation_pending" }
    return undefined
  }

  function failureStatus(failure: Failure): ManagedStatus {
    if (failure.reason === "rate_limited") {
      const seconds = Math.min(600, Math.max(1, Math.ceil((retryAt - Date.now()) / 1_000)))
      return { state: "failed", reason: "rate_limited", retryAfterSeconds: seconds }
    }
    return failure.retryAfterSeconds === undefined
      ? { state: "failed", reason: failure.reason }
      : { state: "failed", reason: failure.reason, retryAfterSeconds: failure.retryAfterSeconds }
  }

  function activeAccount(oauth: AccountClient, grant: Grant, handle: string, policy?: PolicyGrant): ActiveAccount {
    // Hash only the random record pointer, never the grant. The result is for equality, not lookup or ordering.
    // Every publish (including a policy-only change) writes a new handle, so the version changes with the policy.
    const accountVersion = createHash("sha256").update("kilo:v2:managed-account:").update(handle).digest("base64url")
    return { oauth, grant, handle, accountVersion, policy }
  }

  function signedIn(session: ProfileSession, version: string, meta: AccountMetadata): ManagedStatus {
    return {
      state: "signed_in",
      displayName: session.profile.name ?? session.profile.email,
      version,
      ...(meta.legacyCleanup && meta.legacyCleanup.database === legacy?.database
        ? { cleanupPending: true as const }
        : {}),
    }
  }

  function idleStatus(empty = false): ManagedStatus {
    const idle = current()
    if (idle.kind === "sign_in" || idle.kind === "confirm") return { state: "pending" }
    if (idle.kind === "sign_out") return { state: "failed", reason: "revocation_pending" }
    if (idle.failure) return failureStatus(idle.failure)
    return empty ? { state: "signed_out", version: null } : { state: "signed_out" }
  }

  async function coldStatus(signal: AbortSignal, owner: Attempt, version: number): Promise<ManagedStatus | undefined> {
    try {
      const { oauth, record, meta } = await snapshot(signal)
      if (!ownsRead(owner, version)) return undefined
      if (meta.revoking) return { state: "failed", reason: "revocation_pending" }
      // Only the fresh metadata read in status() can certify absence; a missing keyring record cannot.
      if (meta.handle === null) return undefined
      if (!record || record.phase === "enrolling") return idleStatus()
      if (record.phase === "verifying" || record.phase === "revoking")
        return { state: "failed", reason: "revocation_pending" }
      const { grant } = record
      const { handle } = meta
      const check = () => durableFence(handle, owner, version)
      const session = await oauth.profileSession(grant, signal, check).catch(async (error: unknown) => {
        if (!ownsRead(owner, version)) return undefined
        // The issuer can reject the old grant after another process has already published its replacement.
        const live = await local.handle()
        if (live.revoking || live.handle !== handle) return undefined
        await evictInactive(error, oauth, grant.refresh, handle)
        throw error
      })
      if (!session) return undefined
      await check()
      if (!ownsRead(owner, version)) return undefined
      cached = { ...activeAccount(oauth, grant, handle, record.policy), session }
      return signedIn(session, cached.accountVersion, meta)
    } catch (error) {
      if (!ownsRead(owner, version)) return undefined
      return { state: "failed", ...detail(normalize(error, signal)) }
    }
  }

  async function status(signal: AbortSignal): Promise<ManagedStatus> {
    for (let tries = 0; tries < 3; tries++) {
      if (signal.aborted) return { state: "failed", reason: "cancelled" }
      const phase = attemptStatus()
      if (phase) return phase
      const owner = current()
      const version = generation
      const observed = cached
      let live: AccountMetadata
      try {
        live = await local.handle()
      } catch (error) {
        if (!ownsRead(owner, version) || observed !== cached) continue
        return { state: "failed", ...detail(normalize(error, signal)) }
      }
      if (!ownsRead(owner, version) || observed !== cached) continue
      const warm = cachedFor(live)
      if (live.revoking) return { state: "failed", reason: "revocation_pending" }
      if (live.handle === null) return idleStatus(true)
      if (warm?.session && Date.now() < warm.session.expiresAt - 1_000)
        return signedIn(warm.session, warm.accountVersion, live)
      const cold = await coldStatus(signal, owner, version)
      if (cold && ownsRead(owner, version)) return cold
    }
    return { state: "failed", reason: "unavailable" }
  }

  function activeOwner(signal: AbortSignal) {
    signal.throwIfAborted()
    const owner = current()
    if (owner.kind === "sign_in" || owner.kind === "confirm") throw new ManagedAccountError("sign_in_in_progress")
    if (owner.kind === "sign_out") throw new ManagedAccountError("account_busy")
    return owner
  }

  async function active(signal: AbortSignal, owner: Attempt, version: number): Promise<ActiveAccount> {
    const read = await snapshot(signal)
    assertOwner(owner, version)
    if (read.meta.revoking) throw new ManagedAccountError("revocation_pending")
    if (!read.record || read.record.phase === "enrolling" || read.meta.handle === null)
      throw new ManagedAccountError("inactive")
    if (read.record.phase === "verifying" || read.record.phase === "revoking")
      throw new ManagedAccountError("revocation_pending")
    return activeAccount(read.oauth, read.record.grant, read.meta.handle, read.record.policy)
  }

  async function profile(signal: AbortSignal) {
    try {
      const owner = activeOwner(signal)
      const version = generation
      const live = await local.handle()
      assertOwner(owner, version)
      const warm = cachedFor(live)
      if (live.revoking) throw new ManagedAccountError("revocation_pending")
      if (live.handle === null) throw new ManagedAccountError("inactive")
      if (warm?.session && Date.now() < warm.session.expiresAt - 1_000)
        return { ...warm.session.profile, accountVersion: warm.accountVersion }
      const account = await active(signal, owner, version)
      const { oauth, grant, handle } = account
      assertOwner(owner, version)
      const check = () => durableFence(handle, owner, version)
      const session = await oauth.profileSession(grant, signal, check).catch(async (error: unknown) => {
        await evictInactive(error, oauth, grant.refresh, handle)
        throw error
      })
      await check()
      assertOwner(owner, version)
      cached = { ...account, session }
      return { ...session.profile, accountVersion: account.accountVersion }
    } catch (error) {
      throw normalize(error, signal)
    }
  }

  async function balance(signal: AbortSignal) {
    try {
      const owner = activeOwner(signal)
      const version = generation
      const live = await local.handle()
      assertOwner(owner, version)
      const warm = cachedFor(live)
      if (live.revoking) throw new ManagedAccountError("revocation_pending")
      if (live.handle === null) throw new ManagedAccountError("inactive")
      const account = warm ?? (await active(signal, owner, version))
      assertOwner(owner, version)
      const { oauth, grant, handle } = account
      const check = () => durableFence(handle, owner, version)
      const value = await oauth.balance(grant, signal, check).catch(async (error: unknown) => {
        await evictInactive(error, oauth, grant.refresh, handle)
        throw error
      })
      await check()
      assertOwner(owner, version)
      if (cached?.handle !== handle) cached = account
      return { ...value, accountVersion: account.accountVersion }
    } catch (error) {
      throw normalize(error, signal)
    }
  }

  // D312: the only resumable half of a reconnect. It removes the exact persisted legacy row(s) without touching or
  // re-enrolling the managed grant, and it runs only while this store holds a verified active account.
  async function retryLegacyCleanup(signal: AbortSignal): Promise<void> {
    if (!legacy) throw new ManagedAccountError("not_available_in_this_mode")
    if (signal.aborted) throw new ManagedAccountError("cancelled")
    try {
      await queued(() =>
        local.run(async (store) => {
          if (signal.aborted) throw new ManagedAccountError("cancelled")
          const meta = await store.metadata()
          if (meta.revoking) throw new ManagedAccountError("revocation_pending")
          const record = meta.handle === null ? undefined : await store.read(signal)
          if (record?.phase !== "active") throw new ManagedAccountError("inactive")
          const cleanup = meta.legacyCleanup
          if (!cleanup) return
          if (cleanup.database !== legacy.database) throw new ManagedAccountError("cleanup_pending")
          try {
            await legacy.remove(cleanup.ids)
            await store.clearCleanupPending()
          } catch {
            throw new ManagedAccountError("cleanup_pending")
          }
        }),
      )
    } catch (error) {
      throw normalize(error, signal)
    }
  }

  async function revokeStoredPolicies(
    store: AccountStore,
    oauth: AccountClient,
    signal: AbortSignal,
    fallback?: PolicyGrant,
  ) {
    const pending: PolicyRevocations = store.policyRevocations
      ? await store.policyRevocations(signal, { fallback })
      : {
          grants: fallback ? [{ sid: fallback.sid, refresh: fallback.refresh }] : [],
          recovery: "complete",
          failed: false,
        }
    let failed = pending.failed
    for (const { refresh, sid } of pending.grants) {
      try {
        await oauth.revoke(refresh, signal)
        oauth.forget(refresh)
        await store.acknowledgePolicy?.(sid)
      } catch {
        failed = true
      }
    }
    if (failed) throw new ManagedAccountError("revocation_pending")
    return pending.recovery
  }

  async function revokePendingPolicies(pending: PolicyRevocations, oauth: AccountClient, signal: AbortSignal) {
    let failed = pending.failed
    for (const { refresh, sid } of pending.grants) {
      try {
        await oauth.revoke(refresh, signal)
        oauth.forget(refresh)
        await queued(() => local.run(async (store) => store.acknowledgePolicy?.(sid)))
      } catch {
        failed = true
      }
    }
    if (failed) throw new ManagedAccountError("revocation_pending")
    return pending.recovery
  }

  async function versionedAccount(accountVersion: string, signal: AbortSignal) {
    const owner = activeOwner(signal)
    const version = generation
    const live = await local.handle()
    assertOwner(owner, version)
    if (live.revoking || live.handle === null) throw new ManagedAccountError("inactive")
    const account = cachedFor(live) ?? (await active(signal, owner, version))
    if (account.accountVersion !== accountVersion) throw new ManagedAccountError("inactive")
    return { account, owner, version }
  }

  async function organization(): Promise<string | null> {
    const signal = AbortSignal.timeout(10_000)
    try {
      const { record, meta } = await snapshot(signal)
      if (meta.revoking || record?.phase !== "active") return null
      return record.policy?.org ?? null
    } catch (error) {
      throw normalize(error, signal)
    }
  }

  async function organizations(refresh?: boolean, signal?: AbortSignal): Promise<ManagedOrganizations> {
    const sig = signal ?? AbortSignal.timeout(30_000)
    try {
      const owner = activeOwner(sig)
      const version = generation
      const account = await active(sig, owner, version)
      const { oauth, grant, handle } = account
      const resolve = oauth.organizations ?? oauth.clientContext
      if (!resolve) throw new ManagedAccountError("not_available_in_this_mode")
      const context = await resolve(grant, sig, refresh).catch(async (error: unknown) => {
        await evictInactive(error, oauth, grant.refresh, handle)
        throw error
      })
      await durableFence(handle, owner, version)
      assertOwner(owner, version)
      if (cached?.handle !== handle) cached = account
      const state = context.state
      const managed = new Map(
        state.status === "available" ? state.organizations.map((item) => [item.id, item.managed] as const) : [],
      )
      const listed: ManagedOrganization[] = (context.profile?.organizations ?? []).map((item) => {
        const isManaged = managed.get(item.id)
        return {
          id: item.id,
          name: item.name,
          role: item.role,
          ...(isManaged !== undefined ? { managed: isManaged } : {}),
        }
      })
      for (const item of state.status === "available" ? state.organizations : []) {
        if (!listed.some((entry) => entry.id === item.id)) listed.push({ id: item.id, name: "", managed: item.managed })
      }
      return {
        accountVersion: account.accountVersion,
        profile: context.profile
          ? { email: context.profile.email, name: context.profile.name ?? null }
          : cached?.session?.profile,
        organizations: listed,
        selectedOrganizationId: account.policy?.org ?? null,
        hasPersonalAccount:
          state.status === "available" ? state.hasPersonalAccount : (context.profile?.hasPersonalAccount ?? false),
        lockedOrganizationId: state.status === "available" ? state.lockedOrganizationId : null,
        ...(state.status === "available" && state.lockedOrganizationId !== null
          ? { lockedOrganization: state.lockedOrganization }
          : {}),
        context,
      }
    } catch (error) {
      throw normalize(error, sig)
    }
  }

  // The enterprise verification of v1 `verifyOrganizationSelection` (account/local.ts), enforced here so neither
  // the CLI `select-organization` command nor the `organization.set` RPC can leave a locked organization, select
  // a disabled personal account, or publish a selection the issuer no longer offers. The production client always
  // resolves the issuer context; a driver without that read has no context to verify against.
  async function verifySelection(oauth: AccountClient, grant: Grant, org: string | null, sig: AbortSignal) {
    const resolve = oauth.organizations ?? oauth.clientContext
    if (!resolve) return undefined
    const { state, profile, expiresAt } = await resolve(grant, sig, true)
    if (state.status !== "available")
      throw new ManagedAccountError(state.reason === "credential_rejected" ? "inactive" : "denied")
    if (Date.now() >= expiresAt) throw new ManagedAccountError("unavailable")
    if (state.lockedOrganizationId && state.lockedOrganization.status === "access_blocked")
      throw new ManagedAccountError("denied")
    if (state.lockedOrganizationId && state.lockedOrganizationId !== org) throw new ManagedAccountError("denied")
    if (org === null && !state.hasPersonalAccount) throw new ManagedAccountError("denied")
    const enrollment = state.organizations.find((item) => item.id === org)
    if (
      org !== null &&
      (!enrollment || (!state.lockedOrganizationId && !profile?.organizations?.some((item) => item.id === org)))
    )
      throw new ManagedAccountError("invalid_request")
    sig.throwIfAborted()
    return enrollment
  }

  // A managed organization's permission policy must verify before its grant is published, exactly as on v1: the
  // policy endpoint is read with the freshly issued policy grant, and an enrolled (managed) organization whose
  // policy does not come back managed is refused. The caller revokes the issued grant when this throws.
  async function verifyPolicy(
    oauth: AccountClient,
    grant: Grant,
    policy: PolicyGrant,
    enrollment: { readonly managed: boolean } | undefined,
    sig: AbortSignal,
  ) {
    const mint = oauth.policyToken ?? oauth.policy
    if (!mint) return
    const token = await mint(policy, sig)
    const result = await policyClient.get({
      origin: token.origin,
      token: token.access,
      account: grant.sub,
      organization: policy.org,
      os: policyOs,
    })
    sig.throwIfAborted()
    if (
      Date.now() >= token.expiresAt ||
      result.status !== "ok" ||
      (enrollment?.managed && !result.entry.policy.managed)
    )
      throw new ManagedAccountError("unavailable")
  }

  async function setOrganization(
    org: string | null,
    signal?: AbortSignal,
    interaction?: ManagedOrganizationInteraction,
  ): Promise<{ organization: string | null; accountVersion: string }> {
    const sig = signal ?? new AbortController().signal
    try {
      const owner = activeOwner(sig)
      const version = generation
      const snap = await snapshot(sig)
      assertOwner(owner, version)
      if (snap.meta.revoking) throw new ManagedAccountError("revocation_pending")
      if (snap.record?.phase !== "active" || snap.meta.handle === null) throw new ManagedAccountError("inactive")
      const { grant, policy: previousPolicy } = snap.record
      const handleVersion = snap.meta.handle
      const oauth = snap.oauth
      if (!(await oauth.status(grant, sig))) throw new ManagedAccountError("inactive")
      // Verified for every selection, including clearing to personal with no policy grant yet: a locked or
      // org-only account must not reach the publish below from any surface.
      const enrollment = await verifySelection(oauth, grant, org, sig)
      assertOwner(owner, version)
      if (org === null && !previousPolicy)
        return { organization: null, accountVersion: activeAccount(oauth, grant, handleVersion).accountVersion }
      const publish = (policy: PolicyGrant | undefined) =>
        queued(() =>
          local.run(async (store, liveOauth) => {
            sig.throwIfAborted()
            const meta = await store.metadata()
            if (meta.revoking || meta.handle !== handleVersion) throw new ManagedAccountError("account_busy")
            const live = await store.read(sig)
            if (live?.phase !== "active" || live.grant.refresh !== grant.refresh)
              throw new ManagedAccountError("account_busy")
            if (live.policy) {
              if (!store.rememberPolicy) throw new ManagedAccountError("store_unavailable")
              await store.rememberPolicy(live.policy)
            }
            const handle = await store.write({ phase: "active", grant, ...(policy ? { policy } : {}) }, sig)
            const account = activeAccount(liveOauth, grant, handle, policy)
            cached = { ...account, session: cached?.session }
            return account.accountVersion
          }),
        )
      let issued: PolicyGrant | undefined
      let journaled = false
      let accountVersion: string
      try {
        if (org === null) {
          accountVersion = await publish(undefined)
        } else {
          if (!oauth.acquirePolicy) throw new ManagedAccountError("not_available_in_this_mode")
          let published: string | undefined
          await oauth.acquirePolicy(
            org,
            grant,
            interaction?.display ?? (() => {}),
            interaction?.open ?? (async () => {}),
            sig,
            async (policyGrant, authorized) => {
              issued = policyGrant
              await queued(() =>
                local.run(async (store) => {
                  if (!store.rememberPolicy) throw new ManagedAccountError("store_unavailable")
                  await store.rememberPolicy(policyGrant, handleVersion)
                }),
              )
              journaled = true
              if (!authorized) return
              await verifyPolicy(oauth, grant, policyGrant, enrollment, sig)
              published = await publish(policyGrant)
            },
          )
          if (published === undefined) throw new ManagedAccountError("unavailable")
          accountVersion = published
        }
      } catch (error) {
        if (issued) {
          const { sid, refresh } = issued
          for (let remaining = journaled ? 0 : 2; ; remaining--) {
            try {
              await oauth.revoke(refresh, AbortSignal.timeout(10_000))
              break
            } catch {
              if (remaining === 0) throw new ManagedAccountError(journaled ? "revocation_pending" : "store_unavailable")
              await sleep(250)
            }
          }
          oauth.forget(refresh)
          await queued(() => local.run(async (store) => store.acknowledgePolicy?.(sid))).catch(() => undefined)
        }
        throw error
      }
      try {
        const pending = await queued(() =>
          local.run(async (store) => {
            const live = await store.read(sig)
            const except = live?.phase === "active" || live?.phase === "revoking" ? live.policy?.sid : undefined
            if (!store.policyRevocations)
              return {
                grants:
                  previousPolicy && previousPolicy.sid !== except
                    ? [{ sid: previousPolicy.sid, refresh: previousPolicy.refresh }]
                    : [],
                recovery: "complete" as const,
                failed: false,
              }
            return store.policyRevocations(sig, { except, retiring: true })
          }),
        )
        const recovery = await revokePendingPolicies(pending, oauth, sig)
        if (recovery !== "complete") throw new ManagedAccountError("revocation_pending")
      } catch (error) {
        if (sig.aborted) throw error
        throw new ManagedAccountError("revocation_pending")
      }
      return { organization: org, accountVersion }
    } catch (error) {
      throw normalize(error, sig)
    }
  }

  async function policyToken(signal?: AbortSignal): Promise<ManagedPolicyToken> {
    const sig = signal ?? AbortSignal.timeout(30_000)
    try {
      const owner = activeOwner(sig)
      const version = generation
      const account = await active(sig, owner, version)
      const policy = account.policy
      if (!policy) throw new ManagedAccountError("not_available_in_this_mode")
      const mint = account.oauth.policyToken ?? account.oauth.policy
      if (!mint) throw new ManagedAccountError("not_available_in_this_mode")
      const token = await mint(policy, sig).catch(async (error: unknown) => {
        await evictInactive(error, account.oauth, policy.refresh, account.handle)
        throw error
      })
      await durableFence(account.handle, owner, version)
      assertOwner(owner, version)
      if (cached?.handle !== account.handle) cached = account
      return { ...token, organization: policy.org, accountVersion: account.accountVersion }
    } catch (error) {
      throw normalize(error, sig)
    }
  }

  async function autoRoutingToken(accountVersion: string, purpose: AutoRoutingPurpose, signal?: AbortSignal) {
    const sig = signal ?? AbortSignal.timeout(30_000)
    try {
      const { account, owner, version } = await versionedAccount(accountVersion, sig)
      if (account.policy) throw new ManagedAccountError("not_available_in_this_mode")
      if (!account.oauth.autoRoutingToken) throw new ManagedAccountError("not_available_in_this_mode")
      const token = await account.oauth.autoRoutingToken(account.grant, purpose, sig).catch(async (error: unknown) => {
        await evictInactive(error, account.oauth, account.grant.refresh, account.handle)
        throw error
      })
      await durableFence(account.handle, owner, version)
      assertOwner(owner, version)
      if (cached?.handle !== account.handle) cached = account
      return { ...token, accountVersion }
    } catch (error) {
      throw normalize(error, sig)
    }
  }

  async function autoRoutingFetch(accountVersion: string, url: string, init: RequestInit): Promise<Response> {
    const signal = init.signal ?? AbortSignal.timeout(30_000)
    try {
      const { account, owner, version } = await versionedAccount(accountVersion, signal)
      // Organization-scoped custom auto routing is not available in this account mode (v1 serve.ts).
      if (account.policy) throw new ManagedAccountError("not_available_in_this_mode")
      if (!account.oauth.autoRouting) throw new ManagedAccountError("not_available_in_this_mode")
      const response = await account.oauth
        .autoRouting(account.grant, url, init, signal, () => durableFence(account.handle, owner, version))
        .catch(async (error: unknown) => {
          await evictInactive(error, account.oauth, account.grant.refresh, account.handle)
          throw error
        })
      if (cached?.handle !== account.handle) cached = account
      return response
    } catch (error) {
      throw normalize(error, signal)
    }
  }

  async function gatewayFetch(accountVersion: string, url: string, init: RequestInit): Promise<Response> {
    const signal = init.signal ?? AbortSignal.timeout(300_000)
    try {
      const { account, owner, version } = await versionedAccount(accountVersion, signal)
      if (!account.oauth.gateway) throw new ManagedAccountError("not_available_in_this_mode")
      // Only the version-checked account selection can route the authenticated Gateway request.
      const headers = new Headers(init.headers)
      if (account.policy) headers.set("X-KILOCODE-ORGANIZATIONID", account.policy.org)
      else headers.delete("X-KILOCODE-ORGANIZATIONID")
      const response = await account.oauth
        .gateway(account.grant, url, { ...init, headers }, signal, () => durableFence(account.handle, owner, version))
        .catch(async (error: unknown) => {
          await evictInactive(error, account.oauth, account.grant.refresh, account.handle)
          throw error
        })
      if (cached?.handle !== account.handle) cached = account
      return response
    } catch (error) {
      throw normalize(error, signal)
    }
  }

  async function authorizeGateway(accountVersion: string, request: Request, signal: AbortSignal) {
    const owner = activeOwner(signal)
    const version = generation
    const live = await local.handle()
    assertOwner(owner, version)
    if (live.revoking || live.handle === null) throw new ManagedAccountError("inactive")
    const account = cachedFor(live) ?? (await active(signal, owner, version))
    if (account.accountVersion !== accountVersion) throw new ManagedAccountError("inactive")
    const { oauth, grant, handle, policy } = account
    const mint = await oauth
      .authorizeGateway(grant, request, signal, () => durableFence(handle, owner, version), policy?.org)
      .catch(async (error: unknown) => {
        await evictInactive(error, oauth, grant.refresh, handle)
        throw error
      })
    if (version === generation && cached?.handle !== handle) cached = account
    return {
      refuse: async () => {
        if (!cached || cached.handle !== handle || cached.accountVersion !== accountVersion) return
        oauth.invalidate?.(grant, mint)
      },
    }
  }

  function logout(signal: AbortSignal): Promise<void> {
    if (attempt.kind === "sign_out") return attempt.promise
    revision++
    generation++
    cached = undefined
    if (attempt.kind === "sign_in" || attempt.kind === "confirm") attempt.controller.abort()
    let failure: Failure | undefined
    let promise!: Promise<void>
    const work = queued(async () => {
      if (signal.aborted) throw new ManagedAccountError("cancelled")
      // Hold the cross-process store lock through issuer revocation and clear. A process that
      // starts a new sign-in cannot acquire the same store until this logout has finished.
      await local.run(async (store, oauth) => {
        const record: StoredAccountRecord | undefined = await store.read(signal)
        let refresh: string | undefined
        const policy = record?.phase === "active" || record?.phase === "revoking" ? record.policy : undefined
        if (record?.phase === "active" || record?.phase === "verifying") {
          refresh = record.grant.refresh
          // Durable metadata fence before the issuer call and before the native write, so a
          // failed native write still leaves another process reading this grant as revoking.
          await store.fenceRevocation()
          try {
            await store.write({ phase: "revoking", refresh, ...(policy ? { policy } : {}) }, signal)
          } catch {
            // The fence is durable; continue to the issuer revocation.
          }
        } else if (record?.phase === "revoking") {
          refresh = record.refresh
        }
        oauth.forget()
        if (refresh) {
          try {
            await oauth.revoke(refresh, signal)
          } catch {
            throw new ManagedAccountError("revocation_pending")
          }
        }
        await revokeStoredPolicies(store, oauth, signal, policy)
        const completed =
          record?.phase === "enrolling" ? "enrollment_abandoned" : refresh ? "issuer_revoked" : undefined
        await store.clear(signal, completed)
      })
    })
    promise = work
      .catch((error: unknown) => {
        const failed = new ManagedAccountError(signal.aborted ? "cancelled" : classify(error))
        failure = detail(failed)
        throw failed
      })
      .finally(() => {
        if (attempt.kind === "sign_out" && attempt.promise === promise) attempt = { kind: "idle", failure }
      })
    attempt = { kind: "sign_out", promise }
    return promise
  }

  return {
    authorize: (flow, signal) => begin(flow, signal),
    reconnect: (request, signal) => begin(request.flow, signal, request),
    status,
    profile,
    balance,
    gatewayBase: () => gatewayBaseURL(environment(process.env.KILO_CLI_UTS_ENVIRONMENT)),
    managedApiBase: () => managedApiBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT)),
    managedAutoRoutingBase: () => managedAutoRoutingBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT)),
    managedGatewayBase: () => managedGatewayBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT)),
    authorizeGateway,
    gatewayFetch,
    organization,
    organizations,
    setOrganization,
    policyToken,
    autoRoutingToken,
    autoRoutingFetch,
    autoRouting: autoRoutingFetch,
    retryLegacyCleanup,
    logout,
  }
}
