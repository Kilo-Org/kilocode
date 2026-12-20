import { expect, test } from "bun:test"
import { keyring as linuxKeyring, selectCustody } from "../src/account/keyring"
import { Database } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { chmod, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ensurePrivateDirectory, fileKeyring, type Run } from "../src/account/file-store"
import { accountMetadata, drainAccountMaintenance, withAccountStore } from "../src/account/store"
import { AccountError, type Environment, type Grant } from "../src/account/uts"
import { windowsOwnerTrusted } from "../src/account/windows-acl"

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

test("Windows account store owner check accepts TokenUser, TokenOwner, and BUILTIN\\Administrators while rejecting other owners", () => {
  const user = 100n
  const admin = 544n
  const tokenOwner = 600n
  const other = 1002n
  const equal = (left: bigint, right: bigint) => left === right
  const isAdmin = (sid: bigint) => sid === admin

  expect(windowsOwnerTrusted(user, user, user, equal, isAdmin)).toBe(true)
  expect(windowsOwnerTrusted(tokenOwner, user, tokenOwner, equal, isAdmin)).toBe(true)
  expect(windowsOwnerTrusted(admin, user, admin, equal, isAdmin)).toBe(true)
  expect(windowsOwnerTrusted(admin, user, user, equal, isAdmin)).toBe(true)
  expect(windowsOwnerTrusted(0n, user, admin, equal, isAdmin)).toBe(false)
  expect(windowsOwnerTrusted(other, user, admin, equal, isAdmin)).toBe(false)
})

