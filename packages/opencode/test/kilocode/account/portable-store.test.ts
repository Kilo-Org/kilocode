import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { rejects } from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { chmod, link, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join, win32 } from "node:path"
import { loginFlow } from "../../../src/kilocode/account/browser"
import { CredentialFacilityAbsent, type NativeBackend } from "../../../src/kilocode/account/custody/types"
import { fileCredentials } from "../../../src/kilocode/account/file"
import { accountLocation } from "../../../src/kilocode/account/local"
import { loadMacAccountBackend, nativeCredentials } from "../../../src/kilocode/account/native"
import { accountStoreVersion, withAccountStore } from "../../../src/kilocode/account/store"
import { windowsAccountFile, windowsOwnerTrusted } from "../../../src/kilocode/account/windows-path"
import { openWindowsBrowser } from "../../../src/kilocode/account/windows-shell"
import { AccountError } from "../../../src/kilocode/account/uts"

const sid = randomUUID()
const refresh = "kilo_rt_" + Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") + randomBytes(32).toString("base64url")
const grant = { sub: "fixture-subject", sid, refresh, key: "fixture-key" }
const enrolling = { phase: "enrolling", key: "fixture-device-key" } as const

function backend(vault: Map<string, string>, overrides: Partial<NativeBackend> = {}): NativeBackend {
  return {
    generate() {
      throw new Error("device keys are unused")
    },
    publicJwk() {
      throw new Error("device keys are unused")
    },
    sign() {
      throw new Error("device keys are unused")
    },
    deleteKey() {
      throw new Error("device keys are unused")
    },
    readRefresh: (name) => vault.get(name),
    writeRefresh: (name, value) => {
      if (vault.has(name)) throw new Error("duplicate credential")
      vault.set(name, value)
    },
    deleteRefresh: (name) => {
      vault.delete(name)
    },
    ...overrides,
  }
}

function normalize(value: string) {
  return value.replaceAll("\\", "/")
}

// The store creates and validates its own owner-only directory. A Node temp directory inherits the
// runner's ambient ACLs on Windows, so point the store at a fresh child that it creates itself.
async function privateStore(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  return { root, dir: join(root, "store") }
}

test("account data directory follows each supported platform store", () => {
  expect(normalize(accountLocation("linux", { XDG_DATA_HOME: "/tmp/xdg" }, "/home/u").dir)).toBe("/tmp/xdg/kilo-uts")
  expect(normalize(accountLocation("linux", { XDG_DATA_HOME: "relative" }, "/home/u").dir)).toBe(
    "/home/u/.local/share/kilo-uts",
  )
  expect(normalize(accountLocation("darwin", {}, "/Users/u").dir)).toBe(
    "/Users/u/Library/Application Support/kilo-uts",
  )
  expect(normalize(accountLocation("win32", { XDG_DATA_HOME: "C:\\tests\\data" }, "C:\\tests\\home").dir)).toBe(
    "C:/tests/data/kilo-uts",
  )
  expect(normalize(accountLocation("win32", { XDG_DATA_HOME: "C:/tests/data" }, "C:\\tests\\home").dir)).toBe(
    "C:/tests/data/kilo-uts",
  )
  expect(normalize(accountLocation("win32", { XDG_DATA_HOME: "C:\\" }, "C:\\tests\\home").dir)).toBe("C:/kilo-uts")
  expect(normalize(accountLocation("win32", { XDG_DATA_HOME: "C:/" }, "C:\\tests\\home").dir)).toBe("C:/kilo-uts")
  expect(normalize(accountLocation("win32", { XDG_DATA_HOME: "D:\\kilo-data\\" }, "C:\\tests\\home").dir)).toBe(
    "D:/kilo-data/kilo-uts",
  )
  expect(normalize(accountLocation("win32", { XDG_DATA_HOME: "D:/kilo-data/" }, "C:\\tests\\home").dir)).toBe(
    "D:/kilo-data/kilo-uts",
  )
  expect(
    normalize(
      accountLocation(
        "win32",
        { XDG_DATA_HOME: "C:\\tests\\data", KILO_TEST_HOME: "C:\\injected\\home" },
        "C:\\tests\\home",
      ).dir,
    ),
  ).toBe("C:/tests/data/kilo-uts")
  expect(normalize(accountLocation("darwin", { KILO_CLI_UTS_ENVIRONMENT: "staging" }, "/Users/u").env)).toBe("staging")
  expect(() => accountLocation("freebsd", {}, "/home/u")).toThrow("supported system credential store")
  let rejected: unknown
  try {
    accountLocation("freebsd", {}, "/home/u")
  } catch (error) {
    rejected = error
  }
  expect(rejected).toBeInstanceOf(AccountError)
  if (!(rejected instanceof AccountError)) throw new Error("expected an AccountError")
  expect(rejected.reason).toBe("store_prerequisite_absent")
})

