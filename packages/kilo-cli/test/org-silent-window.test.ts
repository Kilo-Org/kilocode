import { afterEach, expect, test } from "bun:test"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createManagedAccount,
  type AccountClient,
  type AccountStore,
  type LocalAccount,
  type StoredAccountRecord,
} from "../src/account/managed"
import { client, PolicyGrant, type ClientContextResult, type Grant } from "../src/account/uts"
import { BrowserUnavailableError, OrganizationAccessBlockedError, type Challenge } from "../src/account/uts-loopback"
import { scopeServeOrganization } from "../src/account/managed-window"
import { withAccountStore, type LegacyCleanup } from "../src/account/store"

const signal = new AbortController().signal
const issuer = "http://localhost:8800"
const policyScope = "kilo-api:permission-policy.read"
const refreshOf = (id: string) =>
  "kilo_rt_" + Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")

function grantFor(sub = "fixture-subject"): Grant {
  const sid = randomUUID()
  return { sub, sid, key: "fixture-device-key", refresh: refreshOf(sid) }
}

const deviceKey = () =>
  generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url")

// ---- UTS client level: a fake issuer over the injected transport (no implementation mocks) ----

function scopedToken(input: { scope: string; org?: string; sid: string; sub: string; jti?: string; refresh?: string }) {
  const claims = {
    iss: issuer,
    env: "development",
    client_id: "kilo-cli",
    sub: input.sub,
    sid: input.sid,
    aud: "kilo-api",
    scope: input.scope,
    exp: Math.floor(Date.now() / 1000) + 600,
    ...(input.jti ? { jti: input.jti } : {}),
    ...(input.org ? { org: input.org } : {}),
  }
  const access_token = "eyJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".c2ln"
  const standard = { access_token, expires_in: 600, token_type: "Bearer", scope: input.scope }
  return Response.json({
    ...standard,
    issued_tokens: [{ ...standard, audience: "kilo-api" }],
    ...(input.refresh ? { refresh_token: input.refresh, refresh_token_expires_in: 30 * 86400 } : {}),
  })
}

function transport(fn: (request: Request) => Response | Promise<Response>) {
  return async (url: string, init: RequestInit) => fn(new Request(url, init))
}

const primary = { sid: randomUUID(), sub: "synthetic-subject", key: deviceKey() }
const primaryGrant: Grant = { ...primary, refresh: refreshOf(primary.sid) }

test("silent org mint exchanges the primary grant at /token and caches access tokens per organization", async () => {
  const orgA = randomUUID()
  const orgB = randomUUID()
  const bodies: URLSearchParams[] = []
  const proofs: (string | null)[] = []
  let mints = 0
  const oauth = client(
    "development",
    transport(async (request) => {
      expect(request.url).toBe(issuer + "/token")
      proofs.push(request.headers.get("dpop"))
      const fields = new URLSearchParams(await request.text())
      bodies.push(fields)
      mints++
      return scopedToken({
        scope: policyScope,
        org: fields.get("org")!,
        sid: primary.sid,
        sub: primary.sub,
        jti: "mint-" + mints,
      })
    }),
  )
  const grantA = await oauth.silentPolicy(orgA, primaryGrant, signal)
  expect(grantA).toEqual({ ...primaryGrant, org: orgA })
  expect(PolicyGrant.safeParse(grantA).success).toBe(true)
  expect(bodies[0]!.get("grant_type")).toBe("refresh_token")
  expect(bodies[0]!.get("refresh_token")).toBe(primaryGrant.refresh)
  expect(bodies[0]!.get("org")).toBe(orgA)
  expect(bodies[0]!.get("scope")).toBe(policyScope)
  expect(bodies[0]!.get("resource")).toBe("urn:kilo:service:kilo-api")
  expect(bodies[0]!.get("client_id")).toBe("kilo-cli")
  expect(proofs[0]).toStartWith("eyJ")

  const first = await oauth.policy(grantA!, signal)
  const again = await oauth.policy(grantA!, signal)
  expect(again.access).toBe(first.access)
  expect(mints).toBe(1)

  const grantB = await oauth.silentPolicy(orgB, primaryGrant, signal)
  expect(grantB!.org).toBe(orgB)
  expect(mints).toBe(2)
  const tokenB = await oauth.policy(grantB!, signal)
  expect(tokenB.access).not.toBe(first.access)
  // Organization A's cached token is still served for A after B minted: never cross-served.
  expect((await oauth.policy(grantA!, signal)).access).toBe(first.access)
  expect(mints).toBe(2)
})

test("a fresh silent policy read re-mints at /token instead of resending the rejected bearer", async () => {
  const org = randomUUID()
  const bodies: URLSearchParams[] = []
  const issuing = transport(async (request) => {
    const fields = new URLSearchParams(await request.text())
    bodies.push(fields)
    const jti = "m" + bodies.length
    return scopedToken({ scope: policyScope, org: fields.get("org")!, sid: primary.sid, sub: primary.sub, jti })
  })
  const oauth = client("development", issuing)
  const grant = await oauth.silentPolicy(org, primaryGrant, signal)
  const cachedToken = await oauth.policy(grant!, signal)
  expect(bodies.length).toBe(1)
  const fresh = await oauth.policy(grant!, signal, { fresh: true })
  expect(bodies.length).toBe(2)
  expect(fresh.access).not.toBe(cachedToken.access)
  expect(bodies[1]!.get("org")).toBe(org)
  expect(bodies[1]!.get("refresh_token")).toBe(primaryGrant.refresh)

  // A restarted process has no silent mint cached: a named silent grant still mints with `org`, never org-less.
  const restarted = client("development", issuing)
  await restarted.policy({ ...primaryGrant, org }, signal, { silent: true })
  expect(bodies.length).toBe(3)
  expect(bodies[2]!.get("org")).toBe(org)
})

test("a silent mint that settles after forget() never writes its bearer back", async () => {
  const org = randomUUID()
  const arrived = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  let mints = 0
  const oauth = client(
    "development",
    transport(async (request) => {
      const fields = new URLSearchParams(await request.text())
      mints++
      if (mints === 1) {
        arrived.resolve()
        await gate.promise
      }
      const jti = "m" + mints
      return scopedToken({ scope: policyScope, org: fields.get("org")!, sid: primary.sid, sub: primary.sub, jti })
    }),
  )
  const inFlight = oauth.silentPolicy(org, primaryGrant, signal)
  await arrived.promise
  oauth.forget()
  gate.resolve()
  await expect(inFlight).rejects.toThrow("inactive")
  await oauth.policy({ ...primaryGrant, org }, signal, { silent: true })
  expect(mints).toBe(2)
})

test("a silent mint of a dead primary grant reports inactive instead of an org-less token", async () => {
  const org = randomUUID()
  const oauth = client(
    "development",
    transport(() => Response.json({ error: "invalid_grant", error_description: "revoked" }, { status: 400 })),
  )
  await expect(oauth.policy({ ...primaryGrant, org }, signal, { silent: true })).rejects.toThrow("inactive")
})

