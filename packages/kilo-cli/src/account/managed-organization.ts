import { KiloPermissionPolicy } from "@kilocode/gateway-core"
import { setTimeout as sleep } from "node:timers/promises"
import type { ClientContextResult, Grant, PolicyGrant } from "./uts"
import { openAccountBrowser } from "./browser"
import type { AccountMetadata, PolicyRevocations } from "./store"
import {
  ManagedAccountError,
  accountVersionFor,
  classify,
  organizationRefusal,
  type AccountClient,
  type AccountStore,
  type ActiveAccount,
  type Attempt,
  type CachedAccount,
  type LocalAccount,
  type ManagedOrganization,
  type ManagedOrganizationInteraction,
  type ManagedOrganizations,
  type ManagedProfile,
  type ManagedSetOrganizationResult,
  type StoredAccountRecord,
} from "./managed-shared"

const policyClient = KiloPermissionPolicy.createPolicyClient({ maxAge: 0 })
const policyOs =
  process.platform === "darwin"
    ? "macos"
    : process.platform === "win32"
      ? "windows"
      : process.platform === "linux"
        ? "linux"
        : "other"

export type Enrollment = { readonly id: string; readonly managed: boolean }

// The enterprise verification of v1 `verifyOrganizationSelection`, enforced so neither the CLI nor the RPC can
// leave a locked organization, select a disabled personal account, or publish a selection the issuer no longer
// offers. The production client always resolves the issuer context; a driver without that read has no context
// to verify against.
export async function verifySelection(
  oauth: AccountClient,
  grant: Grant,
  org: string | null,
  sig: AbortSignal,
  refresh = true,
): Promise<Enrollment | undefined> {
  const resolve = oauth.organizations ?? oauth.clientContext
  if (!resolve) return undefined
  const { state, profile, expiresAt } = await resolve(grant, sig, refresh)
  if (state.status !== "available")
    throw new ManagedAccountError(state.reason === "credential_rejected" ? "inactive" : "denied")
  if (Date.now() >= expiresAt) throw new ManagedAccountError("unavailable")
  if (state.lockedOrganizationId && state.lockedOrganization.status === "access_blocked")
    throw organizationRefusal("denied", "locked_organization_access_blocked")
  if (state.lockedOrganizationId && state.lockedOrganizationId !== org)
    throw organizationRefusal("denied", "organization_locked")
  if (org === null && !state.hasPersonalAccount)
    throw organizationRefusal("denied", "personal_account_disabled")
  const enrollment = state.organizations.find((item) => item.id === org)
  if (org !== null && !eligible(enrollment, state.lockedOrganizationId, profile, org))
    throw organizationRefusal("invalid_request", "organization_unknown")
  sig.throwIfAborted()
  return enrollment
}

function eligible(
  enrollment: Enrollment | undefined,
  locked: string | null,
  profile: ClientContextResult["profile"],
  org: string,
) {
  if (!enrollment) return false
  if (locked) return true
  return Boolean(profile?.organizations?.some((item) => item.id === org))
}

/** Re-verifies eligibility after browser authorization; any eligibility loss is a denial, never a publish. */
export async function reverifySelection(
  oauth: AccountClient,
  grant: Grant,
  org: string,
  sig: AbortSignal,
): Promise<Enrollment | undefined> {
  try {
    return await verifySelection(oauth, grant, org, sig, true)
  } catch (error) {
    if (sig.aborted) throw error
    if (error instanceof ManagedAccountError && (error.reason === "cancelled" || error.reason === "account_busy"))
      throw error
    // A lock or eligibility loss detected after browser authorization keeps the actionable explanation.
    if (error instanceof ManagedAccountError && error.detail) throw organizationRefusal("denied", error.detail)
    throw new ManagedAccountError("denied")
  }
}