test.if(process.platform === "win32")("Windows account store falls back to known LocalAppData for non-local XDG_DATA_HOME values", () => {
  const env = { ...process.env }
  delete env.XDG_DATA_HOME
  const expected = normalize(win32.join(env.LOCALAPPDATA ?? win32.join(homedir(), "AppData", "Local"), "kilo-uts"))
  for (const xdg of [undefined, "relative", "\\\\server\\share", "\\foo", "/c/Users/x", "\\\\?\\C:\\tests\\data"]) {
    expect(normalize(accountLocation("win32", { ...env, XDG_DATA_HOME: xdg }).dir)).toBe(expected)
  }
})

test.if(process.platform === "win32")("an inherited LOCALAPPDATA cannot redirect the account store", () => {
  const env = { ...process.env }
  delete env.XDG_DATA_HOME
  const trusted = accountLocation("win32", env).dir
  const known = normalize(win32.join(env.LOCALAPPDATA ?? win32.join(homedir(), "AppData", "Local"), "kilo-uts"))
  expect(normalize(trusted)).toBe(known)
  const injected = win32.join(homedir(), "kilo-injected-appdata")
  const module = new URL("../../../src/kilocode/account/local.ts", import.meta.url).href
  const run = (overrides: Record<string, string>) =>
    Bun.spawnSync([
      process.execPath, "--no-env-file", "-e",
      `import { accountLocation } from ${JSON.stringify(module)}; process.stdout.write(accountLocation().dir)`,
    ], { env: { ...env, ...overrides } })
  const result = run({ LOCALAPPDATA: injected, KILO_TEST_HOME: injected, HOME: injected, USERPROFILE: injected })
  expect(result.exitCode).toBe(0)
  expect(result.stdout.toString()).toBe(trusted)
  expect(trusted).not.toBe(win32.join(injected, "kilo-uts"))
  const xdg = win32.join(homedir(), "kilo-xdg")
  const scoped = run({ XDG_DATA_HOME: xdg, LOCALAPPDATA: injected, KILO_TEST_HOME: injected, HOME: injected, USERPROFILE: injected })
  expect(scoped.exitCode).toBe(0)
  expect(normalize(scoped.stdout.toString())).toBe(normalize(win32.join(xdg, "kilo-uts")))
})

