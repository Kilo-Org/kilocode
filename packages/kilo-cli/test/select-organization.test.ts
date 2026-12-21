import { expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { finishLogin, loginUsesDevice, runAccount } from "../src/account/index"
import {
  createManagedAccount,
  ManagedAccountError,
  type AccountClient,
  type AccountStore,
  type LocalAccount,
  type StoredAccountRecord,
} from "../src/account/managed"
import {
  AccountError,
  AutoRoutingReauthorizationRequired,
  type ClientContextResult,
  type Grant,
  type PolicyGrant,
} from "../src/account/uts"
import { openAccountBrowser } from "../src/account/browser"
import type { LegacyCleanup } from "../src/account/store"
import { BrowserUnavailableError, OrganizationAccessBlockedError } from "../src/account/uts-loopback"
import { loginOutcome, organizationFlow, type LoginOutcome } from "../src/account/managed-organization"
import { createOrganizationAttempts } from "../src/account/managed-organization-attempt"
import type { OrganizationFlow } from "../src/account/uts"
import { OAuthError } from "../src/account/uts-transport"

const signal = new AbortController().signal

function grantFor(sub = "fixture-subject"): Grant {
  const sid = randomUUID()
  const refresh =
    "kilo_rt_" +
    Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  return { sub, sid, key: "fixture-device-key", refresh }
}

class MemoryStore implements AccountStore {
  record: StoredAccountRecord | undefined
  pointer: string | null = null
  revoking = false
  legacyCleanup: LegacyCleanup | null = null
  lastLegacyCleanup: LegacyCleanup | undefined
  recovery: "complete" | "incomplete" | "missing" = "complete"
  cleared = false
  policies = new Map<string, { refresh: string; publicationVersion?: string }>()
  cache = new Map<string, PolicyGrant>()

  async metadata() {
    return {
      handle: this.pointer,
      revoking: this.revoking,
      accountId: this.record?.phase === "active" ? this.record.grant.sub : null,
      legacyCleanup: this.legacyCleanup,
    }
  }

  async clearCleanupPending() {}

  async fenceRevocation() {
    this.revoking = true
  }

  async read() {
    if (this.pointer === null) return undefined
    if (this.revoking && this.record?.phase === "active")
      return {
        phase: "revoking" as const,
        refresh: this.record.grant.refresh,
        ...(this.record.policy ? { policy: this.record.policy } : {}),
      }
    return this.record
  }

  async write(record: StoredAccountRecord, _signal?: AbortSignal, legacyCleanup?: LegacyCleanup) {
    this.record = record
    this.pointer = randomUUID()
    this.revoking = false
    this.lastLegacyCleanup = legacyCleanup
    this.legacyCleanup = legacyCleanup ?? null
    if (record.phase === "active") {
      for (const [org, entry] of this.cache) {
        if (entry.sub !== record.grant.sub) this.cache.delete(org)
      }
    }
    return this.pointer
  }

  async clear() {
    this.cleared = true
    this.record = undefined
    this.pointer = null
    this.revoking = false
    this.cache.clear()
  }

  async rememberPolicy(policy: PolicyGrant, publicationVersion?: string) {
    if (!this.policies.has(policy.sid)) this.policies.set(policy.sid, { refresh: policy.refresh, publicationVersion })
  }

  async acknowledgePolicy(sid: string) {
    this.policies.delete(sid)
    for (const [org, entry] of this.cache) {
      if (entry.sid === sid) this.cache.delete(org)
    }
  }

  async cachePolicy(policy: PolicyGrant) {
    await this.rememberPolicy(policy)
    this.cache.set(policy.org, policy)
  }

  async cachedPolicy(org: string, grant: Grant) {
    const entry = this.cache.get(org)
    return entry && entry.sub === grant.sub ? { ...entry, key: grant.key } : undefined
  }

  async evictPolicy(org: string, sid: string) {
    if (this.cache.get(org)?.sid === sid) this.cache.delete(org)
    const existing = this.policies.get(sid)
    if (existing) this.policies.set(sid, { refresh: existing.refresh, publicationVersion: undefined })
  }

  async policyRevocations(
    _signal: AbortSignal,
    options?: { fallback?: PolicyGrant; except?: string; retiring?: boolean },
  ) {
    const grants: { sid: string; refresh: string }[] = []
    let active = options?.fallback
    const activeSub = this.record?.phase === "active" ? this.record.grant.sub : null
    const cachedSids =
      options?.retiring && activeSub !== null
        ? new Set([...this.cache.values()].filter((entry) => entry.sub === activeSub).map((entry) => entry.sid))
        : undefined
    for (const [sid, entry] of this.policies) {
      if (cachedSids?.has(sid)) {
        if (sid === active?.sid) active = undefined
        continue
      }
      if (sid === options?.except) continue
      if (options?.retiring && entry.publicationVersion !== undefined && entry.publicationVersion === this.pointer)
        continue
      if (sid === active?.sid) {
        grants.push(active)
        active = undefined
        continue
      }
      grants.push({ sid, refresh: entry.refresh })
    }
    if (active) grants.push(active)
    return { grants, recovery: this.recovery, failed: false }
  }

  seed(record: StoredAccountRecord) {
    this.record = record
    this.pointer = randomUUID()
    this.revoking = false
  }
}

function setup() {
  const store = new MemoryStore()
  const revoked: string[] = []
  const forgotten: string[] = []
  const issued: PolicyGrant[] = []
  const state: {
    denied: boolean
    blocked?: boolean
    failRevoke?: boolean
    context?: ClientContextResult
    contexts: ClientContextResult[]
    policyOrigin?: string
    policyMint?: (
      grant: PolicyGrant,
      sig: AbortSignal,
      options?: { fresh?: boolean },
    ) => Promise<{ access: string; expiresAt: number; origin: string }>
    acquireHook?: (
      org: string,
      grant: Grant,
      sig: AbortSignal,
      receive: (policy: PolicyGrant, authorized: boolean) => Promise<void>,
    ) => Promise<PolicyGrant>
    open?: (url: string) => Promise<unknown>
    autoRoutingReauthorize: boolean
    /** The flow of the last interactive authorization. */
    flow?: OrganizationFlow
    /** Answer interactively with a device challenge that waits for this approval. */
    approval?: PromiseWithResolvers<void>
    /** A browser-only authorization whose browser could not open. */
    noBrowser?: boolean
  } = { denied: false, contexts: [], autoRoutingReauthorize: false }
  const oauth: AccountClient = {
    async acquire() {
      throw new AccountError("unused fixture acquire")
    },
    async status() {
      return true
    },
    async profile() {
      return { email: "fixture@example.invalid", name: "Fixture" }
    },
    async profileSession() {
      return { profile: { email: "fixture@example.invalid", name: "Fixture" }, expiresAt: Date.now() + 60_000 }
    },
    async balance() {
      return { balance: 0, isDepleted: false }
    },
    async authorizeGateway(grant) {
      return { ...grant, access: "fixture", expiresAt: Date.now() + 60_000 }
    },
    async revoke(refresh) {
      if (state.failRevoke) throw new AccountError("revoke failed")
      revoked.push(refresh)
    },
    forget(refresh) {
      if (refresh !== undefined) forgotten.push(refresh)
    },
    async acquirePolicy(org, grant, display, open, acquireSignal, receive, flow) {
      state.open = open
      state.flow = flow
      if (state.acquireHook) return state.acquireHook(org, grant, acquireSignal, receive)
      acquireSignal.throwIfAborted()
      if (state.noBrowser) throw new BrowserUnavailableError()
      if (state.approval) {
        display({
          kind: "device",
          url: "https://uts.test/device",
          completeUrl: "https://uts.test/device#user_code=BCDF-GHJK",
          code: "BCDF-GHJK",
          expiresAt: Date.now() + 600_000,
        })
        const aborted = Promise.withResolvers<never>()
        acquireSignal.addEventListener("abort", () => aborted.reject(new AccountError("Kilo sign-in cancelled")))
        await Promise.race([state.approval.promise, aborted.promise])
      }
      // The loopback result the issuer sends for an account that cannot authorize this organization.
      if (state.blocked) throw new OrganizationAccessBlockedError()
      const policy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org }
      issued.push(policy)
      display({ kind: "browser", url: "https://uts.test/authorize?org=fixture" })
      await receive(policy, !state.denied)
      if (state.denied)
        throw new AccountError("Kilo did not authorize the selected organization for the signed-in account")
      return policy
    },
    async autoRoutingToken() {
      if (state.autoRoutingReauthorize) throw new AutoRoutingReauthorizationRequired()
      return { access: "fixture-auto-routing", expiresAt: Date.now() + 60_000 }
    },
  }
  Object.defineProperty(oauth, "organizations", {
    configurable: true,
    get: () =>
      state.context || state.contexts.length
        ? async () => (state.contexts.length ? state.contexts.shift()! : state.context!)
        : undefined,
  })
  Object.defineProperty(oauth, "policy", {
    configurable: true,
    get: () =>
      state.policyMint
        ? state.policyMint
        : state.policyOrigin
          ? async () => ({
              access: "fixture-policy-token",
              expiresAt: Date.now() + 60_000,
              origin: state.policyOrigin!,
            })
          : undefined,
  })
  const local: LocalAccount = {
    run: (work) => work(store, oauth),
    handle: () => store.metadata(),
  }
  return { store, revoked, forgotten, issued, state, oauth, account: createManagedAccount(local) }
}