test("silent org mint reports SSO and older-server refusals as undefined, and non-member as blocked", async () => {
  const org = randomUUID()
  const withError = (error: string, description: string) =>
    client(
      "development",
      transport(() => Response.json({ error, error_description: description }, { status: 400 })),
    )
  expect(await withError("interaction_required", "organization_sso_required").silentPolicy(org, primaryGrant, signal)).toBeUndefined()
  expect(await withError("invalid_scope", "scope not available").silentPolicy(org, primaryGrant, signal)).toBeUndefined()
  expect(await withError("invalid_request", "org mint unsupported").silentPolicy(org, primaryGrant, signal)).toBeUndefined()
  await expect(
    withError("access_denied", "the account is not a member of the selected organization").silentPolicy(org, primaryGrant, signal),
  ).rejects.toBeInstanceOf(OrganizationAccessBlockedError)
})

test("acquirePolicy falls back to the device flow when the loopback browser cannot open", async () => {
  const org = randomUUID()
  const challenges: { kind: string; code?: string }[] = []
  const received: { org: string; authorized: boolean }[] = []
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/device_authorization") {
        const form = new URLSearchParams(await request.text())
        expect(form.get("scope")).toBe(`${policyScope} kilo-api:profile.read kilo-api:organizations.read`)
        expect(form.get("org")).toBe(org)
        return Response.json({
          device_code: "fixture-device-code",
          user_code: "BCDF-GHJK",
          verification_uri: issuer + "/device",
          expires_in: 600,
          interval: 1,
        })
      }
      expect(request.url).toBe(issuer + "/token")
      const fields = new URLSearchParams(await request.text())
      expect(fields.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:device_code")
      // The grant retains the consented scopes, but the initial access token is only for permission policy.
      expect(fields.get("scope")).toBe(policyScope)
      return scopedToken({ scope: policyScope, org, sid: primary.sid, sub: primary.sub, refresh: primaryGrant.refresh })
    }),
    async () => {},
  )
  const policy = await oauth.acquirePolicy(
    org,
    primaryGrant,
    (challenge) => challenges.push(challenge),
    async () => {
      throw new Error("no browser available")
    },
    signal,
    async (grant, authorized) => {
      received.push({ org: grant.org, authorized })
    },
    "auto",
  )
  expect(policy.org).toBe(org)
  expect(received).toEqual([{ org, authorized: true }])
  expect(challenges.some((challenge) => challenge.kind === "device" && challenge.code === "BCDF-GHJK")).toBe(true)
})

test("acquirePolicy with the device flow never opens a browser and shows the prefilled URL and expiry", async () => {
  const org = randomUUID()
  const challenges: Challenge[] = []
  let opened = 0
  const oauth = client(
    "development",
    transport(async (request) => {
      if (request.url === issuer + "/device_authorization")
        return Response.json({
          device_code: "fixture-device-code",
          user_code: "BCDF-GHJK",
          verification_uri: issuer + "/device",
          verification_uri_complete: issuer + "/device#user_code=BCDF-GHJK",
          expires_in: 600,
          interval: 1,
        })
      return scopedToken({ scope: policyScope, org, sid: primary.sid, sub: primary.sub, refresh: primaryGrant.refresh })
    }),
    async () => {},
  )
  const before = Date.now()
  const policy = await oauth.acquirePolicy(
    org,
    primaryGrant,
    (challenge) => challenges.push(challenge),
    async () => {
      opened++
    },
    signal,
    async () => {},
    "device",
  )
  expect(policy.org).toBe(org)
  expect(opened).toBe(0)
  expect(challenges).toHaveLength(1)
  const [shown] = challenges
  expect(shown).toMatchObject({
    kind: "device",
    url: issuer + "/device",
    code: "BCDF-GHJK",
    completeUrl: issuer + "/device#user_code=BCDF-GHJK",
  })
  if (shown?.kind !== "device") throw new Error("expected a device challenge")
  expect(shown.expiresAt).toBeGreaterThanOrEqual(before + 600_000)
})

test("a browser-only acquirePolicy whose browser cannot open names it and never starts a device flow", async () => {
  const requests: string[] = []
  const received: string[] = []
  const oauth = client(
    "development",
    transport((request) => {
      requests.push(request.url)
      return Response.json({ error: "invalid_request" }, { status: 400 })
    }),
    async () => {},
  )
  await expect(
    oauth.acquirePolicy(
      randomUUID(),
      primaryGrant,
      () => {},
      async () => {
        throw new Error("no browser available")
      },
      signal,
      async (grant) => {
        received.push(grant.org)
      },
    ),
  ).rejects.toBeInstanceOf(BrowserUnavailableError)
  expect(requests).toEqual([])
  expect(received).toEqual([])
})

// ---- Managed controller level: a fake issuer client and an in-memory shared store ----

class MemoryStore implements AccountStore {
  record: StoredAccountRecord | undefined
  pointer: string | null = null
  revoking = false
  legacyCleanup: LegacyCleanup | null = null
  policies = new Map<string, { refresh: string; publicationVersion?: string }>()
  cache = new Map<string, PolicyGrant>()
  windowDefault: { sub: string; org: string | null } | undefined
  windowSessions = new Map<string, { sub: string; sid: string; org: string | null }>()
  accountOrganizations = new Map<string, string | null>()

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

  async write(record: StoredAccountRecord) {
    this.record = record
    this.pointer = randomUUID()
    this.revoking = false
    if (record.phase === "active") {
      this.windowDefault = undefined
      for (const [id, entry] of this.windowSessions) {
        if (entry.sub !== record.grant.sub || entry.sid !== record.grant.sid) this.windowSessions.delete(id)
      }
    }
    return this.pointer
  }

  async clear() {
    this.record = undefined
    this.pointer = null
    this.revoking = false
    this.cache.clear()
    this.windowDefault = undefined
    this.windowSessions.clear()
  }

  windowOrganization(sub: string) {
    return this.windowDefault?.sub === sub ? { org: this.windowDefault.org } : undefined
  }

  rememberWindowOrganization(sub: string, org: string | null) {
    this.windowDefault = { sub, org }
  }

  clearWindowOrganization() {
    this.windowDefault = undefined
  }

  rememberedOrganization(sub: string) {
    return this.accountOrganizations.has(sub) ? { org: this.accountOrganizations.get(sub)! } : undefined
  }

  rememberAccountOrganization(sub: string, org: string | null) {
    this.accountOrganizations.set(sub, org)
  }

  windowSessionOrganization(window: string, sub: string, sid: string) {
    const entry = this.windowSessions.get(window)
    return entry && entry.sub === sub && entry.sid === sid ? { org: entry.org } : undefined
  }

  rememberWindowSessionOrganization(window: string, sub: string, sid: string, org: string | null) {
    this.windowSessions.set(window, { sub, sid, org })
  }

  async rememberPolicy(policy: PolicyGrant, publicationVersion?: string) {
    if (!this.policies.has(policy.sid)) this.policies.set(policy.sid, { refresh: policy.refresh, publicationVersion })
  }

