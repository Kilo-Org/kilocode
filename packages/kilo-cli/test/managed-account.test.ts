import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { createPrivateKey, createPublicKey, randomBytes, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
  RateLimitError,
  SignInRefusedError,
  client as createUtsClient,
  type Environment,
  type Grant,
  type PolicyGrant,
} from "../src/account/uts"
import { classify, deviceKey } from "../src/account/managed-shared"
import { ensurePrivateDirectory } from "../src/account/file-store"
import { cleanupLegacyDatabase, readLegacyCleanup } from "../src/account/legacy"
import { accountMetadata, drainAccountMaintenance, withAccountStore, type LegacyCleanup } from "../src/account/store"

const signal = new AbortController().signal
const signedInFixture = { state: "signed_in", displayName: "Fixture", version: expect.any(String) } as const

function deferred<T = void>() {
  return Promise.withResolvers<T>()
}

function grantFor(sub = "fixture-subject"): Grant {
  const sid = randomUUID()
  const refresh =
    "kilo_rt_" +
    Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  return { sub, sid, key: "fixture-device-key", refresh }
}

function abortable(gate: Promise<void>, signal: AbortSignal) {
  const pending = Promise.withResolvers<void>()
  if (signal.aborted) {
    pending.reject(new DOMException("aborted", "AbortError"))
    return pending.promise
  }
  const abort = () => pending.reject(new DOMException("aborted", "AbortError"))
  signal.addEventListener("abort", abort, { once: true })
  gate.then(() => {
    signal.removeEventListener("abort", abort)
    pending.resolve()
  }, pending.reject)
  return pending.promise
}

class MemoryStore implements AccountStore {
  constructor(readonly log: string[] = []) {}

  record: StoredAccountRecord | undefined
  pointer: string | null = null
  revoking = false
  accountId: string | null = null
  legacyCleanup: LegacyCleanup | null = null
  writes: StoredAccountRecord[] = []
  reads = 0
  metadataCalls = 0
  failRevoking = false
  cleanupWait: PromiseWithResolvers<void> | undefined
  cleanupEntered: PromiseWithResolvers<void> | undefined

  holdCleanup() {
    this.cleanupWait = deferred()
    this.cleanupEntered = deferred()
    return this.cleanupEntered.promise
  }

  releaseCleanup() {
    this.cleanupWait?.resolve()
  }

  async metadata() {
    this.metadataCalls++
    return {
      handle: this.pointer,
      revoking: this.revoking,
      accountId: this.accountId,
      legacyCleanup: this.legacyCleanup,
    }
  }

  async clearCleanupPending() {
    this.legacyCleanup = null
  }

  async fenceRevocation() {
    if (this.pointer === null) throw new AccountError("Kilo account credential is missing")
    this.log.push("fence")
    this.revoking = true
  }

  policies = new Map<string, { refresh: string; publicationVersion?: string }>()

  async rememberPolicy(policy: PolicyGrant, publicationVersion?: string) {
    this.policies.set(policy.sid, { refresh: policy.refresh, publicationVersion })
  }

  async acknowledgePolicy(sid: string) {
    this.policies.delete(sid)
  }

  async policyRevocations(
    _signal: AbortSignal,
    options?: { fallback?: PolicyGrant; except?: string; retiring?: boolean },
  ) {
    const grants: { sid: string; refresh: string }[] = []
    let active = options?.fallback
    for (const [sid, entry] of this.policies) {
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
    return { grants, recovery: "complete" as const, failed: false }
  }

  async read() {
    this.reads++
    if (this.pointer === null) return undefined
    if (this.revoking && (this.record?.phase === "active" || this.record?.phase === "verifying"))
      return {
        phase: "revoking" as const,
        refresh: this.record.grant.refresh,
        ...(this.record.phase === "active" && this.record.policy ? { policy: this.record.policy } : {}),
      }
    return this.record
  }

  async write(record: StoredAccountRecord, _signal?: AbortSignal, legacyCleanup?: LegacyCleanup) {
    if (this.failRevoking && record.phase === "revoking") {
      this.log.push("native-write-failed")
      throw new AccountError("Kilo could not save the credential; unlock your keyring and retry")
    }
    this.writes.push(record)
    this.record = record
    this.pointer = randomUUID()
    this.revoking = false
    this.legacyCleanup = legacyCleanup ?? null
    if (record.phase === "active") this.accountId = record.grant.sub
    if (record.phase === "active" && this.cleanupWait) {
      this.cleanupEntered?.resolve()
      await this.cleanupWait.promise
    }
    return this.pointer
  }

  seed(record: StoredAccountRecord) {
    this.record = record
    this.pointer = randomUUID()
    this.revoking = false
    if (record.phase === "active") this.accountId = record.grant.sub
  }

  async clear() {
    this.pointer = null
    this.revoking = false
    this.legacyCleanup = null
    this.record = undefined
  }
}

function fakeClient(log: string[] = []) {
  const gates: PromiseWithResolvers<void>[] = []
  const grants: Grant[] = []
  const revoked: string[] = []
  const counts = {
    acquire: 0,
    status: 0,
    profileSession: 0,
    profile: 0,
    profileSent: 0,
    balance: 0,
    balanceSent: 0,
    forget: 0,
  }
  let profileWait: PromiseWithResolvers<void> | undefined
  let profileEntered: PromiseWithResolvers<void> | undefined
  let balanceWait: PromiseWithResolvers<void> | undefined
  let balanceEntered: PromiseWithResolvers<void> | undefined
  let revokeWait: PromiseWithResolvers<void> | undefined
  let revokeEntered: PromiseWithResolvers<void> | undefined
  let profileResultWait: PromiseWithResolvers<void> | undefined
  let profileResultEntered: PromiseWithResolvers<void> | undefined
  let balanceResultWait: PromiseWithResolvers<void> | undefined
  let balanceResultEntered: PromiseWithResolvers<void> | undefined
  const client = {
    active: true,
    profile: { email: "fixture@example.invalid", name: "Fixture" as string | null },
    balance: { balance: 12.5, isDepleted: false },
    profileTtl: 60_000,
    receiverClosed: false,
    statusError: undefined as Error | undefined,
    profileError: undefined as Error | undefined,
    balanceError: undefined as Error | undefined,
    revokeError: undefined as Error | undefined,
    rateLimit: undefined as number | undefined,
    acquireError: undefined as Error | undefined,
    subject: "fixture-subject",
    policyDenied: false,
    contextOrg: randomUUID(),
  }
  const acquiredKeys: string[] = []
  const issuedPolicies: PolicyGrant[] = []
  const gatewayCalls: { url: string; headers: Headers }[] = []
  const autoRoutingCalls: string[] = []
  async function balance(_grant: Grant, _signal: AbortSignal, beforeSend?: () => void | Promise<void>) {
    counts.balance++
    balanceEntered?.resolve()
    if (balanceWait) await balanceWait.promise
    await beforeSend?.()
    counts.balanceSent++
    balanceResultEntered?.resolve()
    if (balanceResultWait) await balanceResultWait.promise
    if (client.receiverClosed) throw new AccountError("Kilo personal receiver does not accept UTS")
    if (client.balanceError) throw client.balanceError
    return client.balance
  }
  async function profileSession(_grant: Grant, _signal: AbortSignal, beforeSend?: () => void | Promise<void>) {
    counts.profileSession++
    profileEntered?.resolve()
    if (profileWait) await profileWait.promise
    await beforeSend?.()
    counts.profileSent++
    const error = client.profileError
    profileResultEntered?.resolve()
    if (profileResultWait) await profileResultWait.promise
    if (error) throw error
    if (client.receiverClosed) throw new AccountError("Kilo personal receiver does not accept UTS")
    return { profile: client.profile, expiresAt: Date.now() + client.profileTtl }
  }
  const oauth: AccountClient = {
    async acquire(kind, key, display, _open, acquireSignal) {
      counts.acquire++
      acquiredKeys.push(key)
      if (client.rateLimit !== undefined) throw new RateLimitError(client.rateLimit)
      const gate = deferred()
      gates.push(gate)
      const grant = grantFor(client.subject)
      grants.push(grant)
      display(
        kind === "device"
          ? { kind: "device", url: "https://uts.test/device", code: "BCDF-GHJK" }
          : { kind: "browser", url: "https://uts.test/authorize?state=fixture" },
      )
      await abortable(gate.promise, acquireSignal)
      acquireSignal.throwIfAborted()
      if (client.acquireError) throw client.acquireError
      return grant
    },
    async status() {
      counts.status++
      if (client.statusError) throw client.statusError
      return client.active
    },
    profileSession,
    async profile(grant, signal) {
      counts.profile++
      return (await profileSession(grant, signal)).profile
    },
    balance,
    async authorizeGateway(grant, _request, _signal, beforeSend) {
      await beforeSend()
      return { ...grant, access: "fixture-gateway-access", expiresAt: Date.now() + 60_000 }
    },
    async revoke(refresh) {
      revoked.push(refresh)
      revokeEntered?.resolve()
      if (revokeWait) await revokeWait.promise
      if (client.revokeError) {
        log.push("issuer-revoke-failed")
        throw client.revokeError
      }
    },
    forget() {
      counts.forget++
    },
    async acquirePolicy(org, grant, display, _open, acquireSignal, receive) {
      acquireSignal.throwIfAborted()
      const policy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org }
      issuedPolicies.push(policy)
      display({ kind: "browser", url: "https://uts.test/authorize?org=fixture" })
      const authorized = !client.policyDenied
      await receive(policy, authorized)
      if (!authorized)
        throw new AccountError("Kilo did not authorize the selected organization for the signed-in account")
      return policy
    },
    async policy(policy) {
      return { access: "fixture-policy-access:" + policy.org, expiresAt: Date.now() + 60_000, origin: "https://profile.test" }
    },
    async organizations(grant) {
      return {
        state: {
          status: "available" as const,
          organizations: [{ id: client.contextOrg, managed: true }],
          lockedOrganizationId: null,
          hasPersonalAccount: true,
        },
        account: grant.sub,
        profile: {
          email: client.profile.email,
          name: client.profile.name ?? undefined,
          organizations: [{ id: client.contextOrg, name: "Fixture Org", role: "member" }],
          hasPersonalAccount: true,
        },
        expiresAt: Date.now() + 60_000,
      }
    },
    async gateway(_grant, url, init, _signal, check) {
      await check()
      gatewayCalls.push({ url, headers: new Headers(init.headers) })
      return Response.json({ ok: true })
    },
    async autoRouting(_grant, url, _init, _signal, check) {
      await check()
      autoRoutingCalls.push(url)
      return Response.json({ ok: true })
    },
    async autoRoutingToken(_grant, purpose) {
      return { access: "fixture-auto-routing:" + purpose, expiresAt: Date.now() + 60_000 }
    },
  }
  return {
    oauth,
    gates,
    grants,
    revoked,
    counts,
    client,
    acquiredKeys,
    issuedPolicies,
    gatewayCalls,
    autoRoutingCalls,
    holdProfile() {
      profileWait = deferred()
      profileEntered = deferred()
      return profileEntered.promise
    },
    holdRevoke() {
      revokeWait = deferred()
      revokeEntered = deferred()
      return revokeEntered.promise
    },
    releaseRevoke() {
      revokeWait?.resolve()
    },
    holdProfileResult() {
      profileResultWait = deferred()
      profileResultEntered = deferred()
      return profileResultEntered.promise
    },
    releaseProfileResult() {
      profileResultWait?.resolve()
    },
    holdBalanceResult() {
      balanceResultWait = deferred()
      balanceResultEntered = deferred()
      return balanceResultEntered.promise
    },
    releaseBalanceResult() {
      balanceResultWait?.resolve()
    },
    releaseProfile() {
      profileWait?.resolve()
    },
    holdBalance() {
      balanceWait = deferred()
      balanceEntered = deferred()
      return balanceEntered.promise
    },
    releaseBalance() {
      balanceWait?.resolve()
    },
  }
}