function issuerContext(input?: {
  enrolled?: { id: string; managed: boolean }[]
  profileOrgs?: string[]
  locked?: string
  blocked?: boolean
  hasPersonal?: boolean
}): ClientContextResult {
  const enrolled = input?.enrolled ?? []
  const hasPersonalAccount = input?.hasPersonal ?? true
  return {
    state: input?.locked
      ? {
          status: "available",
          organizations: enrolled,
          lockedOrganizationId: input.locked,
          lockedOrganization: { name: "Required Organization", status: input.blocked ? "access_blocked" : "available" },
          hasPersonalAccount,
        }
      : { status: "available", organizations: enrolled, lockedOrganizationId: null, hasPersonalAccount },
    profile: {
      email: "fixture@example.invalid",
      name: "Fixture",
      organizations: (input?.profileOrgs ?? enrolled.map((item) => item.id)).map((id) => ({
        id,
        name: "Organization",
        role: "member",
      })),
      hasPersonalAccount,
    },
    account: "fixture-subject",
    expiresAt: Date.now() + 60_000,
  }
}

test("selecting an organization publishes its policy grant under a new account version", async () => {
  const { store, issued, account } = setup()
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  const before = (await account.profile(signal)).accountVersion
  const org = randomUUID()
  const selected = await account.setOrganization(org, signal)
  expect(selected.organization).toBe(org)
  expect(selected.accountVersion).not.toBe(before)
  expect(await account.organization()).toBe(org)
  expect(store.record).toEqual({ phase: "active", grant, policy: issued[0] })
  // The published grant stays journaled and cached separately until logout or eviction retires it.
  expect(store.policies.has(issued[0]!.sid)).toBe(true)
  expect(store.cache.get(org)).toEqual(issued[0])
})

test("per-org policy cache reuses grants across Personal -> Org A -> Personal -> Org A -> Org B -> Org A", async () => {
  const { store, revoked, issued, account } = setup()
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  const orgA = randomUUID()
  const orgB = randomUUID()

  // Personal -> Org A opens browser once and caches Org A's grant outside the live record.
  await account.setOrganization(orgA, signal)
  expect(issued).toHaveLength(1)
  expect(issued[0]!.org).toBe(orgA)
  expect(await account.organization()).toBe(orgA)
  expect(revoked).toEqual([])
  expect(store.record).toEqual({ phase: "active", grant, policy: issued[0] })

  // Org A -> Personal needs no browser, re-caches live.policy even if absent from policy_cache,
  // and retires unrelated orphaned grants without revoking the cached org grant.
  const orphan: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org: randomUUID() }
  await store.rememberPolicy(orphan)
  store.cache.delete(orgA)
  const personal = await account.setOrganization(null, signal)
  expect(personal.organization).toBeNull()
  expect(issued).toHaveLength(1)
  expect(revoked).toEqual([orphan.refresh])
  expect(store.policies.has(orphan.sid)).toBe(false)
  expect(await account.organization()).toBeNull()
  expect(store.record).toEqual({ phase: "active", grant })
  expect(store.cache.get(orgA)).toEqual(issued[0])
  revoked.length = 0

  // Personal -> Org A reuses the cached grant with no browser flow.
  await account.setOrganization(orgA, signal)
  expect(issued).toHaveLength(1)
  expect(revoked).toEqual([])
  expect(await account.organization()).toBe(orgA)
  // Org A -> Org B opens browser once for Org B and caches both grants separately.
  await account.setOrganization(orgB, signal)
  expect(issued).toHaveLength(2)
  expect(issued[1]!.org).toBe(orgB)
  expect(revoked).toEqual([])
  expect(await account.organization()).toBe(orgB)

  // Org B -> Org A reuses Org A's cached grant with no browser flow.
  await account.setOrganization(orgA, signal)
  expect(issued).toHaveLength(2)
  expect(revoked).toEqual([])
  expect(await account.organization()).toBe(orgA)
  expect(store.record).toEqual({ phase: "active", grant, policy: issued[0] })
  expect([...store.cache.keys()].sort()).toEqual([orgA, orgB].sort())
})

test("cached org grant validates live refresh, evicts without touching active org on invalid_grant, and falls back to browser", async () => {
  const { store, revoked, forgotten, issued, state, account } = setup()
  const grant = grantFor()
  const orgA = randomUUID()
  const orgB = randomUUID()
  store.seed({ phase: "active", grant })

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const org = new URL(request.url).pathname.split("/")[3] ?? orgA
      return Response.json(
        { schema_version: 1, organization_id: org, revision: 1, max_age_seconds: 300, managed: true, policy: {} },
        { headers: { etag: '"fixture"' } },
      )
    },
  })
  let rejectGrant: string | undefined
  let transientFailure = false
  const mintOrder: string[] = []
  state.policyMint = async (policy, _sig, options) => {
    mintOrder.push(
      `mint:${policy.refresh}:fresh=${Boolean(options?.fresh)}:forgotten=${forgotten.includes(policy.refresh)}`,
    )
    if (transientFailure) throw new AccountError("Kilo policy mint temporarily unavailable")
    if (policy.refresh === rejectGrant) throw new OAuthError(400, "invalid_grant", 0)
    return { access: "fixture-policy-token", expiresAt: Date.now() + 60_000, origin: server.url.origin }
  }
  state.context = issuerContext({
    enrolled: [
      { id: orgA, managed: true },
      { id: orgB, managed: true },
    ],
  })
  try {
    await account.setOrganization(orgA, signal)
    const orgBSelected = await account.setOrganization(orgB, signal)
    expect(issued).toHaveLength(2)
    const staleA = issued[0]!
    const activeB = issued[1]!
    forgotten.length = 0
    mintOrder.length = 0

    // Transient failures preserve the cached grant and surface without opening the browser;
    // cached verification passes fresh: true without calling oauth.forget before minting.
    transientFailure = true
    await expect(account.setOrganization(orgA, signal)).rejects.toMatchObject({ reason: "unavailable" })
    expect(mintOrder).toEqual([`mint:${staleA.refresh}:fresh=true:forgotten=false`])
    expect(issued).toHaveLength(2)
    expect(revoked).toEqual([])
    expect(await account.organization()).toBe(orgB)
    expect(store.cache.has(orgA)).toBe(true)
    transientFailure = false

    // invalid_grant evicts the stale cached grant without rotating accountVersion or downgrading Org B
    // if the fallback browser flow is cancelled; even when immediate revoke fails, evictPolicy removes
    // the cache row while the journal row survives for later retirement.
    rejectGrant = staleA.refresh
    state.failRevoke = true
    const cancelFallback = new AbortController()
    state.acquireHook = async (_org, _grant, sig) => {
      cancelFallback.abort()
      sig.throwIfAborted()
      throw new Error("unreachable")
    }
    await expect(account.setOrganization(orgA, cancelFallback.signal)).rejects.toMatchObject({ reason: "cancelled" })
    expect(revoked).toEqual([])
    expect(store.cache.has(orgA)).toBe(false)
    expect(store.policies.has(staleA.sid)).toBe(true)
    expect(await account.organization()).toBe(orgB)
    expect((await account.profile(signal)).accountVersion).toBe(orgBSelected.accountVersion)
    expect(store.record).toEqual({ phase: "active", grant, policy: activeB })

    // Next selection of Org A has no cached entry, acquires via browser loopback, and retires staleA once revoke works.
    state.failRevoke = false
    state.acquireHook = undefined
    const result = await account.setOrganization(orgA, signal)
    expect(result.organization).toBe(orgA)
    expect(issued).toHaveLength(3)
    expect(issued[2]!.org).toBe(orgA)
    expect(revoked).toEqual([staleA.refresh])
    expect(store.policies.has(staleA.sid)).toBe(false)
    expect(store.policies.has(issued[2]!.sid)).toBe(true)
    expect(await account.organization()).toBe(orgA)
  } finally {
    void server.stop(true)
  }
})