  async acknowledgePolicy(sid: string) {
    this.policies.delete(sid)
    for (const [org, entry] of this.cache) if (entry.sid === sid) this.cache.delete(org)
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
    return { grants, recovery: "complete" as const, failed: false }
  }

  seed(record: StoredAccountRecord) {
    this.record = record
    this.pointer = randomUUID()
    this.revoking = false
  }
}

function issuerContext(input?: {
  enrolled?: { id: string; managed: boolean }[]
  profileOrgs?: string[]
  selected?: string
  locked?: string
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
          lockedOrganization: { name: "Required Organization", status: "available" },
          hasPersonalAccount,
        }
      : { status: "available", organizations: enrolled, lockedOrganizationId: null, hasPersonalAccount },
    profile: {
      email: "fixture@example.invalid",
      name: "Fixture",
      organizations: (input?.profileOrgs ?? enrolled.map((item) => item.id)).map((id) => ({
        id,
        name: "Organization " + id,
        role: "member",
      })),
      ...(input?.selected === undefined ? {} : { selectedOrganizationId: input.selected }),
      hasPersonalAccount,
    },
    account: "fixture-subject",
    expiresAt: Date.now() + 60_000,
  }
}

function setup() {
  const store = new MemoryStore()
  const revoked: string[] = []
  const silentCalls: string[] = []
  const acquireCalls: string[] = []
  const gatewayOrgs: (string | undefined)[] = []
  const state: {
    context: ClientContextResult
    silent: "member" | "required" | "denied"
    members: Set<string>
    contextError?: Error
    loginSub?: string
  } = { context: issuerContext(), silent: "member", members: new Set() }
  const oauth: AccountClient = {
    async acquire(_kind, _key, display) {
      if (!state.loginSub) throw new Error("unused fixture acquire")
      display({ kind: "device", url: "https://uts.test/device", code: "BCDF-GHJK" })
      return grantFor(state.loginSub)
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
    async authorizeGateway(grant, _request, _signal, _beforeSend, organization) {
      gatewayOrgs.push(organization)
      return { ...grant, access: "fixture-gateway", expiresAt: Date.now() + 60_000 }
    },
    async revoke(refresh) {
      revoked.push(refresh)
    },
    forget() {},
    organizations: async () => {
      if (state.contextError) throw state.contextError
      return state.context
    },
    async silentPolicy(org, grant) {
      silentCalls.push(org)
      if (state.silent === "denied" || !state.members.has(org)) throw new OrganizationAccessBlockedError()
      if (state.silent === "required") return undefined
      return { ...grant, org }
    },
    async acquirePolicy(org, grant, _display, _open, acquireSignal, receive) {
      acquireCalls.push(org)
      acquireSignal.throwIfAborted()
      const policy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org }
      await receive(policy, true)
      return policy
    },
  }
  const local: LocalAccount = {
    run: (work) => work(store, oauth),
    handle: () => store.metadata(),
  }
  return { store, revoked, silentCalls, acquireCalls, gatewayOrgs, state, oauth, local }
}

const originalEnv = {
  scope: process.env.KILO_ORGANIZATION_SCOPE,
  id: process.env.KILO_ORGANIZATION_ID,
  window: process.env.KILO_ORGANIZATION_WINDOW,
}

function windowEnv(id: string | undefined, window?: string) {
  process.env.KILO_ORGANIZATION_SCOPE = "window"
  if (id === undefined) delete process.env.KILO_ORGANIZATION_ID
  else process.env.KILO_ORGANIZATION_ID = id
  if (window === undefined) delete process.env.KILO_ORGANIZATION_WINDOW
  else process.env.KILO_ORGANIZATION_WINDOW = window
}

function clearWindowEnv() {
  delete process.env.KILO_ORGANIZATION_SCOPE
  delete process.env.KILO_ORGANIZATION_ID
  delete process.env.KILO_ORGANIZATION_WINDOW
}

afterEach(() => {
  if (originalEnv.scope === undefined) delete process.env.KILO_ORGANIZATION_SCOPE
  else process.env.KILO_ORGANIZATION_SCOPE = originalEnv.scope
  if (originalEnv.id === undefined) delete process.env.KILO_ORGANIZATION_ID
  else process.env.KILO_ORGANIZATION_ID = originalEnv.id
  if (originalEnv.window === undefined) delete process.env.KILO_ORGANIZATION_WINDOW
  else process.env.KILO_ORGANIZATION_WINDOW = originalEnv.window
})

test("a silent switch opens no browser and never revokes or journals the primary grant", async () => {
  clearWindowEnv()
  const fixture = setup()
  const account = createManagedAccount(fixture.local)
  const grant = grantFor()
  fixture.store.seed({ phase: "active", grant })
  const org = randomUUID()
  fixture.state.members.add(org)
  fixture.state.context = issuerContext({ enrolled: [{ id: org, managed: false }] })
  const opens: string[] = []
  const selected = await account.setOrganization(org, signal, undefined, {
    open: async (url: string) => {
      opens.push(url)
    },
  })
  expect(selected.organization).toBe(org)
  expect(opens).toEqual([])
  expect(fixture.acquireCalls).toEqual([])
  expect(fixture.silentCalls).toEqual([org])
  expect(fixture.revoked).toEqual([])
  expect(await account.organization()).toBe(org)
  expect(fixture.store.record).toEqual({ phase: "active", grant, policy: { ...grant, org } })
  // The silent grant never enters the revocation journal or the per-org cache.
  expect([...fixture.store.policies.values()].some((entry) => entry.refresh === grant.refresh)).toBe(false)
  expect(fixture.store.cache.has(org)).toBe(false)

  const personal = await account.setOrganization(null, signal)
  expect(personal.organization).toBeNull()
  expect(fixture.revoked).toEqual([])
  expect(await account.organization()).toBeNull()
})

test("a silent access_denied aborts cleanly with zero browser opens and zero retries", async () => {
  clearWindowEnv()
  const fixture = setup()
  const account = createManagedAccount(fixture.local)
  fixture.store.seed({ phase: "active", grant: grantFor() })
  const org = randomUUID()
  fixture.state.context = issuerContext({ enrolled: [{ id: org, managed: false }] })
  fixture.state.silent = "denied"
  const opens: string[] = []
  await expect(
    account.setOrganization(org, signal, undefined, {
      open: async (url: string) => {
        opens.push(url)
      },
    }),
  ).rejects.toMatchObject({ reason: "denied", detail: "organization_access_blocked" })
  expect(opens).toEqual([])
  expect(fixture.acquireCalls).toEqual([])
  expect(fixture.silentCalls).toEqual([org])
  expect(await account.organization()).toBeNull()
})

test("interaction_required falls back to the browser only for an explicit switch", async () => {
  clearWindowEnv()
  const fixture = setup()
  const account = createManagedAccount(fixture.local)
  const grant = grantFor()
  fixture.store.seed({ phase: "active", grant })
  const org = randomUUID()
  fixture.state.members.add(org)
  fixture.state.silent = "required"
  fixture.state.context = issuerContext({ enrolled: [{ id: org, managed: false }] })
  const selected = await account.setOrganization(org, signal)
  expect(selected.organization).toBe(org)
  expect(fixture.acquireCalls).toEqual([org])
  expect(await account.organization()).toBe(org)
})

