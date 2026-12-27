import { expect, test } from "bun:test"
import { rejects } from "node:assert/strict"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HEADER_ORGANIZATIONID } from "@kilocode/kilo-gateway"
import { fileCredentials } from "../../src/kilocode/account/file"
import { accountLocation, repairRequiredOrganization, type LocalAccount } from "../../src/kilocode/account/local"
import {
  managedAccount,
  organizationScope,
  type AccountRead,
  type OrganizationScope,
} from "../../src/kilocode/account/serve"
import { accountStoreVersion, withAccountStore } from "../../src/kilocode/account/store"
import { AccountError, client, type AccountClient, type PolicyGrant } from "../../src/kilocode/account/uts"
import type { AccountFailureReason } from "../../src/kilocode/account/wire"

const env = "development"
const sub = "window-subject"
const sid = randomUUID()
const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ type: "pkcs8", format: "der" })
  .toString("base64url")
const grant = {
  sub,
  sid,
  key,
  refresh: "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url"),
}

const organizationOf = (read: AccountRead) => ("profile" in read ? (read.organization ?? null) : "signed-out")
const versionOf = (read: AccountRead) => {
  if (read.state.state !== "signed_in") throw new Error("The fixture window is not signed in")
  return read.state.version
}

/**
 * One shared sign-in in one store, as every editor window sees it. `locked` restricts the account to `org`; organization
 * policy credentials are minted silently, and the browser is never available.
 */
async function sharedAccount(org: string, locked: boolean, stored?: PolicyGrant) {
  const root = await mkdtemp(join(tmpdir(), "kilo-window-org-"))
  const dir = join(root, "store")
  const routed: (string | null)[] = []
  // Account-context reads that fail with `reason`, as an unreachable or busy issuer would, before answering normally.
  const faults: { transient: number; reason: AccountFailureReason } = { transient: 0, reason: "unavailable" }
  const policyServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname !== `/api/organizations/${org}/policy/permission`) return new Response(null, { status: 403 })
      return Response.json(
        { schema_version: 2, organization_id: org, revision: 1, max_age_seconds: 60, managed: true, policy: {} },
        { headers: { etag: '"window"' } },
      )
    },
  })
  const oauth: AccountClient = {
    ...client(env, async () => {
      throw new Error("The window fixture made an unexpected issuer request")
    }),
    async acquirePolicy() {
      throw new Error("A window organization switch asked for browser consent")
    },
    async silentPolicy(target, account) {
      return { ...account, org: target }
    },
    async status() {
      return true
    },
    async profile() {
      return { profile: { email: "window@example.invalid", name: null }, expiresAt: Date.now() + 60_000 }
    },
    async organizations() {
      if (faults.transient > 0) {
        faults.transient--
        throw new AccountError("Kilo token service could not complete the request", faults.reason)
      }
      const organizations = [{ id: org, managed: true }]
      return {
        state: locked
          ? {
              status: "available",
              hasPersonalAccount: false,
              organizations,
              lockedOrganizationId: org,
              lockedOrganization: { name: "Required", status: "available" },
            }
          : { status: "available", hasPersonalAccount: true, organizations, lockedOrganizationId: null },
        profile: { email: "window@example.invalid", organizations: [{ id: org, name: "Team", role: "member" }] },
        account: sub,
        expiresAt: Date.now() + 60_000,
      }
    },
    async policy() {
      return { access: "policy-token", expiresAt: Date.now() + 60_000, origin: policyServer.url.origin }
    },
    async gateway(_grant, _url, init) {
      routed.push(new Headers(init.headers).get(HEADER_ORGANIZATIONID))
      return new Response(null, { status: 204 })
    },
  }
  const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
  const version = () => accountStoreVersion(dir, env)
  await run(async (store) => {
    store.verify(sub)
    await store.write({ phase: "active", grant, ...(stored && { policy: stored }) })
  })
  const window = (scope: OrganizationScope) => managedAccount(run, version, Date.now, 600_000, scope)
  const storedPolicy = () =>
    run(async (store) => {
      const record = await store.read()
      return record?.phase === "active" ? record.policy : "missing"
    })
  return {
    window,
    version,
    routed,
    faults,
    storedPolicy,
    async [Symbol.asyncDispose]() {
      policyServer.stop(true)
      await rm(root, { recursive: true, force: true })
    },
  }
}

const noBrowser = async () => {
  throw new Error("A window organization switch opened a browser")
}

test("the environment scopes a serve process to its window and names its starting organization", () => {
  const org = randomUUID()
  expect(organizationScope({ KILO_ORGANIZATION_SCOPE: "window", KILO_ORGANIZATION_ID: org.toUpperCase() })).toEqual({
    window: true,
    org,
  })
  expect(organizationScope({ KILO_ORGANIZATION_ID: "personal" })).toEqual({ window: false, org: null })
  expect(organizationScope({ KILO_ORGANIZATION_ID: "not-an-organization" })).toEqual({ window: false })
})

test("two windows on one sign-in run Personal and an organization at once without touching the shared store", async () => {
  const org = randomUUID()
  await using account = await sharedAccount(org, false)
  const initial = account.version()
  const personal = account.window({ window: true })
  const team = account.window({ window: true, org })

  const first = await personal.read()
  const second = await team.read()
  expect(organizationOf(first)).toBeNull()
  expect(organizationOf(second)).toBe(org)
  await personal.gateway(versionOf(first), "https://gateway.invalid/api/v1/models", {})
  await team.gateway(versionOf(second), "https://gateway.invalid/api/v1/models", {})
  expect(account.routed).toEqual([null, org])
  expect(await team.windowSelection(grant)).toEqual({ org, policy: { ...grant, org } })
  // The public version names the organization, so the two windows never share one.
  expect(versionOf(first)).not.toBe(versionOf(second))

  // Each window switches only itself; the shared selection and its version never move.
  expect(await personal.organization(org, noBrowser, AbortSignal.timeout(5_000))).toBe(true)
  expect(await team.organization(null, noBrowser, AbortSignal.timeout(5_000))).toBe(true)
  expect(organizationOf(await personal.read())).toBe(org)
  expect(organizationOf(await team.read())).toBeNull()
  expect(account.version()).toBe(initial)
  expect(await account.storedPolicy()).toBeUndefined()

  // Work evaluated under the window's earlier organization cannot dispatch under the new one.
  await rejects(personal.gateway(versionOf(first), "https://gateway.invalid/api/v1/models", {}), {
    reason: "inactive",
  })
  expect(account.routed).toEqual([null, org])
})