test("sign-out revokes all cached org grants alongside the personal refresh grant", async () => {
  const { store, revoked, issued, account } = setup()
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  const orgA = randomUUID()
  const orgB = randomUUID()

  await account.setOrganization(orgA, signal)
  await account.setOrganization(orgB, signal)
  await account.setOrganization(null, signal)
  expect(issued).toHaveLength(2)
  expect(revoked).toEqual([])

  await account.logout(signal)
  expect(store.cleared).toBe(true)
  expect(store.policies.size).toBe(0)
  expect(store.cache.size).toBe(0)
  expect(revoked).toContain(grant.refresh)
  expect(revoked).toContain(issued[0]!.refresh)
  expect(revoked).toContain(issued[1]!.refresh)
})

test("cancelling an in-flight org switch aborts loopback, journals late grants even if revoke fails, and keeps post-commit cleanup", async () => {
  const { store, revoked, issued, state, account } = setup()
  const grant = grantFor()
  const orgA = randomUUID()
  const orgB = randomUUID()
  store.seed({ phase: "active", grant })
  await account.setOrganization(orgA, signal)
  const policyA = issued[0]!

  // 1. Abort while waiting for browser approval leaves Org A active with no grant leaked.
  const waiting = Promise.withResolvers<void>()
  let observedSignal: AbortSignal | undefined
  state.acquireHook = async (_org, _grant, sig) => {
    observedSignal = sig
    waiting.resolve()
    const aborted = Promise.withResolvers<never>()
    sig.addEventListener("abort", () => aborted.reject(new DOMException("aborted", "AbortError")), { once: true })
    await aborted.promise
    throw new Error("unreachable")
  }
  const cancelLoopback = new AbortController()
  const switching = account.setOrganization(orgB, cancelLoopback.signal)
  await waiting.promise
  cancelLoopback.abort()
  await expect(switching).rejects.toMatchObject({ reason: "cancelled" })
  expect(observedSignal?.aborted).toBe(true)
  expect(await account.organization()).toBe(orgA)
  expect(revoked).toEqual([])

  // 2. Late callback delivering a grant after abort journals BEFORE throwIfAborted so even a failed immediate
  //    revocation leaves a durable unpinned journal row for later retirement instead of leaking the grant.
  const callbackGate = Promise.withResolvers<void>()
  const latePolicy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org: orgB }
  state.failRevoke = true
  state.acquireHook = async (_org, _grant, sig, receive) => {
    await callbackGate.promise
    expect(sig.aborted).toBe(true)
    await receive(latePolicy, true)
    return latePolicy
  }
  const cancelLate = new AbortController()
  const lateSwitch = account.setOrganization(orgB, cancelLate.signal)
  cancelLate.abort()
  callbackGate.resolve()
  await expect(lateSwitch).rejects.toMatchObject({ reason: "revocation_pending" })
  expect(store.policies.get(latePolicy.sid)).toEqual({ refresh: latePolicy.refresh, publicationVersion: undefined })
  expect(await account.organization()).toBe(orgA)
  expect(store.record).toEqual({ phase: "active", grant, policy: policyA })

  // 3. Once a switch commits, cancelling the caller signal does not abort post-commit orphan retirement.
  state.failRevoke = false
  state.acquireHook = async (org, g, _sig, receive) => {
    const next: PolicyGrant = { ...grantFor(g.sub), key: g.key, org }
    issued.push(next)
    await receive(next, true)
    return next
  }
  const cancelAfterCommit = new AbortController()
  const origWrite = store.write.bind(store)
  store.write = async (record, writeSig, cleanup) => {
    const handle = await origWrite(record, writeSig, cleanup)
    // Caller cancels right after durable commit, before retireOrphans runs.
    cancelAfterCommit.abort()
    return handle
  }
  const committed = await account.setOrganization(orgB, cancelAfterCommit.signal)
  expect(committed.organization).toBe(orgB)
  expect(committed.revocationPending).toBeUndefined()
  expect(revoked).toEqual([latePolicy.refresh])
  expect(store.policies.has(latePolicy.sid)).toBe(false)
})

test("a failed store.write during publication does not expose the unpublished grant in policy_cache", async () => {
  const { store, revoked, issued, account } = setup()
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  const org = randomUUID()
  const origWrite = store.write.bind(store)
  let cachedBeforeWrite = false
  store.write = async () => {
    cachedBeforeWrite = store.cache.has(org)
    throw new AccountError("keyring write failed")
  }
  await expect(account.setOrganization(org, signal)).rejects.toMatchObject({ reason: "store_unavailable" })
  expect(issued).toHaveLength(1)
  expect(cachedBeforeWrite).toBe(false)
  expect(store.cache.has(org)).toBe(false)
  expect(revoked).toEqual([issued[0]!.refresh])
  expect(store.policies.has(issued[0]!.sid)).toBe(false)
  store.write = origWrite
})

test("an in-transit expired bearer returning 401 does not evict or revoke the cached refresh grant", async () => {
  const { store, revoked, issued, state, account } = setup()
  const grant = grantFor()
  const orgA = randomUUID()
  const orgB = randomUUID()
  store.seed({ phase: "active", grant })

  let rejectBearer = false
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      if (rejectBearer) return new Response(null, { status: 401 })
      const org = new URL(request.url).pathname.split("/")[3] ?? orgA
      return Response.json(
        { schema_version: 1, organization_id: org, revision: 1, max_age_seconds: 300, managed: true, policy: {} },
        { headers: { etag: '"fixture"' } },
      )
    },
  })
  let expireBearer = false
  state.policyMint = async () => ({
    access: "fixture-policy-token",
    expiresAt: expireBearer ? Date.now() - 1 : Date.now() + 60_000,
    origin: server.url.origin,
  })
  state.context = issuerContext({
    enrolled: [
      { id: orgA, managed: true },
      { id: orgB, managed: true },
    ],
  })
  try {
    await account.setOrganization(orgA, signal)
    await account.setOrganization(orgB, signal)
    expect(issued).toHaveLength(2)

    // Bearer expires in transit and policy endpoint answers 401: surface unavailable without evicting or revoking.
    rejectBearer = true
    expireBearer = true
    await expect(account.setOrganization(orgA, signal)).rejects.toMatchObject({
      reason: "unavailable",
      detail: "policy_unavailable",
    })
    expect(issued).toHaveLength(2)
    expect(revoked).toEqual([])
    expect(store.cache.has(orgA)).toBe(true)
    expect(await account.organization()).toBe(orgB)
  } finally {
    void server.stop(true)
  }
})