function localTo(store: AccountStore, oauth: AccountClient): LocalAccount {
  return {
    run: <T>(work: (store: AccountStore, oauth: AccountClient) => Promise<T>) => work(store, oauth),
    handle: () => store.metadata(),
  }
}

function locked(dir: string, keys: ReturnType<typeof memoryKeyring>, oauth: AccountClient): LocalAccount {
  return {
    run: <T>(work: (store: AccountStore, oauth: AccountClient) => Promise<T>) =>
      withAccountStore(dir, "development", (store) => work(store, oauth), keys.factory),
    handle: () => accountMetadata(dir, "development"),
  }
}

function setup(log: string[] = []) {
  const store = new MemoryStore(log)
  const fake = fakeClient(log)
  const account = createManagedAccount(localTo(store, fake.oauth))
  return { store, fake, account }
}

test.each([
  { personal: true, selected: true, consent: false, applied: true },
  { personal: false, selected: false, consent: false, applied: true },
  { personal: true, selected: false, consent: false, applied: false },
  { personal: false, selected: true, consent: true, applied: false },
  { personal: true, selected: true, consent: false, denied: true, applied: false },
  { personal: true, selected: true, consent: false, unavailable: true, applied: false },
])(
  "managed login adopts only silent organization defaults: %o",
  async ({ personal, selected, consent, denied, unavailable, applied }) => {
    const { store, fake } = setup()
    const org = fake.client.contextOrg
    const account = createManagedAccount(
      localTo(store, {
        ...fake.oauth,
        policy: denied
          ? async () => {
              throw new AccountError("Policy denied")
            }
          : undefined,
        async organizations(grant, signal) {
          if (unavailable) throw new AccountError("Context unavailable")
          const context = await fake.oauth.organizations!(grant, signal)
          if (context.state.status !== "available" || !context.profile) throw new Error("Missing fixture context")
          return {
            ...context,
            state: { ...context.state, hasPersonalAccount: personal },
            profile: {
              ...context.profile,
              hasPersonalAccount: personal,
              selectedOrganizationId: selected ? org : "stale",
            },
          }
        },
        async silentPolicy(id, grant) {
          return consent ? undefined : { ...grant, org: id }
        },
      }),
    )
    const authorization = await account.authorize("device", signal)
    fake.gates[0]!.resolve()
    await authorization.complete()
    if (store.record?.phase !== "active") throw new Error("Expected active account")
    expect(store.record.policy?.org).toBe(applied ? org : undefined)
    expect((await account.statusSnapshot(signal)).organizationID).toBe(applied ? org : null)
    expect(fake.issuedPolicies).toHaveLength(0)
  },
)

test("confirmed reconnect honors the locked organization over a different profile selection", async () => {
  const { store, fake } = setup()
  const locked = randomUUID()
  const selected = fake.client.contextOrg
  const mints: string[] = []
  const account = createManagedAccount(
    localTo(store, {
      ...fake.oauth,
      policy: undefined,
      async organizations(grant, signal) {
        const context = await fake.oauth.organizations!(grant, signal)
        if (context.state.status !== "available" || !context.profile) throw new Error("Missing fixture context")
        return {
          ...context,
          state: {
            ...context.state,
            organizations: [...context.state.organizations, { id: locked, managed: true }],
            lockedOrganizationId: locked,
            lockedOrganization: { name: "Required", status: "available" },
          },
          profile: { ...context.profile, selectedOrganizationId: selected },
        }
      },
      async silentPolicy(org, grant) {
        mints.push(org)
        return { ...grant, org }
      },
    }),
  )
  const auth = await account.reconnect({ flow: "device" }, signal)
  fake.gates[0]!.resolve()
  await auth.complete()
  expect(mints).toEqual([])
  await auth.confirm!()
  expect(mints).toEqual([locked])
  expect((await account.statusSnapshot(signal)).organizationID).toBe(locked)
})

test("unexpected organization lookup errors abort publication and revoke the new grant", async () => {
  const { account, fake, store } = setup()
  fake.oauth.silentPolicy = async () => undefined
  fake.oauth.organizations = async () => {
    throw new TypeError("Unexpected profile shape")
  }
  const auth = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await expect(auth.complete()).rejects.toMatchObject({ reason: "unavailable" })
  expect(store.record).toBeUndefined()
  expect(fake.revoked).toEqual([fake.grants[0]!.refresh])
})

test("the organization of a prompt is known at once while a sign-in waits for approval", async () => {
  const { account, fake } = setup()
  const authorization = await account.authorize("device", signal)
  const pending = Symbol("pending")
  const read = await Promise.race([account.verifiedOrganization(), Bun.sleep(500).then(() => pending)])
  expect(read).toBeNull()
  fake.gates[0]!.resolve()
  await authorization.complete()
  expect(await account.verifiedOrganization()).toBeNull()
})

test("the organization of a prompt is not skipped once a sign-in publishes one", async () => {
  const { store, fake } = setup()
  const locked = randomUUID()
  const account = createManagedAccount(
    localTo(store, {
      ...fake.oauth,
      policy: undefined,
      async organizations(grant, signal) {
        const context = await fake.oauth.organizations!(grant, signal)
        if (context.state.status !== "available") throw new Error("Missing fixture context")
        return {
          ...context,
          state: {
            ...context.state,
            organizations: [...context.state.organizations, { id: locked, managed: true }],
            lockedOrganizationId: locked,
            lockedOrganization: { name: "Required", status: "available" },
          },
        }
      },
      async silentPolicy(org, grant) {
        return { ...grant, org }
      },
    }),
  )
  const entered = store.holdCleanup()
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await entered
  // The record is published, but the sign-in has not returned yet.
  const read = account.verifiedOrganization()
  store.releaseCleanup()
  await authorization.complete()
  expect(await read).toBe(locked)
})

test.each(["sign-in", "confirmed reconnect"])(
  "a window can read the organization of a prompt while a personal %s is published",
  async (kind) => {
    const scope = process.env.KILO_ORGANIZATION_SCOPE
    process.env.KILO_ORGANIZATION_SCOPE = "window"
    try {
      const { store, fake, account } = setup()
      const entered = store.holdCleanup()
      const reconnect = kind === "confirmed reconnect"
      const authorization = reconnect
        ? await account.reconnect({ flow: "device" }, signal)
        : await account.authorize("device", signal)
      fake.gates[0]!.resolve()
      const completed = authorization.complete()
      const published = reconnect ? completed.then(() => authorization.confirm!()) : completed
      await entered
      const read = account.verifiedOrganization().catch((error: unknown) => error)
      await Bun.sleep(20)
      store.releaseCleanup()
      await published
      expect(await read).toBeNull()
    } finally {
      if (scope === undefined) delete process.env.KILO_ORGANIZATION_SCOPE
      if (scope !== undefined) process.env.KILO_ORGANIZATION_SCOPE = scope
    }
  },
)

test("a window can read the organization of a prompt while a confirmed reconnect resolves it", async () => {
  const scope = process.env.KILO_ORGANIZATION_SCOPE
  process.env.KILO_ORGANIZATION_SCOPE = "window"
  try {
    const { store, fake } = setup()
    const resolving = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const account = createManagedAccount(
      localTo(store, {
        ...fake.oauth,
        policy: undefined,
        async organizations(grant, signal) {
          resolving.resolve()
          await release.promise
          return fake.oauth.organizations!(grant, signal)
        },
        async silentPolicy() {
          return undefined
        },
      }),
    )
    const authorization = await account.reconnect({ flow: "device" }, signal)
    fake.gates[0]!.resolve()
    await authorization.complete()
    const confirmed = authorization.confirm!()
    await resolving.promise
    const read = account.verifiedOrganization().catch((error: unknown) => error)
    await Bun.sleep(20)
    release.resolve()
    await confirmed
    expect(await read).toBeNull()
  } finally {
    if (scope === undefined) delete process.env.KILO_ORGANIZATION_SCOPE
    if (scope !== undefined) process.env.KILO_ORGANIZATION_SCOPE = scope
  }
})

test("an organization read that starts before a sign-in is published keeps the published account", async () => {
  const scope = process.env.KILO_ORGANIZATION_SCOPE
  process.env.KILO_ORGANIZATION_SCOPE = "window"
  try {
    const { store, fake } = setup()
    const locked = randomUUID()
    const account = createManagedAccount(
      localTo(store, {
        ...fake.oauth,
        policy: undefined,
        async organizations(grant, signal) {
          const context = await fake.oauth.organizations!(grant, signal)
          if (context.state.status !== "available") throw new Error("Missing fixture context")
          return {
            ...context,
            state: {
              ...context.state,
              organizations: [...context.state.organizations, { id: locked, managed: true }],
              lockedOrganizationId: locked,
              lockedOrganization: { name: "Required", status: "available" },
            },
          }
        },
        async silentPolicy(org, grant) {
          return { ...grant, org }
        },
      }),
    )
    const writing = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const write = store.write.bind(store)
    store.write = async (...args: Parameters<typeof write>) => {
      if (args[0].phase === "active") {
        writing.resolve()
        await release.promise
      }
      return write(...args)
    }
    const authorization = await account.authorize("device", signal)
    fake.gates[0]!.resolve()
    const completed = authorization.complete()
    await writing.promise
    const read = account.verifiedOrganization()
    await Bun.sleep(20)
    release.resolve()
    const result = await completed
    expect(await read).toBe(locked)
    const status = await account.status(signal)
    if (status.state !== "signed_in") throw new Error("Expected a signed-in account")
    expect(result).toEqual({ displayName: "Fixture", accountVersion: status.version! })
    expect(fake.counts.profileSession).toBe(1)
  } finally {
    if (scope === undefined) delete process.env.KILO_ORGANIZATION_SCOPE
    if (scope !== undefined) process.env.KILO_ORGANIZATION_SCOPE = scope
  }
})