test("a non-interactive caller never falls back to the browser", async () => {
  clearWindowEnv()
  const fixture = setup()
  const account = createManagedAccount(fixture.local)
  fixture.store.seed({ phase: "active", grant: grantFor() })
  const org = randomUUID()
  fixture.state.members.add(org)
  fixture.state.silent = "required"
  fixture.state.context = issuerContext({ enrolled: [{ id: org, managed: false }] })
  await expect(account.setOrganization(org, signal, undefined, { interactive: false })).rejects.toMatchObject({
    reason: "unavailable",
  })
  expect(fixture.acquireCalls).toEqual([])
  expect(await account.organization()).toBeNull()
})

test("two windows on one shared store run Personal and an organization without cross-talk", async () => {
  const fixture = setup()
  const grant = grantFor()
  fixture.store.seed({ phase: "active", grant })
  const orgB = randomUUID()
  const orgC = randomUUID()
  fixture.state.members.add(orgB)
  fixture.state.members.add(orgC)
  fixture.state.context = issuerContext({
    enrolled: [
      { id: orgB, managed: false },
      { id: orgC, managed: false },
    ],
  })
  windowEnv("personal")
  const personalWindow = createManagedAccount(fixture.local)
  windowEnv(orgB)
  const orgWindow = createManagedAccount(fixture.local)
  clearWindowEnv()

  const pointer = fixture.store.pointer
  expect(await personalWindow.organization()).toBeNull()
  expect(await orgWindow.organization()).toBe(orgB)
  const personalStatus = await personalWindow.statusSnapshot(signal)
  const orgStatus = await orgWindow.statusSnapshot(signal)
  expect(personalStatus.state).toBe("signed_in")
  expect(orgStatus.state).toBe("signed_in")
  if (personalStatus.state === "signed_in" && orgStatus.state === "signed_in") {
    expect(personalStatus.organizationID).toBeNull()
    expect(orgStatus.organizationID).toBe(orgB)
    expect(personalStatus.identity).not.toBe(orgStatus.identity)
  }
  // Resolution wrote nothing to the shared store.
  expect(fixture.store.pointer).toBe(pointer)
  const seeded = fixture.store.record
  expect(seeded?.phase === "active" ? seeded.policy : "none").toBeUndefined()
  expect(fixture.acquireCalls).toEqual([])

  const switched = await orgWindow.setOrganization(orgC, signal)
  expect(switched.organization).toBe(orgC)
  expect(await orgWindow.organization()).toBe(orgC)
  expect(await personalWindow.organization()).toBeNull()
  expect(fixture.store.pointer).toBe(pointer)
  expect(fixture.acquireCalls).toEqual([])

  const currentStatus = await orgWindow.statusSnapshot(signal)
  expect(currentStatus.state === "signed_in" ? currentStatus.organizationID : undefined).toBe(orgC)
  if (personalStatus.state === "signed_in")
    await personalWindow.authorizeGateway(personalStatus.version, new Request("https://gateway.invalid/"), signal)
  if (currentStatus.state === "signed_in")
    await orgWindow.authorizeGateway(currentStatus.version, new Request("https://gateway.invalid/"), signal)
  expect(fixture.gatewayOrgs).toEqual([undefined, orgC])
})

test("enterprise locks override any window organization at startup, with no browser", async () => {
  const fixture = setup()
  const grant = grantFor()
  fixture.store.seed({ phase: "active", grant })
  const locked = randomUUID()
  const other = randomUUID()
  fixture.state.members.add(locked)
  fixture.state.members.add(other)
  fixture.state.context = issuerContext({
    enrolled: [
      { id: locked, managed: true },
      { id: other, managed: false },
    ],
    locked,
    hasPersonal: false,
  })
  windowEnv("personal")
  const personalWindow = createManagedAccount(fixture.local)
  windowEnv(other)
  const otherWindow = createManagedAccount(fixture.local)
  clearWindowEnv()

  expect(await personalWindow.organization()).toBe(locked)
  expect(await otherWindow.organization()).toBe(locked)
  expect(fixture.acquireCalls).toEqual([])
  const status = await personalWindow.statusSnapshot(signal)
  expect(status.state === "signed_in" ? status.organizationID : undefined).toBe(locked)
})

test("startup resolution never opens a browser and falls back to the shared organization", async () => {
  const fixture = setup()
  const grant = grantFor()
  const sharedOrg = randomUUID()
  const ssoOrg = randomUUID()
  const sharedPolicy: PolicyGrant = { ...grantFor(grant.sub), key: grant.key, org: sharedOrg }
  fixture.store.seed({ phase: "active", grant, policy: sharedPolicy })
  fixture.state.members.add(ssoOrg)
  fixture.state.silent = "required"
  fixture.state.context = issuerContext({
    enrolled: [
      { id: sharedOrg, managed: false },
      { id: ssoOrg, managed: false },
    ],
  })
  windowEnv(ssoOrg)
  const account = createManagedAccount(fixture.local)
  clearWindowEnv()

  expect(await account.organization()).toBe(sharedOrg)
  expect(fixture.silentCalls).toContain(ssoOrg)
  expect(fixture.acquireCalls).toEqual([])
  expect(fixture.revoked).toEqual([])
})

test("a transient startup failure fails closed and retries on the next read, never pinning another org", async () => {
  const fixture = setup()
  const grant = grantFor()
  const sharedOrg = randomUUID()
  const windowOrg = randomUUID()
  fixture.store.seed({ phase: "active", grant, policy: { ...grantFor(grant.sub), key: grant.key, org: sharedOrg } })
  fixture.state.members.add(windowOrg)
  fixture.state.context = issuerContext({
    enrolled: [
      { id: sharedOrg, managed: false },
      { id: windowOrg, managed: false },
    ],
  })
  fixture.state.contextError = new Error("issuer context fetch timed out")
  windowEnv(windowOrg)
  const account = createManagedAccount(fixture.local)
  clearWindowEnv()

  await expect(account.organization()).rejects.toMatchObject({ reason: "unavailable" })
  const failed = await account.statusSnapshot(signal)
  expect(failed.state).toBe("failed")
  expect(failed.organizationID).toBeNull()

  fixture.state.contextError = undefined
  expect(await account.organization()).toBe(windowOrg)
  expect(fixture.acquireCalls).toEqual([])
})

