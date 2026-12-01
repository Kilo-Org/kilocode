import { expect, test } from "bun:test"
import { managedAccount } from "../../src/kilocode/account/serve"
import type { AccountStore } from "../../src/kilocode/account/store"
import { AccountError, type AccountClient } from "../../src/kilocode/account/uts"

const grant = { sub: "fake-subject", sid: "fake-grant", refresh: "fake-refresh", key: "fake-key" }
const profile = { email: "fixture@example.invalid", name: "Fixture" }

function fixture() {
  const issued = Promise.withResolvers<typeof grant>()
  const events: string[] = []
  let record: Awaited<ReturnType<AccountStore["read"]>>
  let lock = false
  let unavailable = false
  let revokeFails = false
  const store: AccountStore = {
    async read() { return record },
    async write(value, signal) {
      signal?.throwIfAborted()
      if (unavailable) throw new AccountError("credential diagnostic must remain private", "store_unavailable")
      events.push(value.phase)
      record = value
    },
    async clear() { record = undefined },
  }
  const issuer: AccountClient = {
    async acquire(flow, _key, display) {
      events.push(flow)
      display(flow === "device"
        ? { kind: "device", url: "http://localhost:8800/device", code: "BCDF-GHJK" }
        : { kind: "browser", url: "http://localhost:8800/authorize" })
      return issued.promise
    },
    async revoke() {
      events.push("revoke")
      if (revokeFails) throw new Error(`issuer rejected ${grant.refresh}`)
    },
    async status() { return true },
    async profile() { return profile },
    async balance() { return { balance: 17, isDepleted: false } },
  }
  const account = managedAccount(async (run) => {
    if (lock) throw new AccountError("private lock location", "account_busy")
    return run(store, issuer)
  })
  return {
    account, issued, events,
    setLock: (value: boolean) => { lock = value },
    setUnavailable: (value: boolean) => { unavailable = value },
    setRevokeFails: (value: boolean) => { revokeFails = value },
  }
}

test("projects the existing device instructions and waits for personal completion", async () => {
  const { account, issued, events } = fixture()
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
  expect(await account.start("device")).toEqual({
    url: "http://localhost:8800/device",
    method: "auto",
    instructions: "Open URL and enter code: BCDF-GHJK",
  })
  const completed = account.complete()
  expect(await account.read()).toEqual({ state: { state: "pending" } })
  issued.resolve(grant)
  await completed
  expect(await account.read(true)).toEqual({ state: { state: "signed_in", displayName: "Fixture" }, profile, balance: 17 })
  await account.logout()
  expect(events).toEqual(["enrolling", "device", "active", "revoking", "revoke"])
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
})

test("keeps a failed revoke non-active and retries only the managed grant", async () => {
  const { account, issued, events, setRevokeFails } = fixture()
  await account.start("device")
  issued.resolve(grant)
  await account.complete()
  setRevokeFails(true)
  await expect(account.logout()).rejects.toMatchObject({ reason: "revocation_pending" })
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "revocation_pending" } })
  await expect(account.start("device")).rejects.toMatchObject({ reason: "revocation_pending" })
  setRevokeFails(false)
  await account.logout()
  expect(events.filter((event) => event === "revoke")).toHaveLength(2)
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
})

test("logout cannot acknowledge or publish a completion that arrives after cancellation", async () => {
  const { account, issued, events } = fixture()
  expect(await account.start("loopback")).toEqual({
    url: "http://localhost:8800/authorize", method: "auto", instructions: "Open URL to sign in to your Kilo account.",
  })
  const callback = account.complete().catch((error: unknown) => error)
  const logout = account.logout()
  issued.resolve(grant)
  expect(await callback).toMatchObject({ reason: "cancelled" })
  await logout
  expect(events).toEqual(["enrolling", "browser", "revoking", "revoke"])
  expect(await account.read()).toEqual({ state: { state: "signed_out" } })
})

test("cancel prevents late publication but cannot sign out an active grant", async () => {
  const { account, issued, events } = fixture()
  await account.start("device")
  const callback = account.complete().catch((error: unknown) => error)
  const cancelled = account.cancelEnrollment()
  issued.resolve(grant)
  await cancelled
  expect(await callback).toMatchObject({ reason: "cancelled" })
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "cancelled" } })
  expect(events).toEqual(["enrolling", "device", "revoking", "revoke"])

  const active = fixture()
  await active.account.start("device")
  active.issued.resolve(grant)
  await active.account.complete()
  await active.account.cancelEnrollment()
  expect((await active.account.read()).state).toEqual({ state: "signed_in", displayName: "Fixture" })
  expect(active.events).toEqual(["enrolling", "device", "active"])
})

test("lock and store failure cannot start issuer traffic or expose diagnostic text", async () => {
  const { account, events, setLock, setUnavailable } = fixture()
  setLock(true)
  await expect(account.start("device")).rejects.toMatchObject({ reason: "account_busy" })
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "account_busy" } })
  setLock(false)
  setUnavailable(true)
  await expect(account.start("device")).rejects.toMatchObject({ reason: "store_unavailable" })
  expect(await account.read()).toEqual({ state: { state: "failed", reason: "store_unavailable" } })
  expect(events).toEqual([])
})