test("device authorization persists the acquired grant before the profile wait, then publishes it", async () => {
  const { store, fake, account } = setup()
  const entered = fake.holdProfile()
  const authorization = await account.authorize("device", signal)
  expect(authorization.url).toBe("https://uts.test/device")
  expect(authorization.instructions).toBe("Enter code: BCDF-GHJK")
  expect(await account.status(signal)).toEqual({ state: "pending" })

  fake.gates[0]!.resolve()
  await entered
  expect(store.record?.phase).toBe("verifying")
  expect((store.record as Extract<StoredAccountRecord, { phase: "verifying" }>).grant.refresh).toBe(
    fake.grants[0]!.refresh,
  )
  fake.releaseProfile()
  expect(await authorization.complete()).toEqual({ displayName: "Fixture", accountVersion: expect.any(String) })
  expect(store.writes.map((record) => record.phase)).toEqual(["enrolling", "verifying", "active"])
  expect(store.record?.phase).toBe("active")
  const status = await account.status(signal)
  expect(status).toEqual(signedInFixture)
  if (status.state !== "signed_in") throw new Error("Expected a signed-in grant")
  expect(status.version).not.toBe((await store.metadata()).handle)
  expect(await account.profile(signal)).toEqual({
    email: "fixture@example.invalid",
    name: "Fixture",
    accountVersion: status.version,
  })
  expect(await account.balance(signal)).toEqual({ balance: 12.5, isDepleted: false, accountVersion: status.version })

  await account.logout(signal)
  expect(store.record).toBeUndefined()
  expect(fake.revoked).toEqual([fake.grants[0]!.refresh])
  expect(await account.status(signal)).toEqual({ state: "signed_out", version: null })
})

test("a reconnect cleanup survives restart and removes only confirmed rows from the originating profile", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-cleanup-profiles-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const fake = fakeClient()
  const local = locked(dir, keys, fake.oauth)
  const createProfile = async (name: string) => {
    const file = join(parent, name + ".sqlite")
    {
      using db = new Database(file)
      db.exec("CREATE TABLE credential (id TEXT PRIMARY KEY, integration_id TEXT)")
      db.exec("INSERT INTO credential VALUES ('old', 'kilo'), ('unrelated', 'other')")
    }
    const target = await readLegacyCleanup(file)
    if (!target) throw new Error("Missing fixture credentials")
    return {
      file,
      controller: () => createManagedAccount(local, async () => !!await readLegacyCleanup(file), {
        database: target.database,
        ids: async () => (await readLegacyCleanup(file))?.ids ?? [],
        remove: async (ids) => cleanupLegacyDatabase(target.database, ids),
      }),
      rows: () => {
        using db = new Database(file, { readonly: true })
        return db.query<{ id: string }, []>("SELECT id FROM credential ORDER BY id").all().map((row) => row.id)
      },
    }
  }
  try {
    const a = await createProfile("first")
    const b = await createProfile("second")
    const original = a.controller()
    const authorization = await original.reconnect({ flow: "device" }, signal)
    fake.gates[0]?.resolve()
    expect((await authorization.complete()).confirmationRequired).toBe(true)
    {
      using db = new Database(a.file)
      db.exec("INSERT INTO credential VALUES ('later', 'kilo')")
      db.exec("CREATE TRIGGER block_cleanup BEFORE DELETE ON credential BEGIN SELECT RAISE(ABORT, 'blocked'); END")
    }
    await authorization.confirm?.()
    const signedIn = await original.status(signal)
    expect(signedIn).toEqual({ ...signedInFixture, cleanupPending: true })
    if (signedIn.state !== "signed_in") throw new Error("Missing the published fixture account")
    await expect(original.retryLegacyCleanup(signal)).rejects.toMatchObject({ reason: "cleanup_pending" })

    const wrong = b.controller()
    expect(await wrong.status(signal)).toEqual(signedInFixture)
    await expect(wrong.retryLegacyCleanup(signal)).rejects.toMatchObject({ reason: "cleanup_pending" })
    expect(a.rows()).toEqual(["later", "old", "unrelated"])
    expect(b.rows()).toEqual(["old", "unrelated"])

    {
      using db = new Database(a.file)
      db.exec("DROP TRIGGER block_cleanup")
    }
    const resumed = a.controller()
    expect(await resumed.status(signal)).toEqual(signedIn)
    await resumed.retryLegacyCleanup(signal)
    await resumed.retryLegacyCleanup(signal)
    expect(await resumed.status(signal)).toEqual({ ...signedInFixture, version: signedIn.version })
    expect(a.rows()).toEqual(["later", "unrelated"])
    expect(b.rows()).toEqual(["old", "unrelated"])
    expect(fake.counts.acquire).toBe(1)
    await resumed.logout(signal)
    await expect(resumed.retryLegacyCleanup(signal)).rejects.toMatchObject({ reason: "inactive" })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("loopback authorization exposes only the public listener URL and publishes after completion", async () => {
  const { store, fake, account } = setup()
  const authorization = await account.authorize("loopback", signal)
  expect(authorization.url).toBe("https://uts.test/authorize?state=fixture")
  expect(authorization.instructions).toBe("Complete sign-in in your browser.")
  expect(authorization.instructions).not.toContain(authorization.url)
  expect(authorization.instructions).not.toContain("code")
  expect(store.record?.phase).toBe("enrolling")

  fake.gates[0]!.resolve()
  expect(await authorization.complete()).toEqual({ displayName: "Fixture", accountVersion: expect.any(String) })
  expect(store.record?.phase).toBe("active")
})

test("cancel aborts the pending attempt, revokes the durable verifying grant and blocks a late publish", async () => {
  const { store, fake, account } = setup()
  const entered = fake.holdProfile()
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await entered
  expect(store.record?.phase).toBe("verifying")

  authorization.cancel()
  fake.releaseProfile()
  await expect(authorization.complete()).rejects.toMatchObject({ reason: "cancelled" })
  expect(store.writes.some((record) => record.phase === "active")).toBe(false)
  expect(store.record).toBeUndefined()
  expect(fake.revoked).toEqual([fake.grants[0]!.refresh])
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "cancelled" })
})

test("cancellation during active cleanup with a failed revoking write keeps no signed-in account", async () => {
  const { store, fake, account } = setup()
  const entered = store.holdCleanup()
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await entered
  expect(store.record?.phase).toBe("active")

  store.failRevoking = true
  authorization.cancel()
  store.releaseCleanup()
  await expect(authorization.complete()).rejects.toMatchObject({ reason: "cancelled" })
  expect(store.record).toBeUndefined()
  expect(fake.revoked).toEqual([fake.grants[0]!.refresh])
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "cancelled" })
})

test("issuer-first double failure fences canonical metadata and retries the same grant on restart", async () => {
  const log: string[] = []
  const { store, fake, account } = setup(log)
  const entered = store.holdCleanup()
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await entered
  expect(store.record?.phase).toBe("active")

  store.failRevoking = true
  fake.client.revokeError = new AccountError("Kilo did not acknowledge revocation")
  authorization.cancel()
  store.releaseCleanup()
  await expect(authorization.complete()).rejects.toMatchObject({ reason: "revocation_pending" })
  expect(store.record?.phase).toBe("active")
  expect(store.revoking).toBe(true)
  expect(log).toEqual(["fence", "issuer-revoke-failed", "native-write-failed"])
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "revocation_pending" })
  await expect(account.profile(signal)).rejects.toMatchObject({ reason: "revocation_pending" })

  // Reopen the durable metadata with a fresh controller and issuer: the same grant is retried.
  store.failRevoking = false
  const retry = fakeClient()
  const restarted = createManagedAccount(localTo(store, retry.oauth))
  await restarted.logout(signal)
  expect(retry.revoked).toEqual([fake.grants[0]!.refresh])
  expect(store.record).toBeUndefined()
  expect(store.revoking).toBe(false)
  expect(await restarted.status(signal)).toEqual({ state: "signed_out", version: null })
})

test("issuer revoke failure followed by a durable native revoking write stays fail-closed", async () => {
  const { store, fake, account } = setup()
  const entered = fake.holdProfile()
  fake.client.revokeError = new AccountError("Kilo did not acknowledge revocation")
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await entered
  authorization.cancel()
  fake.releaseProfile()

  await expect(authorization.complete()).rejects.toMatchObject({ reason: "revocation_pending" })
  expect(store.record).toEqual({ phase: "revoking", refresh: fake.grants[0]!.refresh })
  expect(store.revoking).toBe(false)
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "revocation_pending" })

  fake.client.revokeError = undefined
  await account.logout(signal)
  expect(store.record).toBeUndefined()
  expect(fake.revoked).toEqual([fake.grants[0]!.refresh, fake.grants[0]!.refresh])
})

test("refuses a second sign-in while the first attempt is still active", async () => {
  const { fake, account } = setup()
  const first = await account.authorize("device", signal)
  const error = await account.authorize("device", signal).catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(ManagedAccountError)
  expect((error as ManagedAccountError).reason).toBe("sign_in_in_progress")
  await expect(account.profile(signal)).rejects.toMatchObject({ reason: "sign_in_in_progress" })
  expect(await account.status(signal)).toEqual({ state: "pending" })

  fake.gates[0]!.resolve()
  expect(await first.complete()).toEqual({ displayName: "Fixture", accountVersion: expect.any(String) })
})

test("reports a bounded rate limit and refuses a new device enrollment before retry", async () => {
  const { fake, account } = setup()
  fake.client.rateLimit = 60
  const error = await account.authorize("device", signal).catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(ManagedAccountError)
  expect((error as ManagedAccountError).reason).toBe("rate_limited")
  expect((error as ManagedAccountError).retryAfterSeconds).toBe(60)
  expect(await account.status(signal)).toEqual({
    state: "failed",
    reason: "rate_limited",
    retryAfterSeconds: 60,
  })

  const second = await account.authorize("device", signal).catch((failure: unknown) => failure)
  expect(second).toBeInstanceOf(ManagedAccountError)
  expect((second as ManagedAccountError).reason).toBe("rate_limited")
  expect((second as ManagedAccountError).retryAfterSeconds).toBeGreaterThan(0)
  expect(fake.counts.acquire).toBe(1)
})

test("classifies an issuer sign-in refusal as denied regardless of its description or detail", () => {
  expect(classify(new SignInRefusedError("Kilo device sign-in was refused: not available"))).toBe("denied")
  expect(classify(new SignInRefusedError("Kilo browser sign-in was refused: grant expired"))).toBe("denied")
  expect(classify(new SignInRefusedError("Kilo device sign-in was refused: limit", "grant_limit"))).toBe("denied")
})

