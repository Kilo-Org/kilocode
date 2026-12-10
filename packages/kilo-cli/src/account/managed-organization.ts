import { KiloPermissionPolicy } from "@kilocode/gateway-core"
import { setTimeout as sleep } from "node:timers/promises"
import type { ClientContextResult, Grant, PolicyGrant } from "./uts"
import { openAccountBrowser } from "./browser"
import type { AccountMetadata, PolicyRevocations } from "./store"
import {
  ManagedAccountError,
  accountVersionFor,
  cachedPolicies,
  classify,
  organizationRefusal,
  withCachedPolicy,
  type AccountClient,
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
  const token = await mint(policy, sig)
  const result = await policyClient.get({
    origin: token.origin,
    token: token.access,
    account: grant.sub,
    organization: policy.org,
    os: policyOs,
  })
  sig.throwIfAborted()
  if (result.status === "unavailable" && result.reason === "authorization") {
    if (fromCache) {
      oauth.forget(policy.refresh)
      throw new ManagedAccountError("inactive")
    }
    throw organizationRefusal("unavailable", "policy_unavailable")
  }
  if (Date.now() >= token.expiresAt || result.status !== "ok")
    throw organizationRefusal("unavailable", "policy_unavailable")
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
  activeAccount(oauth: AccountClient, grant: Grant, handle: string, policy?: PolicyGrant, policies?: PolicyGrant[]): ActiveAccount
  revokePendingPolicies(
    pending: PolicyRevocations,
    oauth: AccountClient,
    signal: AbortSignal,
  ): Promise<PolicyRevocations["recovery"]>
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

  function nextSelection(
    current: PolicyGrant | undefined,
    policy: PolicyGrant | undefined,
    opts?: { dropOrg?: string; keepSelection?: boolean },
  ) {
    const chosen = opts?.keepSelection ? current : policy
    return chosen && opts?.dropOrg && chosen.org === opts.dropOrg ? undefined : chosen
  }

  function publishSelection(
    grant: Grant,
    handleVersion: string,
    policy: PolicyGrant | undefined,
    sig: AbortSignal,
    opts?: { dropOrg?: string; keepSelection?: boolean },
  ) {
    return deps.queued(() =>
      deps.local.run(async (store, liveOauth) => {
        sig.throwIfAborted()
        const meta = await store.metadata()
        if (meta.revoking || meta.handle !== handleVersion) throw new ManagedAccountError("account_busy")
        const live = await store.read(sig)
        if (live?.phase !== "active" || live.grant.refresh !== grant.refresh)
          throw new ManagedAccountError("account_busy")
        const selected = nextSelection(live.policy, policy, opts)
        let cache = cachedPolicies(live)
        if (opts?.dropOrg) cache = cache.filter((entry) => entry.org !== opts.dropOrg)
        if (selected) cache = withCachedPolicy(cache, selected)
        if (!store.rememberPolicy) throw new ManagedAccountError("store_unavailable")
        if (live.policy) await store.rememberPolicy(live.policy)
        if (selected && selected.sid !== live.policy?.sid) await store.rememberPolicy(selected)
        const handle = await store.write(
          {
            phase: "active",
            grant,
            ...(selected ? { policy: selected } : {}),
            ...(cache.length ? { policies: cache } : {}),
          },
          sig,
          meta.legacyCleanup ?? undefined,
        )
        const account = deps.activeAccount(liveOauth, grant, handle, selected, cache)
        deps.setCached({ ...account, session: deps.getCached()?.session })
        return account
      }),
    )
  }

  async function journalPolicy(policyGrant: PolicyGrant, handleVersion: string) {
    await deps.queued(() =>
      deps.local.run(async (store) => {
        if (!store.rememberPolicy) throw new ManagedAccountError("store_unavailable")
        await store.rememberPolicy(policyGrant, handleVersion)
      }),
    )
  }

  async function revokeIssued(oauth: AccountClient, issued: PolicyGrant, journaled: boolean) {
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
  }): Promise<
    | { reused: true; result: ManagedSetOrganizationResult }
    | { reused: false; handleVersion: string }
  > {
    try {
      await verifyPolicy(input.oauth, input.grant, input.cached, input.enrollment, input.sig, true)
      input.sig.throwIfAborted()
      const account = await publishSelection(input.grant, input.handleVersion, input.cached, input.sig)
      const revocationPending = await retireOrphans(input.oauth, input.sig)
      return {
        reused: true,
        result: {
          organization: input.org,
          accountVersion: account.accountVersion,
          ...(revocationPending ? { revocationPending: true as const } : {}),
        },
      }
    } catch (error) {
      // A cached grant the issuer definitively rejects is evicted; a transient failure keeps the cache and surfaces.
      if (input.sig.aborted || classify(error) !== "inactive") throw error
      const evicted = await evictCached(input.cached, input.grant, input.handleVersion, input.sig, input.oauth)
      return { reused: false, handleVersion: evicted.handle }
    }
  }

  async function evictCached(
    stale: PolicyGrant,
    grant: Grant,
    handleVersion: string,
    sig: AbortSignal,
    oauth: AccountClient,
  ) {
    const account = await publishSelection(grant, handleVersion, undefined, sig, {
      dropOrg: stale.org,
      keepSelection: true,
    })
    let revoked = false
    try {
      await oauth.revoke(stale.refresh, AbortSignal.timeout(10_000))
      revoked = true
    } catch {
      // The journal entry survives for the sign-out sweep; the cache no longer offers this grant.
    }
    oauth.forget(stale.refresh)
    if (revoked)
      await deps
        .queued(() => deps.local.run(async (store) => store.acknowledgePolicy?.(stale.sid)))
        .catch(() => undefined)
    sig.throwIfAborted()
    return account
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
        // Record the issued grant before any abort check, so the caller's cleanup revokes even a late
        // callback that arrives after cancellation; the abort guard then drops it instead of publishing.
        input.issued.grant = policyGrant
        input.sig.throwIfAborted()
        await journalPolicy(policyGrant, input.handleVersion)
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

  /** Retires journaled grants that are neither selected nor cached; cached per-org grants stay for reuse. */
  async function retireOrphans(oauth: AccountClient, sig: AbortSignal): Promise<boolean> {
    try {
      const pending = await deps.queued(() =>
        deps.local.run(async (store) => {
          const live = await store.read(sig)
          const keep = cachedPolicies(live).map((policy) => policy.sid)
          const except = live?.phase === "active" || live?.phase === "revoking" ? live.policy?.sid : undefined
          if (!store.policyRevocations) return { grants: [], recovery: "complete" as const, failed: false }
          return store.policyRevocations(sig, { except, keep, retiring: true })
        }),
      )
      const recovery = await deps.revokePendingPolicies(pending, oauth, sig)
      return recovery !== "complete"
    } catch (error) {
      if (sig.aborted) throw error
      return true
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
      // The picker's generation must still be the exact store snapshot being mutated: a switch in between
      // rejects here, inside the same snapshot, so no window opens between the check and the publish.
      if (expectedVersion !== undefined && accountVersionFor(snap.meta.handle) !== expectedVersion)
        throw new ManagedAccountError("account_mismatch")
      const { grant, policy: previousPolicy } = snap.record
      let handleVersion = snap.meta.handle
      const oauth = snap.oauth
      if (!(await oauth.status(grant, sig))) throw new ManagedAccountError("inactive")
      const enrollment = await verifySelection(oauth, grant, org, sig, true)
      deps.assertOwner(owner, version)
      if (org === null && !previousPolicy)
        return { organization: null, accountVersion: deps.activeAccount(oauth, grant, handleVersion, undefined, cachedPolicies(snap.record)).accountVersion }
      if (org === null) {
        const account = await publishSelection(grant, handleVersion, undefined, sig)
        const revocationPending = await retireOrphans(oauth, sig)
        return { organization: null, accountVersion: account.accountVersion, ...(revocationPending ? { revocationPending: true as const } : {}) }
      }
      const cached = cachedPolicies(snap.record).find((policy) => policy.org === org)
      if (cached) {
        const attempt = await selectCached({ org, cached, grant, oauth, handleVersion, enrollment, sig })
        if (attempt.reused) return attempt.result
        handleVersion = attempt.handleVersion
        deps.assertOwner(owner, version)
      }
      const issued: { grant?: PolicyGrant; journaled: boolean } = { journaled: false }
      let accountVersion: string
      try {
        accountVersion = await acquireSelection({ org, grant, oauth, handleVersion, enrollment, interaction, sig, issued })
      } catch (error) {
        if (issued.grant) await revokeIssued(oauth, issued.grant, issued.journaled)
        throw error
      }
      const revocationPending = await retireOrphans(oauth, sig)
      return { organization: org, accountVersion, ...(revocationPending ? { revocationPending: true as const } : {}) }
    } catch (error) {
      throw deps.normalize(error, sig)
    }
  }

  return { organizations, setOrganization }
}