// A managed organization's permission policy must verify before its grant is published, exactly as on v1: the
// policy endpoint is read with the freshly issued policy grant, and an enrolled (managed) organization whose
// policy does not come back managed is refused. The caller revokes the issued grant when this throws.
export async function verifyPolicy(
  oauth: AccountClient,
  grant: Grant,
  policy: PolicyGrant,
  enrollment: { readonly managed: boolean } | undefined,
  sig: AbortSignal,
  fromCache = false,
) {
  const mint = oauth.policyToken ?? oauth.policy
  if (!mint) return
  // A silent grant shares the primary refresh: prime its org-scoped access token before minting, so policy reads
  // never degrade to a personal refresh of the same token.
  if (policy.refresh === grant.refresh && oauth.silentPolicy) await oauth.silentPolicy(policy.org, grant, sig)
  // Bypass any cached bearer without aborting concurrent mints so a cached switch validates the refresh
  // grant live against UTS /token and cannot hit a near-expiry bearer false-positive 401.
  const token = await mint(policy, sig, fromCache ? { fresh: true } : undefined)
  const result = await policyClient.get({
    origin: token.origin,
    token: token.access,
    account: grant.sub,
    organization: policy.org,
    os: policyOs,
  })
  sig.throwIfAborted()
  // If the bearer expired in transit, never evict or revoke the cached refresh grant; surface transient unavailable.
  if (Date.now() >= token.expiresAt) throw organizationRefusal("unavailable", "policy_unavailable")
  if (result.status === "unavailable" && result.reason === "authorization") {
    if (fromCache) {
      oauth.forget(policy.refresh)
      throw new ManagedAccountError("inactive")
    }
    throw organizationRefusal("unavailable", "policy_unavailable")
  }
  if (result.status !== "ok") throw organizationRefusal("unavailable", "policy_unavailable")
  if (enrollment?.managed && !result.entry.policy.managed) {
    if (fromCache) throw new ManagedAccountError("inactive")
    throw organizationRefusal("unavailable", "policy_unavailable")
  }
}

function listedOrganizations(context: ClientContextResult): ManagedOrganization[] {
  const state = context.state
  // A context that is unavailable, locked elsewhere or in conflict refuses every selection, so it offers none.
  if (state.status !== "available") return []
  // Same eligibility as `verifySelection`: a locked organization is the only choice, and a blocked lock has none.
  if (state.lockedOrganizationId !== null) {
    if (state.lockedOrganization.status !== "available") return []
    const membership = context.profile?.organizations?.find((item) => item.id === state.lockedOrganizationId)
    const enrollment = state.organizations.find((item) => item.id === state.lockedOrganizationId)
    return [
      {
        id: state.lockedOrganizationId,
        name: state.lockedOrganization.name,
        ...(membership?.role ? { role: membership.role } : {}),
        ...(enrollment ? { managed: enrollment.managed } : {}),
      },
    ]
  }
  // Unlocked: only teams the issuer still enrolls and the picker profile still lists are selectable.
  const managed = new Map(state.organizations.map((item) => [item.id, item.managed] as const))
  return (context.profile?.organizations ?? []).flatMap((item) => {
    const flag = managed.get(item.id)
    if (flag === undefined) return []
    return [{ id: item.id, name: item.name, role: item.role, managed: flag }]
  })
}

/** The issuer context status carried to clients; a rejected credential needs a fresh sign-in. */
function issuerStatus(state: ClientContextResult["state"]) {
  if (state.status === "available") return "available"
  if (state.status === "unavailable" && state.reason === "credential_rejected") return "credential_rejected"
  return state.status
}

export function buildOrganizations(
  account: { accountVersion: string; policy?: PolicyGrant },
  context: ClientContextResult,
  profile: ManagedProfile | undefined,
): ManagedOrganizations {
  const state = context.state
  const selected = account.policy?.org ?? null
  const organizations = listedOrganizations(context)
  // The active team keeps its name even when it is no longer offered for selection.
  const selectedName =
    selected === null
      ? undefined
      : state.status === "available" && state.lockedOrganizationId === selected
        ? state.lockedOrganization.name
        : (context.profile?.organizations?.find((item) => item.id === selected)?.name ??
          organizations.find((item) => item.id === selected)?.name)
  return {
    accountVersion: account.accountVersion,
    profile: context.profile ? { email: context.profile.email, name: context.profile.name ?? null } : profile,
    organizations,
    ...(selectedName === undefined ? {} : { organizationName: selectedName }),
    contextStatus: issuerStatus(state),
    selectedOrganizationId: selected,
    organizationID: selected,
    hasPersonalAccount:
      state.status === "available" ? state.lockedOrganizationId === null && state.hasPersonalAccount : false,
    lockedOrganizationId: state.status === "available" ? state.lockedOrganizationId : null,
    ...(state.status === "available" && state.lockedOrganizationId !== null
      ? { lockedOrganization: state.lockedOrganization }
      : {}),
    context,
  }
}