test("a grant-limit refusal completes as denied with the grant_limit detail", async () => {
  const { fake, account } = setup()
  fake.client.acquireError = new SignInRefusedError(
    "Kilo device sign-in was refused: too many grants; disconnect an existing sign-in and retry",
    "grant_limit",
  )
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await expect(authorization.complete()).rejects.toMatchObject({ reason: "denied", detail: "grant_limit" })
})

test("another refused sign-in completes as denied without a detail", async () => {
  const { fake, account } = setup()
  fake.client.acquireError = new SignInRefusedError("Kilo device sign-in was refused: account suspended")
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  const error = await authorization.complete().catch((value: unknown) => value)
  expect(error).toBeInstanceOf(ManagedAccountError)
  expect(error).toMatchObject({ reason: "denied" })
  expect(error).toHaveProperty("detail", undefined)
})

test("refuses replacement while an active grant exists", async () => {
  const { store, fake, account } = setup()
  store.seed({ phase: "active", grant: grantFor() })
  const error = await account.authorize("device", signal).catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(ManagedAccountError)
  expect((error as ManagedAccountError).reason).toBe("already_signed_in")
  expect(fake.gates).toHaveLength(0)
})

test("status is served from the validated profile cache and logout forgets the scoped mint", async () => {
  const { store, fake, account } = setup()
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await authorization.complete()

  store.reads = 0
  store.metadataCalls = 0
  fake.counts.profileSession = 0
  fake.counts.status = 0
  for (let i = 0; i < 3; i++) expect(await account.status(signal)).toEqual(signedInFixture)
  expect(store.reads).toBe(0)
  expect(store.metadataCalls).toBe(3)
  expect(fake.counts.profileSession).toBe(0)
  expect(fake.counts.status).toBe(0)

  await account.logout(signal)
  expect(fake.counts.forget).toBe(1)
  store.reads = 0
  fake.counts.profileSession = 0
  expect(await account.status(signal)).toEqual({ state: "signed_out", version: null })
  expect(store.reads).toBe(0)
  expect(fake.counts.profileSession).toBe(0)
})

test("an inactive balance mint evicts the warm session so status revalidates instead of reporting signed-in", async () => {
  const { fake, account } = setup()
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await authorization.complete()
  expect(await account.status(signal)).toEqual(signedInFixture)

  const inactive = new AccountError("Kilo sign-in is inactive; run account logout before signing in again")
  fake.client.balanceError = inactive
  fake.client.profileError = inactive
  const failed = await account.balance(signal).catch((failure: unknown) => failure)
  expect(failed).toBeInstanceOf(ManagedAccountError)
  expect((failed as ManagedAccountError).reason).toBe("inactive")
  expect(fake.counts.forget).toBe(1)

  fake.counts.profileSession = 0
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "inactive" })
  expect(fake.counts.profileSession).toBe(1)
  const profile = await account.profile(signal).catch((failure: unknown) => failure)
  expect((profile as ManagedAccountError).reason).toBe("inactive")
})

test("a profile read in flight during an inactive eviction cannot resurrect the warm session", async () => {
  const { fake, account } = setup()
  fake.client.profileTtl = 0
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await authorization.complete()

  fake.client.profileTtl = 60_000
  const entered = fake.holdProfileResult()
  const held = account.profile(signal).catch((failure: unknown) => failure)
  await entered
  const inactive = new AccountError("Kilo sign-in is inactive; run account logout before signing in again")
  fake.client.balanceError = inactive
  const failed = await account.balance(signal).catch((failure: unknown) => failure)
  expect((failed as ManagedAccountError).reason).toBe("inactive")
  fake.releaseProfileResult()
  const late = await held
  expect(late).toBeInstanceOf(ManagedAccountError)
  expect((late as ManagedAccountError).reason).toBe("account_busy")

  fake.client.profileError = inactive
  fake.counts.profileSession = 0
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "inactive" })
  expect(fake.counts.profileSession).toBe(1)
})

test("an inactive mint forgets the oauth mints even when nothing is cached yet", async () => {
  const { store, fake, account } = setup()
  store.seed({ phase: "active", grant: grantFor() })
  fake.client.balanceError = new AccountError("Kilo sign-in is inactive; run account logout before signing in again")
  const failed = await account.balance(signal).catch((failure: unknown) => failure)
  expect((failed as ManagedAccountError).reason).toBe("inactive")
  expect(fake.counts.forget).toBe(1)
})

test("a stale inactive rejection cannot evict the replacement account that replaced its grant mid-flight", async () => {
  const { store, fake, account } = setup()
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await authorization.complete()
  expect(await account.status(signal)).toEqual(signedInFixture)

  const balanceEntered = fake.holdBalanceResult()
  const heldBalance = account.balance(signal).catch((failure: unknown) => failure)
  await balanceEntered

  // Another process publishes the replacement account; its first read clears the old cache mid-flight.
  store.seed({ phase: "active", grant: grantFor("replacement-subject") })
  fake.client.profile = { email: "replacement@example.invalid", name: null }
  const profileEntered = fake.holdProfileResult()
  const heldProfile = account.profile(signal).catch((failure: unknown) => failure)
  await profileEntered

  fake.client.balanceError = new AccountError("Kilo sign-in is inactive; run account logout before signing in again")
  fake.releaseBalanceResult()
  const balanceFailure = await heldBalance
  expect((balanceFailure as ManagedAccountError).reason).toBe("inactive")
  expect(fake.counts.forget).toBe(0)

  fake.releaseProfileResult()
  expect(await heldProfile).toMatchObject({ email: "replacement@example.invalid" })
  fake.counts.profileSession = 0
  expect(await account.status(signal)).toEqual({
    state: "signed_in",
    displayName: "replacement@example.invalid",
    version: expect.any(String),
  })
  expect(fake.counts.profileSession).toBe(0)
})

test.each([
  { outcome: "a stale handle", fail: false },
  { outcome: "a stale store error", fail: true },
])("status ignores $outcome when logout finishes during the read", async ({ fail }) => {
  const store = new MemoryStore()
  const fake = fakeClient()
  const local = localTo(store, fake.oauth)
  const entered = deferred()
  const release = deferred()
  let hold = false
  const account = createManagedAccount({
    ...local,
    async handle() {
      const live = await local.handle()
      if (!hold) return live
      hold = false
      entered.resolve()
      await release.promise
      if (fail) throw new AccountError("Kilo account directory is not private")
      return live
    },
  })
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await authorization.complete()
  expect(await account.status(signal)).toEqual(signedInFixture)

  hold = true
  const reading = account.status(signal)
  await entered.promise
  try {
    await account.logout(signal)
    store.reads = 0
    fake.counts.profileSession = 0
  } finally {
    release.resolve()
  }
  expect(await reading).toEqual({ state: "signed_out", version: null })
  expect(store.reads).toBe(0)
  expect(fake.counts.profileSession).toBe(0)
})

test("refreshes status after the minted token expires", async () => {
  const { store, fake, account } = setup()
  fake.client.profileTtl = 0
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await authorization.complete()
  store.reads = 0
  fake.counts.profileSession = 0

  expect(await account.status(signal)).toEqual(signedInFixture)
  expect(store.reads).toBe(1)
  expect(fake.counts.profileSession).toBe(1)
})

test("rejects a stale profile after the mint wait and before the receiver call", async () => {
  const { fake, account } = setup()
  fake.client.profileTtl = 0
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await authorization.complete()
  const entered = fake.holdProfile()
  fake.counts.profileSent = 0
  const pending = account.profile(signal).catch((failure: unknown) => failure)
  await entered
  const signingOut = account.logout(signal)
  fake.releaseProfile()
  const error = await pending
  expect(error).toBeInstanceOf(ManagedAccountError)
  expect((error as ManagedAccountError).reason).toBe("account_busy")
  expect(fake.counts.profileSent).toBe(0)
  await signingOut
})

test("rejects a stale balance after the mint wait and before the receiver call", async () => {
  const { fake, account } = setup()
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await authorization.complete()
  const entered = fake.holdBalance()
  fake.counts.balanceSent = 0
  const pending = account.balance(signal).catch((failure: unknown) => failure)
  await entered
  const signingOut = account.logout(signal)
  fake.releaseBalance()
  const error = await pending
  expect(error).toBeInstanceOf(ManagedAccountError)
  expect((error as ManagedAccountError).reason).toBe("account_busy")
  expect(fake.counts.balanceSent).toBe(0)
  await signingOut
})

test("logout keeps a revoking record with the acquired refresh when revocation fails and resumes on retry", async () => {
  const { store } = setup()
  const failing = fakeClient()
  failing.client.revokeError = new AccountError("Kilo did not acknowledge revocation")
  const retrying = createManagedAccount(localTo(store, failing.oauth))
  const grant = grantFor()
  store.seed({ phase: "active", grant })

  await expect(retrying.logout(signal)).rejects.toMatchObject({ reason: "revocation_pending" })
  expect(store.writes).toEqual([{ phase: "revoking", refresh: grant.refresh }])
  expect(await retrying.status(signal)).toEqual({ state: "failed", reason: "revocation_pending" })

  failing.client.revokeError = undefined
  await retrying.logout(signal)
  expect(store.record).toBeUndefined()
  expect(failing.revoked).toEqual([grant.refresh, grant.refresh])
})

test("keeps a durable verifying record when the revoking write and the issuer revoke both fail", async () => {
  const { store, fake } = setup()
  store.failRevoking = true
  fake.client.revokeError = new AccountError("Kilo did not acknowledge revocation")
  const account = createManagedAccount(localTo(store, fake.oauth))
  const entered = fake.holdProfile()
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await entered
  authorization.cancel()
  fake.releaseProfile()

  await expect(authorization.complete()).rejects.toMatchObject({ reason: "revocation_pending" })
  expect(store.record?.phase).toBe("verifying")
  expect((store.record as Extract<StoredAccountRecord, { phase: "verifying" }>).grant.refresh).toBe(
    fake.grants[0]!.refresh,
  )
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "revocation_pending" })

  store.failRevoking = false
  fake.client.revokeError = undefined
  await account.logout(signal)
  expect(store.record).toBeUndefined()
  expect(fake.revoked).toEqual([fake.grants[0]!.refresh, fake.grants[0]!.refresh])
})

test("a restart revokes verifying and revoking records before clearing them", async () => {
  const { store, fake } = setup()
  const grant = grantFor()
  store.seed({ phase: "verifying", grant })
  const restarted = createManagedAccount(localTo(store, fake.oauth))
  expect(await restarted.status(signal)).toEqual({ state: "failed", reason: "revocation_pending" })
  await expect(restarted.profile(signal)).rejects.toMatchObject({ reason: "revocation_pending" })
  await restarted.logout(signal)
  expect(fake.revoked).toEqual([grant.refresh])
  expect(store.record).toBeUndefined()

  const revoking = grantFor()
  store.seed({ phase: "revoking", refresh: revoking.refresh })
  const again = createManagedAccount(localTo(store, fake.oauth))
  await again.logout(signal)
  expect(fake.revoked).toEqual([grant.refresh, revoking.refresh])
  expect(store.record).toBeUndefined()
})

