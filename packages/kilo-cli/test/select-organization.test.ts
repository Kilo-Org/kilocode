import { expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { runAccount } from "../src/account/index"
import {
  createManagedAccount,
  type AccountClient,
  type AccountStore,
  type LocalAccount,
  type StoredAccountRecord,
} from "../src/account/managed"
import { AccountError, type ClientContextResult, type Grant, type PolicyGrant } from "../src/account/uts"
import type { LegacyCleanup } from "../src/account/store"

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
  policies = new Map<string, { refresh: string; publicationVersion?: string }>()

  async metadata() {
    return {
      handle: this.pointer,
      revoking: this.revoking,
      accountId: this.record?.phase === "active" ? this.record.grant.sub : null,
      legacyCleanup: null as LegacyCleanup | null,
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

  async write(record: StoredAccountRecord) {
    this.record = record
    this.pointer = randomUUID()
    this.revoking = false
    return this.pointer
  }

  async clear() {
    this.record = undefined
    this.pointer = null
    this.revoking = false
  }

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

  seed(record: StoredAccountRecord) {
    this.record = record
    this.pointer = randomUUID()
    this.revoking = false
  }
}

function setup() {
  const store = new MemoryStore()
  const revoked: string[] = []
  const issued: PolicyGrant[] = []
  const state: { denied: boolean; context?: ClientContextResult; policyOrigin?: string } = { denied: false }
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
      revoked.push(refresh)
    },
    forget() {},
    async acquirePolicy(org, grant, display, _open, acquireSignal, receive) {
      acquireSignal.throwIfAborted()
      const policy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org }
      issued.push(policy)
      display({ kind: "browser", url: "https://uts.test/authorize?org=fixture" })
      await receive(policy, !state.denied)
      if (state.denied)
        throw new AccountError("Kilo did not authorize the selected organization for the signed-in account")
      return policy
    },
  }
  // The issuer-context reads exist only while a test installs one, so the older selection tests keep exercising
  // a driver without the read exactly as before.
  Object.defineProperty(oauth, "organizations", {
    configurable: true,
    get: () => (state.context ? async () => state.context! : undefined),
  })
  Object.defineProperty(oauth, "policy", {
    configurable: true,
    get: () =>
      state.policyOrigin
        ? async () => ({ access: "fixture-policy-token", expiresAt: Date.now() + 60_000, origin: state.policyOrigin! })
        : undefined,
  })
  const local: LocalAccount = {
    run: (work) => work(store, oauth),
    handle: () => store.metadata(),
  }
  return { store, revoked, issued, state, account: createManagedAccount(local) }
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
  // The published grant stays journaled until a later selection or logout retires it.
  expect(store.policies.has(issued[0]!.sid)).toBe(true)
})

test("switching organizations and clearing to personal revokes each prior policy grant", async () => {
  const { store, revoked, issued, account } = setup()
  const grant = grantFor()
  store.seed({ phase: "active", grant })
  const first = randomUUID()
  const second = randomUUID()
  await account.setOrganization(first, signal)
  await account.setOrganization(second, signal)
  expect(revoked).toEqual([issued[0]!.refresh])
  expect(await account.organization()).toBe(second)
  const cleared = await account.setOrganization(null, signal)
  expect(cleared.organization).toBeNull()
  expect(revoked).toEqual([issued[0]!.refresh, issued[1]!.refresh])
  expect(store.record).toEqual({ phase: "active", grant })
  expect(await account.organization()).toBeNull()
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

test("a locked organization cannot be left for personal or another organization, and its grant survives", async () => {
  const { store, revoked, issued, state, account } = setup()
  const grant = grantFor()
  const locked = randomUUID()
  const policy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org: locked }
  store.seed({ phase: "active", grant, policy })
  state.context = issuerContext({ enrolled: [{ id: locked, managed: true }], locked })
  await expect(account.setOrganization(null, signal)).rejects.toMatchObject({ reason: "denied" })
  await expect(account.setOrganization(randomUUID(), signal)).rejects.toMatchObject({ reason: "denied" })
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
  await expect(account.setOrganization(locked, signal)).rejects.toMatchObject({ reason: "denied" })
  await expect(account.setOrganization(null, signal)).rejects.toMatchObject({ reason: "denied" })
  expect(store.record).toEqual({ phase: "active", grant })
})

test("an account without a personal account cannot select personal, even with nothing selected yet", async () => {
  const { store, state, account } = setup()
  const grant = grantFor()
  const org = randomUUID()
  store.seed({ phase: "active", grant })
  state.context = issuerContext({ enrolled: [{ id: org, managed: false }], hasPersonal: false })
  await expect(account.setOrganization(null, signal)).rejects.toMatchObject({ reason: "denied" })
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
  await expect(account.setOrganization(randomUUID(), signal)).rejects.toMatchObject({ reason: "invalid_request" })
  // Enrolled by the issuer but absent from the picker profile is not membership either.
  state.context = issuerContext({ enrolled: [{ id: known, managed: false }], profileOrgs: [] })
  await expect(account.setOrganization(known, signal)).rejects.toMatchObject({ reason: "invalid_request" })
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
    await expect(account.setOrganization(org, signal)).rejects.toMatchObject({ reason: "unavailable" })
  } finally {
    void server.stop(true)
  }
  expect(revoked).toEqual([issued[0]!.refresh])
  expect(store.record).toEqual({ phase: "active", grant })
  expect(await account.organization()).toBeNull()
})