export type OrganizationSnapshot = {
  oauth: AccountClient
  record: StoredAccountRecord | undefined
  meta: AccountMetadata
}

/** The silent `/token` org mint of the primary grant, or `undefined` when the issuer needs interaction first. */
export async function silentOrganizationPolicy(
  oauth: AccountClient,
  grant: Grant,
  org: string,
  sig: AbortSignal,
): Promise<PolicyGrant | undefined> {
  if (!oauth.silentPolicy) return undefined
  const policy = await oauth.silentPolicy(org, grant, sig)
  if (!policy) return undefined
  if (policy.sub !== grant.sub || policy.sid !== grant.sid || policy.org !== org || policy.refresh !== grant.refresh)
    throw new ManagedAccountError("denied")
  return policy
}

export interface OrganizationDeps {
  readonly local: LocalAccount
  queued<T>(work: () => Promise<T>): Promise<T>
  snapshot(signal: AbortSignal): Promise<OrganizationSnapshot>
  active(signal: AbortSignal, owner: Attempt, version: number): Promise<ActiveAccount>
  activeOwner(signal: AbortSignal): Attempt
  assertOwner(owner: Attempt, version: number): void
  durableFence(handle: string, owner: Attempt, version: number): Promise<void>
  evictInactive(error: unknown, oauth: AccountClient, refresh: string, handle: string): Promise<void>
  normalize(error: unknown, signal: AbortSignal): ManagedAccountError
  generation(): number
  getCached(): CachedAccount | undefined
  setCached(value: CachedAccount | undefined): void
  activeAccount(oauth: AccountClient, grant: Grant, handle: string, policy?: PolicyGrant): ActiveAccount
  revokePendingPolicies(
    pending: PolicyRevocations,
    oauth: AccountClient,
    signal: AbortSignal,
  ): Promise<PolicyRevocations["recovery"]>
  /** Window scope: this process's organization lives only in memory; the shared store record is never rewritten. */
  readonly windowScope: boolean
  applyWindowPolicy(policy: PolicyGrant | undefined): void
  windowVersion(handle: string, policy: PolicyGrant | undefined): string
  /** The resolved in-memory window policy, resolving the startup selection on first use. */
  windowPolicy(sig: AbortSignal): Promise<PolicyGrant | undefined>
}