test("cached policy 401 and managed downgrade evict and re-acquire, without revoking a live grant before replacement", async () => {
  const { store, revoked, issued, state, account } = setup()
  const grant = grantFor()
  const orgA = randomUUID()
  const orgB = randomUUID()
  store.seed({ phase: "active", grant })

  let mode: "ok" | "unauthorized" | "unmanaged" = "ok"
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const org = new URL(request.url).pathname.split("/")[3] ?? orgA
      if (mode === "unauthorized" && org === orgA) return new Response(null, { status: 401 })
      return Response.json(
        {
          schema_version: 1,
          organization_id: org,
          revision: 1,
          max_age_seconds: 300,
          managed: mode === "unmanaged" && org === orgA ? false : true,
          policy: {},
        },
        { headers: { etag: '"fixture"' } },
      )
    },
  })
  state.policyMint = async () => ({
    access: "fixture-policy-token",
    expiresAt: Date.now() + 60_000,
    origin: server.url.origin,
  })
  state.context = issuerContext({
    enrolled: [
      { id: orgA, managed: true },
      { id: orgB, managed: true },
    ],
  })
  try {
    await account.setOrganization(orgA, signal)
    await account.setOrganization(orgB, signal)
    expect(issued).toHaveLength(2)
    const firstA = issued[0]!

    // 1. Non-expired bearer receiving 401 (reason: "authorization") on cached Org A evicts, revokes, and re-acquires.
    mode = "unauthorized"
    state.acquireHook = async (org, g, _sig, receive) => {
      mode = "ok"
      const next: PolicyGrant = { ...grantFor(g.sub), key: g.key, org }
      issued.push(next)
      await receive(next, true)
      return next
    }
    await account.setOrganization(orgA, signal)
    expect(issued).toHaveLength(3)
    expect(revoked).toEqual([firstA.refresh])
    const secondA = issued[2]!
    expect(await account.organization()).toBe(orgA)

    // 2. Re-selecting the ALREADY-LIVE org when policy returns managed: false leaves both policy_cache and the
    //    live grant untouched if fallback browser approval is cancelled.
    mode = "unmanaged"
    const cancelLive = new AbortController()
    state.acquireHook = async (_org, _grant, sig) => {
      cancelLive.abort()
      sig.throwIfAborted()
      throw new Error("unreachable")
    }
    await expect(account.setOrganization(orgA, cancelLive.signal)).rejects.toMatchObject({ reason: "cancelled" })
    expect(store.cache.get(orgA)).toEqual(secondA)
    expect(revoked).toEqual([firstA.refresh])
    expect(store.policies.has(secondA.sid)).toBe(true)
    expect(await account.organization()).toBe(orgA)

    // 3. Completing fallback re-authorization commits the replacement and retires the prior live grant.
    state.acquireHook = async (org, g, _sig, receive) => {
      mode = "ok"
      const next: PolicyGrant = { ...grantFor(g.sub), key: g.key, org }
      issued.push(next)
      await receive(next, true)
      return next
    }
    await account.setOrganization(orgA, signal)
    expect(issued).toHaveLength(4)
    expect(revoked).toEqual([firstA.refresh, secondA.refresh])
    expect(store.policies.has(secondA.sid)).toBe(false)
  } finally {
    void server.stop(true)
  }
})

test("evictCached does not evict or revoke a cached grant if a concurrent change rotated the live handle", async () => {
  const { store, revoked, issued, state, account } = setup()
  const grant = grantFor()
  const orgA = randomUUID()
  const orgB = randomUUID()
  store.seed({ phase: "active", grant })
  await account.setOrganization(orgA, signal)
  await account.setOrganization(orgB, signal)
  const cachedA = issued[0]!

  // Simulate another process rotating the store handle while cached Org A verification fails with invalid_grant.
  state.policyMint = async () => {
    store.seed({ phase: "active", grant, policy: issued[1] })
    throw new OAuthError(400, "invalid_grant", 0)
  }
  await expect(account.setOrganization(orgA, signal)).rejects.toMatchObject({ reason: "account_busy" })
  expect(store.cache.get(orgA)).toEqual(cachedA)
  expect(revoked).toEqual([])
  expect(store.policies.has(cachedA.sid)).toBe(true)
})

test("a concurrent eviction prevents an in-flight cached validation from re-inserting and publishing the evicted sid", async () => {
  const { store, issued, state, account } = setup()
  const grant = grantFor()
  const orgA = randomUUID()
  const orgB = randomUUID()
  store.seed({ phase: "active", grant })
  await account.setOrganization(orgA, signal)
  await account.setOrganization(orgB, signal)
  const cachedA = issued[0]!
  const activeB = issued[1]!

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const org = new URL(request.url).pathname.split("/")[3] ?? orgA
      return Response.json(
        { schema_version: 1, organization_id: org, revision: 1, max_age_seconds: 300, managed: true, policy: {} },
        { headers: { etag: '"fixture"' } },
      )
    },
  })
  state.policyMint = async () => {
    // Simulate a concurrent eviction removing cachedA from policy_cache while verification is in flight.
    await store.evictPolicy(orgA, cachedA.sid)
    return { access: "fixture-policy-token", expiresAt: Date.now() + 60_000, origin: server.url.origin }
  }
  try {
    await expect(account.setOrganization(orgA, signal)).rejects.toMatchObject({ reason: "account_busy" })
    expect(store.cache.has(orgA)).toBe(false)
    expect(await account.organization()).toBe(orgB)
    expect(store.record).toEqual({ phase: "active", grant, policy: activeB })
  } finally {
    void server.stop(true)
  }
})

test("an unauthorized policy grant is revoked and never published", async () => {
  const { store, revoked, issued, state, account } = setup()
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  state.denied = true
  await expect(account.setOrganization(randomUUID(), signal)).rejects.toMatchObject({ reason: "denied" })
  expect(revoked).toEqual([issued[0]!.refresh])
  expect(store.record).toEqual({ phase: "active", grant })
  expect(await account.organization()).toBeNull()
})

test("selecting an organization while signed out is inactive", async () => {
  const { account } = setup()
  await expect(account.setOrganization(randomUUID(), signal)).rejects.toMatchObject({ reason: "inactive" })
  await expect(account.setOrganization(null, signal)).rejects.toMatchObject({ reason: "inactive" })
})

test("the CLI accepts select-organization with a UUID or personal and rejects anything else", async () => {
  const logged: string[] = []
  const errors: string[] = []
  const log = console.log
  const error = console.error
  console.log = (...values: unknown[]) => logged.push(values.join(" "))
  console.error = (...values: unknown[]) => errors.push(values.join(" "))
  try {
    expect(await runAccount(["account", "--help"], "kilo")).toBe(0)
    expect(logged.join("\n")).toContain("select-organization <id>|personal")
    expect(await runAccount(["account", "select-organization"], "kilo")).toBe(1)
    expect(await runAccount(["account", "select-organization", "not-a-uuid"], "kilo")).toBe(1)
    expect(await runAccount(["account", "select-organization", randomUUID(), "extra"], "kilo")).toBe(1)
    expect(errors.join("\n")).toContain("select-organization <id>|personal")
  } finally {
    console.log = log
    console.error = error
  }
})

