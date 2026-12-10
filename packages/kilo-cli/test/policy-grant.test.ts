import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MAX_CACHED_POLICIES, drainAccountMaintenance, withAccountStore } from "../src/account/store"
import { PolicyGrant, type Environment, type Grant } from "../src/account/uts"

const signal = new AbortController().signal

function grantFor(sub = "fixture-subject"): Grant {
  const sid = randomUUID()
  const refresh =
    "kilo_rt_" +
    Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  return { sub, sid, key: "fixture-device-key", refresh }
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

test("policy cache stores grants outside the live record, enforces LRU cap, clears on replacement, and revokes all on sign-out", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-policy-cache-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const grant = grantFor("sub-a")
  const policyA = { ...grantFor("sub-a"), org: randomUUID() }
  const policyB = { ...grantFor("sub-a"), org: randomUUID() }
  const orphan = { ...grantFor("sub-a"), org: randomUUID() }
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        const handle = await store.write({ phase: "active", grant, policy: policyA })
        await store.cachePolicy(policyA)
        // Journal policyB pinned to the live handle before caching so evictPolicy must clear publication_version.
        await store.rememberPolicy(policyB, handle)
        await store.cachePolicy(policyB)
        await store.rememberPolicy(orphan)

        // Live record stays backwards-compatible (no `policies` array) while cached grants live in per-sid entries.
        const rawLive = JSON.parse(keys.items.get("development:" + handle) ?? "{}") as Record<string, unknown>
        expect("policies" in rawLive).toBe(false)
        expect(keys.items.get("development:" + policyA.sid)).toBe(policyA.refresh)
        expect(keys.items.get("development:" + policyB.sid)).toBe(policyB.refresh)
        expect(await store.cachedPolicy(policyB.org, grant, signal)).toEqual(policyB)

        // Retiring preserves cached per-org grants and returns only orphaned grants.
        const retiring = await store.policyRevocations(signal, { except: policyA.sid, retiring: true })
        expect(retiring.grants).toEqual([{ sid: orphan.sid, refresh: orphan.refresh }])

        // evictPolicy removes the cache entry and un-fences publication_version without rotating the live handle.
        const beforeEvict = (await store.metadata()).handle
        await store.evictPolicy(policyB.org, policyB.sid)
        expect((await store.metadata()).handle).toBe(beforeEvict)
        expect(await store.cachedPolicy(policyB.org, grant, signal)).toBeUndefined()
        expect(await store.read(signal)).toEqual({ phase: "active", grant, policy: policyA })
        expect(
          (await store.policyRevocations(signal, { except: policyA.sid, retiring: true })).grants
            .map((g) => g.sid)
            .sort(),
        ).toEqual([orphan.sid, policyB.sid].sort())
        await store.acknowledgePolicy(orphan.sid)
        await store.acknowledgePolicy(policyB.sid)
        // Bounded LRU cap: inserting MAX_CACHED_POLICIES + 1 evicts the least-recently-used entry for retirement.
        const batch: PolicyGrant[] = [policyA]
        for (let i = 1; i < MAX_CACHED_POLICIES; i++) {
          const next = { ...grantFor("sub-a"), org: randomUUID() }
          await store.cachePolicy(next)
          batch.push(next)
        }
        // Touch policyA via cachedPolicy so batch[1] becomes the least-recently-used entry.
        expect(await store.cachedPolicy(policyA.org, grant, signal)).toEqual(policyA)
        const overflow = { ...grantFor("sub-a"), org: randomUUID() }
        await store.cachePolicy(overflow)
        expect(await store.cachedPolicy(policyA.org, grant, signal)).toEqual(policyA)
        expect(await store.cachedPolicy(batch[1]!.org, grant, signal)).toBeUndefined()
        expect((await store.policyRevocations(signal, { except: policyA.sid, retiring: true })).grants).toEqual([
          { sid: batch[1]!.sid, refresh: batch[1]!.refresh },
        ])

        // Sign-out (no retiring flag) returns EVERY cached and journaled policy grant.
        const signOut = await store.policyRevocations(signal, { fallback: policyA })
        expect(signOut.grants.length).toBe(MAX_CACHED_POLICIES + 1)
        expect(signOut.grants.map((g) => g.sid)).toContain(policyA.sid)
        expect(signOut.grants.map((g) => g.sid)).toContain(overflow.sid)

        // Account replacement purges the prior subject's policy_cache rows (proving DELETE ran, not just sub filter).
        const other = grantFor("sub-b")
        const otherPolicy = { ...grantFor("sub-b"), org: randomUUID() }
        await store.write({ phase: "active", grant: other })
        expect(await store.cachedPolicy(policyA.org, grant, signal)).toBeUndefined()
        await store.cachePolicy(otherPolicy)
        expect(await store.cachedPolicy(policyA.org, other, signal)).toBeUndefined()
        expect((await store.policyRevocations(signal, { retiring: true })).grants.length).toBe(MAX_CACHED_POLICIES + 1)
        // Switching back to sub-a confirms sub-a's cached rows were actually deleted from policy_cache.
        await store.write({ phase: "active", grant })
        expect(await store.cachedPolicy(policyA.org, grant, signal)).toBeUndefined()
        expect(await store.cachedPolicy(overflow.org, grant, signal)).toBeUndefined()
      },
      keys.factory,
    )
  } finally {
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("rememberPolicy and cachePolicy reuse an existing policy_revocations backend across account backend migration", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-policy-backend-"))
  const dir = join(parent, "account")
  const keyringItems = memoryKeyring()
  const fileItems = memoryKeyring()
  const grant = grantFor("sub-a")
  const policy = { ...grantFor("sub-a"), org: randomUUID() }
  const fileStore = (_dir: string, env: Environment, handle: string) => fileItems.factory(env, handle)
  try {
    // 1. Account starts on file custody and journals the policy grant there.
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "active", grant })
        await store.rememberPolicy(policy)
      },
      keyringItems.factory,
      "file",
      fileStore,
    )
    expect(fileItems.items.get("development:" + policy.sid)).toBe(policy.refresh)
    expect(keyringItems.items.has("development:" + policy.sid)).toBe(false)

    // 2. Account migrates to keyring custody; caching the already-journaled sid reuses its file backend
    //    without writing a duplicate secret into keyring.
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "active", grant, policy })
        await store.cachePolicy(policy)
        expect(await store.cachedPolicy(policy.org, grant, signal)).toEqual(policy)
      },
      keyringItems.factory,
      "keyring",
      fileStore,
    )
    expect(fileItems.items.get("development:" + policy.sid)).toBe(policy.refresh)
    expect(keyringItems.items.has("development:" + policy.sid)).toBe(false)
  } finally {
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("policy_cache handles clear(), missing keyring secret eviction, ON CONFLICT(org) upsert, and legacy NULL backend rows", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-policy-edges-"))
  const dir = join(parent, "account")
  const keyringItems = memoryKeyring()
  const fileItems = memoryKeyring()
  const fileStore = (_dir: string, env: Environment, handle: string) => fileItems.factory(env, handle)
  const grant = grantFor("sub-a")
  const org = randomUUID()
  const first = { ...grantFor("sub-a"), org }
  const replacement = { ...grantFor("sub-a"), org }
  const legacy = { ...grantFor("sub-a"), org: randomUUID() }
  try {
    // 1. ON CONFLICT(org) DO UPDATE replaces the org's sid and leaves the old sid eligible for retirement.
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "active", grant, policy: first })
        await store.cachePolicy(first)
        expect(await store.cachedPolicy(org, grant, signal)).toEqual(first)

        await store.cachePolicy(replacement)
        expect(await store.cachedPolicy(org, grant, signal)).toEqual(replacement)
        expect((await store.policyRevocations(signal, { except: replacement.sid, retiring: true })).grants).toEqual([
          { sid: first.sid, refresh: first.refresh },
        ])
        await store.acknowledgePolicy(first.sid)

        // 2. Missing keyring secret makes cachedPolicy return undefined and delete the stale cache row.
        keyringItems.items.delete("development:" + replacement.sid)
        expect(await store.cachedPolicy(org, grant, signal)).toBeUndefined()
        // Re-inserting the secret without re-caching proves the policy_cache row itself was deleted.
        keyringItems.items.set("development:" + replacement.sid, replacement.refresh)
        expect(await store.cachedPolicy(org, grant, signal)).toBeUndefined()

        // 3. clear() purges policy_cache so re-signing in as the same sub sees no stale cached entries.
        await store.cachePolicy(replacement)
        expect(await store.cachedPolicy(org, grant, signal)).toEqual(replacement)
        await store.clear(signal, "issuer_revoked")
        await store.write({ phase: "active", grant })
        expect(await store.cachedPolicy(org, grant, signal)).toBeUndefined()
        await store.acknowledgePolicy(replacement.sid)
      },
      keyringItems.factory,
    )

    // 4. Legacy policy_revocations row with backend IS NULL under file custody falls back to file (not keyring).
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "active", grant })
      },
      keyringItems.factory,
      "file",
      fileStore,
    )
    {
      using db = new Database(join(dir, "development.keyring.sqlite"))
      db.run(
        "INSERT INTO policy_revocations (handle, backend, stored, publication_version) VALUES (?, NULL, 0, NULL)",
        [legacy.sid],
      )
    }
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.cachePolicy(legacy)
        expect(await store.cachedPolicy(legacy.org, grant, signal)).toEqual(legacy)
      },
      keyringItems.factory,
      "file",
      fileStore,
    )
    expect(fileItems.items.get("development:" + legacy.sid)).toBe(legacy.refresh)
    expect(keyringItems.items.has("development:" + legacy.sid)).toBe(false)
  } finally {
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})
