import { expect, test } from "bun:test"
import { dlopen, ptr, toArrayBuffer } from "bun:ffi"
import { Database } from "bun:sqlite"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createManagedAccount, type LocalAccount, type StoredAccountRecord } from "../src/account/managed"
import { accountMetadata, withAccountStore } from "../src/account/store"
import { client } from "../src/account/uts"

function keychainFixture(dir: string, handle: string, record: StoredAccountRecord) {
  const api = dlopen("/System/Library/Frameworks/Security.framework/Versions/A/Security", {
    SecKeychainCreate: { args: ["ptr", "u32", "ptr", "bool", "ptr", "ptr"], returns: "i32" },
    SecKeychainAddGenericPassword: { args: ["ptr", "u32", "ptr", "u32", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
    SecKeychainFindGenericPassword: { args: ["ptr", "u32", "ptr", "u32", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    SecKeychainItemCreatePersistentReference: { args: ["ptr", "ptr"], returns: "i32" },
    SecKeychainItemDelete: { args: ["ptr"], returns: "i32" },
  })
  const cf = dlopen("/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation", {
    CFDataGetLength: { args: ["ptr"], returns: "i64" },
    CFDataGetBytePtr: { args: ["ptr"], returns: "ptr" },
    CFRelease: { args: ["ptr"], returns: "void" },
  })
  const result = Buffer.alloc(8)
  const path = Buffer.from(join(dir, handle + ".keychain") + "\0")
  const password = Buffer.from(randomBytes(32).toString("hex"))
  const service = Buffer.from("ai.kilo.cli.v2.uts")
  const account = Buffer.from("development:" + handle)
  const data = Buffer.from(JSON.stringify(record))
  const check = (status: number) => expect(status).toBe(0)
  check(api.symbols.SecKeychainCreate(ptr(path), password.length, ptr(password), false, null, ptr(result)))
  const chain = result.readBigUInt64LE()
  try {
    check(
      api.symbols.SecKeychainAddGenericPassword(
        chain,
        service.length,
        ptr(service),
        account.length,
        ptr(account),
        data.length,
        ptr(data),
        ptr(result),
      ),
    )
    const item = result.readBigUInt64LE()
    try {
      check(api.symbols.SecKeychainItemCreatePersistentReference(item, ptr(result)))
      const reference = result.readBigUInt64LE()
      try {
        const bytes = cf.symbols.CFDataGetBytePtr(reference)
        if (!bytes) throw new Error("Keychain returned an empty fixture reference")
        using db = new Database(join(dir, "development.keyring.sqlite"))
        db.run("CREATE TABLE IF NOT EXISTS mac_keychain_items (handle TEXT PRIMARY KEY, reference BLOB) STRICT")
        db.run("UPDATE account SET handle = ?, backend = 'mac-keychain' WHERE id = 1", [handle])
        db.run("INSERT INTO mac_keychain_items VALUES (?, ?)", [
          handle,
          new Uint8Array(toArrayBuffer(bytes, 0, Number(cf.symbols.CFDataGetLength(reference)))),
        ])
      } finally {
        cf.symbols.CFRelease(reference)
      }
      return {
        lookup: () =>
          api.symbols.SecKeychainFindGenericPassword(
            chain,
            service.length,
            ptr(service),
            account.length,
            ptr(account),
            null,
            null,
            null,
          ),
        remove: () => check(api.symbols.SecKeychainItemDelete(item)),
        [Symbol.dispose]() {
          cf.symbols.CFRelease(item)
          cf.symbols.CFRelease(chain)
          api.close()
          cf.close()
        },
      }
    } catch (error) {
      cf.symbols.CFRelease(item)
      throw error
    }
  } catch (error) {
    cf.symbols.CFRelease(chain)
    api.close()
    cf.close()
    throw error
  }
}

for (const [scenario, title] of Object.entries({
  "non-default": "revokes and deletes the grant even when its Keychain is not the default",
  missing: "retains the account pointer when its original Keychain item cannot be read",
  "interrupted live delete": "resumes logout after the live Keychain item was deleted without revoking again",
  "interrupted enrollment delete": "clears an interrupted enrolling Keychain record on restart without contacting the issuer",
  "interrupted retired delete": "resumes logout after a retired Keychain item was deleted without revoking again",
})) {
  test.skipIf(process.platform !== "darwin")(
    title,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "kilo-keychain-"))
      const abandoned = scenario === "interrupted enrollment delete"
      const handle = randomUUID()
      const refresh = "kilo_rt_" + randomBytes(16).toString("base64url") + randomBytes(32).toString("base64url")
      const signal = AbortSignal.timeout(10_000)
      let permitted = false
      let revoked = 0
      let issuerRequests = 0
      using issuer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          issuerRequests++
          if (request.method !== "POST" || new URL(request.url).pathname !== "/revoke")
            return new Response(null, { status: 404 })
          const body = new URLSearchParams(await request.text())
          if (body.get("token") !== refresh || body.get("token_type_hint") !== "refresh_token")
            return new Response(null, { status: 400 })
          revoked++
          return new Response(null, { status: permitted ? 200 : 400 })
        },
      })
      const oauth = client("development", (url, init) => fetch(new URL(new URL(url).pathname, issuer.url), init))
      try {
        await withAccountStore(dir, "development", (store) => store.metadata())
        const dbPath = join(dir, "development.keyring.sqlite")
        const retiredHandle = randomUUID()
        const revoking = { phase: "revoking", refresh } as const
        using retired = scenario === "interrupted retired delete" ? keychainFixture(dir, retiredHandle, revoking) : null
        using keychain = keychainFixture(dir, handle, abandoned ? { phase: "enrolling", key: "fixture-key" } : revoking)
        expect(keychain.lookup()).toBe(0)
        const local: LocalAccount = {
          run: (work) => withAccountStore(dir, "development", (store) => work(store, oauth)),
          handle: () => accountMetadata(dir, "development"),
        }
        if (scenario === "missing") keychain.remove()
        if (scenario === "missing" || scenario === "non-default") {
          await expect(createManagedAccount(local).logout(signal)).rejects.toThrow()
          expect((await accountMetadata(dir, "development")).handle).toBe(handle)
          expect(revoked).toBe(scenario === "missing" ? 0 : 1)
          if (scenario === "missing") return
          expect(keychain.lookup()).toBe(0)
        } else {
          using db = new Database(dbPath)
          if (retired) db.run("INSERT INTO retired (handle, confirmed, backend) VALUES (?, 1, 'mac-keychain')", [retiredHandle])
          const interrupted = retired ? retiredHandle : handle
          db.run(`CREATE TRIGGER interrupt_delete BEFORE INSERT ON mac_keychain_items
            WHEN NEW.handle = '${interrupted}' AND NEW.reference IS NULL
            BEGIN SELECT RAISE(ABORT, 'Interrupted after native deletion'); END`)
          permitted = true
          await expect(createManagedAccount(local).logout(signal)).rejects.toThrow()
          expect((retired ?? keychain).lookup()).toBe(-25300)
          expect(await accountMetadata(dir, "development")).toMatchObject({ handle, revoking: true })
          expect(revoked).toBe(abandoned ? 0 : 1)
          db.run("DROP TRIGGER interrupt_delete")
          permitted = false
          const child = Bun.spawn([
            process.execPath,
            "-e",
            `import { createManagedAccount } from ${JSON.stringify(import.meta.resolve("../src/account/managed.ts"))};
            import { accountMetadata, withAccountStore } from ${JSON.stringify(import.meta.resolve("../src/account/store.ts"))};
            import { client } from ${JSON.stringify(import.meta.resolve("../src/account/uts.ts"))};
            const [dir, endpoint] = process.argv.slice(-2);
            const oauth = client("development", (url, init) => fetch(new URL(new URL(url).pathname, endpoint), init));
            await createManagedAccount({
              run: (work) => withAccountStore(dir, "development", (store) => work(store, oauth)),
              handle: () => accountMetadata(dir, "development"),
            }).logout(AbortSignal.timeout(5000));`,
            "--", dir, issuer.url.origin,
          ], { stdout: "ignore", stderr: "inherit", signal })
          expect(await child.exited).toBe(0)
          expect(revoked).toBe(abandoned ? 0 : 1)
          if (abandoned) expect(issuerRequests).toBe(0)
          expect((await accountMetadata(dir, "development")).handle).toBeNull()
          expect(keychain.lookup()).toBe(-25300)
          return
        }
        permitted = true
        await createManagedAccount(local).logout(signal)
        expect(revoked).toBe(2)
        expect((await accountMetadata(dir, "development")).handle).toBeNull()
        expect(keychain.lookup()).toBe(-25300)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
    15_000,
  )
}