test("the standalone command warns when a previous grant could not be revoked", async () => {
  const logged: string[] = []
  const errors: string[] = []
  const log = console.log
  const error = console.error
  console.log = (...values: unknown[]) => logged.push(values.join(" "))
  console.error = (...values: unknown[]) => errors.push(values.join(" "))
  const org = randomUUID()
  const selected: (string | null)[] = []
  try {
    expect(
      await runAccount(["account", "select-organization", org], "kilo", {
        createManagedAccount: () => ({
          setOrganization: async (organization) => {
            selected.push(organization)
            return { organization, accountVersion: "v-org", revocationPending: true }
          },
        }),
      }),
    ).toBe(0)
    expect(selected).toEqual([org])
    expect(logged.join("\n")).toContain("Selected Kilo organization " + org)
    // The switch committed, so the command succeeds, but the pending revocation is said out loud on stderr.
    expect(errors.join("\n")).toContain("run kilo account logout to retry the revocation")

    logged.length = 0
    errors.length = 0
    expect(
      await runAccount(["account", "select-organization", "personal"], "kilo", {
        createManagedAccount: () => ({
          setOrganization: async (organization) => ({ organization, accountVersion: "v-personal" }),
        }),
      }),
    ).toBe(0)
    expect(logged.join("\n")).toContain("Selected Kilo personal account")
    expect(errors).toEqual([])
  } finally {
    console.log = log
    console.error = error
  }
})

test("a locked organization cannot be left for personal or another organization, and its grant survives", async () => {
  const { store, revoked, issued, state, account } = setup()
  const grant = grantFor()
  const locked = randomUUID()
  const policy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org: locked }
  store.seed({ phase: "active", grant, policy })
  state.context = issuerContext({ enrolled: [{ id: locked, managed: true }], locked })
  await expect(account.setOrganization(null, signal)).rejects.toMatchObject({
    reason: "denied",
    detail: "organization_locked",
  })
  await expect(account.setOrganization(randomUUID(), signal)).rejects.toMatchObject({
    reason: "denied",
    detail: "organization_locked",
  })
  expect(store.record).toEqual({ phase: "active", grant, policy })
  expect(revoked).toEqual([])
  expect(issued).toEqual([])
  expect(await account.organization()).toBe(locked)
})

test("a locked organization with blocked access refuses every selection, including itself", async () => {
  const { store, state, account } = setup()
  const grant = grantFor()
  const locked = randomUUID()
  store.seed({ phase: "active", grant })
  state.context = issuerContext({ enrolled: [{ id: locked, managed: true }], locked, blocked: true })
  await expect(account.setOrganization(locked, signal)).rejects.toMatchObject({
    reason: "denied",
    detail: "locked_organization_access_blocked",
  })
  await expect(account.setOrganization(null, signal)).rejects.toMatchObject({
    reason: "denied",
    detail: "locked_organization_access_blocked",
  })
  expect(store.record).toEqual({ phase: "active", grant })
})

test("a blocked organization authorization keeps its actionable detail", async () => {
  const { store, state, account } = setup()
  const grant = grantFor()
  const org = randomUUID()
  store.seed({ phase: "active", grant })
  state.context = issuerContext({ enrolled: [{ id: org, managed: true }] })
  // The issuer's loopback callback refused the account; nothing is published and the refusal stays nameable.
  state.blocked = true
  await expect(account.setOrganization(org, signal)).rejects.toMatchObject({
    reason: "denied",
    detail: "organization_access_blocked",
  })
  expect(store.record).toEqual({ phase: "active", grant })
  expect(await account.organization()).toBeNull()
})

test("a lock that appears during browser authorization keeps its detail", async () => {
  const { store, revoked, issued, state, account } = setup()
  const grant = grantFor()
  const org = randomUUID()
  const laterLock = randomUUID()
  store.seed({ phase: "active", grant })
  // The issuer allows the selection first, then reports a lock to another organization while the browser is open.
  state.contexts = [
    issuerContext({ enrolled: [{ id: org, managed: true }] }),
    issuerContext({ enrolled: [{ id: org, managed: true }], locked: laterLock }),
  ]
  await expect(account.setOrganization(org, signal)).rejects.toMatchObject({
    reason: "denied",
    detail: "organization_locked",
  })
  expect(store.record).toEqual({ phase: "active", grant })
  // The issued policy grant is still revoked, and nothing is published.
  expect(revoked).toEqual([issued[0]!.refresh])
  expect(await account.organization()).toBeNull()
})

test("organizations lists only the locked organization while access is available", async () => {
  const { store, state, account } = setup()
  const grant = grantFor()
  const locked = randomUUID()
  const other = randomUUID()
  const policy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org: locked }
  store.seed({ phase: "active", grant, policy })
  state.context = issuerContext({
    enrolled: [
      { id: locked, managed: true },
      { id: other, managed: false },
    ],
    profileOrgs: [locked, other],
    locked,
  })
  const result = await account.organizations(undefined, signal)
  expect(result.organizations).toEqual([{ id: locked, name: "Required Organization", role: "member", managed: true }])
  expect(result.organizationName).toBe("Required Organization")
  expect(result.hasPersonalAccount).toBe(false)
})

test("organizations lists nothing while the locked organization blocks access", async () => {
  const { store, state, account } = setup()
  const grant = grantFor()
  const locked = randomUUID()
  const policy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org: locked }
  store.seed({ phase: "active", grant, policy })
  state.context = issuerContext({
    enrolled: [{ id: locked, managed: true }],
    profileOrgs: [locked],
    locked,
    blocked: true,
  })
  const result = await account.organizations(undefined, signal)
  expect(result.organizations).toEqual([])
  // The active team keeps its name even though it cannot be selected.
  expect(result.organizationName).toBe("Required Organization")
  expect(result.hasPersonalAccount).toBe(false)
})

test("organizations lists only the teams the issuer still enrolls", async () => {
  const { store, state, account } = setup()
  store.seed({ phase: "active", grant: grantFor() })
  const known = randomUUID()
  const enrolledOnly = randomUUID()
  const removed = randomUUID()
  state.context = issuerContext({
    enrolled: [
      { id: known, managed: false },
      { id: enrolledOnly, managed: true },
    ],
    profileOrgs: [known, removed],
  })
  const result = await account.organizations(undefined, signal)
  expect(result.organizations).toEqual([{ id: known, name: "Organization", role: "member", managed: false }])
})

test("organizations reports a rejected credential instead of a retryable outage", async () => {
  const { store, state, account } = setup()
  store.seed({ phase: "active", grant: grantFor() })
  state.context = {
    state: { status: "unavailable", reason: "credential_rejected", message: "Kilo rejected the credential" },
    account: "fixture-subject",
    expiresAt: Date.now() + 60_000,
  }
  expect((await account.organizations(undefined, signal)).contextStatus).toBe("credential_rejected")
  state.context = {
    state: { status: "unavailable", reason: "context_unavailable", message: "Context fetch failed" },
    account: "fixture-subject",
    expiresAt: Date.now() + 60_000,
  }
  expect((await account.organizations(undefined, signal)).contextStatus).toBe("unavailable")
})

test("setOrganization rejects a stale expected version and a swap before the mutation", async () => {
  const { store, account } = setup()
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  const org = randomUUID()
  const version = (await account.profile(signal)).accountVersion
  await expect(account.setOrganization(org, signal, "stale")).rejects.toMatchObject({ reason: "account_mismatch" })
  expect(store.record).toEqual({ phase: "active", grant })
  // A new store handle between the read and the mutation is the same refusal, checked in the mutation snapshot.
  store.seed({ phase: "active", grant })
  await expect(account.setOrganization(org, signal, version)).rejects.toMatchObject({ reason: "account_mismatch" })
  expect(store.record).toEqual({ phase: "active", grant })
  const current = (await account.profile(signal)).accountVersion
  const selected = await account.setOrganization(org, signal, current)
  expect(selected.organization).toBe(org)
})

test("an account without a personal account cannot select personal, even with nothing selected yet", async () => {
  const { store, state, account } = setup()
  const grant = grantFor()
  const org = randomUUID()
  store.seed({ phase: "active", grant })
  state.context = issuerContext({ enrolled: [{ id: org, managed: false }], hasPersonal: false })
  await expect(account.setOrganization(null, signal)).rejects.toMatchObject({
    reason: "denied",
    detail: "personal_account_disabled",
  })
  expect(store.record).toEqual({ phase: "active", grant })
  const selected = await account.setOrganization(org, signal)
  expect(selected.organization).toBe(org)
})