test("an unreadable account metadata layout is not a known empty pointer", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-metadata-"))
  const dir = join(parent, "account")
  try {
    expect(await accountMetadata(dir, "development")).toEqual({ handle: null, revoking: false, accountId: null, legacyCleanup: null })
    await ensurePrivateDirectory(dir)
    const path = join(dir, "development.keyring.sqlite")
    using malformed = new Database(path)
    await chmod(path, 0o600)
    malformed.run("CREATE TABLE unrelated (id INTEGER)")
    await expect(accountMetadata(dir, "development")).rejects.toThrow(/no such table: account/)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("keeps the live pointer until keyring deletion is confirmed and resumes the same clear", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const dir = join(parent, "account")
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
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("reads and clears a verifying grant-bearing record", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const dir = join(parent, "account")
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
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("fences revocation through the canonical account.revoking column", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const dir = join(parent, "account")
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
    expect(await accountMetadata(dir, "development")).toEqual({ handle: null, revoking: false, accountId: grant.sub, legacyCleanup: null })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("keeps the policy grant beside the active grant and through the revocation fence", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const grant = grantFor()
  const policy = { ...grantFor(), org: randomUUID() }
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        const first = await store.write({ phase: "active", grant })
        const second = await store.write({ phase: "active", grant, policy })
        expect(second).not.toBe(first)
        expect(await store.read()).toEqual({ phase: "active", grant, policy })
        await store.fenceRevocation()
        expect(await store.read()).toEqual({ phase: "revoking", refresh: grant.refresh, policy })
      },
      keys.factory,
    )
  } finally {
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("records the verified subject only when an active grant is published and keeps it across clear", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const dir = join(parent, "account")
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
          legacyCleanup: null,
        })
      },
      keys.factory,
    )
    expect(await accountMetadata(dir, "development")).toEqual({
      handle: expect.any(String),
      revoking: false,
      accountId: grant.sub,
      legacyCleanup: null,
    })

    await withAccountStore(dir, "development", (store) => store.clear(), keys.factory)
    expect(await accountMetadata(dir, "development")).toEqual({ handle: null, revoking: false, accountId: grant.sub, legacyCleanup: null })
    expect(keys.items.size).toBe(0)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("persists a pending legacy cleanup until a retry clears it and clears it on sign-out", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const grant = grantFor()
  const legacyCleanup = { database: join(parent, "profile.sqlite"), ids: ["legacy"] }
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write({ phase: "active", grant }, undefined, legacyCleanup)
        expect(await store.metadata()).toMatchObject({ handle: expect.any(String), legacyCleanup })
      },
      keys.factory,
    )
    // Another process/client reads the same durable debt.
    expect(await accountMetadata(dir, "development")).toMatchObject({ legacyCleanup })

    await withAccountStore(dir, "development", (store) => store.clearCleanupPending(), keys.factory)
    expect(await accountMetadata(dir, "development")).toMatchObject({ legacyCleanup: null })

    await withAccountStore(dir, "development", (store) => store.write({ phase: "active", grant }, undefined, legacyCleanup), keys.factory)
    await withAccountStore(dir, "development", (store) => store.clear(), keys.factory)
    expect(await accountMetadata(dir, "development")).toMatchObject({ handle: null, legacyCleanup: null })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("migrates a legacy account table to the canonical revoking column", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-store-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  const file = join(dir, "development.keyring.sqlite")
  const handle = randomUUID()
  try {
    await ensurePrivateDirectory(dir)
    const legacy = new Database(file)
    legacy.exec(
      "CREATE TABLE account (id INTEGER PRIMARY KEY CHECK (id = 1), handle TEXT) STRICT;" +
        "INSERT INTO account (id, handle) VALUES (1, '" +
        handle +
        "');",
    )
    legacy.close()
    await chmod(file, 0o600)
    expect(await accountMetadata(dir, "development")).toEqual({
      handle,
      revoking: false,
      accountId: null,
      legacyCleanup: null,
    })

    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.fenceRevocation()
        expect(await store.metadata()).toEqual({ handle, revoking: true, accountId: null, legacyCleanup: null })
      },
      keys.factory,
    )

    using check = new Database(file, { readonly: true })
    expect(check.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'revoking'").get()).toBeTruthy()
    expect(check.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'verified_sub'").get()).toBeTruthy()
  } finally {
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("stores a grant in an owner-only file without a keyring and reads it across a restart", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-file-"))
  const dir = join(parent, "account")
  const grant = grantFor()
  let handle = ""
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        handle = await store.write({ phase: "active", grant })
        expect(await store.read()).toEqual({ phase: "active", grant })
      },
      undefined,
      "file",
    )
    const file = join(dir, "development.secrets", handle + ".json")
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ phase: "active", grant })

    // A keyring that appears later must not make the file-backed live grant look absent or mint a second one.
    // The selected backend governs new writes only; the live handle is read from the custody that holds it.
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        expect(await store.read()).toEqual({ phase: "active", grant })
        expect((await store.metadata()).handle).toBe(handle)
      },
      undefined,
      "keyring",
    )

    await withAccountStore(dir, "development", (store) => store.clear(), undefined, "file")
    expect(await accountMetadata(dir, "development")).toMatchObject({ handle: null })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("refuses a symlinked or malformed file-backed account record", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-file-"))
  const dir = join(parent, "account")
  const grant = grantFor()
  let handle = ""
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        handle = await store.write({ phase: "active", grant })
      },
      undefined,
      "file",
    )
    const file = join(dir, "development.secrets", handle + ".json")
    await writeFile(join(dir, "outside.json"), "{}", { mode: 0o600 })
    await rename(file, file + ".original")
    await symlink(join(dir, "outside.json"), file)
    await expect(
      withAccountStore(dir, "development", (store) => store.read(), undefined, "file"),
    ).rejects.toThrow(/ELOOP|not private/)

    await rm(file)
    await rename(file + ".original", file)
    await writeFile(file, "not a record")
    await expect(
      withAccountStore(dir, "development", (store) => store.read(), undefined, "file"),
    ).rejects.toThrow(/Invalid Kilo account credential record/)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("a gated file retirement does not delay publishing or reading the active keyring grant", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-custody-"))
  const dir = join(parent, "account")
  const entered = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<void>()
  const removed = Promise.withResolvers<void>()
  try {
    const grant = grantFor()
    const verifying = await withAccountStore(dir, "development", (store) => store.write({ phase: "verifying", grant }), undefined, "file")
    await drainAccountMaintenance()
    const keys = memoryKeyring()
    const publishing = withAccountStore(dir, "development", (store) => store.write({ phase: "active", grant }), keys.factory, "keyring",
      (root, env, handle) => {
        const files = fileKeyring(root, env, handle)
        return { ...files, async clear(signal) {
          if (handle !== verifying || !signal) throw new Error("Expected a deadline for the retired file")
          entered.resolve(signal)
          await release.promise
          const deleted = await files.clear(signal)
          removed.resolve()
          return deleted
        } }
      },
    )
    expect(await Promise.race([publishing.then(() => "published"), entered.promise.then(() => "cleanup")])).toBe("published")
    const deadline = await entered.promise
    expect(deadline.aborted).toBe(false)
    expect(await withAccountStore(dir, "development", (store) => store.read(), keys.factory)).toEqual({ phase: "active", grant })
    expect(await readdir(join(dir, "development.secrets"))).toEqual([verifying + ".json"])
    release.resolve()
    await removed.promise
    expect(await readdir(join(dir, "development.secrets"))).toEqual([])
  } finally {
    release.resolve()
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("the next account lock removes an interrupted file publication without touching the live grant", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-interrupted-"))
  const dir = join(parent, "account")
  try {
    const grant = grantFor()
    const live = await withAccountStore(dir, "development", (store) => store.write({ phase: "active", grant }), undefined, "file")
    await drainAccountMaintenance()
    const abandoned = randomUUID()
    const root = join(dir, "development.secrets")
    {
      using metadata = new Database(join(dir, "development.keyring.sqlite"))
      metadata.run("INSERT INTO retired (handle, confirmed, backend) VALUES (?, 0, 'file')", [abandoned])
    }
    await fileKeyring(dir, "development", abandoned).write(JSON.stringify({ phase: "verifying", grant }))
    await rename(join(root, `${abandoned}.json`), join(root, `${abandoned}.${randomUUID()}.tmp`))
    const removed = Promise.withResolvers<void>()

    await withAccountStore(dir, "development", async (store) => {
      expect(await store.read()).toEqual({ phase: "active", grant })
    }, undefined, "file", (dir, env, handle) => {
      const store = fileKeyring(dir, env, handle)
      return { ...store, async clear(signal) {
        const deleted = await store.clear(signal)
        removed.resolve()
        return deleted
      } }
    })
    await removed.promise
    expect(await readdir(root)).toEqual([`${live}.json`])
  } finally {
    await drainAccountMaintenance()
    await rm(parent, { recursive: true, force: true })
  }
})

test("refuses a macOS grant whose ACL grants a second user access despite mode 0600", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kilo-account-acl-"))
  const root = join(dir, "development.secrets")
  const record = join(root, "fixture.json")
  let widened: string | undefined
  const run: Run = async (command, args) => {
    if (command === "/bin/chmod") {
      expect(args[0]).toBe("-N")
      expect(args[1]).not.toBe(widened)
      return { stdout: "" }
    }
    expect(command).toBe("/bin/ls")
    return { stdout: args[1] === widened ? "-rw-------+\n 0: user:someone allow read\n" : "-rw------- " }
  }
  try {
    const key = fileKeyring(dir, "development", "fixture", run, "darwin")
    await key.write("fixture")
    for (const path of [record, root]) {
      widened = path
      await expect(key.read()).rejects.toThrow(/not private/)
    }
    await expect(key.write("replacement")).rejects.toThrow(/not private/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== "win32")(
  "rejects a Windows grant when its record or directory grants access to another SID",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "kilo-account-dacl-"))
    try {
      for (const path of ["fixture.json", "."]) {
        const instance = join(dir, path === "." ? "directory" : "record")
        const key = fileKeyring(instance, "development", "fixture")
        await key.write("fixture")
        execFileSync("icacls.exe", [join(instance, "development.secrets", path), "/grant", "*S-1-1-0:R"], {
          stdio: "pipe",
        })
        await expect(key.read()).rejects.toThrow(/not private/)
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test.skipIf(process.platform !== "win32")("rejects a junction above the Windows credential directory", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "kilo-account-junction-"))
  const target = join(sandbox, "target")
  const alias = join(sandbox, "alias")
  const real = fileKeyring(join(target, "account"), "development", "fixture")
  try {
    await real.write("fixture")
    await symlink(target, alias, "junction")
    const redirected = fileKeyring(join(alias, "account"), "development", "fixture")
    await expect(redirected.read()).rejects.toThrow(/not private/)
    await expect(redirected.write("replacement")).rejects.toThrow(/not private/)
    await expect(redirected.clear()).rejects.toThrow(/not private/)
    expect(await real.read()).toBe("fixture")
    expect(await real.clear()).toBe(true)
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})

test("does not leave an unpublished file when the credential write fails after opening it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kilo-account-failed-write-"))
  const root = join(dir, "development.secrets")
  const run: Run = async (command, args) => {
    const path = args[1]
    if (command === "/bin/chmod" && path?.endsWith(".tmp")) {
      expect(await readdir(root)).toContain(path.slice(root.length + 1))
      throw new Error("fixture permission failure")
    }
    return { stdout: "drwx------ " }
  }
  try {
    await expect(fileKeyring(dir, "development", "fixture", run, "darwin").write("fixture")).rejects.toThrow("fixture permission failure")
    expect(await readdir(root)).toEqual([])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("withAccountStore retries past transient BEGIN IMMEDIATE lock contention and fails cleanly at the deadline", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-account-lock-retry-"))
  const dir = join(parent, "account")
  const keys = memoryKeyring()
  try {
    const grant = grantFor()
    await withAccountStore(dir, "development", (store) => store.write({ phase: "active", grant }), keys.factory)
    const blocker = new Database(join(dir, "development.lock.sqlite"))
    try {
      let released = false
      blocker.run("BEGIN IMMEDIATE")
      // Real SQLite BEGIN IMMEDIATE contention across two connections requires real elapsed time for the async retry loop.
      const timer = setTimeout(() => {
        released = true
        blocker.run("COMMIT")
      }, 120)
      try {
        const read = await withAccountStore(
          dir,
          "development",
          (store) => {
            expect(released).toBe(true)
            return store.read()
          },
          keys.factory,
        )
        expect(read).toEqual({ phase: "active", grant })
      } finally {
        clearTimeout(timer)
      }
      blocker.run("BEGIN IMMEDIATE")
      await expect(
        withAccountStore(dir, "development", (store) => store.read(), keys.factory, undefined, undefined, 60),
      ).rejects.toThrow("Another Kilo account operation is running")
    } finally {
      try {
        blocker.run("ROLLBACK")
      } catch {
        // Already committed or rolled back above.
      }
      blocker.close()
    }
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== "linux")(
  "selectCustody honors KILO_ACCOUNT_BACKEND=file on Linux even with an unreachable session bus",
  async () => {
    const priorBackend = process.env.KILO_ACCOUNT_BACKEND
    const priorDbus = process.env.DBUS_SESSION_BUS_ADDRESS
    const priorRuntime = process.env.XDG_RUNTIME_DIR
    try {
      // An unreachable unix bus makes unpatched selectCustody() fail during D-Bus probing, proving the override runs.
      process.env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/nonexistent/kilo-test-bus"
      delete process.env.KILO_ACCOUNT_BACKEND
      await expect(selectCustody("development")).rejects.toThrow(/KILO_ACCOUNT_BACKEND=file/)

      process.env.KILO_ACCOUNT_BACKEND = "file"
      expect(await selectCustody("development")).toBe("file")

      delete process.env.DBUS_SESSION_BUS_ADDRESS
      delete process.env.XDG_RUNTIME_DIR
      await expect(linuxKeyring("development", "fixture").read()).rejects.toThrow(/kilo2 account logout.*KILO_ACCOUNT_BACKEND=file/)
    } finally {
      if (priorBackend === undefined) delete process.env.KILO_ACCOUNT_BACKEND
      else process.env.KILO_ACCOUNT_BACKEND = priorBackend
      if (priorDbus === undefined) delete process.env.DBUS_SESSION_BUS_ADDRESS
      else process.env.DBUS_SESSION_BUS_ADDRESS = priorDbus
      if (priorRuntime === undefined) delete process.env.XDG_RUNTIME_DIR
      else process.env.XDG_RUNTIME_DIR = priorRuntime
    }
  },
)