test("maps a closed receiver to not_available_in_this_mode across account reads", async () => {
  const { store, fake, account } = setup()
  fake.client.receiverClosed = true
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await expect(authorization.complete()).rejects.toMatchObject({ reason: "not_available_in_this_mode" })
  expect(store.record).toBeUndefined()
  expect(fake.revoked).toEqual([fake.grants[0]!.refresh])

  store.seed({ phase: "active", grant: grantFor() })
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "not_available_in_this_mode" })
  await expect(account.profile(signal)).rejects.toMatchObject({ reason: "not_available_in_this_mode" })
  await expect(account.balance(signal)).rejects.toMatchObject({ reason: "not_available_in_this_mode" })
})

test("maps transient receiver and store failures to closed reasons without exposing details", async () => {
  const { store, fake, account } = setup()
  store.seed({ phase: "active", grant: grantFor() })
  fake.client.profileError = new AccountError("Kilo profile request failed (HTTP 503)")
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "unavailable" })
  const error = await account.profile(signal).catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(ManagedAccountError)
  expect((error as ManagedAccountError).reason).toBe("unavailable")
  expect((error as Error).message).toBe("Kilo managed account operation failed")
  expect(JSON.stringify(error)).not.toContain("503")
})

test("does not present signed-in state for an inactive or missing grant", async () => {
  const { fake, store, account } = setup()
  await expect(account.profile(signal)).rejects.toMatchObject({ reason: "inactive" })
  store.seed({ phase: "active", grant: grantFor() })
  fake.client.profileError = new AccountError("Kilo sign-in is inactive; run account logout before signing in again")
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "inactive" })
  store.record = undefined
  expect(await account.status(signal)).toEqual({ state: "signed_out" })
  await store.clear()
  expect(await account.status(signal)).toEqual({ state: "signed_out", version: null })
})

function memoryKeyring(log: string[] = [], beforeWrite?: (value: string) => Promise<void>) {
  const items = new Map<string, string>()
  const counters = { reads: 0, writes: 0, clears: 0 }
  const state = { failRead: false, failWrite: false }
  return {
    items,
    counters,
    state,
    factory: (env: Environment, handle: string) => {
      const name = env + ":" + handle
      return {
        async read() {
          counters.reads++
          if (state.failRead)
            throw new AccountError("Kilo could not read the credential; unlock your keyring and retry")
          return items.get(name)
        },
        async write(value: string) {
          counters.writes++
          if (state.failWrite) {
            log.push("native-write-failed")
            throw new AccountError("Kilo could not save the credential; unlock your keyring and retry")
          }
          if (beforeWrite) await beforeWrite(value)
          items.set(name, value)
        },
        async clear() {
          counters.clears++
          return items.delete(name)
        },
      }
    },
  }
}