test("an organization the issuer no longer offers is refused before any policy grant is acquired", async () => {
  const { store, issued, state, account } = setup()
  const grant = grantFor()
  const known = randomUUID()
  store.seed({ phase: "active", grant })
  state.context = issuerContext({ enrolled: [{ id: known, managed: false }] })
  await expect(account.setOrganization(randomUUID(), signal)).rejects.toMatchObject({
    reason: "invalid_request",
    detail: "organization_unknown",
  })
  // Enrolled by the issuer but absent from the picker profile is not membership either.
  state.context = issuerContext({ enrolled: [{ id: known, managed: false }], profileOrgs: [] })
  await expect(account.setOrganization(known, signal)).rejects.toMatchObject({
    reason: "invalid_request",
    detail: "organization_unknown",
  })
  expect(issued).toEqual([])
  expect(store.record).toEqual({ phase: "active", grant })
})

test("a managed organization whose policy does not verify as managed is revoked and never published", async () => {
  const { store, revoked, issued, state, account } = setup()
  const grant = grantFor()
  const org = randomUUID()
  store.seed({ phase: "active", grant })
  state.context = issuerContext({ enrolled: [{ id: org, managed: true }] })
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      Response.json(
        { schema_version: 1, organization_id: org, revision: 0, max_age_seconds: 300, managed: false, policy: {} },
        { headers: { etag: '"fixture"' } },
      ),
  })
  state.policyOrigin = server.url.origin
  try {
    await expect(account.setOrganization(org, signal)).rejects.toMatchObject({
      reason: "unavailable",
      detail: "policy_unavailable",
    })
  } finally {
    void server.stop(true)
  }
  expect(revoked).toEqual([issued[0]!.refresh])
  expect(store.record).toEqual({ phase: "active", grant })
  expect(await account.organization()).toBeNull()
})

test("setOrganization opens the account browser by default when no interaction is given", async () => {
  const { store, state, account } = setup()
  store.seed({ phase: "active", grant: grantFor() })
  await account.setOrganization(randomUUID(), signal)
  expect(state.open).toBe(openAccountBrowser)
})

test("eligibility lost during browser authorization revokes the issued grant and publishes nothing", async () => {
  const { store, revoked, issued, state, account } = setup()
  const grant = grantFor()
  const org = randomUUID()
  const locked = randomUUID()
  store.seed({ phase: "active", grant })
  state.contexts = [
    issuerContext({ enrolled: [{ id: org, managed: false }] }),
    issuerContext({
      enrolled: [
        { id: org, managed: false },
        { id: locked, managed: true },
      ],
      locked,
    }),
  ]
  await expect(account.setOrganization(org, signal)).rejects.toMatchObject({ reason: "denied" })
  expect(revoked).toContain(issued[0]!.refresh)
  expect(store.record).toEqual({ phase: "active", grant })
  expect(await account.organization()).toBeNull()
})

test("publishing an organization preserves pending legacy cleanup", async () => {
  const { store, account } = setup()
  const cleanup = { database: "/tmp/fixture-legacy.db", ids: ["legacy-row"] }
  store.seed({ phase: "active", grant: grantFor() })
  store.legacyCleanup = cleanup
  await account.setOrganization(randomUUID(), signal)
  expect(store.lastLegacyCleanup).toEqual(cleanup)
  expect((await store.metadata()).legacyCleanup).toEqual(cleanup)
})

test("logout refuses to clear when policy revocation recovery is incomplete", async () => {
  const { store, account } = setup()
  const grant = grantFor()
  const policy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org: randomUUID() }
  store.seed({ phase: "active", grant, policy })
  store.recovery = "incomplete"
  await expect(account.logout(signal)).rejects.toMatchObject({ reason: "revocation_pending" })
  expect(store.cleared).toBe(false)
  expect(store.pointer).not.toBeNull()
})

test("a committed organization switch returns revocationPending instead of hiding the commit", async () => {
  const { store, state, account } = setup()
  const grant = grantFor()
  const previous: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org: randomUUID() }
  const org = randomUUID()
  store.seed({ phase: "active", grant, policy: previous })
  state.context = issuerContext({ enrolled: [{ id: org, managed: false }] })
  store.recovery = "incomplete"
  const result = await account.setOrganization(org, signal)
  expect(result.organization).toBe(org)
  expect(result.accountVersion).toEqual(expect.any(String))
  expect(result.revocationPending).toBe(true)
  expect(store.record?.phase === "active" ? store.record.policy?.org : undefined).toBe(org)
})

test("statusSnapshot pairs the organization with the same account version", async () => {
  const { store, account } = setup()
  const grant = grantFor()
  const org = randomUUID()
  const policy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org }
  store.seed({ phase: "active", grant, policy })
  const version = (await account.profile(signal)).accountVersion
  await expect(account.statusSnapshot(signal)).resolves.toMatchObject({
    state: "signed_in",
    version,
    organizationID: org,
  })
})

test("organizations fetches the profile under the same fence when the context omits it", async () => {
  const { store, state, account } = setup()
  const grant = grantFor()
  const org = randomUUID()
  const policy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org }
  store.seed({ phase: "active", grant, policy })
  const context = issuerContext({ enrolled: [{ id: org, managed: false }] })
  state.context = { state: context.state, account: context.account, expiresAt: context.expiresAt }
  const result = await account.organizations(undefined, signal)
  expect(result.profile).toEqual({ email: "fixture@example.invalid", name: "Fixture" })
  expect(result.organizationID).toBe(org)
  expect(result.selectedOrganizationId).toBe(org)
  expect(result.accountVersion).toEqual(expect.any(String))
})

test("auto-routing reauthorization keeps its reason and recovery message", async () => {
  const { store, state, account } = setup()
  store.seed({ phase: "active", grant: grantFor() })
  state.autoRoutingReauthorize = true
  const version = (await account.profile(signal)).accountVersion
  const error = await account.autoRoutingToken(version, "decide", signal).catch((value: unknown) => value)
  expect(error).toMatchObject({ reason: "reauthorize_required" })
  expect(error instanceof Error ? error.message : "").toContain("kilo account logout")
})

test("in-flight acquisition pins publicationVersion against concurrent retirement, and cancel during journaling unpins on revoke failure", async () => {
  const { store, issued, state, account } = setup()
  const grant = grantFor()
  const orgA = randomUUID()
  const orgB = randomUUID()
  store.seed({ phase: "active", grant })
  await account.setOrganization(orgA, signal)
  const liveHandle = store.pointer!

  const cancelDuringJournal = new AbortController()
  let observedPinDuringJournal: string | undefined
  const origRemember = store.rememberPolicy.bind(store)
  store.rememberPolicy = async (policy, publicationVersion) => {
    observedPinDuringJournal = publicationVersion
    await origRemember(policy, publicationVersion)
    // Simulate user cancelling right while journalPolicy is awaiting.
    cancelDuringJournal.abort()
  }
  state.failRevoke = true
  await expect(account.setOrganization(orgB, cancelDuringJournal.signal)).rejects.toMatchObject({
    reason: "revocation_pending",
  })
  store.rememberPolicy = origRemember
  const cancelledGrant = issued.at(-1)!
  // Active acquisition was pinned to liveHandle while journaling, then revokeIssued unpinned it for retirement.
  expect(observedPinDuringJournal).toBe(liveHandle)
  expect(store.policies.get(cancelledGrant.sid)).toEqual({
    refresh: cancelledGrant.refresh,
    publicationVersion: undefined,
  })
})

