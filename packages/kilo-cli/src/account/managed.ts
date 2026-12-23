import {
  AutoRoutingReauthorizationRequired,
  GatewayReauthorizationRequired,
  RateLimitError,
  environment,
  gatewayBaseURL,
  managedApiBase,
  managedAutoRoutingBase,
  managedGatewayBase,
  type Display,
  type Grant,
  type PolicyGrant,
} from "./uts"
import type { AccountMetadata, LegacyCleanup, PolicyRevocations } from "./store"
import {
  ManagedAccountError,
  accountIdentityFor,
  accountVersionFor,
  classify,
  createLocalAccount,
  deviceKey,
  discardEnrollment,
  organizationRefusal,
  revokePolicyGrants,
  revokeStoredPolicies,
  type AccountClient,
  type AccountStore,
  type ActiveAccount,
  type Attempt,
  type CachedAccount,
  type Failure,
  type LocalAccount,
  type ManagedAccount,
  type ManagedAccountIdentity,
  type ManagedAuthorization,
  type ManagedCompletion,
  type ManagedReconnect,
  type ManagedStatus,
  type ManagedStatusSnapshot,
  type ProfileSession,
  type StoredAccountRecord,
} from "./managed-shared"
import { createOrganizationActions, loginRecord } from "./managed-organization"
import { createOrganizationAttempts } from "./managed-organization-attempt"
import { createGatewayActions } from "./managed-gateway"
import { createOrganizationReads } from "./managed-verified"
import { createWindowScope } from "./managed-window"
import { OrganizationAccessBlockedError } from "./uts-loopback"
import { OAuthError, SignInRefusedError, TransportError } from "./uts-transport"