test("a transient account-context failure keeps the window's organization and fails closed until it resolves", async () => {
  const org = randomUUID()
  await using account = await sharedAccount(org, false)
  const team = account.window({ window: true, org })
  // One failed read for each of the three calls below.
  account.faults.transient = 3

  expect((await team.read()).state).toEqual({ state: "failed", reason: "unavailable" })
  // Managed policy never falls back to the stored Personal selection while the window's organization is unresolved.
  await rejects(team.windowSelection(grant), { reason: "unavailable" })
  await rejects(team.selectedOrganization(), { reason: "unavailable" })

  expect(organizationOf(await team.read())).toBe(org)
  expect(await team.windowSelection(grant)).toEqual({ org, policy: { ...grant, org } })
  expect(await team.selectedOrganization()).toBe(org)
})

test("an unresolved window organization reports the account read's own failure", async () => {
  const org = randomUUID()
  await using account = await sharedAccount(org, false)
  const team = account.window({ window: true, org })
  account.faults.transient = 1
  account.faults.reason = "account_busy"
  await rejects(team.selectedOrganization(), { reason: "account_busy" })
  expect(await team.selectedOrganization()).toBe(org)
})

test("a new window inherits the last confirmed window organization without changing the shared store or open windows", async () => {
  const org = randomUUID()
  await using account = await sharedAccount(org, false)
  const initial = account.version()
  const existing = account.window({ window: true })
  const switcher = account.window({ window: true })

  // Existing window starts on Personal before any window default exists.
  expect(organizationOf(await existing.read())).toBeNull()
  expect(organizationOf(await switcher.read())).toBeNull()

  // Switcher selects the organization in window scope: shared store version and policy stay untouched.
  expect(await switcher.organization(org, noBrowser, AbortSignal.timeout(5_000))).toBe(true)
  expect(account.version()).toBe(initial)
  expect(await account.storedPolicy()).toBeUndefined()

  // A new empty window (File -> New Window) inherits the account's default organization silently.
  const fresh = account.window({ window: true })
  expect(organizationOf(await fresh.read())).toBe(org)
  expect(await fresh.windowSelection(grant)).toEqual({ org, policy: { ...grant, org } })
  // An already-open window stays on Personal even after a forced reload; an explicit workspace choice overrides too.
  expect(organizationOf(await existing.read(false, true))).toBeNull()
  const personalOverride = account.window({ window: true, org: null })
  expect(organizationOf(await personalOverride.read())).toBeNull()

  // Switching a window back to Personal updates the default for subsequent new windows.
  expect(await switcher.organization(null, noBrowser, AbortSignal.timeout(5_000))).toBe(true)
  const afterPersonal = account.window({ window: true })
  expect(organizationOf(await afterPersonal.read())).toBeNull()
  // The earlier fresh window stays pinned on the organization it started with across a forced reload.
  expect(organizationOf(await fresh.read(false, true))).toBe(org)
})

test("explicit global Personal selection clears the window default and transient startup failures fail closed", async () => {
  const org = randomUUID()
  await using account = await sharedAccount(org, false)
  const switcher = account.window({ window: true })
  expect(await switcher.organization(org, noBrowser, AbortSignal.timeout(5_000))).toBe(true)

  // Transient initial read failure on a fresh window fails closed instead of classifying as Personal.
  const transient = account.window({ window: true })
  account.faults.transient = 2
  await rejects(transient.windowSelection(grant), { reason: "unavailable" })
  await rejects(transient.selectedOrganization(), { reason: "unavailable" })
  expect(await transient.selectedOrganization()).toBe(org)

  // A refused workspace override falls back cleanly to the stored selection without re-adopting window_default on reload.
  const refusedOverride = account.window({ window: true, org: randomUUID() })
  expect(organizationOf(await refusedOverride.read())).toBeNull()
  expect(organizationOf(await refusedOverride.read(false, true))).toBeNull()

  // An explicit global Personal selection (even when shared policy is already Personal) clears the window default.
  const cli = account.window({ window: false })
  expect(await cli.organization(null, noBrowser, AbortSignal.timeout(5_000))).toBe(true)
  const afterGlobalPersonal = account.window({ window: true })
  expect(organizationOf(await afterGlobalPersonal.read())).toBeNull()
})