test("an auto flow uses the device flow on a host without a local browser, else the browser with a fallback", () => {
  const display = () => {}
  expect(organizationFlow({ flow: "auto" }, "darwin", {})).toBe("auto")
  expect(organizationFlow({ flow: "auto" }, "darwin", { SSH_CONNECTION: "1 2 3 4" })).toBe("device")
  expect(organizationFlow({ flow: "auto" }, "linux", {})).toBe("device")
  expect(organizationFlow({ flow: "auto" }, "linux", { DISPLAY: ":0" })).toBe("auto")
  expect(organizationFlow({ flow: "auto" }, "darwin", { KILO_VSCODE_REMOTE: "1" })).toBe("device")
  expect(organizationFlow({ flow: "device" }, "darwin", {})).toBe("device")
  expect(organizationFlow({ flow: "browser" }, "linux", {})).toBe("browser")
  // Without a flow: a caller that can show the device code keeps the device fallback; any other is browser only.
  expect(organizationFlow({ display }, "linux", {})).toBe("auto")
  expect(organizationFlow(undefined, "linux", {})).toBe("browser")
})

test("a browser-only switch whose browser cannot open names browser_unavailable and keeps the selection", async () => {
  const { store, state, account } = setup()
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  state.noBrowser = true
  await expect(account.setOrganization(randomUUID(), signal)).rejects.toMatchObject({
    reason: "unavailable",
    detail: "browser_unavailable",
  })
  expect(state.flow).toBe("browser")
  expect(await account.organization()).toBeNull()
})

test("startOrganization completes a switch that needs no approval in one step", async () => {
  const { store, account } = setup()
  store.seed({ phase: "active", grant: grantFor() })
  const started = await account.startOrganization(null)
  expect(started).toMatchObject({ status: "completed", result: { organization: null } })
})

test("startOrganization returns the device challenge at once and completeOrganization publishes the switch", async () => {
  const { store, issued, state, account } = setup()
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  state.approval = Promise.withResolvers<void>()
  const org = randomUUID()
  const started = await account.startOrganization(org, undefined, { flow: "device" })
  expect(state.flow).toBe("device")
  if (started.status !== "pending") throw new Error("expected a pending challenge")
  expect(started).toMatchObject({
    kind: "device",
    code: "BCDF-GHJK",
    url: "https://uts.test/device",
    completeUrl: "https://uts.test/device#user_code=BCDF-GHJK",
  })
  expect(started.expiresAt).toBeGreaterThan(Date.now())
  // Nothing is published while the approval is pending.
  expect(await account.organization()).toBeNull()
  state.approval.resolve()
  const done = await account.completeOrganization(started.attemptID, signal)
  expect(done.organization).toBe(org)
  expect(store.record).toEqual({ phase: "active", grant, policy: issued[0] })
  // The attempt is spent: completing it again is expired.
  await expect(account.completeOrganization(started.attemptID)).rejects.toMatchObject({ reason: "expired" })
})

test("cancelOrganization aborts the pending attempt and keeps the current selection", async () => {
  const { store, state, account } = setup()
  store.seed({ phase: "active", grant: grantFor() })
  state.approval = Promise.withResolvers<void>()
  const started = await account.startOrganization(randomUUID(), undefined, { flow: "device" })
  if (started.status !== "pending") throw new Error("expected a pending challenge")
  const waiting = account.completeOrganization(started.attemptID)
  account.cancelOrganization("another-attempt")
  account.cancelOrganization(started.attemptID)
  await expect(waiting).rejects.toMatchObject({ reason: "cancelled" })
  expect(await account.organization()).toBeNull()
  await expect(account.completeOrganization(started.attemptID)).rejects.toMatchObject({ reason: "expired" })
})

test("aborting completeOrganization cancels the attempt, and sign-out aborts a pending one", async () => {
  const { store, state, account } = setup()
  store.seed({ phase: "active", grant: grantFor() })
  state.approval = Promise.withResolvers<void>()
  const first = await account.startOrganization(randomUUID(), undefined, { flow: "device" })
  if (first.status !== "pending") throw new Error("expected a pending challenge")
  const abort = new AbortController()
  const waiting = account.completeOrganization(first.attemptID, abort.signal)
  abort.abort()
  await expect(waiting).rejects.toMatchObject({ reason: "cancelled" })

  const logouts: AbortSignal[] = []
  const switches: AbortSignal[] = []
  const attempts = createOrganizationAttempts(
    (_org, attemptSignal, _version, interaction) => {
      if (attemptSignal) switches.push(attemptSignal)
      interaction?.display?.({ kind: "device", url: "https://uts.test/device", code: "BCDF-GHJK" })
      return new Promise(() => {})
    },
    async (logoutSignal) => {
      logouts.push(logoutSignal)
    },
  )
  const pending = await attempts.startOrganization("org")
  expect(pending.status).toBe("pending")
  expect(switches.map((item) => item.aborted)).toEqual([false])
  await attempts.logout(signal)
  expect(switches.map((item) => item.aborted)).toEqual([true])
  expect(logouts).toEqual([signal])
})

test("an attempt nobody completes is aborted after the idle timeout", async () => {
  const set = Promise.withResolvers<never>()
  const attempts = createOrganizationAttempts(
    async (_org, attemptSignal, _version, interaction) => {
      interaction?.display?.({ kind: "device", url: "https://uts.test/device", code: "BCDF-GHJK" })
      attemptSignal?.addEventListener("abort", () => set.reject(new Error("idle")))
      return set.promise
    },
    async () => {},
    0,
  )
  const pending = await attempts.startOrganization("org")
  if (pending.status !== "pending") throw new Error("expected a pending challenge")
  await expect(set.promise).rejects.toThrow("idle")
  await expect(attempts.completeOrganization(pending.attemptID)).rejects.toMatchObject({ reason: "expired" })
})

test("a refused start leaves no attempt behind", async () => {
  const attempts = createOrganizationAttempts(
    async () => {
      throw new Error("refused")
    },
    async () => {},
  )
  await expect(attempts.startOrganization("org")).rejects.toThrow("refused")
  await expect(attempts.completeOrganization("any")).rejects.toMatchObject({ reason: "expired" })
})

test("an already-aborted start does not cancel a live pending attempt", async () => {
  const approval = Promise.withResolvers<{ organization: string | null; accountVersion: string }>()
  let aborted = false
  const attempts = createOrganizationAttempts(
    async (org, attemptSignal, _version, interaction) => {
      interaction?.display?.({ kind: "device", url: "https://uts.test/device", code: "BCDF-GHJK" })
      attemptSignal?.addEventListener("abort", () => {
        aborted = true
      })
      return approval.promise
    },
    async () => {},
  )
  const pending = await attempts.startOrganization("org")
  if (pending.status !== "pending") throw new Error("expected pending")
  const preAborted = new AbortController()
  preAborted.abort(new DOMException("aborted", "AbortError"))
  await expect(attempts.startOrganization("org-2", undefined, undefined, preAborted.signal)).rejects.toThrow("aborted")
  expect(aborted).toBe(false)
  approval.resolve({ organization: "org", accountVersion: "v-1" })
  expect(await attempts.completeOrganization(pending.attemptID)).toEqual({ organization: "org", accountVersion: "v-1" })
})

test("select-organization --device asks for the device flow and prints the prefilled URL", async () => {
  const logged: string[] = []
  const log = console.log
  console.log = (...values: unknown[]) => logged.push(values.join(" "))
  const org = randomUUID()
  const flows: (OrganizationFlow | undefined)[] = []
  try {
    expect(
      await runAccount(["account", "select-organization", org, "--device"], "kilo", {
        createManagedAccount: () => ({
          setOrganization: async (organization, _signal, _version, interaction) => {
            flows.push(interaction?.flow)
            interaction?.display?.({
              kind: "device",
              url: "https://uts.test/device",
              completeUrl: "https://uts.test/device#user_code=BCDF-GHJK",
              code: "BCDF-GHJK",
            })
            return { organization, accountVersion: "v-org" }
          },
        }),
      }),
    ).toBe(0)
    expect(flows).toEqual(["device"])
    expect(logged.join("\n")).toContain("Open https://uts.test/device#user_code=BCDF-GHJK and enter code: BCDF-GHJK")
    flows.length = 0
    expect(
      await runAccount(["account", "select-organization", org], "kilo", {
        createManagedAccount: () => ({
          setOrganization: async (organization, _signal, _version, interaction) => {
            flows.push(interaction?.flow)
            return { organization, accountVersion: "v-org" }
          },
        }),
      }),
    ).toBe(0)
    expect(flows).toEqual(["auto"])
    expect(await runAccount(["account", "select-organization", org, "--browser"], "kilo")).toBe(1)
  } finally {
    console.log = log
  }
})