export function createOrganizationActions(deps: OrganizationDeps) {
  async function organizationsProfile(
    account: ActiveAccount,
    contextProfile: unknown,
    owner: Attempt,
    version: number,
    sig: AbortSignal,
  ) {
    const cached = deps.getCached()
    if (contextProfile) return { value: cached?.handle === account.handle ? cached.session?.profile : undefined, session: undefined }
    if (cached?.handle === account.handle && cached.session) return { value: cached.session.profile, session: undefined }
    const check = () => deps.durableFence(account.handle, owner, version)
    const session = await account.oauth.profileSession(account.grant, sig, check).catch(async (error: unknown) => {
      await deps.evictInactive(error, account.oauth, account.grant.refresh, account.handle)
      throw error
    })
    await check()
    deps.assertOwner(owner, version)
    deps.setCached({ ...account, session })
    return { value: session.profile, session }
  }

  async function organizations(refresh?: boolean, signal?: AbortSignal): Promise<ManagedOrganizations> {
    const sig = signal ?? AbortSignal.timeout(30_000)
    try {
      const owner = deps.activeOwner(sig)
      const version = deps.generation()
      const account = await deps.active(sig, owner, version)
      const { oauth, grant, handle } = account
      const resolve = oauth.organizations ?? oauth.clientContext
      if (!resolve) throw new ManagedAccountError("not_available_in_this_mode")
      const context = await resolve(grant, sig, refresh).catch(async (error: unknown) => {
        await deps.evictInactive(error, oauth, grant.refresh, handle)
        throw error
      })
      await deps.durableFence(handle, owner, version)
      deps.assertOwner(owner, version)
      const profile = await organizationsProfile(account, context.profile, owner, version, sig)
      if (deps.getCached()?.handle !== handle && !profile.session) deps.setCached(account)
      return buildOrganizations(account, context, profile.value)
    } catch (error) {
      throw deps.normalize(error, sig)
    }
  }

  async function assertCachedCurrent(
    store: AccountStore,
    grant: Grant,
    live: PolicyGrant | undefined,
    policy: PolicyGrant | undefined,
    sig: AbortSignal,
  ) {
    if (!policy || live?.sid === policy.sid) return
    // Refuse to re-insert or publish a cached grant that another process evicted while validation ran.
    if ((await store.cachedPolicy?.(policy.org, grant, sig))?.sid !== policy.sid)
      throw new ManagedAccountError("account_busy")
  }

  async function cachePublishedPolicies(
    store: AccountStore,
    previous: PolicyGrant | undefined,
    selected: PolicyGrant | undefined,
  ) {
    // Expose grants in policy_cache only after store.write durably commits so a failed or cancelled
    // publication stays only in policy_revocations and is never visible to a concurrent retry.
    if (previous) await store.cachePolicy?.(previous).catch(() => undefined)
    if (selected) await store.cachePolicy?.(selected).catch(() => undefined)
  }

  function publishSelection(
    grant: Grant,
    handleVersion: string,
    policy: PolicyGrant | undefined,
    sig: AbortSignal,
    fromCache = false,
  ) {
    return deps.queued(() =>
      deps.local.run(async (store, liveOauth) => {
        sig.throwIfAborted()
        const meta = await store.metadata()
        if (meta.revoking || meta.handle !== handleVersion) throw new ManagedAccountError("account_busy")
        const live = await store.read(sig)
        if (live?.phase !== "active" || live.grant.refresh !== grant.refresh)
          throw new ManagedAccountError("account_busy")
        if (fromCache) await assertCachedCurrent(store, grant, live.policy, policy, sig)
        if (!store.rememberPolicy) throw new ManagedAccountError("store_unavailable")
        // A silent grant shares the primary refresh: journaling or caching it would later revoke the primary
        // account grant when switching away or retiring orphans, so silent grants never enter either ledger.
        const previous = live.policy?.refresh === grant.refresh ? undefined : live.policy
        const selected = policy?.refresh === grant.refresh ? undefined : policy
        if (previous) await store.rememberPolicy(previous)
        if (selected && selected.sid !== live.policy?.sid) await store.rememberPolicy(selected)
        const handle = await store.write(
          { phase: "active", grant, ...(policy ? { policy } : {}) },
          sig,
          meta.legacyCleanup ?? undefined,
        )
        await cachePublishedPolicies(store, previous, selected)
        const account = deps.activeAccount(liveOauth, grant, handle, policy)
        deps.setCached({ ...account, session: deps.getCached()?.session })
        return account
      }),
    )
  }

  async function journalPolicy(policyGrant: PolicyGrant, handleVersion: string | undefined) {
    await deps.queued(() =>
      deps.local.run(async (store) => {
        if (!store.rememberPolicy) throw new ManagedAccountError("store_unavailable")
        await store.rememberPolicy(policyGrant, handleVersion)
      }),
    )
  }

  async function revokeIssued(oauth: AccountClient, issued: PolicyGrant, journaled: boolean) {
    const { sid, refresh } = issued
    // Unpin any publication_version on the journaled row before revoking so even if revocation fails
    // (for example after a cancel that landed while journalPolicy was awaiting), retireOrphans retires it.
    if (journaled)
      await deps
        .queued(() => deps.local.run(async (store) => store.evictPolicy?.(issued.org, sid)))
        .catch(() => undefined)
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
    await deps.queued(() => deps.local.run(async (store) => store.acknowledgePolicy?.(sid))).catch(() => undefined)
  }

  async function selectCached(input: {
    org: string
    cached: PolicyGrant
    grant: Grant
    oauth: AccountClient
    handleVersion: string
    enrollment: Enrollment | undefined
    sig: AbortSignal
  }): Promise<ManagedSetOrganizationResult | undefined> {
    try {
      await verifyPolicy(input.oauth, input.grant, input.cached, input.enrollment, input.sig, true)
      input.sig.throwIfAborted()
      const account = await publishSelection(input.grant, input.handleVersion, input.cached, input.sig, true)
      const revocationPending = await retireOrphans(input.oauth)
      return {
        organization: input.org,
        accountVersion: account.accountVersion,
        ...(revocationPending ? { revocationPending: true as const } : {}),
      }
    } catch (error) {
      // A cached grant the issuer definitively rejects is evicted; a transient failure keeps the cache and surfaces.
      if (input.sig.aborted || classify(error) !== "inactive") throw error
      await evictCached(input.cached, input.handleVersion, input.oauth, input.sig)
      return undefined
    }
  }

  /** Window-scope cached reuse: verifies the cached grant, then applies it to this process only. */
  async function selectWindowCached(input: {
    org: string
    cached: PolicyGrant
    grant: Grant
    oauth: AccountClient
    handleVersion: string
    enrollment: Enrollment | undefined
    sig: AbortSignal
  }): Promise<ManagedSetOrganizationResult | undefined> {
    try {
      await verifyPolicy(input.oauth, input.grant, input.cached, input.enrollment, input.sig, true)
      input.sig.throwIfAborted()
      deps.applyWindowPolicy(input.cached)
      return { organization: input.org, accountVersion: deps.windowVersion(input.handleVersion, input.cached) }
    } catch (error) {
      if (input.sig.aborted || classify(error) !== "inactive") throw error
      await evictCached(input.cached, input.handleVersion, input.oauth, input.sig)
      return undefined
    }
  }

  /** Window-scope interactive acquisition: the browser (or device) grant stays in this process's memory only. */
  async function acquireWindowSelection(input: {
    org: string
    grant: Grant
    oauth: AccountClient
    handleVersion: string
    enrollment: { readonly managed: boolean } | undefined
    interaction?: ManagedOrganizationInteraction
    sig: AbortSignal
  }): Promise<ManagedSetOrganizationResult> {
    if (!input.oauth.acquirePolicy) throw new ManagedAccountError("not_available_in_this_mode")
    let issued: PolicyGrant | undefined
    try {
      await input.oauth.acquirePolicy(
        input.org,
        input.grant,
        input.interaction?.display ?? (() => {}),
        input.interaction?.open ?? openAccountBrowser,
        input.sig,
        async (policyGrant, authorized) => {
          issued = policyGrant
          if (!authorized) return
          const fresh = await reverifySelection(input.oauth, input.grant, input.org, input.sig)
          await verifyPolicy(input.oauth, input.grant, policyGrant, fresh ?? input.enrollment, input.sig)
          input.sig.throwIfAborted()
          deps.applyWindowPolicy(policyGrant)
        },
      )
    } catch (error) {
      // The grant never became this window's organization, so revoke that exact browser grant at the issuer.
      if (issued && issued.refresh !== input.grant.refresh) {
        await input.oauth.revoke(issued.refresh, AbortSignal.timeout(10_000)).catch(() => undefined)
        input.oauth.forget(issued.refresh)
      }
      throw error
    }
    if (!issued) throw new ManagedAccountError("unavailable")
    return { organization: input.org, accountVersion: deps.windowVersion(input.handleVersion, issued) }
  }

  /** Evicts a rejected cached grant from the separate cache without touching the live account selection or version. */
  async function evictCached(stale: PolicyGrant, handleVersion: string, oauth: AccountClient, sig: AbortSignal) {
    const shouldRevoke = await deps.queued(() =>
      deps.local.run(async (store) => {
        const meta = await store.metadata()
        if (meta.revoking || meta.handle !== handleVersion) throw new ManagedAccountError("account_busy")
        const live = await store.read(sig)
        if (live?.phase !== "active") throw new ManagedAccountError("account_busy")
        // Never evict or revoke the currently live policy grant before its replacement commits:
        // when browser re-authorization publishes, publishSelection overwrites policy_cache and
        // retireOrphans revokes the replaced grant.
        if (live.policy?.sid === stale.sid) return false
        await store.evictPolicy?.(stale.org, stale.sid)
        return true
      }),
    )
    if (!shouldRevoke) {
      sig.throwIfAborted()
      return
    }
    let revoked = false
    try {
      await oauth.revoke(stale.refresh, AbortSignal.timeout(10_000))
      revoked = true
    } catch {
      // The journal entry survives for retireOrphans and sign-out; the cache no longer offers this grant.
    }
    oauth.forget(stale.refresh)
    if (revoked)
      await deps
        .queued(() => deps.local.run(async (store) => store.acknowledgePolicy?.(stale.sid)))
        .catch(() => undefined)
    sig.throwIfAborted()
  }

  async function acquireSelection(input: {
    org: string
    grant: Grant
    oauth: AccountClient
    handleVersion: string
    enrollment: { readonly managed: boolean } | undefined
    interaction?: ManagedOrganizationInteraction
    sig: AbortSignal
    issued: { grant?: PolicyGrant; journaled: boolean }
  }) {
    if (!input.oauth.acquirePolicy) throw new ManagedAccountError("not_available_in_this_mode")
    let published: string | undefined
    await input.oauth.acquirePolicy(
      input.org,
      input.grant,
      input.interaction?.display ?? (() => {}),
      input.interaction?.open ?? openAccountBrowser,
      input.sig,
      async (policyGrant, authorized) => {
        // Record and durably journal the issued grant BEFORE honoring cancellation: active acquisitions stay
        // pinned to handleVersion against concurrent retireOrphans, and revokeIssued unpins on cancel/failure.
        input.issued.grant = policyGrant
        await journalPolicy(policyGrant, input.sig.aborted ? undefined : input.handleVersion)
        input.issued.journaled = true
        input.sig.throwIfAborted()
        if (!authorized) return
        const fresh = await reverifySelection(input.oauth, input.grant, input.org, input.sig)
        await verifyPolicy(input.oauth, input.grant, policyGrant, fresh ?? input.enrollment, input.sig)
        input.sig.throwIfAborted()
        published = (await publishSelection(input.grant, input.handleVersion, policyGrant, input.sig)).accountVersion
      },
    )
    if (published === undefined) throw new ManagedAccountError("unavailable")
    return published
  }

  /** Retires journaled grants that are neither selected nor cached; post-commit cleanup never aborts on caller cancel. */
  async function retireOrphans(oauth: AccountClient): Promise<boolean> {
    const cleanupSignal = AbortSignal.timeout(10_000)
    try {
      const pending = await deps.queued(() =>
        deps.local.run(async (store) => {
          const live = await store.read(cleanupSignal)
          const except = live?.phase === "active" || live?.phase === "revoking" ? live.policy?.sid : undefined
          if (!store.policyRevocations) return { grants: [], recovery: "complete" as const, failed: false }
          return store.policyRevocations(cleanupSignal, { except, retiring: true })
        }),
      )
      const recovery = await deps.revokePendingPolicies(pending, oauth, cleanupSignal)
      return recovery !== "complete"
    } catch {
      return true
    }
  }

  // The picker's generation must still be the exact snapshot being mutated: a switch in between rejects here,
  // inside the same snapshot, so no window opens between the check and the publish. In window scope the
  // generation is this process's own, derived from the handle and its in-memory organization.
  async function assertExpectedVersion(input: { handleVersion: string; expectedVersion?: string; sig: AbortSignal }) {
    if (input.expectedVersion === undefined) return
    const current = deps.windowScope
      ? deps.windowVersion(input.handleVersion, await deps.windowPolicy(input.sig))
      : accountVersionFor(input.handleVersion)
    if (current !== input.expectedVersion) throw new ManagedAccountError("account_mismatch")
  }

  async function selectPersonal(input: {
    grant: Grant
    oauth: AccountClient
    handleVersion: string
    previousPolicy: PolicyGrant | undefined
    sig: AbortSignal
  }): Promise<ManagedSetOrganizationResult> {
    if (deps.windowScope) {
      deps.applyWindowPolicy(undefined)
      return { organization: null, accountVersion: deps.windowVersion(input.handleVersion, undefined) }
    }
    if (!input.previousPolicy)
      return {
        organization: null,
        accountVersion: deps.activeAccount(input.oauth, input.grant, input.handleVersion).accountVersion,
      }
    const account = await publishSelection(input.grant, input.handleVersion, undefined, input.sig)
    const revocationPending = await retireOrphans(input.oauth)
    return {
      organization: null,
      accountVersion: account.accountVersion,
      ...(revocationPending ? { revocationPending: true as const } : {}),
    }
  }

  // Silent `/token` org mint first: a non-SSO organization switches with zero browser opens. A non-member
  // refusal throws before any interactive fallback, so Deny can never loop into Chrome.
  async function selectSilent(input: {
    org: string
    grant: Grant
    oauth: AccountClient
    handleVersion: string
    enrollment: Enrollment | undefined
    owner: Attempt
    version: number
    sig: AbortSignal
  }): Promise<ManagedSetOrganizationResult | undefined> {
    const silent = await silentOrganizationPolicy(input.oauth, input.grant, input.org, input.sig)
    deps.assertOwner(input.owner, input.version)
    if (!silent) return undefined
    await verifyPolicy(input.oauth, input.grant, silent, input.enrollment, input.sig)
    input.sig.throwIfAborted()
    if (deps.windowScope) {
      deps.applyWindowPolicy(silent)
      return { organization: input.org, accountVersion: deps.windowVersion(input.handleVersion, silent) }
    }
    const account = await publishSelection(input.grant, input.handleVersion, silent, input.sig)
    const revocationPending = await retireOrphans(input.oauth)
    return {
      organization: input.org,
      accountVersion: account.accountVersion,
      ...(revocationPending ? { revocationPending: true as const } : {}),
    }
  }

  async function setOrganization(
    org: string | null,
    signal?: AbortSignal,
    expectedVersion?: string,
    interaction?: ManagedOrganizationInteraction,
  ): Promise<ManagedSetOrganizationResult> {
    const sig = signal ?? new AbortController().signal
    try {
      const owner = deps.activeOwner(sig)
      const version = deps.generation()
      const snap = await deps.snapshot(sig)
      deps.assertOwner(owner, version)
      if (snap.meta.revoking) throw new ManagedAccountError("revocation_pending")
      if (snap.record?.phase !== "active" || snap.meta.handle === null) throw new ManagedAccountError("inactive")
      const { grant, policy: previousPolicy } = snap.record
      const handleVersion = snap.meta.handle
      const oauth = snap.oauth
      await assertExpectedVersion({ handleVersion, expectedVersion, sig })
      if (!(await oauth.status(grant, sig))) throw new ManagedAccountError("inactive")
      const enrollment = await verifySelection(oauth, grant, org, sig, true)
      deps.assertOwner(owner, version)
      if (org === null) return selectPersonal({ grant, oauth, handleVersion, previousPolicy, sig })
      const cached = await deps.queued(() => deps.local.run(async (store) => store.cachedPolicy?.(org, grant, sig)))
      if (cached) {
        const reused = deps.windowScope
          ? await selectWindowCached({ org, cached, grant, oauth, handleVersion, enrollment, sig })
          : await selectCached({ org, cached, grant, oauth, handleVersion, enrollment, sig })
        if (reused) return reused
        deps.assertOwner(owner, version)
      }
      const silent = await selectSilent({ org, grant, oauth, handleVersion, enrollment, owner, version, sig })
      if (silent) return silent
      // The issuer needs interaction (SSO) or predates silent minting: only an explicit user action may open
      // a browser or device flow; startup and background callers fail cleanly instead.
      if (interaction?.interactive === false) throw new ManagedAccountError("unavailable")
      if (deps.windowScope)
        return acquireWindowSelection({ org, grant, oauth, handleVersion, enrollment, interaction, sig })
      const issued: { grant?: PolicyGrant; journaled: boolean } = { journaled: false }
      let accountVersion: string
      try {
        accountVersion = await acquireSelection({ org, grant, oauth, handleVersion, enrollment, interaction, sig, issued })
      } catch (error) {
        if (issued.grant) await revokeIssued(oauth, issued.grant, issued.journaled)
        throw error
      }
      const revocationPending = await retireOrphans(oauth)
      return { organization: org, accountVersion, ...(revocationPending ? { revocationPending: true as const } : {}) }
    } catch (error) {
      throw deps.normalize(error, sig)
    }
  }

  return { organizations, setOrganization }
}