test("window defaults in SQLite are subject-bound and cleared atomically on active publish or sign-out", async () => {
  const first = randomUUID()
  const second = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "kilo-window-default-"))
  const dir = join(root, "store")
  try {
    await withAccountStore(
      dir,
      env,
      async (store) => {
        store.verify(sub)
        await store.write({ phase: "active", grant })
        store.rememberWindowOrganization?.(sub, first)
        expect(store.windowOrganization?.(sub)).toEqual({ org: first })
        // A different subject never reads the prior account's default.
        expect(store.windowOrganization?.("other-subject")).toBeUndefined()
        // Any active publish (account replacement or global org switch) atomically clears window_default.
        store.verify(sub)
        await store.write({ phase: "active", grant })
        expect(store.windowOrganization?.(sub)).toBeUndefined()
        // Account switch drops any prior default too.
        store.rememberWindowOrganization?.(sub, second)
        store.verify("other-subject")
        await store.write({ phase: "active", grant: { ...grant, sub: "other-subject" } })
        expect(store.windowOrganization?.(sub)).toBeUndefined()
        expect(store.windowOrganization?.("other-subject")).toBeUndefined()
        // Sign-out clears the window default even when called again with no active handle.
        store.rememberWindowOrganization?.("other-subject", second)
        await store.clear()
        expect(store.windowOrganization?.("other-subject")).toBeUndefined()
        store.rememberWindowOrganization?.("other-subject", second)
        await store.clear()
        expect(store.windowOrganization?.("other-subject")).toBeUndefined()
      },
      fileCredentials(dir),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("a fresh window that signs in via start() resolves windowSelection() immediately without failing closed", async () => {
  const org = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "kilo-window-signin-"))
  const dir = join(root, "store")
  try {
    const oauth: AccountClient = {
      ...client(env, async () => {
        throw new Error("Unexpected issuer request")
      }),
      async acquire(_flow, _key, display) {
        display({ kind: "device", url: "https://issuer.invalid/device", code: "ABCD-1234", expiresAt: Date.now() + 60_000 })
        return grant
      },
      async status() {
        return true
      },
      async profile() {
        return { profile: { email: "window@example.invalid", name: null }, expiresAt: Date.now() + 60_000 }
      },
      async organizations() {
        return {
          state: {
            status: "available",
            hasPersonalAccount: true,
            organizations: [{ id: org, managed: false }],
            lockedOrganizationId: null,
          },
          profile: { email: "window@example.invalid", organizations: [{ id: org, name: "Team", role: "member" }] },
          account: sub,
          expiresAt: Date.now() + 60_000,
        }
      },
    }
    const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
    const fresh = managedAccount(run, () => accountStoreVersion(dir, env), Date.now, 600_000, { window: true })
    const challenge = await fresh.start("device")
    await fresh.complete(challenge.attemptID)
    expect(await fresh.windowSelection(grant)).toBeUndefined()
    expect(await fresh.selectedOrganization()).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("a locked account stays in its organization in every window, whatever the window remembered", async () => {
  const org = randomUUID()
  await using account = await sharedAccount(org, true, { ...grant, org })
  const personal = account.window({ window: true, org: null })
  const other = account.window({ window: true, org: randomUUID() })

  expect(organizationOf(await personal.read())).toBe(org)
  expect(organizationOf(await other.read())).toBe(org)
  await rejects(personal.organization(null, noBrowser, AbortSignal.timeout(5_000)), { reason: "organization_locked" })
  expect(organizationOf(await personal.read())).toBe(org)
  expect(await account.storedPolicy()).toEqual({ ...grant, org })
})

async function probeWithoutAccount(env: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "kilo-window-policy-"))
  try {
    const script = `
      import { Effect } from "effect"
      import { Auth } from "./src/auth"
      import { admit, resolve } from "./src/kilocode/permission/managed-context"
      import { TestConfig } from "./test/fixture/config"
      const auth = await Effect.runPromise(Auth.Service.pipe(Effect.provide(Auth.defaultLayer)))
      const state = await Effect.runPromise(resolve(auth, TestConfig.make()))
      const admitted = await Effect.runPromise(Effect.result(admit(auth, TestConfig.make())))
      console.log(JSON.stringify({
        state: { status: state.status, organization: state.organization, reason: state.reason },
        local: !!state.local,
        denied: admitted._tag === "Failure" ? { reason: admitted.failure.reason, message: admitted.failure.message } : null,
      }))
    `
    const base: Record<string, string | undefined> = {
      ...process.env,
      HOME: root,
      XDG_DATA_HOME: root,
      KILO_CLI_UTS_ENVIRONMENT: "development",
    }
    delete base.KILO_ORG_ID
    delete base.KILO_ORGANIZATION_ID
    delete base.KILO_ORGANIZATION_SCOPE
    const child = Bun.spawn([process.execPath, "--conditions=browser", "-e", script], {
      cwd: join(import.meta.dir, "../.."),
      env: { ...base, ...env },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    if (exit !== 0) throw new Error("Window policy probe failed: " + stderr)
    const line = stdout.trim().split("\n").at(-1)
    if (!line) throw new Error("Missing window policy probe output")
    return JSON.parse(line)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test.skipIf(process.platform === "win32")(
  "without an account, inherited and explicit personal window preferences allow local admission while organization scopes fail closed",
  async () => {
    const org = randomUUID()
    const scenarios: { env: Record<string, string>; personal: boolean }[] = [
      { env: {}, personal: true },
      { env: { KILO_ORGANIZATION_ID: "personal" }, personal: true },
      { env: { KILO_ORGANIZATION_ID: "personal", KILO_ORGANIZATION_SCOPE: "window" }, personal: true },
      { env: { KILO_ORG_ID: org, KILO_ORGANIZATION_ID: "personal" }, personal: false },
      { env: { KILO_ORGANIZATION_ID: org }, personal: false },
      { env: { KILO_ORGANIZATION_ID: org, KILO_ORGANIZATION_SCOPE: "window" }, personal: false },
    ]
    for (const scenario of scenarios) {
      const result = await probeWithoutAccount(scenario.env)
      if (scenario.personal) {
        expect(result).toEqual({ state: { status: "personal" }, local: false, denied: null })
      } else {
        expect(result).toMatchObject({
          state: { status: "unavailable", organization: org, reason: "unauthorized" },
          local: false,
          denied: { reason: "credential_rejected" },
        })
      }
    }
  },
  60_000,
)

test.skipIf(process.platform === "win32")(
  "policy-less organizationRequired record preserves organization_locked refusal even when KILO_ORG_ID override is set",
  async () => {
    const org = randomUUID()
    const root = await mkdtemp(join(tmpdir(), "kilo-org-req-override-"))
    try {
      const base: Record<string, string | undefined> = {
        ...process.env,
        HOME: root,
        XDG_DATA_HOME: root,
        KILO_CLI_UTS_ENVIRONMENT: "development",
        KILO_ORG_ID: org,
      }
      delete base.KILO_ORGANIZATION_ID
      delete base.KILO_ORGANIZATION_SCOPE
      const storeDir = accountLocation(process.platform, base, root).dir
      await withAccountStore(
        storeDir,
        "development",
        async (store) => {
          store.verify(grant.sub)
          await store.write({ phase: "active", grant, organizationRequired: "organization_locked" })
        },
        undefined,
        async () => ({ name: "file", factory: fileCredentials(storeDir) }),
      )
      const script = `
        import { Effect } from "effect"
        import { Auth } from "./src/auth"
        import { admit, resolve } from "./src/kilocode/permission/managed-context"
        import { TestConfig } from "./test/fixture/config"
        const auth = await Effect.runPromise(Auth.Service.pipe(Effect.provide(Auth.defaultLayer)))
        const state = await Effect.runPromise(resolve(auth, TestConfig.make()))
        const admitted = await Effect.runPromise(Effect.result(admit(auth, TestConfig.make())))
        console.log(JSON.stringify({
          state: { status: state.status, organization: state.organization, reason: state.reason },
          local: !!state.local,
          denied: admitted._tag === "Failure" ? { reason: admitted.failure.reason, message: admitted.failure.message } : null,
        }))
      `
      const child = Bun.spawn([process.execPath, "--conditions=browser", "-e", script], {
        cwd: join(import.meta.dir, "../.."),
        env: base,
        stdout: "pipe",
        stderr: "pipe",
      })
      const [exit, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      if (exit !== 0) throw new Error("org-required override probe failed: " + stderr)
      const result = JSON.parse(stdout.trim().split("\n").at(-1)!)
      expect(result).toMatchObject({
        state: { status: "unavailable", organization: org, reason: "unauthorized" },
        local: false,
        denied: { reason: "organization_locked" },
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  60_000,
)

test("a v7.9.0 policy-less record with personal_account_disabled restores its cached SSO organization across windows without browser consent", async () => {
  const org = randomUUID()
  const policySid = randomUUID()
  const dedicatedPolicy: PolicyGrant = {
    org,
    sub,
    sid: policySid,
    key,
    refresh:
      "kilo_rt_" +
      Buffer.from(policySid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url"),
  }
  const root = await mkdtemp(join(tmpdir(), "kilo-v790-upgrade-cached-"))
  const dir = join(root, "store")
  const routed: (string | null)[] = []
  const policyServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== `/api/organizations/${org}/policy/permission`) {
        return new Response(null, { status: 403 })
      }
      return Response.json(
        { schema_version: 2, organization_id: org, revision: 1, max_age_seconds: 60, managed: true, policy: {} },
        { headers: { etag: '"v790"' } },
      )
    },
  })
  try {
    const oauth: AccountClient = {
      ...client(env, async () => {
        throw new Error("Unexpected issuer request")
      }),
      async acquirePolicy() {
        throw new Error("Restoring a cached organization must not open a browser")
      },
      // Mirrors mandatory SSO: silent /token mint returns undefined, so only the cached grant can restore it.
      async silentPolicy() {
        return undefined
      },
      async status() {
        return true
      },
      async profile() {
        return { profile: { email: "upgrade@example.invalid", name: null }, expiresAt: Date.now() + 60_000 }
      },
      async organizations() {
        return {
          state: {
            status: "available",
            hasPersonalAccount: false,
            lockedOrganizationId: null,
            organizations: [{ id: org, managed: true }],
          },
          profile: { email: "upgrade@example.invalid", organizations: [{ id: org, name: "SSO Org", role: "member" }] },
          account: sub,
          expiresAt: Date.now() + 60_000,
        }
      },
      async policy(requested) {
        expect(requested.sid).toBe(policySid)
        return { access: "cached-policy-token", expiresAt: Date.now() + 60_000, origin: policyServer.url.origin }
      },
      async gateway(_grant, _url, init) {
        routed.push(new Headers(init.headers).get(HEADER_ORGANIZATIONID))
        return new Response(null, { status: 204 })
      },
    }
    const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
    const version = () => accountStoreVersion(dir, env)

    // Seed exact v7.9.0 state: active record with no policy and no organizationRequired, empty window_default,
    // and the previously authorized SSO org grant in policy_cache.
    await run(async (store) => {
      store.verify(sub)
      await store.write({ phase: "active", grant })
      await store.rememberPolicy(dedicatedPolicy)
      await store.cachePolicy(dedicatedPolicy)
    })
    const before = version()

    const win1 = managedAccount(run, version, Date.now, 600_000, { window: true })
    const win2 = managedAccount(run, version, Date.now, 600_000, { window: true })
    const cli = managedAccount(run, version, Date.now, 600_000, { window: false })

    const first = await win1.read()
    expect(organizationOf(first)).toBe(org)
    expect(version()).not.toBe(before)

    // Repair promoted the cached grant into record.policy, so other windows and standalone CLI inherit it too.
    const stored = await run(async (store) => store.read())
    expect(stored).toMatchObject({ phase: "active", policy: { org, sid: policySid } })
    expect(organizationOf(await win2.read())).toBe(org)
    expect(organizationOf(await cli.read())).toBe(org)

    await win1.gateway(versionOf(first), "https://gateway.invalid/api/v1/models", {})
    expect(routed).toEqual([org])
  } finally {
    policyServer.stop(true)
    await rm(root, { recursive: true, force: true })
  }
})

test("a v7.9.0 policy-less record with personal_account_disabled and no cached grant repairs to organizationRequired and promotes on window switch", async () => {
  const org = randomUUID()
  const policySid = randomUUID()
  const dedicatedPolicy: PolicyGrant = {
    org,
    sub,
    sid: policySid,
    key,
    refresh:
      "kilo_rt_" +
      Buffer.from(policySid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url"),
  }
  const root = await mkdtemp(join(tmpdir(), "kilo-v790-upgrade-empty-"))
  const dir = join(root, "store")
  const routed: (string | null)[] = []
  const policyServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== `/api/organizations/${org}/policy/permission`) {
        return new Response(null, { status: 403 })
      }
      return Response.json(
        { schema_version: 2, organization_id: org, revision: 1, max_age_seconds: 60, managed: true, policy: {} },
        { headers: { etag: '"v790-empty"' } },
      )
    },
  })
  try {
    const oauth: AccountClient = {
      ...client(env, async () => {
        throw new Error("Unexpected issuer request")
      }),
      async acquirePolicy(target, _account, _display, _open, _signal, commit) {
        expect(target).toBe(org)
        await commit(dedicatedPolicy, true)
        return dedicatedPolicy
      },
      async silentPolicy() {
        return undefined
      },
      async status() {
        return true
      },
      async profile() {
        return { profile: { email: "upgrade@example.invalid", name: null }, expiresAt: Date.now() + 60_000 }
      },
      async balance(_grant, _signal, _check, policy) {
        return policy
          ? { balance: 42, isDepleted: false, scope: "organization" }
          : { balance: 0, isDepleted: true, scope: "personal" }
      },
      async organizations() {
        return {
          state: {
            status: "available",
            hasPersonalAccount: false,
            lockedOrganizationId: null,
            organizations: [{ id: org, managed: true }],
          },
          profile: { email: "upgrade@example.invalid", organizations: [{ id: org, name: "SSO Org", role: "member" }] },
          account: sub,
          expiresAt: Date.now() + 60_000,
        }
      },
      async policy() {
        return { access: "policy-token", expiresAt: Date.now() + 60_000, origin: policyServer.url.origin }
      },
      async gateway(_grant, _url, init) {
        routed.push(new Headers(init.headers).get(HEADER_ORGANIZATIONID))
        return new Response(null, { status: 204 })
      },
    }
    const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
    const version = () => accountStoreVersion(dir, env)

    await run(async (store) => {
      store.verify(sub)
      await store.write({ phase: "active", grant })
    })

    const win1 = managedAccount(run, version, Date.now, 600_000, { window: true })
    const win2 = managedAccount(run, version, Date.now, 600_000, { window: true })

    // win2 reads before repair (latches startupDefault on the pre-repair version).
    expect(organizationOf(await win2.read())).toBeNull()

    // profile() repairs the policy-less record into fail-closed organizationRequired.
    const prof = await win1.profile(false, AbortSignal.timeout(5_000))
    expect("profile" in prof).toBe(true)
    if ("profile" in prof) {
      expect(prof.organization).toBeUndefined()
      expect(prof.balance).toBeUndefined()
    }
    expect(await run(async (store) => store.read())).toMatchObject({
      phase: "active",
      organizationRequired: "personal_account_disabled",
    })
    const gated = await win1.read()
    await rejects(win1.gateway(versionOf(gated), "https://gateway.invalid/api/v1/models", {}), {
      reason: "organization_access_blocked",
    })

    // Authorizing the org in win1 promotes record.policy and unblocks both win1 and already-open win2.
    expect(await win1.organization(org, async () => {}, AbortSignal.timeout(5_000))).toBe(true)
    expect(await run(async (store) => store.read())).toMatchObject({ phase: "active", policy: { org, sid: policySid } })
    const afterWin2 = await win2.read()
    expect(organizationOf(afterWin2)).toBe(org)
    await win2.gateway(versionOf(afterWin2), "https://gateway.invalid/api/v1/models", {})
    expect(routed).toEqual([org])
  } finally {
    policyServer.stop(true)
    await rm(root, { recursive: true, force: true })
  }
})

test("a window switch on a v7.9.0 policy-less record promotes record.policy for already-open windows when Personal is disabled", async () => {
  const org = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "kilo-v790-window-promote-"))
  const dir = join(root, "store")
  const policyServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== `/api/organizations/${org}/policy/permission`) {
        return new Response(null, { status: 403 })
      }
      return Response.json(
        { schema_version: 2, organization_id: org, revision: 1, max_age_seconds: 60, managed: true, policy: {} },
        { headers: { etag: '"promote"' } },
      )
    },
  })
  try {
    const oauth: AccountClient = {
      ...client(env, async () => {
        throw new Error("Unexpected issuer request")
      }),
      async silentPolicy(target, account) {
        return { ...account, org: target }
      },
      async status() {
        return true
      },
      async profile() {
        return { profile: { email: "promote@example.invalid", name: null }, expiresAt: Date.now() + 60_000 }
      },
      async organizations() {
        return {
          state: {
            status: "available",
            hasPersonalAccount: false,
            lockedOrganizationId: null,
            organizations: [{ id: org, managed: true }],
          },
          profile: { email: "promote@example.invalid", organizations: [{ id: org, name: "Org", role: "member" }] },
          account: sub,
          expiresAt: Date.now() + 60_000,
        }
      },
      async policy() {
        return { access: "policy-token", expiresAt: Date.now() + 60_000, origin: policyServer.url.origin }
      },
    }
    const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
    const version = () => accountStoreVersion(dir, env)
    await run(async (store) => {
      store.verify(sub)
      await store.write({ phase: "active", grant })
    })

    const win1 = managedAccount(run, version, Date.now, 600_000, { window: true })
    const win2 = managedAccount(run, version, Date.now, 600_000, { window: true })
    expect(organizationOf(await win2.read())).toBeNull()

    expect(await win1.organization(org, noBrowser, AbortSignal.timeout(5_000))).toBe(true)
    expect(await run(async (store) => store.read())).toMatchObject({ phase: "active", policy: { org } })
    expect(organizationOf(await win2.read())).toBe(org)
  } finally {
    policyServer.stop(true)
    await rm(root, { recursive: true, force: true })
  }
})

