import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { envelope, retainsCustody, selectCustody, type Secrets } from "../src/account/keyring"
import { drainAccountMaintenance, withAccountStore } from "../src/account/store"
import type { Environment, Grant } from "../src/account/uts"

function grantFor(sub = "fixture-subject"): Grant {
  const sid = randomUUID()
  const refresh =
    "kilo_rt_" +
    Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
    randomBytes(32).toString("base64url")
  return { sub, sid, key: "fixture-device-key", refresh }
}

// The OS credential store is the only boundary replaced: one secret per account name, with every access recorded.
function nativeStore() {
  const items = new Map<string, string>()
  const reads: string[] = []
  const writes: string[] = []
  const secrets: Secrets = (account) => ({
    async read() {
      reads.push(account)
      return items.get(account)
    },
    async write(value) {
      writes.push(account)
      items.set(account, value)
    },
    async clear() {
      return items.delete(account)
    },
  })
  return { items, reads, writes, secrets }
}

async function inDirectory(run: (dir: string) => Promise<void>) {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-vault-"))
  try {
    await run(join(parent, "account"))
  } finally {
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
}

const sealedPath = (dir: string, handle: string) => join(dir, "vault", "development-" + handle + ".enc")

test.skipIf(process.platform === "win32")(
  "ten account writes across login, org switches and policy caching keep one native vault key",
  () =>
    inDirectory(async (dir) => {
      const native = nativeStore()
      const vault = envelope(native.secrets)
      const grant = grantFor()
      const policies = [grantFor(), grantFor(), grantFor()].map((policy) => ({ ...policy, org: randomUUID() }))
      const [first] = policies
      if (!first) throw new Error("missing policy fixture")
      await withAccountStore(
        dir,
        "development",
        async (store) => {
          await store.write({ phase: "enrolling", key: "fixture-device-key" })
          await store.write({ phase: "verifying", grant })
          await store.write({ phase: "active", grant })
          for (const policy of policies) {
            await store.write({ phase: "active", grant, policy })
            await store.cachePolicy(policy)
          }
          await store.write({ phase: "active", grant, policy: first })
          expect(await store.read()).toEqual({ phase: "active", grant, policy: first })
          expect(await store.cachedPolicy(first.org, grant)).toEqual(first)
        },
        (env: Environment, handle: string) => vault(dir, env, handle),
      )

      expect([...native.items.keys()]).toEqual(["development:vault-key"])
      expect(native.writes).toEqual(["development:vault-key"])
      // The key is read once when missing, once to confirm the write, then served from memory.
      expect(native.reads).toEqual(["development:vault-key", "development:vault-key"])

      const root = join(dir, "vault")
      expect((await stat(root)).mode & 0o777).toBe(0o700)
      const names = await readdir(root)
      expect(names.length).toBeGreaterThanOrEqual(policies.length + 1)
      for (const name of names) {
        expect(name).toMatch(/^development-[0-9a-f-]{36}\.enc$/)
        expect((await stat(join(root, name))).mode & 0o777).toBe(0o600)
        const text = await readFile(join(root, name), "utf8")
        const bytes = Buffer.from(text, "base64url").toString("latin1")
        for (const secret of [grant.refresh, ...policies.map((policy) => policy.refresh)]) {
          expect(text).not.toContain(secret)
          expect(bytes).not.toContain(secret)
        }
      }
    }),
)

test("vault ciphertext is bound to its handle and rejects tampering", () =>
  inDirectory(async (dir) => {
    const vault = envelope(nativeStore().secrets)
    const first = randomUUID()
    const second = randomUUID()
    await vault(dir, "development", first).write("first-record")
    await vault(dir, "development", second).write("second-record")
    expect(await vault(dir, "development", first).read()).toBe("first-record")
    expect(await vault(dir, "development", second).read()).toBe("second-record")

    const sealed = Buffer.from(await readFile(sealedPath(dir, first), "utf8"), "base64url")
    sealed[sealed.length - 1] = (sealed[sealed.length - 1] ?? 0) ^ 1
    await writeFile(sealedPath(dir, first), sealed.toString("base64url"))
    await expect(vault(dir, "development", first).read()).rejects.toThrow("could not decrypt")

    await rename(sealedPath(dir, second), sealedPath(dir, first))
    await expect(vault(dir, "development", first).read()).rejects.toThrow("could not decrypt")
  }))

test("a legacy per-handle native record moves into the vault on read and its native item is deleted", () =>
  inDirectory(async (dir) => {
    const native = nativeStore()
    const legacy = nativeStore()
    const handle = randomUUID()
    legacy.items.set("development:" + handle, "legacy-record")
    const vault = envelope(native.secrets, legacy.secrets)
    expect(await vault(dir, "development", handle).read()).toBe("legacy-record")
    expect(await readdir(join(dir, "vault"))).toEqual(["development-" + handle + ".enc"])
    // The sealed copy exists, so the per-handle item holding a live refresh token is gone.
    expect(legacy.items.size).toBe(0)

    // A restarted server reads the vault copy, never a native item that appears under the handle later.
    legacy.items.set("development:" + handle, "stale-native-record")
    const restarted = envelope(native.secrets, legacy.secrets)
    expect(await restarted(dir, "development", handle).read()).toBe("legacy-record")

    expect(await restarted(dir, "development", handle).clear()).toBe(true)
    expect(legacy.items.size).toBe(0)
    expect([...native.items.keys()]).toEqual(["development:vault-key"])
    expect(await readdir(join(dir, "vault"))).toEqual([])
    expect(await restarted(dir, "development", handle).read()).toBeUndefined()
  }))

test("a build that cannot write the native store still reads and clears what a signed build left", () =>
  inDirectory(async (dir) => {
    const native = nativeStore()
    const legacy = nativeStore()
    const sealed = randomUUID()
    await envelope(native.secrets)(dir, "development", sealed).write("sealed-record")
    // An unsigned build reaches the vault key and pre-vault items read-only, through `security`.
    const readOnly: Secrets = (account) => ({
      ...native.secrets(account),
      async write() {
        throw new Error("This build stores new credentials in its private file store")
      },
    })
    const unsigned = envelope(readOnly, legacy.secrets)
    expect(await unsigned(dir, "development", sealed).read()).toBe("sealed-record")
    expect(await unsigned(dir, "development", sealed).clear()).toBe(true)
    expect(await readdir(join(dir, "vault"))).toEqual([])
    // The vault key stays for the other records of the environment.
    expect([...native.items.keys()]).toEqual(["development:vault-key"])

    // A pre-vault item moves into the vault under the existing key and leaves the native store.
    const old = randomUUID()
    legacy.items.set("development:" + old, "legacy-record")
    expect(await unsigned(dir, "development", old).read()).toBe("legacy-record")
    expect(legacy.items.size).toBe(0)
    expect(await unsigned(dir, "development", old).read()).toBe("legacy-record")
  }))

// `bun test` runs under Bun's own signature, never the Kilo Developer ID requirement.
test.if(process.platform === "darwin")("a build without the Kilo Developer ID signature uses the file store", async () => {
  expect(await selectCustody("development")).toBe("file")
  // An account an earlier build kept in Keychain moves its next record to the file store too.
  expect(retainsCustody("mac-keychain")).toBe(false)
  expect(retainsCustody("keyring")).toBe(true)
})

test.if(process.platform === "darwin")("an unsigned build journals a Keychain account's policy grant in the file store", () =>
  inDirectory(async (dir) => {
    await withAccountStore(dir, "development", (store) => store.metadata())
    const path = join(dir, "development.keyring.sqlite")
    {
      using db = new Database(path)
      db.run("UPDATE account SET backend = 'mac-keychain' WHERE id = 1")
    }
    const policy = { ...grantFor(), org: randomUUID() }
    await withAccountStore(dir, "development", (store) => store.rememberPolicy(policy))
    using db = new Database(path, { readonly: true })
    expect(db.query("SELECT backend, stored FROM policy_revocations WHERE handle = ?").get(policy.sid)).toEqual({
      backend: "file",
      stored: 1,
    })
    expect(await readFile(join(dir, "development.secrets", policy.sid + ".json"), "utf8")).toBe(policy.refresh)
  }),
)