test("a fresh login reports the SSO organization still needing approval, and the available list", async () => {
  const { state, oauth } = setup()
  const grant = grantFor()
  const sso = randomUUID()
  const other = randomUUID()
  const base = issuerContext({ enrolled: [{ id: sso, managed: true }, { id: other, managed: false }] })
  // The backend's default team: a fresh login adopts it, or reports that it needs SSO first.
  state.context = base.profile ? { ...base, profile: { ...base.profile, selectedOrganizationId: sso } } : base
  const silent: string[] = []
  const withSilent = Object.assign(Object.create(oauth), {
    silentPolicy: async (org: string) => {
      silent.push(org)
      return undefined
    },
  })
  const outcome = await loginOutcome(withSilent, grant, signal)
  expect(silent).toEqual([sso])
  expect(outcome.policy).toBeUndefined()
  expect(outcome.interactionRequired).toEqual({ org: sso, name: "Organization", required: false })
  expect(outcome.organizations).toEqual([
    { id: sso, name: "Organization" },
    { id: other, name: "Organization" },
  ])
  // A required (locked) organization is flagged so the login cannot quietly settle for Personal.
  state.context = issuerContext({ enrolled: [{ id: sso, managed: true }], locked: sso })
  expect((await loginOutcome(withSilent, grant, signal)).interactionRequired).toMatchObject({ org: sso, required: true })
  // An unlocked default organization on a personal-disabled account is also flagged as required.
  state.context = issuerContext({ enrolled: [{ id: sso, managed: true }], hasPersonal: false })
  const orgOnlyOutcome = await loginOutcome(withSilent, grant, signal)
  expect(orgOnlyOutcome.interactionRequired).toMatchObject({ org: sso, required: true })
  // A remembered preferred organization is restored as interactionRequired even without a backend default.
  state.context = issuerContext({ enrolled: [{ id: sso, managed: true }, { id: other, managed: false }] })
  expect((await loginOutcome(withSilent, grant, signal, sso)).interactionRequired).toEqual({
    org: sso,
    name: "Organization",
    required: false,
  })
  // A preferred organization that is listed on profile but no longer enrolled falls back cleanly instead of failing.
  const unenrolled = randomUUID()
  const partial = issuerContext({
    enrolled: [{ id: sso, managed: true }],
    profileOrgs: [unenrolled, sso],
  })
  state.context = partial.profile ? { ...partial, profile: { ...partial.profile, selectedOrganizationId: sso } } : partial
  expect((await loginOutcome(withSilent, grant, signal, unenrolled)).interactionRequired).toEqual({
    org: sso,
    name: "Organization",
    required: false,
  })
  // Without an issuer context the login still succeeds with nothing to report.
  state.context = undefined
  expect(await loginOutcome(withSilent, grant, signal)).toEqual({ organizations: [] })
})

async function captured(run: () => Promise<number>) {
  const logged: string[] = []
  const errors: string[] = []
  const log = console.log
  const error = console.error
  console.log = (...values: unknown[]) => logged.push(values.join(" "))
  console.error = (...values: unknown[]) => errors.push(values.join(" "))
  try {
    return { code: await run(), out: logged.join("\n"), err: errors.join("\n") }
  } finally {
    console.log = log
    console.error = error
  }
}

test("login chains into the SSO organization's approval with the login's device flow", async () => {
  const org = randomUUID()
  const outcome: LoginOutcome = {
    interactionRequired: { org, name: "Anaconda", required: false },
    organizations: [{ id: org, name: "Anaconda" }],
  }
  const flows: (OrganizationFlow | undefined)[] = []
  // A non-TTY login without --device still resolves to device flow and forwards it to finishLogin.
  expect(loginUsesDevice(false, false, "darwin", {})).toBe(true)
  expect(loginUsesDevice(false, true, "darwin", { KILO_VSCODE_REMOTE: "1" })).toBe(true)
  const result = await captured(() =>
    finishLogin(outcome, {
      binary: "kilo",
      device: loginUsesDevice(false, false, "darwin", {}),
      signal,
      managed: () => ({
        setOrganization: async (organization, _signal, _version, interaction) => {
          flows.push(interaction?.flow)
          interaction?.display?.({ kind: "device", url: "https://uts.test/device", code: "BCDF-GHJK" })
          return { organization, accountVersion: "v-org" }
        },
      }),
    }),
  )
  expect(result.code).toBe(0)
  expect(flows).toEqual(["device"])
  expect(result.out).toContain("Authorizing Kilo organization Anaconda...")
  expect(result.out).toContain("Open https://uts.test/device and enter code: BCDF-GHJK")
  expect(result.out).toContain("Signed in to Kilo organization Anaconda")
})

test("a cancelled optional organization approval keeps Personal signed in and names the command", async () => {
  const org = randomUUID()
  const result = await captured(() =>
    finishLogin(
      { interactionRequired: { org, name: "Anaconda", required: false }, organizations: [{ id: org, name: "Anaconda" }] },
      {
        binary: "kilo",
        device: true,
        signal,
        managed: () => ({
          setOrganization: async () => {
            throw new ManagedAccountError("cancelled")
          },
        }),
      },
    ),
  )
  expect(result.code).toBe(0)
  expect(result.out).toContain("Signed in to the Kilo personal account")
  expect(result.err).toContain("Kilo organization Anaconda was not authorized (cancelled)")
  expect(result.err).toContain("run kilo account select-organization " + org + " --device to finish")
})

test("a refused required organization approval fails the login with the command that finishes it", async () => {
  const org = randomUUID()
  const result = await captured(() =>
    finishLogin(
      { interactionRequired: { org, required: true }, organizations: [{ id: org }] },
      {
        binary: "kilo",
        device: false,
        signal,
        managed: () => ({
          setOrganization: async () => {
            throw new ManagedAccountError("denied")
          },
        }),
      },
    ),
  )
  expect(result.code).toBe(1)
  expect(result.err).toContain("Kilo organization " + org + ", which this account requires, was not authorized (denied)")
  expect(result.err).toContain("run kilo account select-organization " + org + " to finish")
})

test("login names the adopted organization, or Personal with the organizations it can switch to", async () => {
  const org = randomUUID()
  const unused = () => {
    throw new Error("no approval expected")
  }
  const managed = () => ({ setOrganization: unused })
  const policy: PolicyGrant = { ...grantFor(), org }
  const adopted = await captured(() =>
    finishLogin({ policy, organizations: [{ id: org, name: "Acme" }] }, { binary: "kilo", device: false, signal, managed }),
  )
  expect(adopted).toMatchObject({ code: 0, out: "Signed in to Kilo organization Acme" })
  const listed = await captured(() =>
    finishLogin({ organizations: [{ id: org, name: "Acme" }] }, { binary: "kilo", device: true, signal, managed }),
  )
  expect(listed.code).toBe(0)
  expect(listed.out).toContain("Signed in to the Kilo personal account")
  expect(listed.out).toContain("Available Kilo organizations: Acme (" + org + ")")
  expect(listed.out).toContain("kilo account select-organization <id> --device")
  const plain = await captured(() => finishLogin({ organizations: [] }, { binary: "kilo", device: false, signal, managed }))
  expect(plain).toMatchObject({ code: 0, out: "Signed in to Kilo" })
})