test("a Personal-allowed account with a cached organization stays on Personal when record.policy is unset", async () => {
  const org = randomUUID()
  const policySid = randomUUID()
  const dedicatedPolicy: PolicyGrant = {
    org,
    sub,
    sid: policySid,
    key,
    refresh:
      "kilo_rt_" +
      Buffer.from(policySid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url"),
  }
  const root = await mkdtemp(join(tmpdir(), "kilo-personal-cached-org-"))
  const dir = join(root, "store")
  try {
    const oauth: AccountClient = {
      ...client(env, async () => {
        throw new Error("Unexpected issuer request")
      }),
      async status() {
        return true
      },
      async profile() {
        return { profile: { email: "personal@example.invalid", name: null }, expiresAt: Date.now() + 60_000 }
      },
      async organizations() {
        return {
          state: {
            status: "available",
            hasPersonalAccount: true,
            lockedOrganizationId: null,
            organizations: [{ id: org, managed: true }],
          },
          profile: { email: "personal@example.invalid", organizations: [{ id: org, name: "Team", role: "member" }] },
          account: sub,
          expiresAt: Date.now() + 60_000,
        }
      },
    }
    const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
    const version = () => accountStoreVersion(dir, env)
    await run(async (store) => {
      store.verify(sub)
      await store.write({ phase: "active", grant })
      await store.rememberPolicy(dedicatedPolicy)
      await store.cachePolicy(dedicatedPolicy)
    })
    const initial = version()
    const win = managedAccount(run, version, Date.now, 600_000, { window: true })
    expect(organizationOf(await win.read())).toBeNull()
    expect(version()).toBe(initial)
    expect(await run(async (store) => store.read())).toEqual({ phase: "active", grant })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("a window with its own resolved organization is not blocked by an unhealthy cached organization during load()", async () => {
  const brokenOrg = randomUUID()
  const liveOrg = randomUUID()
  const brokenSid = randomUUID()
  const brokenPolicy: PolicyGrant = {
    org: brokenOrg,
    sub,
    sid: brokenSid,
    key,
    refresh:
      "kilo_rt_" +
      Buffer.from(brokenSid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url"),
  }
  const root = await mkdtemp(join(tmpdir(), "kilo-v790-healthy-window-"))
  const dir = join(root, "store")
  const routed: (string | null)[] = []
  const policyServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      if (path === `/api/organizations/${liveOrg}/policy/permission`) {
        return Response.json(
          { schema_version: 2, organization_id: liveOrg, revision: 1, max_age_seconds: 60, managed: true, policy: {} },
          { headers: { etag: '"live"' } },
        )
      }
      return new Response(null, { status: 503 })
    },
  })
  try {
    const oauth: AccountClient = {
      ...client(env, async () => {
        throw new Error("Unexpected issuer request")
      }),
      async silentPolicy(target, account) {
        return target === liveOrg ? { ...account, org: target } : undefined
      },
      async status() {
        return true
      },
      async profile() {
        return { profile: { email: "healthy@example.invalid", name: null }, expiresAt: Date.now() + 60_000 }
      },
      async organizations() {
        return {
          state: {
            status: "available",
            hasPersonalAccount: false,
            lockedOrganizationId: null,
            organizations: [
              { id: brokenOrg, managed: true },
              { id: liveOrg, managed: true },
            ],
          },
          profile: {
            email: "healthy@example.invalid",
            organizations: [
              { id: brokenOrg, name: "Broken", role: "member" },
              { id: liveOrg, name: "Live", role: "member" },
            ],
          },
          account: sub,
          expiresAt: Date.now() + 60_000,
        }
      },
      async policy(requested) {
        if (requested.org === brokenOrg) throw new AccountError("Temporary policy outage", "unavailable")
        return { access: "live-token", expiresAt: Date.now() + 60_000, origin: policyServer.url.origin }
      },
      async gateway(_grant, _url, init) {
        routed.push(new Headers(init.headers).get(HEADER_ORGANIZATIONID))
        return new Response(null, { status: 204 })
      },
    }
    const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
    const version = () => accountStoreVersion(dir, env)
    await run(async (store) => {
      store.verify(sub)
      await store.write({ phase: "active", grant })
      await store.rememberPolicy(brokenPolicy)
      await store.cachePolicy(brokenPolicy)
    })

    const liveWindow = managedAccount(run, version, Date.now, 600_000, { window: true, org: liveOrg })
    const read = await liveWindow.read(false, true)
    expect(organizationOf(read)).toBe(liveOrg)
    await liveWindow.gateway(versionOf(read), "https://gateway.invalid/api/v1/models", {})
    expect(routed).toEqual([liveOrg])
  } finally {
    policyServer.stop(true)
    await rm(root, { recursive: true, force: true })
  }
})

test("repair prefers window_default over a stale cached SSO org instead of blocking with organizationRequired", async () => {
  const staleOrg = randomUUID()
  const windowOrg = randomUUID()
  const staleSid = randomUUID()
  const stalePolicy: PolicyGrant = {
    org: staleOrg,
    sub,
    sid: staleSid,
    key,
    refresh:
      "kilo_rt_" +
      Buffer.from(staleSid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url"),
  }
  const root = await mkdtemp(join(tmpdir(), "kilo-v790-window-default-pref-"))
  const dir = join(root, "store")
  const policyServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === `/api/organizations/${windowOrg}/policy/permission`) {
        return Response.json(
          {
            schema_version: 2,
            organization_id: windowOrg,
            revision: 1,
            max_age_seconds: 60,
            managed: true,
            policy: {},
          },
          { headers: { etag: '"win-org"' } },
        )
      }
      return new Response(null, { status: 403 })
    },
  })
  try {
    const oauth: AccountClient = {
      ...client(env, async () => {
        throw new Error("Unexpected issuer request")
      }),
      async silentPolicy(target, account) {
        return target === windowOrg ? { ...account, org: target } : undefined
      },
      async status() {
        return true
      },
      async profile() {
        return { profile: { email: "multi@example.invalid", name: null }, expiresAt: Date.now() + 60_000 }
      },
      async organizations() {
        return {
          state: {
            status: "available",
            hasPersonalAccount: false,
            lockedOrganizationId: null,
            organizations: [
              { id: staleOrg, managed: true },
              { id: windowOrg, managed: true },
            ],
          },
          profile: {
            email: "multi@example.invalid",
            organizations: [
              { id: staleOrg, name: "Stale SSO", role: "member" },
              { id: windowOrg, name: "Silent Team", role: "member" },
            ],
          },
          account: sub,
          expiresAt: Date.now() + 60_000,
        }
      },
      async policy(requested) {
        if (requested.sid === staleSid) throw new AccountError("Grant inactive", "inactive")
        return { access: "win-token", expiresAt: Date.now() + 60_000, origin: policyServer.url.origin }
      },
    }
    const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
    const version = () => accountStoreVersion(dir, env)
    await run(async (store) => {
      store.verify(sub)
      await store.write({ phase: "active", grant })
      await store.rememberPolicy(stalePolicy)
      await store.cachePolicy(stalePolicy)
      store.rememberWindowOrganization(sub, windowOrg)
    })

    // Standalone CLI (not window-scoped) repairs via load() and must promote window_default (windowOrg),
    // not fall into organizationRequired because staleOrg needed SSO consent.
    const cli = managedAccount(run, version, Date.now, 600_000, { window: false })
    expect(organizationOf(await cli.read(false, true))).toBe(windowOrg)
    expect(await run(async (store) => store.read())).toMatchObject({ phase: "active", policy: { org: windowOrg } })
  } finally {
    policyServer.stop(true)
    await rm(root, { recursive: true, force: true })
  }
})