test("an enterprise lock that cannot resolve silently fails closed, never running on a refused org", async () => {
  const fixture = setup()
  const grant = grantFor()
  const locked = randomUUID()
  const sharedOrg = randomUUID()
  fixture.store.seed({ phase: "active", grant, policy: { ...grantFor(grant.sub), key: grant.key, org: sharedOrg } })
  fixture.state.members.add(locked)
  fixture.state.silent = "required"
  fixture.state.context = issuerContext({
    enrolled: [
      { id: locked, managed: true },
      { id: sharedOrg, managed: false },
    ],
    locked,
  })
  windowEnv("personal")
  const personalWindow = createManagedAccount(fixture.local)
  windowEnv(locked)
  const lockedWindow = createManagedAccount(fixture.local)
  clearWindowEnv()

  await expect(personalWindow.organization()).rejects.toMatchObject({ reason: "unavailable" })
  await expect(lockedWindow.organization()).rejects.toMatchObject({ reason: "unavailable" })
  const status = await personalWindow.statusSnapshot(signal)
  expect(status.state).toBe("failed")
  await expect(personalWindow.policyToken(signal)).rejects.toMatchObject({ reason: "unavailable" })
  expect(fixture.acquireCalls).toEqual([])
})

test("another process signing out and into account B drops account A's window organization", async () => {
  const fixture = setup()
  const grantA = grantFor("subject-a")
  fixture.store.seed({ phase: "active", grant: grantA })
  const org = randomUUID()
  fixture.state.members.add(org)
  fixture.state.context = issuerContext({ enrolled: [{ id: org, managed: false }] })
  windowEnv(org)
  const account = createManagedAccount(fixture.local)
  clearWindowEnv()
  expect(await account.organization()).toBe(org)
  const before = await account.statusSnapshot(signal)

  // Another VS Code window or the CLI signs out, then signs in to account B (also a member of the organization).
  await fixture.store.clear()
  const grantB = grantFor("subject-b")
  fixture.store.seed({ phase: "active", grant: grantB })

  expect(await account.organization()).toBeNull()
  const after = await account.statusSnapshot(signal)
  expect(after.state).toBe("signed_in")
  expect(after.organizationID).toBeNull()
  if (before.state === "signed_in" && after.state === "signed_in") expect(after.version).not.toBe(before.version)
  await expect(account.policyToken(signal)).rejects.toMatchObject({ reason: "not_available_in_this_mode" })
})

test("a window's interactive grant is journaled, restored from the cache, and revoked on sign-out", async () => {
  const fixture = setup()
  const grant = grantFor()
  fixture.store.seed({ phase: "active", grant })
  const org = randomUUID()
  fixture.state.members.add(org)
  fixture.state.silent = "required"
  fixture.state.context = issuerContext({ enrolled: [{ id: org, managed: false }] })
  windowEnv("personal")
  const account = createManagedAccount(fixture.local)
  clearWindowEnv()

  const pointer = fixture.store.pointer
  const switched = await account.setOrganization(org, signal)
  expect(switched.organization).toBe(org)
  expect(fixture.acquireCalls).toEqual([org])
  const issued = fixture.store.cache.get(org)
  expect(issued?.refresh).not.toBe(grant.refresh)
  expect(fixture.store.policies.has(issued!.sid)).toBe(true)
  // The shared selection is untouched: the grant applies to this window only.
  expect(fixture.store.pointer).toBe(pointer)

  // A restarted window saved on the SSO organization restores the cached grant without a browser.
  windowEnv(org)
  const restarted = createManagedAccount(fixture.local)
  clearWindowEnv()
  expect(await restarted.organization()).toBe(org)
  expect(fixture.acquireCalls).toEqual([org])

  await account.logout(signal)
  expect(fixture.revoked).toContain(issued!.refresh)
  expect(fixture.revoked).toContain(grant.refresh)
  expect(fixture.store.policies.has(issued!.sid)).toBe(false)
})

test("a sign-out in this window forgets its organization; re-signing in starts from the shared selection", async () => {
  const fixture = setup()
  const grant = grantFor()
  fixture.store.seed({ phase: "active", grant })
  const org = randomUUID()
  fixture.state.members.add(org)
  fixture.state.context = issuerContext({ enrolled: [{ id: org, managed: false }] })
  windowEnv(org)
  const account = createManagedAccount(fixture.local)
  clearWindowEnv()
  expect(await account.organization()).toBe(org)

  await account.logout(signal)
  fixture.store.seed({ phase: "active", grant })
  expect(await account.organization()).toBeNull()
})

test("journaled rows sharing the primary refresh are acknowledged, never revoked", async () => {
  clearWindowEnv()
  const fixture = setup()
  const grant = grantFor()
  fixture.store.seed({ phase: "active", grant })
  const org = randomUUID()
  fixture.state.members.add(org)
  fixture.state.context = issuerContext({ enrolled: [{ id: org, managed: false }] })
  // An older build journaled its silent grant (the primary refresh under another row id).
  fixture.store.policies.set(randomUUID(), { refresh: grant.refresh })
  const account = createManagedAccount(fixture.local)
  await account.setOrganization(org, signal)
  await account.setOrganization(null, signal)
  expect(fixture.revoked).not.toContain(grant.refresh)
  expect([...fixture.store.policies.values()].some((entry) => entry.refresh === grant.refresh)).toBe(false)
})

test("serve --org refuses an invalid value instead of running under another billing scope", () => {
  const env: Record<string, string | undefined> = {}
  expect(() => scopeServeOrganization("acme-team", env)).toThrow(
    "Invalid --org value: expected an organization UUID or 'personal'",
  )
  expect(env).toEqual({})
  scopeServeOrganization(undefined, env)
  expect(env).toEqual({})
  const org = randomUUID().toUpperCase()
  scopeServeOrganization(org, env)
  expect(env).toEqual({ KILO_ORGANIZATION_SCOPE: "window", KILO_ORGANIZATION_ID: org.toLowerCase() })
  scopeServeOrganization("personal", env)
  expect(env.KILO_ORGANIZATION_ID).toBe("personal")
})

