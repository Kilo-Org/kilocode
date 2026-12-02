import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { randomBytes, randomUUID } from "node:crypto"
import { chmod, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { accountMetadata, withAccountStore } from "../src/account/store"
import { AccountError, type Environment, type Grant } from "../src/account/uts"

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
  let failClear = false
  return {
    items,
    setFailClear(value: boolean) {
      failClear = value
    },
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
          if (failClear) throw new AccountError("Kilo could not remove the credential; unlock your keyring and retry")
          return items.delete(name)
        },
      }
    },
  }
}

test("an unreadable account metadata layout is not a known empty pointer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kilo-account-metadata-"))
  try {
    expect(await accountMetadata(dir, "development")).toEqual({ handle: null, revoking: false, accountId: null })
    const path = join(dir, "development.keyring.sqlite")
    using malformed = new Database(path)
    await chmod(path, 0o600)
    malformed.run("CREATE TABLE unrelated (id INTEGER)")
    await expect(accountMetadata(dir, "development")).rejects.toThrow(/no such table: account/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("keeps the live pointer until keyring deletion is confirmed and resumes the same clear", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const keys = memoryKeyring()
  const grant = grantFor()
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "active", grant })
        expect(await store.read()).toEqual({ phase: "active", grant })
      },
      keys.factory,
    )

    keys.setFailClear(true)
    await expect(withAccountStore(dir, "development", (store) => store.clear(), keys.factory)).rejects.toThrow(
      /could not remove the credential/,
    )
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        expect(await store.read()).toEqual({ phase: "active", grant })
      },
      keys.factory,
    )

    keys.setFailClear(false)
    await withAccountStore(dir, "development", (store) => store.clear(), keys.factory)
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        expect(await store.read()).toBeUndefined()
      },
      keys.factory,
    )
    expect(keys.items.size).toBe(0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("reads and clears a verifying grant-bearing record", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const keys = memoryKeyring()
  const grant = grantFor()
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "verifying", grant })
        expect(await store.read()).toEqual({ phase: "verifying", grant })
      },
      keys.factory,
    )
    await withAccountStore(dir, "development", (store) => store.clear(), keys.factory)
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        expect(await store.read()).toBeUndefined()
      },
      keys.factory,
    )
    expect(keys.items.size).toBe(0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("fences revocation through the canonical account.revoking column", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const keys = memoryKeyring()
  const grant = grantFor()
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "active", grant })
        expect(await store.metadata()).toMatchObject({ revoking: false })
        await store.fenceRevocation()
        expect(await store.metadata()).toMatchObject({ revoking: true })
        expect(await store.read()).toEqual({ phase: "revoking", refresh: grant.refresh })
      },
      keys.factory,
    )
    expect(await accountMetadata(dir, "development")).toMatchObject({ revoking: true })
    await withAccountStore(dir, "development", (store) => store.clear(), keys.factory)
    expect(await accountMetadata(dir, "development")).toEqual({ handle: null, revoking: false, accountId: grant.sub })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("records the verified subject only when an active grant is published and keeps it across clear", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const keys = memoryKeyring()
  const grant = grantFor()
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "enrolling", key: "fixture-device-key" })
        expect((await store.metadata()).accountId).toBeNull()
        await store.write({ phase: "verifying", grant })
        expect((await store.metadata()).accountId).toBeNull()
        await store.write({ phase: "active", grant })
        expect(await store.metadata()).toEqual({
          handle: expect.any(String),
          revoking: false,
          accountId: grant.sub,
        })
      },
      keys.factory,
    )
    expect(await accountMetadata(dir, "development")).toEqual({
      handle: expect.any(String),
      revoking: false,
      accountId: grant.sub,
    })

    await withAccountStore(dir, "development", (store) => store.clear(), keys.factory)
    expect(await accountMetadata(dir, "development")).toEqual({ handle: null, revoking: false, accountId: grant.sub })
    expect(keys.items.size).toBe(0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("migrates a legacy account table to the canonical revoking column", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const keys = memoryKeyring()
  const file = join(dir, "development.keyring.sqlite")
  const handle = randomUUID()
  try {
    const legacy = new Database(file)
    legacy.exec(
      "CREATE TABLE account (id INTEGER PRIMARY KEY CHECK (id = 1), handle TEXT) STRICT;" +
        "INSERT INTO account (id, handle) VALUES (1, '" +
        handle +
        "');",
    )
    legacy.close()
    await chmod(file, 0o600)
    expect(await accountMetadata(dir, "development")).toEqual({ handle, revoking: false, accountId: null })

    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.fenceRevocation()
        expect(await store.metadata()).toEqual({ handle, revoking: true, accountId: null })
      },
      keys.factory,
    )

    using check = new Database(file, { readonly: true })
    expect(check.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'revoking'").get()).toBeTruthy()
    expect(check.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'verified_sub'").get()).toBeTruthy()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