test("a failed retired file does not block a keyring grant or its issuer revocation", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-retired-file-failure-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const fake = fakeClient()
  const account = createManagedAccount(locked(dir, keys, fake.oauth))
  try {
    const grant = grantFor(fake.client.subject)
    const live = await withAccountStore(dir, "development", (store) => store.write({ phase: "active", grant }), keys.factory)
    const old = randomUUID()
    const retiredPath = join(dir, "development.secrets", old + ".json")
    await ensurePrivateDirectory(join(dir, "development.secrets"))
    await mkdir(retiredPath, { recursive: true, mode: 0o700 })
    using metadata = new Database(join(dir, "development.keyring.sqlite"))
    metadata.run("INSERT INTO retired (handle, confirmed, backend) VALUES (?, 1, 'file')", [old])
    expect(await withAccountStore(dir, "development", (store) => store.read(), keys.factory)).toEqual({ phase: "active", grant })
    expect((await accountMetadata(dir, "development")).handle).toBe(live)
    expect(metadata.query("SELECT handle FROM retired").get()).toEqual({ handle: old })

    const issuerEntered = fake.holdRevoke()
    const logout = account.logout(signal)
    const result = logout.catch((error: unknown) => error)
    const first = await Promise.race([issuerEntered.then(() => "issuer"), result.then(() => "cleanup")])
    fake.releaseRevoke()
    expect(first).toBe("issuer")
    expect(await result).toMatchObject({ reason: "revocation_pending" })
    expect(fake.revoked).toEqual([grant.refresh])
    expect((await accountMetadata(dir, "development")).handle).toBeNull()
    expect(metadata.query("SELECT handle FROM retired").get()).toEqual({ handle: old })

    await drainAccountMaintenance()
    await rm(retiredPath, { recursive: true })
    await account.logout(signal)
    expect(metadata.query("SELECT handle FROM retired").all()).toEqual([])
    expect(fake.revoked).toEqual([grant.refresh])
  } finally {
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("another process clearing the live metadata pointer invalidates the cached status", async () => {
  const { store, fake, account } = setup()
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await authorization.complete()
  expect(await account.status(signal)).toEqual(signedInFixture)

  await store.clear()
  store.reads = 0
  fake.counts.profileSession = 0
  expect(await account.status(signal)).toEqual({ state: "signed_out", version: null })
  expect(store.reads).toBe(0)
  expect(fake.counts.profileSession).toBe(0)
})

test("the metadata-only fence catches a cross-process logout without keyring or receiver reads", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-fence-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const fake = fakeClient()
  let handles = 0
  const local: LocalAccount = {
    run: <T>(work: (store: AccountStore, oauth: AccountClient) => Promise<T>) =>
      withAccountStore(dir, "development", (store) => work(store, fake.oauth), keys.factory),
    handle: async () => {
      handles++
      return accountMetadata(dir, "development")
    },
  }
  const account = createManagedAccount(local)
  try {
    const authorization = await account.authorize("device", signal)
    fake.gates[0]!.resolve()
    await authorization.complete()
    keys.counters.reads = 0
    handles = 0
    fake.counts.profileSession = 0
    for (let i = 0; i < 3; i++) expect(await account.status(signal)).toEqual(signedInFixture)
    expect(keys.counters.reads).toBe(0)
    expect(handles).toBe(3)
    expect(fake.counts.profileSession).toBe(0)

    await withAccountStore(dir, "development", (store) => store.clear(), keys.factory)
    keys.counters.reads = 0
    fake.counts.profileSession = 0
    expect(await account.status(signal)).toEqual({ state: "signed_out", version: null })
    expect(keys.counters.reads).toBe(0)
    expect(fake.counts.profileSession).toBe(0)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("another CLI's canonical revoking fence prevents signed-in status and clears on safe logout", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-interop-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const fake = fakeClient()
  const local: LocalAccount = {
    run: <T>(work: (store: AccountStore, oauth: AccountClient) => Promise<T>) =>
      withAccountStore(dir, "development", (store) => work(store, fake.oauth), keys.factory),
    handle: () => accountMetadata(dir, "development"),
  }
  const account = createManagedAccount(local)
  try {
    const authorization = await account.authorize("device", signal)
    fake.gates[0]!.resolve()
    await authorization.complete()
    expect(await account.status(signal)).toEqual(signedInFixture)

    // Another CLI fences revocation through the shared canonical account.revoking column while
    // the active record remains readable.
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.fenceRevocation()
        expect(await store.metadata()).toEqual({ handle: expect.any(String), revoking: true, accountId: "fixture-subject", legacyCleanup: null })
        expect(await store.read()).toEqual({ phase: "revoking", refresh: fake.grants[0]!.refresh })
      },
      keys.factory,
    )
    expect(await accountMetadata(dir, "development")).toMatchObject({ revoking: true })

    expect(await account.status(signal)).toEqual({ state: "failed", reason: "revocation_pending" })
    await expect(account.profile(signal)).rejects.toMatchObject({ reason: "revocation_pending" })

    await account.logout(signal)
    expect(await accountMetadata(dir, "development")).toEqual({ handle: null, revoking: false, accountId: "fixture-subject", legacyCleanup: null })
    expect(fake.revoked).toEqual([fake.grants[0]!.refresh])
    expect(keys.items.size).toBe(0)
    expect(await account.status(signal)).toEqual({ state: "signed_out", version: null })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("an old logout cannot clear a newer grant from another controller", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-logout-lock-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const first = fakeClient()
  const second = fakeClient()
  const a = createManagedAccount(locked(dir, keys, first.oauth))
  const b = createManagedAccount(locked(dir, keys, second.oauth))
  try {
    const signed = await b.authorize("device", signal)
    second.gates[0]!.resolve()
    await signed.complete()

    const entered = first.holdRevoke()
    const signingOut = a.logout(signal).catch((failure: unknown) => failure)
    await entered
    const blocked = await b.authorize("device", signal).catch((failure: unknown) => failure)
    expect(blocked).toBeInstanceOf(ManagedAccountError)
    expect((blocked as ManagedAccountError).reason).toBe("account_busy")
    expect(second.counts.acquire).toBe(1)

    first.releaseRevoke()
    await signingOut
    const next = await b.authorize("device", signal)
    second.gates[1]!.resolve()
    await next.complete()
    expect(await b.status(signal)).toEqual(signedInFixture)
    expect(await accountMetadata(dir, "development")).toMatchObject({ revoking: false })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("a held profile is rejected after another controller logs out", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-held-profile-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const first = fakeClient()
  const second = fakeClient()
  first.client.profileTtl = 0
  const a = createManagedAccount(locked(dir, keys, first.oauth))
  const b = createManagedAccount(locked(dir, keys, second.oauth))
  try {
    const signed = await a.authorize("device", signal)
    first.gates[0]!.resolve()
    await signed.complete()
    const entered = first.holdProfile()
    first.counts.profileSent = 0
    const reading = a.profile(signal).catch((failure: unknown) => failure)
    await entered
    await b.logout(signal)
    first.releaseProfile()
    const error = await reading
    expect(error).toBeInstanceOf(ManagedAccountError)
    expect((error as ManagedAccountError).reason).toBe("account_busy")
    expect(first.counts.profileSent).toBe(0)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("a held balance is rejected after another controller logs out", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-held-balance-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const first = fakeClient()
  const second = fakeClient()
  const a = createManagedAccount(locked(dir, keys, first.oauth))
  const b = createManagedAccount(locked(dir, keys, second.oauth))
  try {
    const signed = await a.authorize("device", signal)
    first.gates[0]!.resolve()
    await signed.complete()
    const entered = first.holdBalance()
    first.counts.balanceSent = 0
    const reading = a.balance(signal).catch((failure: unknown) => failure)
    await entered
    await b.logout(signal)
    first.releaseBalance()
    const error = await reading
    expect(error).toBeInstanceOf(ManagedAccountError)
    expect((error as ManagedAccountError).reason).toBe("account_busy")
    expect(first.counts.balanceSent).toBe(0)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("a held profile result is rejected after another controller logs out", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-profile-result-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const first = fakeClient()
  const second = fakeClient()
  first.client.profileTtl = 0
  const a = createManagedAccount(locked(dir, keys, first.oauth))
  const b = createManagedAccount(locked(dir, keys, second.oauth))
  try {
    const signed = await a.authorize("device", signal)
    first.gates[0]!.resolve()
    await signed.complete()
    const entered = first.holdProfileResult()
    first.counts.profileSent = 0
    const reading = a.profile(signal).catch((failure: unknown) => failure)
    await entered
    await b.logout(signal)
    first.releaseProfileResult()
    const error = await reading
    expect(error).toBeInstanceOf(ManagedAccountError)
    expect((error as ManagedAccountError).reason).toBe("account_busy")
    expect(first.counts.profileSent).toBe(1)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("a held balance result cannot be labeled with a replacement grant for the same account", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-balance-result-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const first = fakeClient()
  const second = fakeClient()
  const a = createManagedAccount(locked(dir, keys, first.oauth))
  const b = createManagedAccount(locked(dir, keys, second.oauth))
  try {
    const signed = await a.authorize("device", signal)
    first.gates[0]!.resolve()
    await signed.complete()
    const before = await a.profile(signal)
    const entered = first.holdBalanceResult()
    first.counts.balanceSent = 0
    const reading = a.balance(signal).catch((failure: unknown) => failure)
    await entered
    await b.logout(signal)
    const next = await b.authorize("device", signal)
    second.gates[0]!.resolve()
    await next.complete()
    first.releaseBalanceResult()
    const error = await reading
    expect(error).toBeInstanceOf(ManagedAccountError)
    expect((error as ManagedAccountError).reason).toBe("account_busy")
    expect(first.counts.balanceSent).toBe(1)
    const after = await a.profile(signal)
    expect(after.email).toBe(before.email)
    expect(after.accountVersion).not.toBe(before.accountVersion)
    expect(await b.status(signal)).toEqual({ ...signedInFixture, version: after.accountVersion })
    expect(await a.balance(signal)).toEqual({ balance: 12.5, isDepleted: false, accountVersion: after.accountVersion })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("a delayed inactive status cannot certify absence after a durable replacement", async () => {
  const { fake, store, account } = setup()
  store.seed({ phase: "active", grant: grantFor() })
  fake.client.profileError = new ManagedAccountError("inactive")
  const entered = fake.holdProfileResult()
  const reading = account.status(signal)
  await entered
  store.seed({ phase: "active", grant: grantFor() })
  fake.client.profileError = undefined
  const replacement = createManagedAccount(localTo(store, fakeClient().oauth))
  const { accountVersion } = await replacement.profile(signal)
  fake.releaseProfileResult()
  expect(await reading).toEqual({ ...signedInFixture, version: accountVersion })
  expect(await account.status(signal)).toEqual({ ...signedInFixture, version: accountVersion })
})

test("ordinary logout fences durable metadata before the issuer when the native write fails", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-logout-fence-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const first = fakeClient()
  const second = fakeClient()
  const a = createManagedAccount(locked(dir, keys, first.oauth))
  const b = createManagedAccount(locked(dir, keys, second.oauth))
  try {
    const signed = await a.authorize("device", signal)
    first.gates[0]!.resolve()
    await signed.complete()

    keys.state.failWrite = true
    const entered = first.holdRevoke()
    const signingOut = a.logout(signal).catch((failure: unknown) => failure)
    await entered
    expect(await b.status(signal)).toEqual({ state: "failed", reason: "revocation_pending" })
    await expect(b.profile(signal)).rejects.toMatchObject({ reason: "revocation_pending" })

    keys.state.failWrite = false
    first.releaseRevoke()
    await signingOut
    expect(await b.status(signal)).toEqual({ state: "signed_out", version: null })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("reads fresh balance values without reopening the native grant on a warm path", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-warm-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const fake = fakeClient()
  const account = createManagedAccount(locked(dir, keys, fake.oauth))
  try {
    const signed = await account.authorize("device", signal)
    fake.gates[0]!.resolve()
    await signed.complete()

    keys.counters.reads = 0
    const status = await account.status(signal)
    expect(status).toEqual(signedInFixture)
    if (status.state !== "signed_in") throw new Error("Expected a signed-in grant")
    const accountVersion = status.version
    expect(await account.profile(signal)).toEqual({ email: "fixture@example.invalid", name: "Fixture", accountVersion })
    expect(keys.counters.reads).toBe(0)

    expect(await account.balance(signal)).toEqual({ balance: 12.5, isDepleted: false, accountVersion })
    fake.client.balance = { balance: 0, isDepleted: true }
    expect(await account.balance(signal)).toEqual({ balance: 0, isDepleted: true, accountVersion })
    expect(fake.counts.balanceSent).toBe(2)
    expect(keys.counters.reads).toBe(0)

    const reopened = fakeClient()
    const restarted = createManagedAccount(locked(dir, keys, reopened.oauth))
    expect(await restarted.balance(signal)).toEqual({ balance: 12.5, isDepleted: false, accountVersion })
    expect(keys.counters.reads).toBe(1)
    reopened.client.balance = { balance: 2.75, isDepleted: false }
    expect(await restarted.balance(signal)).toEqual({ balance: 2.75, isDepleted: false, accountVersion })
    expect(reopened.counts.balanceSent).toBe(2)
    expect(await account.profile(signal)).toEqual({ email: "fixture@example.invalid", name: "Fixture", accountVersion })
    expect(keys.counters.reads).toBe(1)

    await account.logout(signal)
    expect(await account.status(signal)).toEqual({ state: "signed_out", version: null })
    await expect(account.profile(signal)).rejects.toMatchObject({ reason: "inactive" })
    await expect(restarted.balance(signal)).rejects.toMatchObject({ reason: "inactive" })
    expect(reopened.counts.balanceSent).toBe(2)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("issuer-first double failure survives a native outage and retries from reopened metadata", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-outage-"))
  const dir = join(parent, "account")
  const log: string[] = []
  const keys = memoryKeyring(log)
  const fake = fakeClient(log)
  const local: LocalAccount = {
    run: <T>(work: (store: AccountStore, oauth: AccountClient) => Promise<T>) =>
      withAccountStore(dir, "development", (store) => work(store, fake.oauth), keys.factory),
    handle: () => accountMetadata(dir, "development"),
  }
  const account = createManagedAccount(local)
  try {
    const entered = fake.holdProfile()
    const authorization = await account.authorize("device", signal)
    fake.gates[0]!.resolve()
    await entered
    expect(await accountMetadata(dir, "development")).toMatchObject({ revoking: false })

    // Issuer fails first; the native store then becomes unavailable for both write and read.
    fake.client.revokeError = new AccountError("Kilo did not acknowledge revocation")
    keys.state.failWrite = true
    keys.state.failRead = true
    authorization.cancel()
    fake.releaseProfile()
    await expect(authorization.complete()).rejects.toMatchObject({ reason: "revocation_pending" })
    expect(log).toEqual(["issuer-revoke-failed", "native-write-failed"])

    const meta = await accountMetadata(dir, "development")
    expect(meta.handle).not.toBeNull()
    expect(meta.revoking).toBe(true)
    expect((await account.status(signal)).state).toBe("failed")

    // Native storage recovers; reopen the metadata and retry the same grant.
    keys.state.failWrite = false
    keys.state.failRead = false
    const retry = fakeClient()
    const restarted: LocalAccount = {
      run: <T>(work: (store: AccountStore, oauth: AccountClient) => Promise<T>) =>
        withAccountStore(dir, "development", (store) => work(store, retry.oauth), keys.factory),
      handle: () => accountMetadata(dir, "development"),
    }
    const reopened = createManagedAccount(restarted)
    await reopened.logout(signal)
    expect(retry.revoked).toEqual([fake.grants[0]!.refresh])
    expect(await accountMetadata(dir, "development")).toEqual({ handle: null, revoking: false, accountId: null, legacyCleanup: null })
    expect(keys.items.size).toBe(0)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})


test("ordinary sign-in never publishes if a legacy row appears during profile verification", async () => {
  const { store, fake } = setup()
  let legacy = false
  const pendingProfile = fake.holdProfile()
  const account = createManagedAccount(localTo(store, fake.oauth), async () => legacy)
  const authorization = await account.authorize("device", signal)
  fake.gates[0]?.resolve()
  await pendingProfile
  legacy = true
  fake.releaseProfile()
  await expect(authorization.complete()).rejects.toMatchObject({ reason: "account_mismatch" })
  expect(store.writes.some((record) => record.phase === "active")).toBe(false)
  expect(fake.revoked).toHaveLength(1)
})

test("reconnect publishes only after the fresh profile matches the previously verified subject", async () => {
  const { store, fake, account } = setup()
  store.accountId = "fixture-subject"
  const authorization = await account.reconnect({ flow: "device" }, signal)
  expect(authorization.instructions).toBe("Enter code: BCDF-GHJK")

  fake.gates[0]!.resolve()
  expect(await authorization.complete()).toEqual({ displayName: "Fixture", accountVersion: expect.any(String) })
  expect(store.writes.map((record) => record.phase)).toEqual(["enrolling", "verifying", "active"])
  expect(store.record?.phase).toBe("active")
  expect(store.accountId).toBe("fixture-subject")
  expect(await account.status(signal)).toEqual(signedInFixture)

  // The only key the issuer saw is the freshly enrolled device key, never a legacy credential.
  const legacy = "legacy-kilo-token"
  expect(fake.acquiredKeys).toHaveLength(1)
  expect(fake.acquiredKeys[0]).not.toBe(legacy)
  expect((store.writes[0] as Extract<StoredAccountRecord, { phase: "enrolling" }>).key).toBe(fake.acquiredKeys[0])
  const privateKey = createPrivateKey({
    key: Buffer.from(fake.acquiredKeys[0]!, "base64url"),
    type: "pkcs8",
    format: "der",
  })
  expect(createPublicKey(privateKey).export({ format: "jwk" })).toMatchObject({ kty: "EC", crv: "P-256" })
})

test("reconnect holds an unknown identity until confirmation and reuses its verified profile during a receiver outage", async () => {
  const { store, fake, account } = setup()
  const authorization = await account.reconnect({ flow: "device" }, signal)
  expect(typeof authorization.confirm).toBe("function")
  fake.gates[0]!.resolve()
  expect(await authorization.complete()).toEqual({
    displayName: "Fixture",
    account: { email: "fixture@example.invalid", name: "Fixture" },
    confirmationRequired: true,
  })
  expect(store.writes.some((record) => record.phase === "active")).toBe(false)
  expect(store.record?.phase).toBe("verifying")
  expect(store.accountId).toBeNull()
  expect(await account.status(signal)).toEqual({ state: "pending" })
  await expect(account.profile(signal)).rejects.toMatchObject({ reason: "sign_in_in_progress" })

  expect(await authorization.confirm!()).toEqual({ displayName: "Fixture", accountVersion: expect.any(String) })
  expect(store.record?.phase).toBe("active")
  expect(store.accountId).toBe("fixture-subject")
  fake.client.receiverClosed = true
  const status = await account.status(signal)
  expect(status).toEqual(signedInFixture)
  if (status.state !== "signed_in") throw new Error("Expected a signed-in grant")
  expect(status.version).not.toBe((await store.metadata()).handle)
  await expect(account.profile(signal)).resolves.toEqual({
    email: "fixture@example.invalid",
    name: "Fixture",
    accountVersion: status.version,
  })
  expect(fake.counts.profileSession).toBe(1)
  fake.client.receiverClosed = false
  await expect(account.balance(signal)).resolves.toEqual({
    balance: 12.5,
    isDepleted: false,
    accountVersion: status.version,
  })
})

test("cancel of a held confirmation revokes the grant and publishes nothing", async () => {
  const { store, fake, account } = setup()
  const authorization = await account.reconnect({ flow: "device" }, signal)
  fake.gates[0]!.resolve()
  expect((await authorization.complete()).confirmationRequired).toBe(true)
  expect(store.record?.phase).toBe("verifying")

  authorization.cancel()
  for (let i = 0; i < 50 && store.record; i++) await new Promise((resolve) => setTimeout(resolve, 1))
  expect(store.writes.some((record) => record.phase === "active")).toBe(false)
  expect(store.record).toBeUndefined()
  expect(store.accountId).toBeNull()
  expect(fake.revoked).toEqual([fake.grants[0]!.refresh])
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "cancelled" })
})

test("a confirmation from a logged-out attempt is refused and publishes nothing", async () => {
  const { store, fake, account } = setup()
  const authorization = await account.reconnect({ flow: "device" }, signal)
  fake.gates[0]!.resolve()
  expect((await authorization.complete()).confirmationRequired).toBe(true)

  await account.logout(signal)
  await expect(authorization.confirm!()).rejects.toMatchObject({ reason: "account_busy" })
  expect(store.record).toBeUndefined()
  expect(store.writes.some((record) => record.phase === "active")).toBe(false)
  expect(store.accountId).toBeNull()
  expect(fake.revoked.every((refresh) => refresh === fake.grants[0]!.refresh)).toBe(true)
  expect(await account.status(signal)).toEqual({ state: "signed_out", version: null })
})

test("a cancelled attempt's confirmation cannot publish the next attempt's verifying grant", async () => {
  const { store, fake, account } = setup()
  const first = await account.reconnect({ flow: "device" }, signal)
  fake.gates[0]!.resolve()
  expect((await first.complete()).confirmationRequired).toBe(true)
  first.cancel()
  for (let i = 0; i < 50 && store.record; i++) await new Promise((resolve) => setTimeout(resolve, 1))
  expect(store.record).toBeUndefined()

  const second = await account.reconnect({ flow: "device" }, signal)
  fake.gates[1]!.resolve()
  expect((await second.complete()).confirmationRequired).toBe(true)
  const held = store.record as Extract<StoredAccountRecord, { phase: "verifying" }>
  expect(held.phase).toBe("verifying")

  await expect(first.confirm!()).rejects.toMatchObject({ reason: "account_busy" })
  expect(store.record).toMatchObject({ phase: "verifying", grant: { refresh: held.grant.refresh } })
  expect(store.writes.some((record) => record.phase === "active")).toBe(false)
  expect(fake.revoked).toEqual([fake.grants[0]!.refresh])

  await second.confirm!()
  expect(store.record?.phase).toBe("active")
})

test("cancel while the native active write is held cannot commit a first trusted subject", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-cancel-confirm-"))
  const dir = join(parent, "account")
  const entered = deferred()
  const release = deferred()
  const keys = memoryKeyring([], async (value) => {
    if (JSON.parse(value).phase !== "active") return
    entered.resolve()
    await release.promise
  })
  const fake = fakeClient()
  const account = createManagedAccount(locked(dir, keys, fake.oauth))
  try {
    const authorization = await account.reconnect({ flow: "device" }, signal)
    fake.gates[0]!.resolve()
    expect((await authorization.complete()).confirmationRequired).toBe(true)

    const confirming = authorization.confirm!().catch((failure: unknown) => failure)
    await entered.promise
    await expect(authorization.confirm!()).rejects.toMatchObject({ reason: "account_busy" })
    expect((await accountMetadata(dir, "development")).accountId).toBeNull()
    expect(await account.status(signal)).toEqual({ state: "pending" })
    authorization.cancel()
    release.resolve()
    expect(await confirming).toMatchObject({ reason: "cancelled" })
    expect(await accountMetadata(dir, "development")).toEqual({ handle: null, revoking: false, accountId: null, legacyCleanup: null })
    expect(fake.revoked.length).toBe(1)
    expect(fake.revoked[0] === fake.grants[0]?.refresh).toBe(true)
    expect(await account.status(signal)).toEqual({ state: "failed", reason: "cancelled" })

    const next = await account.reconnect({ flow: "device" }, signal)
    fake.gates[1]!.resolve()
    expect((await next.complete()).confirmationRequired).toBe(true)
    await account.logout(signal)
  } finally {
    release.resolve()
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("a cancelled old attempt cannot clear a newer published account", async () => {
  const { store, fake, account } = setup()
  const first = await account.reconnect({ flow: "device" }, signal)
  fake.gates[0]!.resolve()
  expect((await first.complete()).confirmationRequired).toBe(true)
  first.cancel()
  for (let i = 0; i < 50 && store.record; i++) await new Promise((resolve) => setTimeout(resolve, 1))
  expect(store.record).toBeUndefined()

  const second = await account.reconnect({ flow: "device" }, signal)
  fake.gates[1]!.resolve()
  await second.complete()
  await second.confirm!()
  const published = store.record
  expect(published?.phase).toBe("active")

  first.cancel()
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(store.record).toBe(published)
  expect(store.accountId).toBe("fixture-subject")
  expect(fake.revoked).not.toContain(fake.grants[1]!.refresh)
})

test("reconnect refuses a different account, revokes the held grant and keeps the verified identity", async () => {
  const { store, fake, account } = setup()
  store.accountId = "other-subject"
  const authorization = await account.reconnect({ flow: "device" }, signal)
  fake.gates[0]!.resolve()
  await expect(authorization.complete()).rejects.toMatchObject({ reason: "account_mismatch" })
  expect(store.writes.some((record) => record.phase === "active")).toBe(false)
  expect(store.record).toBeUndefined()
  expect(store.accountId).toBe("other-subject")
  expect(fake.revoked).toEqual([fake.grants[0]!.refresh])
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "account_mismatch" })
})

test("cancel during reconnect revokes the held grant and leaves the prior identity untouched", async () => {
  const { store, fake, account } = setup()
  store.accountId = "fixture-subject"
  const entered = fake.holdProfile()
  const authorization = await account.reconnect({ flow: "device" }, signal)
  fake.gates[0]!.resolve()
  await entered
  expect(store.record?.phase).toBe("verifying")

  authorization.cancel()
  fake.releaseProfile()
  await expect(authorization.complete()).rejects.toMatchObject({ reason: "cancelled" })
  expect(store.writes.some((record) => record.phase === "active")).toBe(false)
  expect(store.record).toBeUndefined()
  expect(store.accountId).toBe("fixture-subject")
  expect(fake.revoked).toEqual([fake.grants[0]!.refresh])
})

test("a held confirmation cannot change a newer durable account from another controller", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-managed-held-confirm-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const first = fakeClient()
  const second = fakeClient()
  const a = createManagedAccount(locked(dir, keys, first.oauth))
  const b = createManagedAccount(locked(dir, keys, second.oauth))
  try {
    const authorization = await a.reconnect({ flow: "device" }, signal)
    first.gates[0]!.resolve()
    expect((await authorization.complete()).confirmationRequired).toBe(true)

    await b.logout(signal)
    second.client.subject = "new-fixture-subject"
    const newer = await b.authorize("device", signal)
    second.gates[0]!.resolve()
    await newer.complete()
    const published = await accountMetadata(dir, "development")
    expect(published.accountId).toBe("new-fixture-subject")
    const status = await b.status(signal)
    expect(status).toEqual(signedInFixture)
    await expect(authorization.confirm!()).rejects.toMatchObject({ reason: "account_busy" })
    expect(await accountMetadata(dir, "development")).toEqual(published)
    expect(await b.status(signal)).toEqual(status)
    expect(first.revoked.every((refresh) => refresh !== second.grants[0]?.refresh)).toBe(true)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

const realStore = test.skipIf(process.platform !== "linux" || process.env.KILO_REAL_ACCOUNT_STORE !== "1")

realStore("persists and clears the managed grant through the Linux Secret Service store", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kilo-managed-account-"))
  const fake = fakeClient()
  const local: LocalAccount = {
    run: <T>(work: (store: AccountStore, oauth: AccountClient) => Promise<T>) =>
      withAccountStore(dir, "development", (store) => work(store, fake.oauth)),
    handle: () => accountMetadata(dir, "development"),
  }
  const account = createManagedAccount(local)
  const authorization = await account.authorize("device", signal)
  fake.gates[0]!.resolve()
  await authorization.complete()
  expect(await account.status(signal)).toEqual(signedInFixture)
  expect(await account.profile(signal)).toEqual({
    email: "fixture@example.invalid",
    name: "Fixture",
    accountVersion: expect.any(String),
  })

  await account.logout(signal)
  const reopened = createManagedAccount(local)
  expect(await reopened.status(signal)).toEqual({ state: "signed_out", version: null })
})

test("organizations merges the client context with the local selection", async () => {
  const { store, fake, account } = setup()
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  const result = await account.organizations(true, signal)
  expect(result.organizations).toEqual([{ id: fake.client.contextOrg, name: "Fixture Org", role: "member", managed: true }])
  expect(result.selectedOrganizationId).toBeNull()
  expect(result.hasPersonalAccount).toBe(true)
  expect(result.lockedOrganizationId).toBeNull()
  expect(result.profile).toEqual({ email: "fixture@example.invalid", name: "Fixture" })
  expect(result.accountVersion).toEqual(expect.any(String))
  expect(await account.organization()).toBeNull()
})

test("policyToken mints for the selected organization, reuses the warm cache without store reads, and refuses the personal account", async () => {
  const store = new MemoryStore()
  const fake = fakeClient()
  let runs = 0
  const account = createManagedAccount({
    run: (work) => {
      runs++
      return work(store, fake.oauth)
    },
    handle: () => store.metadata(),
  })
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  await expect(account.policyToken(signal)).rejects.toMatchObject({ reason: "not_available_in_this_mode" })
  const org = randomUUID()
  store.seed({ phase: "active", grant, policy: { ...grantFor(), org } })
  const token = await account.policyToken(signal)
  expect(token.access).toBe("fixture-policy-access:" + org)
  expect(token.organization).toBe(org)
  expect(token.origin).toBe("https://profile.test")
  const warmRuns = runs
  const warmReads = store.reads
  const second = await account.policyToken(signal)
  expect(second.access).toBe(token.access)
  expect(runs).toBe(warmRuns)
  expect(store.reads).toBe(warmReads)
  expect(await account.organization()).toBe(org)
})
test("organization serves the warm cached handle without the store lock and reloads on a handle change", async () => {
  const store = new MemoryStore()
  const fake = fakeClient()
  let runs = 0
  const local: LocalAccount = {
    run: <T>(work: (store: AccountStore, oauth: AccountClient) => Promise<T>) => {
      runs++
      return work(store, fake.oauth)
    },
    handle: () => store.metadata(),
  }
  const account = createManagedAccount(local)
  const grant = grantFor()
  const org = randomUUID()
  store.seed({ phase: "active", grant, policy: { ...grantFor(), org } })
  await account.profile(signal)
  runs = 0
  store.reads = 0
  expect(await account.organization()).toBe(org)
  expect(runs).toBe(0)
  expect(store.reads).toBe(0)
  const next = randomUUID()
  store.seed({ phase: "active", grant, policy: { ...grantFor(), org: next } })
  expect(await account.organization()).toBe(next)
  expect(runs).toBe(1)
  runs = 0
  expect(await account.organization()).toBe(next)
  expect(runs).toBe(0)
})

test("a superseded organization metadata read does not evict a newer warmed session", async () => {
  const store = new MemoryStore()
  const fake = fakeClient()
  const firstHandle = Promise.withResolvers<Awaited<ReturnType<MemoryStore["metadata"]>>>()
  let handles = 0
  const local: LocalAccount = {
    run: (work) => work(store, fake.oauth),
    handle: () => {
      handles++
      if (handles === 1) return firstHandle.promise
      return store.metadata()
    },
  }
  const account = createManagedAccount(local)
  const grant = grantFor()
  const orgA = randomUUID()
  const orgB = randomUUID()
  store.seed({ phase: "active", grant, policy: { ...grantFor(), org: orgA } })
  const staleMeta = await store.metadata()
  handles = 0
  const pending = account.organization()
  store.seed({ phase: "active", grant, policy: { ...grantFor(), org: orgB } })
  await account.profile(signal)
  const sessions = fake.counts.profileSession
  firstHandle.resolve(staleMeta)
  expect(await pending).toBe(orgB)
  await account.profile(signal)
  expect(fake.counts.profileSession).toBe(sessions)
})

test("gateway fetch routes to the selected organization and auto routing refuses it", async () => {
  const { store, fake, account } = setup()
  const grant = grantFor()
  const org = randomUUID()
  store.seed({ phase: "active", grant, policy: { ...grantFor(), org } })
  const { accountVersion } = await account.profile(signal)
  expect(await (await account.gatewayFetch(accountVersion, "https://gateway.test/api/v1/models", {})).json()).toEqual({
    ok: true,
  })
  expect(fake.gatewayCalls.at(-1)?.headers.get("X-KILOCODE-ORGANIZATIONID")).toBe(org)
  await expect(
    account.autoRoutingFetch(accountVersion, "https://api.test/api/auto-routing/custom-routers", {}),
  ).rejects.toMatchObject({ reason: "not_available_in_this_mode" })
  await expect(account.autoRoutingToken(accountVersion, "read", signal)).rejects.toMatchObject({
    reason: "not_available_in_this_mode",
  })
  store.seed({ phase: "active", grant })
  const personal = await account.profile(signal)
  expect(
    await (await account.autoRouting(personal.accountVersion, "https://api.test/api/auto-routing/custom-routers", {})).json(),
  ).toEqual({ ok: true })
  expect((await account.autoRoutingToken(personal.accountVersion, "decide", signal)).access).toBe(
    "fixture-auto-routing:decide",
  )
})

test("logout revokes the policy grant beside the personal grant", async () => {
  const { store, fake, account } = setup()
  const grant = grantFor()
  const policy = { ...grantFor(), org: randomUUID() }
  store.seed({ phase: "active", grant, policy })
  await account.logout(signal)
  expect(fake.revoked).toContain(grant.refresh)
  expect(fake.revoked).toContain(policy.refresh)
  expect(store.record).toBeUndefined()
  expect(await account.organization()).toBeNull()
})

test("policyToken marks UTS 503 and transport failures transient while keeping 403, invalid_scope, and malformed responses non-transient", async () => {
  const org = randomUUID()
  const grant: Grant = { ...grantFor(), key: deviceKey() }
  const policy: PolicyGrant = { ...grantFor(), key: deviceKey(), org }
  let mode: "503" | "network" | "body_reset" | "403" | "invalid_scope" | "malformed" = "503"
  const oauth = createUtsClient(
    "development",
    async () => {
      if (mode === "network") throw new TypeError("fetch failed")
      if (mode === "body_reset")
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError("stream reset"))
            },
          }),
          { status: 200 },
        )
      if (mode === "503")
        return Response.json({ error: "temporarily_unavailable" }, { status: 503, headers: { "Retry-After": "1" } })
      if (mode === "403") return new Response("forbidden", { status: 403 })
      if (mode === "invalid_scope") return Response.json({ error: "invalid_scope" }, { status: 400 })
      return Response.json({ unexpected: true }, { status: 200 })
    },
    async () => {},
  )
  const store = new MemoryStore()
  store.seed({ phase: "active", grant, policy })
  const account = createManagedAccount({
    run: (work) => work(store, oauth),
    handle: () => store.metadata(),
  })

  mode = "503"
  const err503 = await account.policyToken(signal).catch((e) => e)
  expect(err503).toBeInstanceOf(ManagedAccountError)
  expect(err503).toMatchObject({ reason: "unavailable", transient: true })

  mode = "network"
  const errNet = await account.policyToken(signal).catch((e) => e)
  expect(errNet).toBeInstanceOf(ManagedAccountError)
  expect(errNet).toMatchObject({ reason: "unavailable", transient: true })

  mode = "body_reset"
  const errBody = await account.policyToken(signal).catch((e) => e)
  expect(errBody).toBeInstanceOf(ManagedAccountError)
  expect(errBody).toMatchObject({ reason: "unavailable", transient: true })

  mode = "403"
  const err403 = await account.policyToken(signal).catch((e) => e)
  expect(err403).toBeInstanceOf(ManagedAccountError)
  expect(err403.reason).toBe("denied")
  expect(err403.transient).toBeUndefined()

  mode = "invalid_scope"
  const errScope = await account.policyToken(signal).catch((e) => e)
  expect(errScope).toBeInstanceOf(ManagedAccountError)
  expect(errScope.reason).toBe("denied")
  expect(errScope.transient).toBeUndefined()

  mode = "malformed"
  const errBad = await account.policyToken(signal).catch((e) => e)
  expect(errBad).toBeInstanceOf(ManagedAccountError)
  expect(errBad.reason).toBe("unavailable")
  expect(errBad.transient).toBeUndefined()
})

test("policyToken forwards { fresh: true } to bypass the cached bearer", async () => {
  const store = new MemoryStore()
  const org = randomUUID()
  store.seed({ phase: "active", grant: grantFor(), policy: { ...grantFor(), org } })
  const seen: (boolean | undefined)[] = []
  const oauth = {
    policyToken: async (_policy: PolicyGrant, _sig: AbortSignal, opts?: { fresh?: boolean }) => {
      seen.push(opts?.fresh)
      return { access: opts?.fresh ? "fresh-token" : "cached-token", expiresAt: Date.now() + 60_000, origin: "https://api.test" }
    },
  } as unknown as AccountClient
  const account = createManagedAccount({
    run: (work) => work(store, oauth),
    handle: () => store.metadata(),
  })
  expect((await account.policyToken(signal)).access).toBe("cached-token")
  expect((await account.policyToken(signal, { fresh: true })).access).toBe("fresh-token")
  expect(seen).toEqual([undefined, true])
})

test("a local session policy read returns only the current organization's policy", async () => {
  const store = new MemoryStore()
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  const org = randomUUID()
  const started = deferred()
  const release = deferred()
  const account = createManagedAccount(localTo(store, {
    ...fakeClient().oauth,
    async sessionSyncPolicy(primary, selected, _signal, check) {
      expect(primary).toEqual(grant)
      expect(selected.org).toBe(org)
      await check()
      started.resolve()
      await release.promise
      await check()
      return { organizationID: org, organizationName: "Fixture", denied: true }
    },
  }))
  expect(await account.sessionSyncPolicy(signal)).toBeNull()
  store.seed({ phase: "active", grant, policy: { ...grant, org } })
  const pending = account.sessionSyncPolicy(signal)
  await started.promise
  store.seed({ phase: "active", grant: grantFor("another-user") })
  release.resolve()
  await expect(pending).rejects.toMatchObject({ reason: "account_busy" })
  store.seed({ phase: "active", grant, policy: { ...grant, org } })
  expect(await account.sessionSyncPolicy(signal)).toEqual({ organizationID: org, organizationName: "Fixture", denied: true })
  expect(store.writes).toEqual([])
})

test.each(["primary", "interactive"])("invalid %s grant on a local session policy read evicts only that grant", async (mode) => {
  const { store, fake, account } = setup()
  const grant = { ...grantFor(), key: deviceKey() }
  const policy = { ...(mode === "primary" ? grant : grantFor()), key: grant.key, org: randomUUID() }
  store.seed({ phase: "active", grant, policy })
  const mintedWith: string[] = []
  fake.oauth.sessionSyncPolicy = createUtsClient("development", async (_url, init) => {
    mintedWith.push(new URLSearchParams(String(init.body)).get("refresh_token") ?? "")
    return Response.json({ error: "invalid_grant" }, { status: 400 })
  }).sessionSyncPolicy

  const warm = await account.status(signal)
  expect(warm).toEqual(signedInFixture)
  const error = await account.sessionSyncPolicy(signal).catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(ManagedAccountError)
  expect(error).toMatchObject({ reason: "inactive" })
  expect(mintedWith).toEqual([policy.refresh])
  if (mode === "interactive") {
    expect(await account.status(signal)).toEqual(warm)
    expect(fake.counts.profileSession).toBe(1)
    expect(fake.counts.forget).toBe(0)
    return
  }
  fake.client.profileError = new AccountError("Kilo sign-in is inactive")
  expect(await account.status(signal)).toEqual({ state: "failed", reason: "inactive" })
  expect(fake.counts.profileSession).toBe(2)
  expect(fake.counts.forget).toBe(1)
})