test("a new window inherits the last confirmed window organization without changing the shared store or open windows", async () => {
  const fixture = setup()
  const grant = grantFor("sub-a")
  fixture.store.seed({ phase: "active", grant })
  const initialHandle = fixture.store.pointer
  const org = randomUUID()
  fixture.state.members.add(org)
  fixture.state.context = issuerContext({ enrolled: [{ id: org, managed: false }] })

  // Existing window starts on Personal before any window default exists.
  windowEnv(undefined)
  const existing = createManagedAccount(fixture.local)
  const switcher = createManagedAccount(fixture.local)
  expect((await existing.statusSnapshot(signal)).organizationID).toBeNull()
  expect((await switcher.statusSnapshot(signal)).organizationID).toBeNull()

  // Switching in window scope records the account-bound default without changing the shared handle or policy.
  await switcher.setOrganization(org, signal)
  expect(fixture.store.pointer).toBe(initialHandle)
  expect(fixture.store.record?.phase === "active" && fixture.store.record.policy).toBeUndefined()

  // A new empty window inherits the organization silently; the already-open window stays on Personal.
  windowEnv(undefined)
  const fresh = createManagedAccount(fixture.local)
  expect((await fresh.statusSnapshot(signal)).organizationID).toBe(org)
  expect((await existing.statusSnapshot(signal)).organizationID).toBeNull()
  expect(fixture.acquireCalls).toEqual([])

  // An explicit workspace selection overrides the default.
  windowEnv("personal")
  const personalOverride = createManagedAccount(fixture.local)
  expect((await personalOverride.statusSnapshot(signal)).organizationID).toBeNull()

  // An explicit global Personal selection (even when shared policy is already Personal) clears the window default.
  await switcher.setOrganization(org, signal)
  clearWindowEnv()
  const globalAccount = createManagedAccount(fixture.local)
  await globalAccount.setOrganization(null, signal)
  windowEnv(undefined)
  const afterGlobalPersonal = createManagedAccount(fixture.local)
  expect((await afterGlobalPersonal.statusSnapshot(signal)).organizationID).toBeNull()
  // The earlier fresh window stays pinned on the organization it started with.
  expect((await fresh.statusSnapshot(signal)).organizationID).toBe(org)

  // Interactive SSO switch caches the grant before writing window_default so a new window restores it with zero opens.
  const ssoOrg = randomUUID()
  fixture.state.silent = "required"
  fixture.state.members.add(ssoOrg)
  fixture.state.context = issuerContext({
    enrolled: [
      { id: org, managed: false },
      { id: ssoOrg, managed: false },
    ],
  })
  await switcher.setOrganization(ssoOrg, signal)
  expect(fixture.acquireCalls).toEqual([ssoOrg])
  windowEnv(undefined)
  const freshSso = createManagedAccount(fixture.local)
  expect((await freshSso.statusSnapshot(signal)).organizationID).toBe(ssoOrg)
  expect(fixture.acquireCalls).toEqual([ssoOrg])

  // If caching an interactive grant fails, window_default is not overwritten with an unrestorable SSO org.
  const uncachedOrg = randomUUID()
  fixture.state.members.add(uncachedOrg)
  fixture.state.context = issuerContext({
    enrolled: [
      { id: org, managed: false },
      { id: ssoOrg, managed: false },
      { id: uncachedOrg, managed: false },
    ],
  })
  const origCache = fixture.store.cachePolicy.bind(fixture.store)
  fixture.store.cachePolicy = async () => {
    throw new Error("cache write failed")
  }
  await switcher.setOrganization(uncachedOrg, signal)
  fixture.store.cachePolicy = origCache
  expect(fixture.store.windowOrganization(grant.sub)).toEqual({ org: ssoOrg })

  // Standalone sign-out and re-enrollment of the same subject (new sid) discards the prior session's adopted default.
  await fixture.store.clear()
  const reenrolled = grantFor("sub-a")
  await fixture.store.write({ phase: "active", grant: reenrolled })
  expect((await fresh.statusSnapshot(signal)).organizationID).toBeNull()
})

test("a restarted window preserves both Personal and organization scope via its session-bound window ID", async () => {
  const fixture = setup()
  const grant = grantFor("sub-a")
  fixture.store.seed({ phase: "active", grant })
  const orgA = randomUUID()
  const orgB = randomUUID()
  fixture.state.members.add(orgA)
  fixture.state.members.add(orgB)
  fixture.state.context = issuerContext({
    enrolled: [
      { id: orgA, managed: false },
      { id: orgB, managed: false },
    ],
  })

  // `serve --org` clears any inherited KILO_ORGANIZATION_WINDOW so an explicit CLI flag wins.
  const serveEnv: Record<string, string | undefined> = { KILO_ORGANIZATION_WINDOW: randomUUID() }
  scopeServeOrganization(orgA, serveEnv)
  expect(serveEnv.KILO_ORGANIZATION_WINDOW).toBeUndefined()
  expect(serveEnv.KILO_ORGANIZATION_ID).toBe(orgA)

  // Window 1 starts on Personal; Window 2 switches to orgA (recording its window pin); Window 3 adopts orgA;
  // Window 2 then switches to orgB (updating its window pin).
  const winPersonal = randomUUID()
  const winSwitcher = randomUUID()
  const winOrgA = randomUUID()
  windowEnv(undefined, winPersonal)
  const personalFirst = createManagedAccount(fixture.local)
  expect((await personalFirst.statusSnapshot(signal)).organizationID).toBeNull()

  windowEnv(undefined, winSwitcher)
  const switcher = createManagedAccount(fixture.local)
  await switcher.setOrganization(orgA, signal)
  expect(fixture.store.windowSessionOrganization(winSwitcher, grant.sub, grant.sid)).toEqual({ org: orgA })

  windowEnv(undefined, winOrgA)
  const orgAFirst = createManagedAccount(fixture.local)
  expect((await orgAFirst.statusSnapshot(signal)).organizationID).toBe(orgA)

  await switcher.setOrganization(orgB, signal)
  expect(fixture.store.windowSessionOrganization(winSwitcher, grant.sub, grant.sid)).toEqual({ org: orgB })

  // A global organization switch on the same session clears window_default, keeps existing window pins, and leaves
  // already-open windows (including one that started on Personal) on their own pinned scope.
  clearWindowEnv()
  await createManagedAccount(fixture.local).setOrganization(orgB, signal)
  expect(fixture.store.windowOrganization(grant.sub)).toBeUndefined()
  expect((await personalFirst.statusSnapshot(signal)).organizationID).toBeNull()

  // Both windows' servers restart with their opaque window IDs: each keeps its own scope (even if a stale
  // workspace override is also present in env, the exact-session pin takes precedence).
  windowEnv(undefined, winPersonal)
  expect((await createManagedAccount(fixture.local).statusSnapshot(signal)).organizationID).toBeNull()
  windowEnv(orgB, winOrgA)
  expect((await createManagedAccount(fixture.local).statusSnapshot(signal)).organizationID).toBe(orgA)

  // An unselected org-only account stays signed in without pinning Personal across a restart.
  const winUnselected = randomUUID()
  fixture.state.context = issuerContext({
    hasPersonal: false,
    enrolled: [{ id: orgA, managed: false }],
  })
  await fixture.store.write({ phase: "active", grant: grantFor("sub-org-only") })
  windowEnv(undefined, winUnselected)
  const firstUnselected = await createManagedAccount(fixture.local).statusSnapshot(signal)
  expect(firstUnselected.state).toBe("signed_in")
  expect(firstUnselected.organizationID).toBeNull()
  expect(fixture.store.windowSessions.has(winUnselected)).toBe(false)
  const restartedUnselected = await createManagedAccount(fixture.local).statusSnapshot(signal)
  expect(restartedUnselected.state).toBe("signed_in")
  expect(restartedUnselected.organizationID).toBeNull()

  // Replacing the active grant with a new sid for the same subject (without clear()) isolates the old session's pin.
  fixture.state.context = issuerContext({
    enrolled: [
      { id: orgA, managed: false },
      { id: orgB, managed: false },
    ],
  })
  const nextSession = grantFor("sub-a")
  await fixture.store.write({ phase: "active", grant: nextSession })
  windowEnv(undefined, winOrgA)
  expect((await createManagedAccount(fixture.local).statusSnapshot(signal)).organizationID).toBeNull()
})

