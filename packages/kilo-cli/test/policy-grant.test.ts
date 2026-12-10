import { expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { drainAccountMaintenance, withAccountStore } from "../src/account/store"
import { PolicyGrant, type Environment, type Grant } from "../src/account/uts"

const signal = new AbortController().signal

function grantFor(): Grant {
  const sid = randomUUID()
  const refresh =
    "kilo_rt_" +
    Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  return { sub: "fixture-subject", sid, key: "fixture-device-key", refresh }
}

function memoryKeyring() {
  const items = new Map<string, string>()
  return {
    items,
    factory: (env: Environment, handle: string) => {
      const name = env + ":" + handle
      return {
        async read() {
          return items.get(name)
        },
        async write(value: string) {
          items.set(name, value)
        },
        async clear() {
          return items.delete(name)
        },
      }
    },
  }
}

test("PolicyGrant requires an organization UUID on the personal grant shape", () => {
  const grant = grantFor()
  expect(PolicyGrant.safeParse({ ...grant, org: randomUUID() }).success).toBe(true)
  expect(PolicyGrant.safeParse({ ...grant, org: "personal" }).success).toBe(false)
  expect(PolicyGrant.safeParse(grant).success).toBe(false)
})

test("the policy journal remembers, lists, and acknowledges a revocation", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-policy-grant-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const grant = grantFor()
  const policy = { ...grantFor(), org: randomUUID() }
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "active", grant })
        await store.rememberPolicy(policy, "fixture-version")
        expect(keys.items.get("development:" + policy.sid)).toBe(policy.refresh)
        expect(await store.policyRevocations(signal)).toEqual({
          grants: [{ sid: policy.sid, refresh: policy.refresh }],
          recovery: "complete",
          failed: false,
        })
        // The live policy and the publishing generation stay out of a retirement sweep.
        expect((await store.policyRevocations(signal, { except: policy.sid })).grants).toEqual([])
        const handle = (await store.metadata()).handle
        await store.rememberPolicy({ ...grantFor(), org: randomUUID() }, handle ?? undefined)
        const retiring = await store.policyRevocations(signal, { retiring: true })
        expect(retiring.grants.map((item) => item.sid)).toEqual([policy.sid])
        await store.acknowledgePolicy(policy.sid)
        expect(keys.items.has("development:" + policy.sid)).toBe(false)
        expect((await store.policyRevocations(signal)).grants.map((item) => item.sid)).not.toContain(policy.sid)
      },
      keys.factory,
    )
  } finally {
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("a journaled policy whose stored refresh vanished reports missing recovery", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-policy-grant-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const grant = grantFor()
  const policy = { ...grantFor(), org: randomUUID() }
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "active", grant })
        await store.rememberPolicy(policy)
        keys.items.delete("development:" + policy.sid)
        const pending = await store.policyRevocations(signal)
        expect(pending.grants).toEqual([])
        expect(pending.recovery).toBe("missing")
        // The in-hand grant still revokes even when custody lost its copy.
        expect((await store.policyRevocations(signal, { fallback: policy })).grants).toEqual([
          { sid: policy.sid, refresh: policy.refresh },
        ])
      },
      keys.factory,
    )
  } finally {
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("policyRevocations preserves kept cached grants, merges fallbacks, and fenceRevocation preserves cached policies", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-policy-cache-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const grant = grantFor()
  const policyA = { ...grantFor(), org: randomUUID() }
  const policyB = { ...grantFor(), org: randomUUID() }
  const orphan = { ...grantFor(), org: randomUUID() }
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "active", grant, policy: policyA, policies: [policyA, policyB] })
        await store.rememberPolicy(policyA)
        await store.rememberPolicy(policyB)
        await store.rememberPolicy(orphan)

        // Retiring with keep preserves cached per-org grants and returns only orphaned grants.
        const retiring = await store.policyRevocations(signal, {
          except: policyA.sid,
          keep: [policyA.sid, policyB.sid],
          retiring: true,
        })
        expect(retiring.grants).toEqual([{ sid: orphan.sid, refresh: orphan.refresh }])

        // Sign-out without keep returns every journaled + fallback grant once.
        keys.items.delete("development:" + policyB.sid)
        const signOut = await store.policyRevocations(signal, { fallbacks: [policyA, policyB] })
        expect(signOut.grants.map((item) => item.sid).sort()).toEqual([orphan.sid, policyA.sid, policyB.sid].sort())

        // Fencing revocation keeps cached policies readable so resumed logout revokes them all.
        await store.fenceRevocation()
        expect(await store.read(signal)).toEqual({
          phase: "revoking",
          refresh: grant.refresh,
          policy: policyA,
          policies: [policyA, policyB],
        })
      },
      keys.factory,
    )
  } finally {
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})