export { ManagedAccountError } from "./managed-shared"
export type {
  AccountClient,
  AccountStore,
  LocalAccount,
  ManagedAccount,
  ManagedAccountIdentity,
  ManagedAuthorization,
  ManagedBalance,
  ManagedCompletion,
  ManagedFailure,
  ManagedOrganization,
  ManagedOrganizationInteraction,
  ManagedOrganizations,
  ManagedPolicyToken,
  ManagedProfile,
  ManagedReconnect,
  ManagedSetOrganizationResult,
  ManagedStatus,
  ManagedStatusSnapshot,
  StoredAccountRecord,
} from "./managed-shared"
export function createManagedAccount(
  local: LocalAccount = createLocalAccount(),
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
  let awaitingApproval = false // A sign-in holds the store until the user approves it; no account is active.
  let tail = Promise.resolve()
  // Window scope: this process's organization is the in-memory window policy (see managed-window.ts), bound to the
  // exact signed-in account; the shared store record is never rewritten by a window switch.
  const scope = createWindowScope({
    snapshot,
    cachedPolicy: (org, grant, sig) => queued(() => local.run(async (store) => store.cachedPolicy?.(org, grant, sig))),
    rememberWindowSession: (window, handle, sub, sid, org) =>
      queued(() =>
        local.run(async (store) => {
          const meta = await store.metadata()
          if (meta.revoking || meta.handle !== handle) return
          store.rememberWindowSessionOrganization?.(window, sub, sid, org)
        }),
      ).catch(() => undefined),
  })
  const windowScope = scope.enabled
  const windowID = scope.windowID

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
    if (error instanceof OrganizationAccessBlockedError)
      return organizationRefusal("denied", "organization_access_blocked")
    if (error instanceof SignInRefusedError && error.detail)
      return new ManagedAccountError("denied", undefined, undefined, error.detail)
    if (error instanceof RateLimitError) return new ManagedAccountError("rate_limited", error.retryAfterSeconds)
    if (error instanceof AutoRoutingReauthorizationRequired || error instanceof GatewayReauthorizationRequired)
      return new ManagedAccountError("reauthorize_required", undefined, error.message)
    if (error instanceof TransportError)
      return new ManagedAccountError("unavailable", undefined, undefined, undefined, true)
    const transient =
      error instanceof OAuthError && (error.status >= 500 || error.code === "temporarily_unavailable")
    return new ManagedAccountError(classify(error), undefined, undefined, undefined, transient || undefined)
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

  // Window scope: the cached account applies only under the window policy bound to exactly that account.
  function overlay(account: CachedAccount): CachedAccount | undefined {
    if (!windowScope) return account
    const bound = scope.bound(account.handle, account.grant)
    if (!bound) return undefined
    if (account.policy === bound.policy) return account
    return { ...account, policy: bound.policy, accountVersion: scope.version(account.handle, bound.policy) }
  }

  function applyWindowPolicy(ticket: number, handle: string, grant: Grant, policy: PolicyGrant | undefined) {
    scope.apply(ticket, handle, grant, policy)
    if (cached) cached = overlay(cached) ?? cached
  }

  function cachedFor(live: AccountMetadata) {
    if (live.revoking || cached?.handle !== live.handle) {
      cached = undefined
      return undefined
    }
    const view = overlay(cached)
    if (view) cached = view
    return view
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
      local.run(async (store, oauth) => {
        const record = await store.read(signal)
        const active = windowScope && record?.phase === "active" ? record.grant : undefined
        const windowSession =
          active && windowID ? store.windowSessionOrganization?.(windowID, active.sub, active.sid) : undefined
        const windowDefault = active ? store.windowOrganization?.(active.sub) : undefined
        return { oauth, record, meta: await store.metadata(), windowSession, windowDefault }
      }),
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
            ? "Enter code: " + value.code
            : "Complete sign-in in your browser.",
      })

    }
  }

  const discard = discardEnrollment

  // The version a completed sign-in reports is the one status and the cache report: in window scope it names the
  // window organization resolved for the new account. Never throws, since the account is already published: an
  // unresolved window keeps the provisional version, and status reports that failure and retries.
  async function signedInVersion(handle: string, signal?: AbortSignal) {
    if (!windowScope) return accountVersionFor(handle)
    if (signal?.aborted || cached?.handle !== handle) return scope.version(handle, undefined)
    const bound = await scope
      .ensure(signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000), handle)
      .catch(() => undefined)
    return scope.version(handle, cached?.handle === handle && bound?.handle === handle ? bound.policy : undefined)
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
    | { kind: "published"; displayName: string; handle: string }
  > {
    const key = deviceKey()
    let enrolling = false
    let grant: Grant | undefined
    let durable = false
    try {
      await store.write({ phase: "enrolling", key }, input.signal)
      enrolling = awaitingApproval = true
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
      const login = await loginRecord(oauth, acquired, input.signal)
      scope.drop() // Not after the write: that would fail a read that already resolves the new account.
      awaitingApproval = false // The record can carry an organization from here on.
      const handle = await store.write(login, input.signal, legacyCleanup)
      // The publish is durable before its old-item cleanup finishes, so re-check cancellation
      // after the write: a cancel that won during cleanup must still transition to revoking.
      input.signal.throwIfAborted()
      cached = {
        oauth,
        grant: acquired,
        policy: login.policy,
        handle,
        accountVersion: scope.version(handle, login.policy),
        session,
      }
      return { kind: "published" as const, displayName, handle }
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
      if (result.kind === "confirm") return result
      const accountVersion = await signedInVersion(result.handle, signal)
      return { kind: result.kind, displayName: result.displayName, accountVersion }
    } catch (error) {
      const failed = normalize(error, signal)
      if (failed.reason === "rate_limited" && failed.retryAfterSeconds !== undefined)
        retryAt = Date.now() + failed.retryAfterSeconds * 1_000
      if (attempt.kind === "sign_in" && attempt.revision === rev) attempt = { kind: "idle", failure: detail(failed) }
      challenge.reject(failed)
      throw failed
    } finally {
      awaitingApproval = false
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

  async function confirmHeld(
    revisionToConfirm: number,
    signal: AbortSignal,
  ): Promise<{ displayName: string; accountVersion: string }> {
    const awarded = attempt
    if (awarded.kind !== "confirm" || awarded.revision !== revisionToConfirm || awarded.publishing)
      throw new ManagedAccountError("account_busy")
    awarded.publishing = true
    try {
      const handle = await queued(() =>
        local.run(async (store, oauth) => {
          signal.throwIfAborted()
          const record = await store.read(signal)
          const meta = await store.metadata()
          if (meta.revoking || record?.phase !== "verifying" || record.grant.refresh !== awarded.grant.refresh)
            throw new ManagedAccountError("account_busy")
          // Before the store commits its pointer and verified subject together, Cancel wins. After that, sign out.
          const login = await loginRecord(oauth, awarded.grant, signal)
          scope.drop() // Before the write, as in enroll().
          const published = await store.write(login, signal, awarded.legacyCleanup)
          if (attempt === awarded) {
            const accountVersion = scope.version(published, login.policy)
            cached = {
              oauth,
              grant: awarded.grant,
              policy: login.policy,
              handle: published,
              accountVersion,
              session: awarded.session,
            }
            attempt = { kind: "idle" }
          }
          return published
        }),
      )
      return { displayName: awarded.displayName, accountVersion: await signedInVersion(handle, signal) }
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
        if (outcome.kind !== "confirm")
          return { displayName: outcome.displayName, accountVersion: outcome.accountVersion }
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

  function attemptStatus(): ManagedStatusSnapshot | undefined {
    if (current().kind === "sign_in" || current().kind === "confirm") return { state: "pending", organizationID: null }
    if (current().kind === "sign_out") return { state: "failed", reason: "revocation_pending", organizationID: null }
    return undefined
  }

  function failureStatus(failure: Failure): ManagedStatusSnapshot {
    if (failure.reason === "rate_limited") {
      const seconds = Math.min(600, Math.max(1, Math.ceil((retryAt - Date.now()) / 1_000)))
      return { state: "failed", reason: "rate_limited", retryAfterSeconds: seconds, organizationID: null }
    }
    return failure.retryAfterSeconds === undefined
      ? { state: "failed", reason: failure.reason, organizationID: null }
      : { state: "failed", reason: failure.reason, retryAfterSeconds: failure.retryAfterSeconds, organizationID: null }
  }

  function failedSnapshot(error: unknown, signal: AbortSignal): ManagedStatusSnapshot {
    return { state: "failed", ...detail(normalize(error, signal)), organizationID: null }
  }

  function activeAccount(oauth: AccountClient, grant: Grant, handle: string, policy?: PolicyGrant): ActiveAccount {
    // Every publish (including a policy-only change) writes a new handle, so the version changes with the policy.
    if (!windowScope) return { oauth, grant, handle, accountVersion: accountVersionFor(handle), policy }
    // Window scope: only the policy bound to exactly this account applies, never the shared selection. The version
    // also names this process's organization, so windows never fence each other out.
    const bound = scope.bound(handle, grant)
    if (!bound) throw new ManagedAccountError("account_busy")
    return { oauth, grant, handle, accountVersion: scope.version(handle, bound.policy), policy: bound.policy }
  }

  function signedIn(
    session: ProfileSession,
    account: ActiveAccount,
    meta: AccountMetadata,
  ): ManagedStatusSnapshot {
    const organizationID = account.policy?.org ?? null
    return {
      state: "signed_in",
      displayName: session.profile.name ?? session.profile.email,
      version: account.accountVersion,
      organizationID,
      identity: accountIdentityFor({
        environment: environment(process.env.KILO_CLI_UTS_ENVIRONMENT),
        sub: account.grant.sub,
        organizationID,
      }),
      ...(meta.legacyCleanup && meta.legacyCleanup.database === legacy?.database
        ? { cleanupPending: true as const }
        : {}),
    }
  }

  function idleStatus(empty = false): ManagedStatusSnapshot {
    const idle = current()
    if (idle.kind === "sign_in" || idle.kind === "confirm") return { state: "pending", organizationID: null }
    if (idle.kind === "sign_out") return { state: "failed", reason: "revocation_pending", organizationID: null }
    if (idle.failure) return failureStatus(idle.failure)
    return empty
      ? { state: "signed_out", version: null, organizationID: null }
      : { state: "signed_out", organizationID: null }
  }

  async function coldStatus(
    signal: AbortSignal,
    owner: Attempt,
    version: number,
  ): Promise<ManagedStatusSnapshot | undefined> {
    try {
      const { oauth, record, meta } = await snapshot(signal)
      if (!ownsRead(owner, version)) return undefined
      if (meta.revoking) return { state: "failed", reason: "revocation_pending", organizationID: null }
      // Only the fresh metadata read in status() can certify absence; a missing keyring record cannot.
      if (meta.handle === null) return undefined
      if (!record || record.phase === "enrolling") return idleStatus()
      if (record.phase === "verifying" || record.phase === "revoking")
        return { state: "failed", reason: "revocation_pending", organizationID: null }
      const { grant } = record
      const { handle } = meta
      const check = () => durableFence(handle, owner, version)
      const session = await oauth.profileSession(grant, signal, check).catch(async (error: unknown) => {
        if (!ownsRead(owner, version)) return undefined
        // The issuer can reject the old grant after another process has already published its replacement.
        const live = await local.handle()
        if (live.revoking || live.handle !== handle) return undefined
        throw error
      })
      if (!session) return undefined
      await check()
      if (!ownsRead(owner, version)) return undefined
      cached = { ...activeAccount(oauth, grant, handle, record.policy), session }
      return signedIn(session, cached, meta)
    } catch (error) {
      if (!ownsRead(owner, version)) return undefined
      return failedSnapshot(error, signal)
    }
  }

  async function statusSnapshot(signal: AbortSignal = AbortSignal.timeout(30_000)): Promise<ManagedStatusSnapshot> {
    for (let tries = 0; tries < 3; tries++) {
      if (signal.aborted) return { state: "failed", reason: "cancelled", organizationID: null }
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
        return failedSnapshot(error, signal)
      }
      if (!ownsRead(owner, version) || observed !== cached) continue
      if (live.revoking) {
        cachedFor(live)
        return { state: "failed", reason: "revocation_pending", organizationID: null }
      }
      if (live.handle === null) {
        cachedFor(live)
        return idleStatus(true)
      }
      // Window scope fails closed: an unresolved window organization reports failure and retries on the next read.
      if (windowScope) {
        try {
          await scope.ensure(signal, live.handle)
        } catch (error) {
          return failedSnapshot(error, signal)
        }
      }
      const warm = cachedFor(live)
      if (warm?.session && Date.now() < warm.session.expiresAt - 1_000) return signedIn(warm.session, warm, live)
      const cold = await coldStatus(signal, owner, version)
      if (cold && ownsRead(owner, version)) return cold
    }
    return { state: "failed", reason: "unavailable", organizationID: null }
  }

  function toStatus(snap: ManagedStatusSnapshot): ManagedStatus {
    switch (snap.state) {
      case "signed_in":
        return {
          state: "signed_in",
          displayName: snap.displayName,
          version: snap.version,
          ...(snap.cleanupPending ? { cleanupPending: true as const } : {}),
        }
      case "signed_out":
        return snap.version === null ? { state: "signed_out", version: null } : { state: "signed_out" }
      case "pending":
        return { state: "pending" }
      case "failed":
        return snap.retryAfterSeconds === undefined
          ? { state: "failed", reason: snap.reason }
          : { state: "failed", reason: snap.reason, retryAfterSeconds: snap.retryAfterSeconds }
    }
  }

  async function status(signal: AbortSignal): Promise<ManagedStatus> {
    return toStatus(await statusSnapshot(signal))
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
    if (windowScope) {
      await scope.ensure(signal, read.meta.handle)
      assertOwner(owner, version)
    }
    return activeAccount(read.oauth, read.record.grant, read.meta.handle, read.record.policy)
  }

  async function profile(signal: AbortSignal) {
    try {
      const owner = activeOwner(signal)
      const version = generation
      const live = await local.handle()
      assertOwner(owner, version)
      if (windowScope && live.handle !== null && !live.revoking) await scope.ensure(signal, live.handle)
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
      if (windowScope && live.handle !== null && !live.revoking) await scope.ensure(signal, live.handle)
      const warm = cachedFor(live)
      if (live.revoking) throw new ManagedAccountError("revocation_pending")
      if (live.handle === null) throw new ManagedAccountError("inactive")
      const account = warm ?? (await active(signal, owner, version))
      assertOwner(owner, version)
      const { oauth, grant, handle } = account
      const check = () => durableFence(handle, owner, version)
      const value = await oauth.balance(grant, signal, check, account.policy).catch(async (error: unknown) => {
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

  async function sessionSyncPolicy(signal: AbortSignal) {
    try {
      const owner = activeOwner(signal)
      const version = generation
      const live = await local.handle()
      if (live.revoking || live.handle === null) return null
      const account = cachedFor(live) ?? (await active(signal, owner, version))
      assertOwner(owner, version)
      const { grant, policy, oauth, handle } = account
      if (!policy || !oauth.sessionSyncPolicy) return null
      const check = async () => {
        await durableFence(handle, owner, version)
        // An in-window organization switch changes the account version without changing the durable handle.
        if (overlay(account)?.accountVersion !== account.accountVersion) throw new ManagedAccountError("account_busy")
      }
      return await oauth.sessionSyncPolicy(grant, policy, signal, check).catch(async (error: unknown) => {
        // An interactive organization's refresh can be refused while the primary grant is still valid.
        if (policy.refresh === grant.refresh) await evictInactive(error, oauth, grant.refresh, handle)
        throw error
      })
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

  async function revokePendingPolicies(
    pending: PolicyRevocations,
    oauth: AccountClient,
    signal: AbortSignal,
    primary?: string,
  ) {
    const acknowledge = async (sid: string) => {
      await queued(() => local.run(async (store) => store.acknowledgePolicy?.(sid)))
    }
    return revokePolicyGrants(pending, oauth, signal, acknowledge, primary)
  }

  async function readOrganization(signal: AbortSignal): Promise<{ done: true; org: string | null } | { done: false }> {
    const owner = current()
    const version = generation
    const observed = cached
    const live = await local.handle()
    if (!ownsRead(owner, version) || observed !== cached) return { done: false }
    if (live.revoking || live.handle === null) {
      cachedFor(live)
      return { done: true, org: null }
    }
    if (windowScope) await scope.ensure(signal, live.handle)
    if (!ownsRead(owner, version) || observed !== cached) return { done: false }
    const warm = cachedFor(live)
    if (warm) return { done: true, org: warm.policy?.org ?? null }
    return snapshotOrganization(signal, owner, version, cached, live.handle)
  }

  async function snapshotOrganization(
    signal: AbortSignal,
    owner: Attempt,
    version: number,
    afterLookup: CachedAccount | undefined,
    liveHandle: string,
  ): Promise<{ done: true; org: string | null } | { done: false }> {
    const { oauth, record, meta } = await snapshot(signal)
    if (!ownsRead(owner, version) || afterLookup !== cached) return { done: false }
    if (meta.revoking || record?.phase !== "active" || meta.handle === null) return { done: true, org: null }
    const account = activeAccount(oauth, record.grant, meta.handle, record.policy)
    if (meta.handle === liveHandle && cached === undefined) cached = account
    return { done: true, org: account.policy?.org ?? null }
  }

  const { organization, verifiedOrganization } = createOrganizationReads({
    handle: () => local.handle(),
    awaitingApproval: () => awaitingApproval,
    readOrganization,
    cachedFor,
    snapshot,
    policyOf: (oauth, record, handle) => activeAccount(oauth, record.grant, handle, record.policy).policy,
    normalize,
  })

  function revocationTargets(record: StoredAccountRecord | undefined) {
    if (!record || record.phase === "enrolling") return { refresh: undefined, policy: undefined, fence: false }
    if (record.phase === "verifying") return { refresh: record.grant.refresh, policy: undefined, fence: true }
    const refresh = record.phase === "active" ? record.grant.refresh : record.refresh
    const policy = record.policy?.refresh !== refresh ? record.policy : undefined
    return { refresh, policy, fence: record.phase === "active" }
  }

  // The durable half of sign-out, run under the store lock: fence, revoke the primary grant (and any non-silent
  // policy grant) at the issuer, then clear. A silent live policy shares the primary refresh, revoked here once.
  async function signOut(store: AccountStore, oauth: AccountClient, signal: AbortSignal) {
    const record: StoredAccountRecord | undefined = await store.read(signal)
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

  function logout(signal: AbortSignal): Promise<void> {
    if (attempt.kind === "sign_out") return attempt.promise
    revision++
    generation++
    cached = undefined
    // Re-signing in this window starts from the shared selection, never a stale startup or in-window choice.
    scope.reset()
    if (attempt.kind === "sign_in" || attempt.kind === "confirm") attempt.controller.abort()
    let failure: Failure | undefined
    let promise!: Promise<void>
    const work = queued(async () => {
      if (signal.aborted) throw new ManagedAccountError("cancelled")
      // Hold the cross-process store lock through issuer revocation and clear. A process that
      // starts a new sign-in cannot acquire the same store until this logout has finished.
      await local.run((store, oauth) => signOut(store, oauth, signal))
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

  const sharedDeps = {
    active,
    activeOwner,
    assertOwner,
    durableFence,
    evictInactive,
    normalize,
    generation: () => generation,
    // Window scope: a cached account under another (or no) bound window policy is not this window's account.
    getCached: () => (cached !== undefined && overlay(cached) === cached ? cached : undefined),
    setCached: (value: CachedAccount | undefined) => {
      cached = value ? overlay(value) : undefined
    },
  }
  const { organizations, setOrganization } = createOrganizationActions({
    ...sharedDeps,
    local,
    queued,
    snapshot,
    activeAccount,
    revokePendingPolicies,
    windowScope,
    windowID,
    applyWindowPolicy,
    beginWindowSwitch: () => scope.begin(),
    windowEvictable: (ticket, sid) => scope.evictable(ticket, sid),
    windowVersion: (handle, policy) => scope.version(handle, policy),
    windowPolicy: (sig, handle) => scope.policyFor(sig, handle),
  })
  const { policyToken, autoRoutingToken, autoRoutingFetch, gatewayFetch, authorizeGateway } = createGatewayActions({
    ...sharedDeps,
    cachedFor,
    handle: () => local.handle(),
  })

  return {
    authorize: (flow, signal) => begin(flow, signal),
    reconnect: (request, signal) => begin(request.flow, signal, request),
    status,
    statusSnapshot: (signal?: AbortSignal) => statusSnapshot(signal ?? AbortSignal.timeout(30_000)),
    profile,
    balance,
    sessionSyncPolicy,
    gatewayBase: () => gatewayBaseURL(environment(process.env.KILO_CLI_UTS_ENVIRONMENT)),
    organizationRequired: scope.organizationRequired,
    managedApiBase: () => managedApiBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT)),
    managedAutoRoutingBase: () => managedAutoRoutingBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT)),
    managedGatewayBase: () => managedGatewayBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT)),
    authorizeGateway,
    gatewayFetch,
    organization,
    verifiedOrganization,
    organizations,
    ...createOrganizationAttempts(setOrganization, logout),
    policyToken,
    autoRoutingToken,
    autoRoutingFetch,
    autoRouting: autoRoutingFetch,
    retryLegacyCleanup,
  }
}