test("window defaults are bound to the account in SQLite and cleared atomically on publish or sign-out", async () => {
  const first = randomUUID()
  const second = randomUUID()
  const grantA = grantFor("sub-a")
  const grantB = grantFor("sub-b")
  const root = await mkdtemp(join(tmpdir(), "kilo-v2-window-default-"))
  const dir = join(root, "store")
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "active", grant: grantA })
        store.rememberWindowOrganization(grantA.sub, null)
        expect(store.windowOrganization(grantA.sub)).toEqual({ org: null })
        store.rememberWindowOrganization(grantA.sub, first)
        expect(store.windowOrganization(grantA.sub)).toEqual({ org: first })
        store.clearWindowOrganization()
        expect(store.windowOrganization(grantA.sub)).toBeUndefined()
        store.rememberWindowOrganization(grantA.sub, first)
        // Another subject cannot read it.
        expect(store.windowOrganization(grantB.sub)).toBeUndefined()
        // Any active publish (global switch or replacement account) atomically clears window_default.
        await store.write({ phase: "active", grant: grantA })
        expect(store.windowOrganization(grantA.sub)).toBeUndefined()
        store.rememberWindowOrganization(grantA.sub, second)
        await store.write({ phase: "active", grant: grantB })
        expect(store.windowOrganization(grantA.sub)).toBeUndefined()
        expect(store.windowOrganization(grantB.sub)).toBeUndefined()
        // Real SQLite window_session: round-trip, (sub, sid) isolation, bounded retention, and atomic clear.
        const win = randomUUID()
        store.rememberWindowSessionOrganization(win, grantB.sub, grantB.sid, null)
        expect(store.windowSessionOrganization(win, grantB.sub, grantB.sid)).toEqual({ org: null })
        expect(store.windowSessionOrganization(win, grantA.sub, grantA.sid)).toBeUndefined()
        expect(store.windowSessionOrganization(win, grantB.sub, "other-sid")).toBeUndefined()
        store.rememberWindowSessionOrganization(win, grantB.sub, grantB.sid, first)
        expect(store.windowSessionOrganization(win, grantB.sub, grantB.sid)).toEqual({ org: first })
        // Active-session window pins are never evicted by other windows, while prior-session pins are pruned on write.
        const liveWin = randomUUID()
        store.rememberWindowSessionOrganization(liveWin, grantB.sub, grantB.sid, second)
        for (let i = 0; i < 70; i++) {
          store.rememberWindowSessionOrganization(randomUUID(), grantB.sub, grantB.sid, first)
        }
        expect(store.windowSessionOrganization(liveWin, grantB.sub, grantB.sid)).toEqual({ org: second })
        store.rememberWindowSessionOrganization(randomUUID(), grantA.sub, grantA.sid, first)
        expect(store.windowSessionOrganization(liveWin, grantB.sub, grantB.sid)).toBeUndefined()
        // Sign-out clears both window_default and window_session, while keeping account_organization per subject.
        store.rememberWindowOrganization(grantB.sub, first)
        store.rememberWindowSessionOrganization(win, grantB.sub, grantB.sid, first)
        store.rememberAccountOrganization(grantA.sub, first)
        store.rememberAccountOrganization(grantB.sub, second)
        await store.clear()
        expect(store.windowOrganization(grantB.sub)).toBeUndefined()
        expect(store.windowSessionOrganization(win, grantB.sub, grantB.sid)).toBeUndefined()
        expect(store.rememberedOrganization(grantA.sub)).toEqual({ org: first })
        expect(store.rememberedOrganization(grantB.sub)).toEqual({ org: second })
        // Explicit Personal is preserved as { org: null } and never leaks across subjects.
        store.rememberAccountOrganization(grantA.sub, null)
        expect(store.rememberedOrganization(grantA.sub)).toEqual({ org: null })
        expect(store.rememberedOrganization(grantB.sub)).toEqual({ org: second })
        expect(store.rememberedOrganization("sub-unknown")).toBeUndefined()
      },
      undefined,
      "file",
    )
    // Existing stores that only had window_default from an earlier build backfill account_organization on open.
    const upgradeRoot = await mkdtemp(join(tmpdir(), "kilo-v2-org-upgrade-"))
    const upgradeDir = join(upgradeRoot, "store")
    try {
      await withAccountStore(
        upgradeDir,
        "development",
        async (store) => {
          await store.write({ phase: "active", grant: grantA })
          store.rememberWindowOrganization(grantA.sub, first)
        },
        undefined,
        "file",
      )
      await withAccountStore(
        upgradeDir,
        "development",
        async (store) => {
          expect(store.rememberedOrganization(grantA.sub)).toEqual({ org: first })
          store.rememberAccountOrganization(grantA.sub, second)
        },
        undefined,
        "file",
      )
      // Backfill uses INSERT OR IGNORE, so reopening never overwrites a newer remembered selection.
      await withAccountStore(
        upgradeDir,
        "development",
        async (store) => {
          expect(store.rememberedOrganization(grantA.sub)).toEqual({ org: second })
        },
        undefined,
        "file",
      )
    } finally {
      await rm(upgradeRoot, { recursive: true, force: true })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("re-login for the same account restores the remembered company organization and isolates other accounts", async () => {
  const fixture = setup()
  const orgA = randomUUID()
  const orgB = randomUUID()
  fixture.state.members.add(orgA)
  fixture.state.members.add(orgB)
  fixture.state.context = issuerContext({
    enrolled: [
      { id: orgA, managed: false },
      { id: orgB, managed: false },
    ],
  })

  // 1. User selects orgA in a VS Code window, signs out, and signs back in (even from a window with stale Personal env).
  fixture.store.seed({ phase: "active", grant: grantFor("sub-a") })
  windowEnv("personal", randomUUID())
  const vscodeWindow = createManagedAccount(fixture.local)
  await vscodeWindow.setOrganization(orgA, signal)
  expect((await vscodeWindow.statusSnapshot(signal)).organizationID).toBe(orgA)

  await vscodeWindow.logout(signal)
  // Simulate a fresh window starting while signed out with a stale KILO_ORGANIZATION_ID=personal before login.
  windowEnv("personal", randomUUID())
  const freshWindow = createManagedAccount(fixture.local)
  fixture.state.loginSub = "sub-a"
  await (await freshWindow.authorize("device", signal)).complete()
  expect((await freshWindow.statusSnapshot(signal)).organizationID).toBe(orgA)
  // A subsequent new window and a global CLI consumer both inherit the restored company org.
  windowEnv(undefined, randomUUID())
  expect((await createManagedAccount(fixture.local).statusSnapshot(signal)).organizationID).toBe(orgA)
  clearWindowEnv()
  expect((await createManagedAccount(fixture.local).statusSnapshot(signal)).organizationID).toBe(orgA)

  // 2. A different account (sub-b) signing in never inherits sub-a's remembered organization.
  await freshWindow.logout(signal)
  fixture.state.loginSub = "sub-b"
  await (await freshWindow.authorize("device", signal)).complete()
  expect((await freshWindow.statusSnapshot(signal)).organizationID).toBeNull()

  // 3. Explicit Personal selection for sub-a overrides backend selectedOrganizationId while personal is allowed.
  await freshWindow.logout(signal)
  fixture.state.context = issuerContext({
    enrolled: [
      { id: orgA, managed: false },
      { id: orgB, managed: false },
    ],
    selected: orgB,
  })
  fixture.state.loginSub = "sub-a"
  await (await freshWindow.authorize("device", signal)).complete()
  expect((await freshWindow.statusSnapshot(signal)).organizationID).toBe(orgA)
  await freshWindow.setOrganization(null, signal)
  await freshWindow.logout(signal)
  await (await freshWindow.authorize("device", signal)).complete()
  expect((await freshWindow.statusSnapshot(signal)).organizationID).toBeNull()

  // 4. If the remembered org is no longer in the membership list, login falls back cleanly to backend default / Personal.
  await freshWindow.setOrganization(orgA, signal)
  await freshWindow.logout(signal)
  fixture.state.context = issuerContext({ enrolled: [{ id: orgB, managed: false }], selected: orgB })
  await (await freshWindow.authorize("device", signal)).complete()
  expect((await freshWindow.statusSnapshot(signal)).organizationID).toBe(orgB)

  // 5. Enterprise lock always overrides a different remembered org.
  await freshWindow.setOrganization(orgB, signal)
  await freshWindow.logout(signal)
  fixture.state.context = issuerContext({
    enrolled: [
      { id: orgA, managed: true },
      { id: orgB, managed: false },
    ],
    locked: orgA,
  })
  await (await freshWindow.authorize("device", signal)).complete()
  expect((await freshWindow.statusSnapshot(signal)).organizationID).toBe(orgA)

  // 6. An explicit `serve --org` startup scope (no KILO_ORGANIZATION_WINDOW) stays pinned after login and reconnect
  // for both an organization UUID and explicit `personal`, while a VS Code window's stale `personal` startup override
  // (with KILO_ORGANIZATION_WINDOW) is dropped on confirmed reconnect so the remembered organization restores.
  await freshWindow.logout(signal)
  fixture.state.context = issuerContext({
    enrolled: [
      { id: orgA, managed: false },
      { id: orgB, managed: false },
    ],
  })
  fixture.store.rememberAccountOrganization("sub-a", orgA)
  windowEnv(orgB)
  const scopedServe = createManagedAccount(fixture.local)
  fixture.state.loginSub = "sub-a"
  await (await scopedServe.authorize("device", signal)).complete()
  expect((await scopedServe.statusSnapshot(signal)).organizationID).toBe(orgB)

  await scopedServe.logout(signal)
  windowEnv("personal")
  const personalServe = createManagedAccount(fixture.local)
  await (await personalServe.authorize("device", signal)).complete()
  expect((await personalServe.statusSnapshot(signal)).organizationID).toBeNull()

  await personalServe.logout(signal)
  windowEnv("personal", randomUUID())
  const reconnectingWindow = createManagedAccount(fixture.local)
  const reconnectAuth = await reconnectingWindow.reconnect({ flow: "device" }, signal)
  expect(await reconnectAuth.complete()).toMatchObject({ confirmationRequired: true })
  await reconnectAuth.confirm!()
  expect((await reconnectingWindow.statusSnapshot(signal)).organizationID).toBe(orgA)

  await reconnectingWindow.logout(signal)
  windowEnv(orgB)
  const reconnectingServe = createManagedAccount(fixture.local)
  const serveReconnect = await reconnectingServe.reconnect({ flow: "device" }, signal)
  expect(await serveReconnect.complete()).toMatchObject({ confirmationRequired: true })
  await serveReconnect.confirm!()
  expect((await reconnectingServe.statusSnapshot(signal)).organizationID).toBe(orgB)
})

test("re-login preserves active and revoking global policies across logout and clears pendingOrganizationID on explicit selection", async () => {
  const fixture = setup()
  const org = randomUUID()
  fixture.state.members.add(org)
  fixture.state.context = issuerContext({ enrolled: [{ id: org, managed: true }] })

  // Upgrade path 1: an existing active record with policy and no account_organization row preserves its org on logout.
  const prior = grantFor("sub-a")
  fixture.store.seed({ phase: "active", grant: prior, policy: { ...prior, org } })
  clearWindowEnv()
  const global = createManagedAccount(fixture.local)
  await global.logout(signal)
  expect(fixture.store.rememberedOrganization("sub-a")).toEqual({ org })

  // Upgrade path 2: retrying logout on a revoking record carrying policy also preserves its org for re-login.
  const revokingSub = "sub-revoking"
  const revokingGrant = grantFor(revokingSub)
  fixture.store.seed({ phase: "revoking", refresh: revokingGrant.refresh, policy: { ...revokingGrant, org } })
  await global.logout(signal)
  expect(fixture.store.rememberedOrganization(revokingSub)).toEqual({ org })

  // Re-login when the remembered org requires SSO keeps Personal active and reports pendingOrganizationID.
  fixture.state.silent = "required"
  windowEnv(undefined, randomUUID())
  const win = createManagedAccount(fixture.local)
  fixture.state.loginSub = "sub-a"
  await (await win.authorize("device", signal)).complete()
  const snap = await win.statusSnapshot(signal)
  expect(snap.state).toBe("signed_in")
  if (snap.state === "signed_in") {
    expect(snap.organizationID).toBeNull()
    expect(snap.pendingOrganizationID).toBe(org)
  }
  const status = await win.status(signal)
  expect(status.state === "signed_in" ? status.pendingOrganizationID : undefined).toBe(org)

  // Completing the interactive switch clears pendingOrganizationID even after switching back to Personal.
  await win.setOrganization(org, signal)
  const after = await win.statusSnapshot(signal)
  expect(after.state === "signed_in" ? after.organizationID : undefined).toBe(org)
  expect(after.state === "signed_in" ? after.pendingOrganizationID : undefined).toBeUndefined()
  await win.setOrganization(null, signal)
  const backToPersonal = await win.statusSnapshot(signal)
  expect(backToPersonal.state === "signed_in" ? backToPersonal.organizationID : undefined).toBeNull()
  expect(backToPersonal.state === "signed_in" ? backToPersonal.pendingOrganizationID : undefined).toBeUndefined()

  // Global-scope explicit Personal selection (when already on Personal) also clears pendingOrganizationID via onOrganizationSelected.
  await win.logout(signal)
  fixture.store.rememberAccountOrganization("sub-a", org)
  clearWindowEnv()
  const globalAfter = createManagedAccount(fixture.local)
  await (await globalAfter.authorize("device", signal)).complete()
  const pendingGlobal = await globalAfter.statusSnapshot(signal)
  expect(pendingGlobal.state === "signed_in" ? pendingGlobal.pendingOrganizationID : undefined).toBe(org)
  await globalAfter.setOrganization(null, signal)
  const clearedGlobal = await globalAfter.statusSnapshot(signal)
  expect(clearedGlobal.state === "signed_in" ? clearedGlobal.pendingOrganizationID : undefined).toBeUndefined()
})