for (const platform of ["macOS", "Windows"] as const) {
  test(platform + " account store writes, reads and deletes through the native credential primitive", async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-account-"))
    const dir = join(root, "store")
    const vault = new Map<string, string>()
    const native = nativeCredentials(() => backend(vault))
    try {
      await withAccountStore(
        dir,
        "development",
        async (store) => {
          expect(await store.read()).toBeUndefined()
          await store.write(enrolling)
          expect(await store.read()).toEqual(enrolling)
          expect(accountStoreVersion(dir, "development")).not.toBeNull()
          await store.write({ phase: "verifying", grant })
          expect(await store.read()).toEqual({ phase: "verifying", grant })
          store.verify(grant.sub)
          await store.write({ phase: "active", grant })
          expect(await store.read()).toEqual({ phase: "active", grant })
          await store.clear()
          expect(await store.read()).toBeUndefined()
          expect(accountStoreVersion(dir, "development")).toBeNull()
        },
        native,
      )
      expect(vault.size).toBe(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test(platform + " missing native store is reported as the legacy sign-in signal", async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-missing-"))
    const dir = join(root, "store")
    const vault = new Map<string, string>()
    try {
      await withAccountStore(
        dir,
        "development",
        (store) => store.write(enrolling),
        nativeCredentials(() => backend(vault)),
      )
      const missing = nativeCredentials(() => {
        throw new CredentialFacilityAbsent("no system credential store")
      })
      await expect(
        withAccountStore(dir, "development", (store) => store.read(), missing),
      ).rejects.toMatchObject({ reason: "store_prerequisite_absent" })
      await expect(
        withAccountStore(dir, "development", (store) => store.write({ phase: "verifying", grant }), missing),
      ).rejects.toMatchObject({ reason: "store_prerequisite_absent" })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test(platform + " native failure is never reported as a signed-out account", async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-locked-"))
    const dir = join(root, "store")
    const vault = new Map<string, string>()
    let locked = false
    const native = nativeCredentials(() =>
      backend(vault, {
        readRefresh: (name) => {
          if (locked) throw new Error("credential store is locked")
          return vault.get(name)
        },
      }),
    )
    try {
      await withAccountStore(
        dir,
        "development",
        async (store) => {
          await store.write(enrolling)
          locked = true
          await expect(store.read()).rejects.toMatchObject({ reason: "store_unavailable" })
        },
        native,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test(platform + " clear verifies deletion instead of assuming it succeeded", async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-delete-"))
    const dir = join(root, "store")
    const vault = new Map<string, string>()
    const native = nativeCredentials(() => backend(vault, { deleteRefresh() {} }))
    try {
      await expect(
        withAccountStore(
          dir,
          "development",
          async (store) => {
            await store.write(enrolling)
            await store.clear()
          },
          native,
        ),
      ).rejects.toMatchObject({ reason: "store_unavailable" })
      expect(vault.size).toBe(1)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test(platform + " refuses a record larger than the native credential limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-large-"))
    const dir = join(root, "store")
    const vault = new Map<string, string>()
    const native = nativeCredentials(() => backend(vault))
    try {
      await expect(
        withAccountStore(
          dir,
          "development",
          (store) => store.write({ phase: "enrolling", key: "A".repeat(2_600) }),
          native,
        ),
      ).rejects.toMatchObject({ reason: "store_unavailable" })
      expect(vault.size).toBe(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
}

test.if(process.platform !== "win32")("pre-isolation v2 metadata is quarantined and v1 starts fresh", async () => {
  // The exact schema a pre-isolation v2 preview wrote into kilo-uts/<env>.keyring.sqlite:
  // a NOT NULL backend defaulted to 'keyring', a legacy_cleanup column, and mac_keychain_items.
  const seed = async (dir: string, handle: string | null, revoking: number, backend: string) => {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const file = join(dir, "development.keyring.sqlite")
    const db = new Database(file)
    db.exec(
      "CREATE TABLE account (id INTEGER PRIMARY KEY CHECK (id = 1), handle TEXT, revoking INTEGER NOT NULL DEFAULT 0, verified_sub TEXT, legacy_cleanup TEXT, backend TEXT NOT NULL DEFAULT 'keyring') STRICT;" +
        "CREATE TABLE mac_keychain_items (handle TEXT PRIMARY KEY, item TEXT) STRICT;" +
        "CREATE TABLE retired (handle TEXT PRIMARY KEY, confirmed INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0, backend TEXT DEFAULT 'native') STRICT;" +
        "CREATE TABLE policy_revocations (handle TEXT PRIMARY KEY, backend TEXT, stored INTEGER NOT NULL DEFAULT 0, publication_version TEXT) STRICT;",
    )
    db.run("INSERT INTO account (id, handle, revoking, verified_sub, legacy_cleanup, backend) VALUES (1, ?, ?, ?, NULL, ?)", [
      handle,
      revoking,
      "foreign-subject",
      backend,
    ])
    db.run("INSERT INTO mac_keychain_items (handle, item) VALUES (?, 'foreign-item')", [randomUUID()])
    db.run("INSERT INTO retired (handle, confirmed, checked, backend) VALUES (?, 1, 0, 'mac-keychain')", [randomUUID()])
    db.run("INSERT INTO policy_revocations (handle, backend, stored) VALUES (?, 'keyring', 1)", [randomUUID()])
    db.close()
    await chmod(file, 0o600)
    if (handle) {
      const secrets = join(dir, "development.secrets")
      await mkdir(secrets, { recursive: true, mode: 0o700 })
      await writeFile(join(secrets, handle + ".json"), JSON.stringify({ phase: "active" }), { mode: 0o600 })
    }
    return file
  }

  for (const [handle, revoking, backend] of [
    [null, 0, "keyring"],
    [randomUUID(), 2, "mac-keychain"],
    [randomUUID(), 0, "file"],
  ] as const) {
    const { root, dir } = await privateStore("kilo-uts-foreign-")
    try {
      const file = await seed(dir, handle, revoking, backend)
      expect(accountStoreVersion(dir, "development")).toBeNull()
      await withAccountStore(
        dir,
        "development",
        async (store) => {
          expect(await store.read()).toBeUndefined()
          expect(store.version()).toBeNull()
          await store.write(enrolling)
          expect(await store.read()).toEqual(enrolling)
        },
        fileCredentials(dir),
      )
      expect(accountStoreVersion(dir, "development")).not.toBeNull()
      // The preview database sits untouched under its quarantine name, rows included.
      const entries = await readdir(dir)
      const backup = entries.find((name) => name.startsWith("development.keyring.sqlite.v2-quarantine."))
      expect(backup).toBeDefined()
      using quarantined = new Database(join(dir, backup!), { readonly: true })
      const account = quarantined
        .query<{ backend: string; revoking: number }, []>("SELECT backend, revoking FROM account WHERE id = 1")
        .get()
      expect(account).toEqual({ backend, revoking })
      expect(quarantined.query("SELECT handle FROM mac_keychain_items").all()).toHaveLength(1)
      expect(quarantined.query("SELECT handle FROM retired").all()).toHaveLength(1)
      expect(quarantined.query("SELECT handle FROM policy_revocations").all()).toHaveLength(1)
      if (handle) {
        expect(await Bun.file(join(dir, "development.secrets", handle + ".json")).exists()).toBe(true)
      }
      // The fresh store carries none of the foreign rows.
      using fresh = new Database(file, { readonly: true })
      expect(fresh.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mac_keychain_items'").get()).toBeNull()
      expect(fresh.query("SELECT handle FROM retired").all()).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})

test("Windows launches the full authorization URL within a balanced STA", () => {
  const url = "https://issuer.example.invalid/authorize?state=a&redirect_uri=http%3A%2F%2F127.0.0.1%3A8080%2Fcallback"
  let initialized = false
  let launches = 0
  let releases = 0
  let status = 0
  let result = 33n
  const shell = {
    initialize(flags: number) {
      expect(flags).toBe(6)
      expect(initialized).toBe(false)
      initialized = status >= 0
      return status
    },
    execute(target: Buffer) {
      expect(initialized).toBe(true)
      expect(target.toString("utf16le")).toBe(url + "\0")
      launches++
      return result
    },
    uninitialize() {
      expect(initialized).toBe(true)
      initialized = false
      releases++
    },
  }
  openWindowsBrowser(url, shell)
  status = 1 // S_FALSE still increments the COM initialization count.
  result = 31n // No association for the protocol.
  expect(() => openWindowsBrowser(url, shell)).toThrow("Could not open the browser")
  status = 0x80010106 | 0 // RPC_E_CHANGED_MODE; no STA or extra cleanup is possible.
  expect(() => openWindowsBrowser(url, shell)).toThrow("Could not open the browser")
  expect({ launches, releases, initialized }).toEqual({ launches: 2, releases: 2, initialized: false })
})

test("only Linux needs a desktop display variable to open a login browser", () => {
  for (const platform of ["darwin", "win32"] as const) {
    expect(loginFlow(false, true, platform, {})).toBe("browser")
    expect(loginFlow(false, true, platform, { SSH_CONNECTION: "remote" })).toBe("device")
    expect(loginFlow(false, true, platform, { SSH_TTY: "remote" })).toBe("device")
    expect(loginFlow(true, true, platform, {})).toBe("device")
    expect(loginFlow(false, false, platform, {})).toBe("device")
  }
  expect(loginFlow(false, true, "linux", {})).toBe("device")
  expect(loginFlow(false, true, "linux", { WAYLAND_DISPLAY: "wayland-0" })).toBe("browser")
})

test("only a qualifying macOS signature opens the login Keychain; verification errors are not absence", async () => {
  const vault = new Map<string, string>()
  const load = () => backend(vault)
  const unsigned = nativeCredentials(() => loadMacAccountBackend(() => false, () => {
    throw new Error("must not open the Keychain without the signature")
  }))
  await rejects(unsigned.probe(), { reason: "store_prerequisite_absent" })
  const verificationFailed = nativeCredentials(() => loadMacAccountBackend(() => {
    throw new Error("could not inspect signing information")
  }, load))
  await rejects(verificationFailed.probe(), { reason: "store_unavailable" })
  const signed = nativeCredentials(() => loadMacAccountBackend(() => true, load))
  const credential = signed("development", randomUUID())
  await credential.write("test account credential")
  expect(await credential.read()).toBe("test account credential")
})

test.if(process.platform === "win32")("SQLite cannot open through a store or ancestor junction", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-junction-"))
  const real = join(root, "real")
  const dir = join(real, "store")
  const alias = join(root, "alias")
  const leaf = join(root, "leaf")
  try {
    await mkdir(real)
    await withAccountStore(dir, "development", async () => {})
    await symlink(real, alias, "junction")
    await symlink(dir, leaf, "junction")
    for (const unsafe of [leaf, join(alias, "store")]) {
      await rejects(withAccountStore(unsafe, "development", async () => {}), /reparse points/)
      expect(() => accountStoreVersion(unsafe, "development")).toThrow("reparse points")
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test.if(process.platform === "win32")("only owner-private store directories and SQLite files can be opened", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-acl-"))
  const dir = join(root, "store")
  const file = join(dir, "development.keyring.sqlite")
  const alias = join(root, "hardlink.sqlite")
  try {
    await withAccountStore(dir, "development", async () => {})
    expect(accountStoreVersion(dir, "development")).toBeNull()
    await link(file, alias)
    await rejects(withAccountStore(dir, "development", async () => {}), /private, regular SQLite files/)
    expect(() => accountStoreVersion(dir, "development")).toThrow("private, regular SQLite files")
    await rm(alias)
    await symlink(root, file + "-wal", "junction")
    await rejects(withAccountStore(dir, "development", async () => {}), /reparse points/)
    expect(() => accountStoreVersion(dir, "development")).toThrow("reparse points")
    await rm(file + "-wal")
    const grant = Bun.spawnSync(["icacls.exe", dir, "/grant", "*S-1-1-0:(RX)"])
    expect(grant.exitCode).toBe(0)
    await rejects(withAccountStore(dir, "development", async () => {}), /owner-only permissions/)
    expect(() => accountStoreVersion(dir, "development")).toThrow("owner-only permissions")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("Windows account store owner check accepts TokenUser, TokenOwner, and BUILTIN\\Administrators while rejecting other owners", () => {
  const user = 100n
  const admin = 544n
  const other = 1002n
  const equal = (left: bigint, right: bigint) => left === right
  const isAdmin = (sid: bigint) => sid === admin

  expect(windowsOwnerTrusted(user, user, user, equal, isAdmin)).toBe(true)
  expect(windowsOwnerTrusted(admin, user, admin, equal, isAdmin)).toBe(true)
  expect(windowsOwnerTrusted(admin, user, user, equal, isAdmin)).toBe(true)
  expect(windowsOwnerTrusted(0n, user, admin, equal, isAdmin)).toBe(false)
  expect(windowsOwnerTrusted(other, user, admin, equal, isAdmin)).toBe(false)
})

test("a disappearing SQLite sidecar does not hide access errors or invalidate the database", () => {
  const file = "C:\\fixture\\account.sqlite"
  const info = { isFile: () => true, nlink: 1 }
  let goneAt: "stat" | "acl" | "denied" = "stat"
  const probe = {
    attributes(path: string) {
      return path === file || path === file + "-wal" ? 0 : undefined
    },
    stat(path: string, { throwIfNoEntry }: { throwIfNoEntry: boolean }) {
      if (path !== file && goneAt === "stat") {
        if (throwIfNoEntry) throw new Error("missing sidecar")
        return undefined
      }
      return info
    },
    privateAcl(path: string, _directory: boolean, allowMissing?: boolean) {
      if (path === file) return true
      if (goneAt === "acl" && allowMissing) return false
      throw new Error("cannot inspect sidecar permissions")
    },
  }
  expect(windowsAccountFile(file, probe)).toBe(true)
  goneAt = "acl"
  expect(windowsAccountFile(file, probe)).toBe(true)
  goneAt = "denied"
  expect(() => windowsAccountFile(file, probe)).toThrow("cannot inspect sidecar permissions")
})

test("a saved native handle survives a keyring outage without being re-stamped", async () => {
  const { root, dir } = await privateStore("kilo-uts-outage-")
  const vault = new Map<string, string>()
  const native = nativeCredentials(() => backend(vault))
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        store.verify(grant.sub)
        await store.write({ phase: "active", grant })
      },
      undefined,
      async () => ({ name: "native", factory: native }),
    )
    const version = accountStoreVersion(dir, "development")
    expect(version).not.toBeNull()
    const unavailable = nativeCredentials(() => {
      throw new CredentialFacilityAbsent("keyring down")
    })
    await rejects(
      withAccountStore(
        dir,
        "development",
        async (store) => {
          await store.read()
        },
        undefined,
        async (saved) => {
          expect(saved).toBe("native")
          return { name: "native", factory: unavailable }
        },
      ),
      /keyring down|Kilo/,
    )
    // A keyring outage must not clear or re-tag the native pointer.
    expect(accountStoreVersion(dir, "development")).toBe(version)
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        expect((await store.read())?.phase).toBe("active")
      },
      undefined,
      async () => ({ name: "native", factory: native }),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("a signed-out read does not pin custody before the first grant", async () => {
  const { root, dir } = await privateStore("kilo-uts-custody-")
  const vault = new Map<string, string>()
  const native = nativeCredentials(() => backend(vault))
  const selected: Array<"native" | "file" | null> = []
  const select = async (saved: "native" | "file" | null) => {
    selected.push(saved)
    return { name: "native" as const, factory: native }
  }
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        expect(await store.read()).toBeUndefined()
        expect(store.backend()).toBeNull()
      },
      undefined,
      select,
    )
    // The empty read must not have persisted a backend: the first enrollment chooses and records it with its record.
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        await store.write(enrolling)
        expect(store.backend()).toBe("native")
      },
      undefined,
      select,
    )
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        expect((await store.read())?.phase).toBe("enrolling")
      },
      undefined,
      select,
    )
    expect(selected).toEqual([null, null, "native"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("signing out clears the custody tag so the next enrollment probes again", async () => {
  const { root, dir } = await privateStore("kilo-uts-empty-")
  const vault = new Map<string, string>()
  const native = nativeCredentials(() => backend(vault))
  const selected: Array<"native" | "file" | null> = []
  const select = async (saved: "native" | "file" | null) => {
    selected.push(saved)
    return { name: "native" as const, factory: native }
  }
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        store.verify(grant.sub)
        await store.write({ phase: "active", grant })
        expect(store.backend()).toBe("native")
        await store.clear()
        expect(store.backend()).toBeNull()
      },
      undefined,
      select,
    )
    // With no active record there is no custody to remember: the next enrollment probes and records its own.
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        expect(await store.read()).toBeUndefined()
      },
      undefined,
      select,
    )
    expect(selected).toEqual([null, null])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("a retired handle is cleaned through the backend that wrote it", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-retired-"))
  // The Windows store provisions its owner-only ACL only for a leaf it creates, so the store is a child directory.
  const dir = join(root, "store")
  const nativeVault = new Map<string, string>()
  let lateHandle = ""
  const native = nativeCredentials(() =>
    backend(nativeVault, {
      writeRefresh(name, value) {
        // The native write lands, then the call reports a timeout: the handle stays retired without a publish.
        nativeVault.set(name, value)
        lateHandle = name
        throw new Error("native write timed out after it landed")
      },
    }),
  )
  const file = fileCredentials(dir)
  try {
    await rejects(
      withAccountStore(
        dir,
        "development",
        (store) => store.write(enrolling),
        undefined,
        async () => ({ name: "native" as const, factory: native }),
      ),
      /store_unavailable|Kilo/,
    )
    expect(lateHandle).not.toBe("")
    expect(nativeVault.has(lateHandle)).toBe(true)
    // The next enrollment has no keyring and chooses file custody. The retired native write must still be removed
    // through its own backend instead of being looked up in the file store.
    const selected: Array<"native" | "file" | null> = []
    await withAccountStore(
      dir,
      "development",
      (store) => store.clear(),
      undefined,
      async (saved) => {
        selected.push(saved)
        return saved === "native"
          ? { name: "native" as const, factory: native }
          : { name: "file" as const, factory: file }
      },
    )
    expect(nativeVault.has(lateHandle)).toBe(false)
    expect(selected).toEqual([null, "native"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("an upgrade retires an untagged legacy handle through native custody", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-upgrade-"))
  const dir = join(root, "store")
  const handle = randomUUID()
  const vaults = { native: new Map<string, string>(), file: new Map<string, string>() }
  vaults.native.set(handle, JSON.stringify(enrolling))
  const custody = (vault: Map<string, string>) => (_env: string, name: string) => ({
    async read() {
      return vault.get(name)
    },
    async write(value: string) {
      vault.set(name, value)
    },
    async clear() {
      return vault.delete(name)
    },
  })
  try {
    // Let the store create the leaf first, so Windows provisions its owner-only ACL like any other store.
    await withAccountStore(dir, "development", async () => {})
    const metadata = join(dir, "development.keyring.sqlite")
    const db = new Database(metadata)
    // Replace the provisioned schema with the shipping base's: no backend column, so the retired handle has no tag.
    db.exec(
      "DROP TABLE retired; DROP TABLE account;" +
        "CREATE TABLE account (id INTEGER PRIMARY KEY CHECK (id = 1), handle TEXT, revoking INTEGER NOT NULL DEFAULT 0, verified_sub TEXT) STRICT;" +
        "CREATE TABLE retired (handle TEXT PRIMARY KEY, confirmed INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0) STRICT;" +
        "INSERT INTO account (id) VALUES (1);",
    )
    db.run("INSERT INTO retired (handle, confirmed) VALUES (?, 1)", [handle])
    db.close()
    // The upgrade has no keyring and selects file custody; the untagged row was written to native.
    const selected: Array<"native" | "file" | null> = []
    await withAccountStore(
      dir,
      "development",
      (store) => store.clear(),
      undefined,
      async (saved) => {
        selected.push(saved)
        return saved === "native"
          ? { name: "native" as const, factory: custody(vaults.native) }
          : { name: "file" as const, factory: custody(vaults.file) }
      },
    )
    expect(vaults.native.has(handle)).toBe(false)
    expect(selected).toEqual([null, "native"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("in-process account store callers acquire the lock in FIFO order without starving", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-fifo-"))
  const dir = join(root, "store")
  const vault = new Map<string, string>()
  const custody = (_env: string, name: string) => ({
    async read() {
      return vault.get(name)
    },
    async write(value: string) {
      vault.set(name, value)
    },
    async clear() {
      return vault.delete(name)
    },
  })
  try {
    const order: number[] = []
    const firstEntered = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    const first = withAccountStore(
      dir,
      "development",
      async () => {
        order.push(1)
        firstEntered.resolve()
        await releaseFirst.promise
      },
      custody,
    )
    await firstEntered.promise

    // Queue 8 concurrent callers behind holder #1 and verify strict FIFO acquisition order with zero barging.
    const rest = Array.from({ length: 8 }, (_, idx) =>
      withAccountStore(
        dir,
        "development",
        async () => {
          order.push(idx + 2)
          await Promise.resolve()
        },
        custody,
      ),
    )
    releaseFirst.resolve()
    await Promise.all([first, ...rest])
    expect(order).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])

    // Exercise the real wall-clock lock deadline (performance.now() + setTimeout) to prove a timed-out
    // waiter leaves the FIFO queue cleanly without stalling the waiter queued behind it.
    const blockerEntered = Promise.withResolvers<void>()
    const releaseBlocker = Promise.withResolvers<void>()
    const blocker = withAccountStore(
      dir,
      "development",
      async () => {
        blockerEntered.resolve()
        await releaseBlocker.promise
      },
      custody,
    )
    await blockerEntered.promise
    const timedOut = withAccountStore(dir, "development", async () => "never", custody, undefined, 30)
    const afterTimeout = withAccountStore(dir, "development", async () => "survived", custody, undefined, 2_000)
    await expect(timedOut).rejects.toMatchObject({ reason: "account_busy" })
    releaseBlocker.resolve()
    await blocker
    expect(await afterTimeout).toBe("survived")

    // If a holder finishes via microtask after a queued waiter's deadline has already elapsed
    // (before its overdue timer fires), the expired waiter must reject and hand off to the next waiter.
    const syncBlockerEntered = Promise.withResolvers<void>()
    const releaseSyncBlocker = Promise.withResolvers<void>()
    const syncBlocker = withAccountStore(
      dir,
      "development",
      async () => {
        syncBlockerEntered.resolve()
        await releaseSyncBlocker.promise
      },
      custody,
    )
    await syncBlockerEntered.promise
    const expiredAtHandoff = withAccountStore(dir, "development", async () => "expired", custody, undefined, 10)
    const freshBehind = withAccountStore(dir, "development", async () => "fresh", custody, undefined, 2_000)
    // Spin synchronously past the 10ms deadline so the setTimeout cannot fire before releaseSyncBlocker resolves.
    const until = performance.now() + 25
    while (performance.now() < until) {
      // intentional short busy-wait to test microtask handoff before overdue timer firing
    }
    releaseSyncBlocker.resolve()
    await syncBlocker
    await expect(expiredAtHandoff).rejects.toMatchObject({ reason: "account_busy" })
    expect(await freshBehind).toBe("fresh")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
