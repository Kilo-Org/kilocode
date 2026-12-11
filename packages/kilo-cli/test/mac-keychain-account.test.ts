import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { envelope } from "../src/account/keyring"
import { createManagedAccount, type LocalAccount, type StoredAccountRecord } from "../src/account/managed"
import { accountMetadata, drainAccountMaintenance, withAccountStore } from "../src/account/store"
import { client } from "../src/account/uts"

// `bun test` runs under Bun's signature, so these cases are the unsigned build: it reads and deletes what earlier
// builds left in Keychain through `/usr/bin/security`, and never writes Keychain itself.
const service = "ai.kilo.cli.v2.uts"

/** A disposable keychain first in the user search list, so `security` finds its items before any other keychain's. */
function searchKeychain(dir: string) {
  const path = join(dir, "fixture.keychain-db")
  const password = randomBytes(16).toString("hex")
  const run = (...args: string[]) => {
    const result = Bun.spawnSync(["/usr/bin/security", ...args])
    if (result.exitCode !== 0) throw new Error(`security ${args[0]} exited with ${result.exitCode}`)
    return result.stdout.toString()
  }
  const original = run("list-keychains", "-d", "user")
    .split("\n")
    .map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter((line) => line !== "")
  run("create-keychain", "-p", password, path)
  run("set-keychain-settings", path)
  run("unlock-keychain", "-p", password, path)
  run("list-keychains", "-d", "user", "-s", path, ...original)
  return {
    // `-A` lets any program read the item: nobody can answer an access prompt in CI.
    add: (account: string, value: string) => run("add-generic-password", "-A", "-s", service, "-a", account, "-w", value, path),
    has: (account: string) =>
      Bun.spawnSync(["/usr/bin/security", "find-generic-password", "-s", service, "-a", account, path]).exitCode === 0,
    [Symbol.dispose]() {
      run("list-keychains", "-d", "user", "-s", ...original)
      run("delete-keychain", path)
    },
  }
}

async function fixture(run: (input: {
  dir: string
  handle: string
  refresh: string
  keychain: ReturnType<typeof searchKeychain>
  logout(): Promise<void>
  revoked(): number
}) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "kilo-keychain-"))
  const handle = randomUUID()
  const refresh = "kilo_rt_" + randomBytes(16).toString("base64url") + randomBytes(32).toString("base64url")
  const revocations: string[] = []
  using issuer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST" || new URL(request.url).pathname !== "/revoke") return new Response(null, { status: 404 })
      const body = new URLSearchParams(await request.text())
      if (body.get("token") !== refresh || body.get("token_type_hint") !== "refresh_token")
        return new Response(null, { status: 400 })
      revocations.push(refresh)
      return new Response(null, { status: 200 })
    },
  })
  const oauth = client("development", (url, init) => fetch(new URL(new URL(url).pathname, issuer.url), init))
  const local: LocalAccount = {
    run: (work) => withAccountStore(dir, "development", (store) => work(store, oauth)),
    handle: () => accountMetadata(dir, "development"),
  }
  try {
    await withAccountStore(dir, "development", (store) => store.metadata())
    {
      // The account an earlier build published in Keychain custody.
      using db = new Database(join(dir, "development.keyring.sqlite"))
      db.run("UPDATE account SET handle = ?, backend = 'mac-keychain' WHERE id = 1", [handle])
    }
    using keychain = searchKeychain(dir)
    await run({
      dir,
      handle,
      refresh,
      keychain,
      logout: () => createManagedAccount(local).logout(AbortSignal.timeout(10_000)),
      revoked: () => revocations.length,
    })
  } finally {
    await drainAccountMaintenance()
    await rm(dir, { recursive: true, force: true })
  }
}

const revoking = (refresh: string): StoredAccountRecord => ({ phase: "revoking", refresh })

test.skipIf(process.platform !== "darwin")(
  "an unsigned build revokes and deletes a grant a pre-vault build kept in Keychain",
  () =>
    fixture(async ({ dir, handle, refresh, keychain, logout, revoked }) => {
      keychain.add("development:" + handle, JSON.stringify(revoking(refresh)))
      await logout()
      expect(revoked()).toBe(1)
      expect((await accountMetadata(dir, "development")).handle).toBeNull()
      expect(keychain.has("development:" + handle)).toBe(false)
      // The unsigned build created no vault key and sealed nothing for a later build to find.
      expect(keychain.has("development:vault-key")).toBe(false)
      expect(await readdir(join(dir, "vault")).catch(() => [])).toEqual([])
    }),
  15_000,
)

test.skipIf(process.platform !== "darwin")(
  "an unsigned build reads and clears a vault record a signed build sealed",
  () =>
    fixture(async ({ dir, handle, refresh, keychain, logout, revoked }) => {
      const key = randomBytes(32).toString("base64url")
      keychain.add("development:vault-key", key)
      // What a signed build wrote: the vault key in Keychain, the sealed record beside the account store.
      const signed = envelope((account) => ({
        read: async () => (account === "development:vault-key" ? key : undefined),
        write: async () => {
          throw new Error("The fixture vault key already exists")
        },
        clear: async () => false,
      }))
      await signed(dir, "development", handle).write(JSON.stringify(revoking(refresh)))
      await logout()
      expect(revoked()).toBe(1)
      expect((await accountMetadata(dir, "development")).handle).toBeNull()
      expect(await readdir(join(dir, "vault"))).toEqual([])
      // The vault key belongs to the environment, not to one record.
      expect(keychain.has("development:vault-key")).toBe(true)
    }),
  15_000,
)

test.skipIf(process.platform !== "darwin")(
  "an unsigned build moves a Keychain policy grant to the file store when it rewrites it",
  () =>
    fixture(async ({ dir, keychain }) => {
      const sid = randomUUID()
      const refresh = "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
      const path = join(dir, "development.keyring.sqlite")
      {
        using db = new Database(path)
        db.run("INSERT INTO policy_revocations (handle, backend, stored) VALUES (?, 'mac-keychain', 1)", [sid])
      }
      keychain.add("development:" + sid, "kilo_rt_" + "A".repeat(65))
      const policy = { org: randomUUID(), sub: "fixture-subject", sid, refresh, key: "fixture-device-key" }
      await withAccountStore(dir, "development", (store) => store.rememberPolicy(policy))
      using db = new Database(path, { readonly: true })
      expect(db.query("SELECT backend, stored FROM policy_revocations WHERE handle = ?").get(sid)).toEqual({
        backend: "file",
        stored: 1,
      })
      expect(await readFile(join(dir, "development.secrets", sid + ".json"), "utf8")).toBe(refresh)
      expect(keychain.has("development:" + sid)).toBe(false)
    }),
  15_000,
)
