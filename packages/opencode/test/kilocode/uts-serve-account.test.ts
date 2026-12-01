import { expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { managedAccount } from "../../src/kilocode/account/serve"
import { accountStoreVersion, withAccountStore, type AccountStore } from "../../src/kilocode/account/store"
import { AccountError, type AccountClient, type ValidatedProfile } from "../../src/kilocode/account/uts"

const sid = randomUUID()
const refresh = "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
const grant = { sub: "fixture-subject", sid, refresh, key: "fixture-key" }
const profile = { email: "fixture@example.invalid", name: "Fixture" }
const signedIn = { state: "signed_in", displayName: "Fixture" } as const

function fixture() {
  const issued = Promise.withResolvers<typeof grant>()
  const events: string[] = []
  const faults = { locked: false, revoke: false, write: undefined as string | undefined, clear: false }
  const counts = { read: 0, status: 0, profile: 0, balance: 0 }
  const clock = { now: 0 }
  const storeState = { held: false, record: undefined as Awaited<ReturnType<AccountStore["read"]>>, version: null as string | null }
  const store: AccountStore = {
    version: () => storeState.version,
    async read() { counts.read++; return storeState.record },
    async write(value, signal) {
      signal?.throwIfAborted()
      if (faults.write === value.phase) throw new AccountError("private keyring diagnostic", "store_unavailable")
      events.push(value.phase)
      storeState.record = value
      storeState.version = randomUUID()
    },
    async clear() {
      if (faults.clear) throw new Error("private deletion diagnostic")
      storeState.record = undefined
      storeState.version = null
    },
  }
  const issuer: AccountClient = {
    async acquire(flow, _key, display) {
      events.push(flow)
      display(flow === "device"
        ? { kind: "device", url: "http://localhost:8800/device", code: "BCDF-GHJK" }
        : { kind: "browser", url: "http://localhost:8800/authorize" })
      return issued.promise
    },
    async revoke(value) {
      expect(value).toBe(refresh)
      events.push("revoke")
      if (faults.revoke) throw new Error("private issuer diagnostic")
    },
    async status() { expect(storeState.held).toBe(false); counts.status++; return true },
    async profile() { counts.profile++; return { profile, expiresAt: clock.now + 100 } },
    async balance() { expect(storeState.held).toBe(false); counts.balance++; return { balance: 17, isDepleted: false } },
  }
  const create = () => managedAccount(async (run) => {
    if (faults.locked || storeState.held) throw new AccountError("private lock location", "account_busy")
    storeState.held = true
    try { return await run(store, issuer) } finally { storeState.held = false }
  }, store.version, () => clock.now)
  return { account: create(), create, issued, events, faults, store, storeState, issuer, counts, clock }
}

test("refuses concurrent enrollment and correlates authorize, callback, and cancellation", async () => {
  const { account, issued, events } = fixture()
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
  const challenge = await account.start("device")
  expect(challenge).toEqual({
    attemptID: expect.stringMatching(/^[0-9a-f-]{36}$/), url: "http://localhost:8800/device", method: "auto",
    instructions: "Open URL and enter code: BCDF-GHJK",
  })
  await expect(account.start("loopback")).rejects.toMatchObject({ reason: "sign_in_in_progress" })
  await expect(account.complete(randomUUID())).rejects.toMatchObject({ reason: "invalid_request" })
  await expect(account.cancelEnrollment(randomUUID())).rejects.toMatchObject({ reason: "invalid_request" })
  const completed = account.complete(challenge.attemptID)
  expect(await account.read()).toEqual({ state: { state: "pending" } })
  issued.resolve(grant)
  await completed
  await account.cancelEnrollment(challenge.attemptID)
  expect(await account.read(true)).toEqual({ state: signedIn, profile, balance: 17 })
  await account.logout()
  expect(events).toEqual(["enrolling", "device", "verifying", "active", "revoking", "revoke"])
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
})

test("keeps durable verifying state while the profile is held and revokes it after restart", async () => {
  const { account, create, issued, issuer, store, storeState, events } = fixture()
  const entered = Promise.withResolvers<void>()
  const held = Promise.withResolvers<ValidatedProfile>()
  issuer.profile = async () => { entered.resolve(); return held.promise }
  const challenge = await account.start("device")
  const callback = account.complete(challenge.attemptID).catch((error: unknown) => error)
  issued.resolve(grant)
  await entered.promise
  const durable = await store.read()
  expect(durable).toEqual({ phase: "verifying", grant })
  const restarted = fixture()
  await restarted.store.write({ phase: "verifying", grant })
  expect(await restarted.account.read()).toEqual({ state: { state: "failed", reason: "revocation_pending" } })
  await expect(restarted.account.complete(challenge.attemptID)).rejects.toMatchObject({ reason: "invalid_request" })
  await restarted.account.logout()
  expect(restarted.events).toEqual(["verifying", "revoking", "revoke"])
  expect(await restarted.store.read()).toBeUndefined()
  expect(storeState.held).toBe(true)
  expect(await create().read()).toEqual({ state: { state: "failed", reason: "account_busy" } })
  const cancel = account.cancelEnrollment(challenge.attemptID)
  held.resolve({ profile, expiresAt: 100 })
  await cancel
  expect(await callback).toMatchObject({ reason: "cancelled" })
  expect(events).toEqual(["enrolling", "device", "verifying", "revoking", "revoke"])
})

test("cannot acknowledge an old callback after a new attempt or read a different grant under its receipt", async () => {
  const { account, issued } = fixture()
  const first = await account.start("device")
  const stale = account.complete(first.attemptID).catch((error: unknown) => error)
  const cancel = account.cancelEnrollment(first.attemptID)
  issued.resolve(grant)
  await cancel
  expect(await stale).toMatchObject({ reason: "cancelled" })
  const second = await account.start("loopback")
  expect(second.attemptID).not.toBe(first.attemptID)
  await expect(account.complete(first.attemptID)).rejects.toMatchObject({ reason: "invalid_request" })
  await expect(account.cancelEnrollment(first.attemptID)).rejects.toMatchObject({ reason: "invalid_request" })
  await account.complete(second.attemptID)
  expect((await account.read()).state).toEqual(signedIn)
})

test("hot status skips keyring and issuer until expiry or another process changes metadata", async () => {
  const { account, create, issued, counts, clock } = fixture()
  const challenge = await account.start("device")
  issued.resolve(grant)
  await account.complete(challenge.attemptID)
  expect(counts).toEqual({ read: 1, status: 0, profile: 1, balance: 0 })
  await Promise.all(Array.from({ length: 20 }, async () => expect((await account.read()).state).toEqual(signedIn)))
  await account.read(true)
  expect(counts).toEqual({ read: 1, status: 0, profile: 1, balance: 1 })
  clock.now = 100
  await Promise.all(Array.from({ length: 5 }, async () => expect((await account.read()).state).toEqual(signedIn)))
  expect(counts).toEqual({ read: 2, status: 1, profile: 2, balance: 1 })
  await create().logout()
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
  await expect(account.complete(challenge.attemptID)).rejects.toMatchObject({ reason: "cancelled" })
})

test("held balance cannot delay logout or return a stale profile after it", async () => {
  const { account, issued, issuer } = fixture()
  const challenge = await account.start("device")
  issued.resolve(grant)
  await account.complete(challenge.attemptID)
  const entered = Promise.withResolvers<void>()
  const held = Promise.withResolvers<{ balance: number; isDepleted: boolean }>()
  issuer.balance = async () => { entered.resolve(); return held.promise }
  const reading = account.read(true)
  await entered.promise
  await account.logout()
  held.resolve({ balance: 17, isDepleted: false })
  expect(await reading).toEqual({ state: { state: "signed_out" } })
})

test("lock, store and revoke failure stay typed and do not lose the durable grant", async () => {
  const { account, issued, events, faults, store } = fixture()
  faults.locked = true
  await expect(account.start("device")).rejects.toMatchObject({ reason: "account_busy" })
  faults.locked = false
  faults.write = "enrolling"
  await expect(account.start("device")).rejects.toMatchObject({ reason: "store_unavailable" })
  expect(events).toEqual([])
  faults.write = undefined
  const challenge = await account.start("device")
  issued.resolve(grant)
  await account.complete(challenge.attemptID)
  faults.write = "revoking"
  await expect(account.logout()).rejects.toMatchObject({ reason: "store_unavailable" })
  expect(events).not.toContain("revoke")
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "store_unavailable" } })
  faults.write = undefined
  faults.revoke = true
  await expect(account.logout()).rejects.toMatchObject({ reason: "revocation_pending" })
  expect(await store.read()).toEqual({ phase: "revoking", refresh })
  faults.revoke = false
  await account.logout()
  expect(events.filter((event) => event === "revoke")).toHaveLength(2)
})

test("SQLite retains the revoking pointer until native deletion is confirmed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kilo-uts-deletion-"))
  const values = new Map<string, string>()
  let refuseDelete = true
  const native = (_env: string, handle: string) => ({
    async read() { return values.get(handle) },
    async write(value: string) { values.set(handle, value) },
    async clear() {
      if (refuseDelete) throw new Error("private deletion diagnostic")
      return values.delete(handle)
    },
  })
  try {
    await withAccountStore(dir, "development", (store) => store.write({ phase: "revoking", refresh }), native)
    const version = accountStoreVersion(dir, "development")
    expect(version).not.toBeNull()
    await expect(withAccountStore(dir, "development", (store) => store.clear(), native)).rejects.toThrow()
    expect(accountStoreVersion(dir, "development")).toBe(version)
    const restarted = await withAccountStore(dir, "development", (store) => store.read(), native)
    expect(restarted).toEqual({ phase: "revoking", refresh })
    refuseDelete = false
    await withAccountStore(dir, "development", (store) => store.clear(), native)
    expect(accountStoreVersion(dir, "development")).toBeNull()
    expect(values.size).toBe(0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