test("repairRequiredOrganization enforces version/subject fences, handles access_blocked locks, and falls through stale cached grants", async () => {
  const org = randomUUID()
  const staleSid = randomUUID()
  const stalePolicy: PolicyGrant = {
    org,
    sub,
    sid: staleSid,
    key,
    refresh:
      "kilo_rt_" +
      Buffer.from(staleSid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url"),
  }
  const root = await mkdtemp(join(tmpdir(), "kilo-v790-repair-guards-"))
  const dir = join(root, "store")
  try {
    const oauth: AccountClient = {
      ...client(env, async () => {
        throw new Error("Unexpected issuer request")
      }),
      async silentPolicy() {
        return undefined
      },
      async status() {
        return true
      },
      async profile() {
        return { profile: { email: "guards@example.invalid", name: null }, expiresAt: Date.now() + 60_000 }
      },
      async policy() {
        throw new AccountError("Grant inactive", "inactive")
      },
      async organizations() {
        return {
          state: {
            status: "available",
            hasPersonalAccount: false,
            lockedOrganizationId: null,
            organizations: [{ id: org, managed: true }],
          },
          profile: { email: "guards@example.invalid", organizations: [{ id: org, name: "SSO", role: "member" }] },
          account: sub,
          expiresAt: Date.now() + 60_000,
        }
      },
    }
    const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
    const version = () => accountStoreVersion(dir, env)

    // 1. Stale cached grant is evicted and repair falls through to organizationRequired.
    await run(async (store) => {
      store.verify(sub)
      await store.write({ phase: "active", grant })
      await store.rememberPolicy(stalePolicy)
      await store.cachePolicy(stalePolicy)
    })
    const v1 = version()
    if (!v1) throw new Error("expected active store version")
    const ctx = await oauth.organizations(grant, AbortSignal.timeout(5_000), true)
    const staleResult = await repairRequiredOrganization(run, oauth, v1, grant, ctx, AbortSignal.timeout(5_000), org)
    expect(staleResult).toMatchObject({ status: "repaired", organizationRequired: "personal_account_disabled" })
    expect(await run(async (store) => store.cachedPolicy(org, grant))).toBeUndefined()

    // 2. Stale expectedVersion fence returns unchanged without overwriting a newer store state (e.g. logout/switch).
    const fenced = await repairRequiredOrganization(run, oauth, v1, grant, ctx, AbortSignal.timeout(5_000))
    expect(fenced).toEqual({ status: "unchanged" })

    // 3. Matching expectedVersion with a different grant sid returns unchanged without writing.
    await run(async (store) => {
      store.verify(sub)
      await store.write({ phase: "active", grant })
    })
    const v2 = version()
    if (!v2) throw new Error("expected active store version")
    const wrongSid = await repairRequiredOrganization(
      run,
      oauth,
      v2,
      { ...grant, sid: randomUUID() },
      ctx,
      AbortSignal.timeout(5_000),
    )
    expect(wrongSid).toEqual({ status: "unchanged" })
    expect(await run(async (store) => store.read())).toEqual({ phase: "active", grant })

    // 4. Locked organization with access_blocked persists organization_locked without calling silentPolicy.
    const blockedCtx = {
      state: {
        status: "available" as const,
        hasPersonalAccount: false,
        lockedOrganizationId: org,
        lockedOrganization: { name: "Blocked", status: "access_blocked" as const },
        organizations: [{ id: org, managed: true }],
      },
      profile: { email: "guards@example.invalid", organizations: [] },
      account: sub,
      expiresAt: Date.now() + 60_000,
    }
    const blocked = await repairRequiredOrganization(run, oauth, v2, grant, blockedCtx, AbortSignal.timeout(5_000))
    expect(blocked).toMatchObject({ status: "repaired", organizationRequired: "organization_locked" })
    expect(await run(async (store) => store.read())).toMatchObject({
      phase: "active",
      organizationRequired: "organization_locked",
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("repair preserves window_default on a transient policy error instead of promoting a lower-priority org", async () => {
  const windowOrg = randomUUID()
  const fallbackOrg = randomUUID()
  const fallbackSid = randomUUID()
  const fallbackPolicy: PolicyGrant = {
    org: fallbackOrg,
    sub,
    sid: fallbackSid,
    key,
    refresh:
      "kilo_rt_" +
      Buffer.from(fallbackSid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url"),
  }
  const root = await mkdtemp(join(tmpdir(), "kilo-v790-window-default-transient-"))
  const dir = join(root, "store")
  const policyServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === `/api/organizations/${fallbackOrg}/policy/permission`) {
        return Response.json(
          {
            schema_version: 2,
            organization_id: fallbackOrg,
            revision: 1,
            max_age_seconds: 60,
            managed: true,
            policy: {},
          },
          { headers: { etag: '"fb"' } },
        )
      }
      return new Response(null, { status: 503 })
    },
  })
  try {
    const oauth: AccountClient = {
      ...client(env, async () => {
        throw new Error("Unexpected issuer request")
      }),
      async silentPolicy(target, account) {
        return { ...account, org: target }
      },
      async status() {
        return true
      },
      async profile() {
        return { profile: { email: "transient@example.invalid", name: null }, expiresAt: Date.now() + 60_000 }
      },
      async policy() {
        return { access: "tok", expiresAt: Date.now() + 60_000, origin: policyServer.url.origin }
      },
      async organizations() {
        return {
          state: {
            status: "available",
            hasPersonalAccount: false,
            lockedOrganizationId: null,
            organizations: [
              { id: windowOrg, managed: true },
              { id: fallbackOrg, managed: true },
            ],
          },
          profile: {
            email: "transient@example.invalid",
            defaultOrganizationId: fallbackOrg,
            organizations: [
              { id: windowOrg, name: "Preferred Window Org", role: "member" },
              { id: fallbackOrg, name: "Fallback Org", role: "member" },
            ],
          },
          account: sub,
          expiresAt: Date.now() + 60_000,
        }
      },
    }
    const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
    const version = () => accountStoreVersion(dir, env)
    await run(async (store) => {
      store.verify(sub)
      await store.write({ phase: "active", grant })
      await store.rememberPolicy(fallbackPolicy)
      await store.cachePolicy(fallbackPolicy)
      store.rememberWindowOrganization(sub, windowOrg)
    })
    const v = version()
    if (!v) throw new Error("expected active store version")
    const ctx = await oauth.organizations(grant, AbortSignal.timeout(5_000), true)
    await expect(repairRequiredOrganization(run, oauth, v, grant, ctx, AbortSignal.timeout(5_000))).rejects.toThrow()
    // window_default must remain intact and record.policy must stay unset until windowOrg recovers.
    expect(await run(async (store) => store.read())).toEqual({ phase: "active", grant })
    expect(await run(async (store) => store.windowOrganization(sub))).toEqual({ org: windowOrg })
  } finally {
    void policyServer.stop(true)
    await rm(root, { recursive: true, force: true })
  }
})

test("window switch promotes record.policy when Personal becomes disabled between cached read and post-consent verification", async () => {
  const org = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "kilo-v790-post-consent-promote-"))
  const dir = join(root, "store")
  const policyServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json(
        { schema_version: 2, organization_id: org, revision: 1, max_age_seconds: 60, managed: true, policy: {} },
        { headers: { etag: '"org"' } },
      )
    },
  })
  let personalAllowed = true
  let cachedPersonalAllowed = true
  try {
    const oauth: AccountClient = {
      ...client(env, async () => {
        throw new Error("Unexpected issuer request")
      }),
      async silentPolicy(target, account) {
        // Simulate Personal being disabled while org selection/consent is in flight.
        personalAllowed = false
        return { ...account, org: target }
      },
      async status() {
        return true
      },
      async profile() {
        return { profile: { email: "flip@example.invalid", name: null }, expiresAt: Date.now() + 60_000 }
      },
      async policy() {
        return { access: "tok", expiresAt: Date.now() + 60_000, origin: policyServer.url.origin }
      },
      async organizations(_grant, _signal, refresh) {
        // Model real client caching: refresh=true refreshes the cached context; refresh=false returns cached state.
        if (refresh) cachedPersonalAllowed = personalAllowed
        return {
          state: {
            status: "available",
            hasPersonalAccount: cachedPersonalAllowed,
            lockedOrganizationId: null,
            organizations: [{ id: org, managed: true }],
          },
          profile: {
            email: "flip@example.invalid",
            organizations: [{ id: org, name: "Org", role: "member" }],
          },
          account: sub,
          expiresAt: Date.now() + 60_000,
        }
      },
    }
    const run: LocalAccount = (use) => withAccountStore(dir, env, (store) => use(store, oauth), fileCredentials(dir))
    const version = () => accountStoreVersion(dir, env)
    await run(async (store) => {
      store.verify(sub)
      await store.write({ phase: "active", grant })
    })
    const win = managedAccount(run, version, Date.now, 600_000, { window: true })
    const initial = await win.read(false, true)
    expect(organizationOf(initial)).toBeNull()
    const switched = await win.startOrganization(org, "auto", async () => undefined, AbortSignal.timeout(5_000))
    expect(switched).toEqual({ status: "completed" })
    // Even though Personal was allowed before silentPolicy/consent ran, post-consent verification saw Personal
    // disabled and promoted record.policy so other windows inherit the required organization.
    expect(await run(async (store) => store.read())).toMatchObject({ phase: "active", policy: { org } })
  } finally {
    void policyServer.stop(true)
    await rm(root, { recursive: true, force: true })
  }
})
