import { expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { NativeBackend } from "../../../src/kilocode/account/custody/types"
import { accountLocation } from "../../../src/kilocode/account/local"
import { nativeCredentials } from "../../../src/kilocode/account/native"
import { accountStoreVersion, withAccountStore } from "../../../src/kilocode/account/store"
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

test("account data directory follows each supported platform store", () => {
  expect(normalize(accountLocation("linux", { XDG_DATA_HOME: "/tmp/xdg" }, "/home/u").dir)).toBe("/tmp/xdg/kilo-uts")
  expect(normalize(accountLocation("linux", { XDG_DATA_HOME: "relative" }, "/home/u").dir)).toBe(
    "/home/u/.local/share/kilo-uts",
  )
  expect(normalize(accountLocation("darwin", {}, "/Users/u").dir)).toBe(
    "/Users/u/Library/Application Support/kilo-uts",
  )
  expect(normalize(accountLocation("win32", { LOCALAPPDATA: "/tmp/local" }, "/home/u").dir)).toBe("/tmp/local/kilo-uts")
  expect(normalize(accountLocation("win32", { LOCALAPPDATA: "relative" }, "/home/u").dir)).toBe(
    "/home/u/AppData/Local/kilo-uts",
  )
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
  expect(rejected.reason).toBe("store_unavailable")
})

for (const platform of ["macOS", "Windows"] as const) {
  test(platform + " account store writes, reads and deletes through the native credential primitive", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kilo-uts-account-"))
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
      await rm(dir, { recursive: true, force: true })
    }
  })

  test(platform + " missing native store is reported as the legacy sign-in signal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kilo-uts-missing-"))
    const vault = new Map<string, string>()
    try {
      await withAccountStore(
        dir,
        "development",
        (store) => store.write(enrolling),
        nativeCredentials(() => backend(vault)),
      )
      const missing = nativeCredentials(() => {
        throw new Error("no system credential store")
      })
      await expect(
        withAccountStore(dir, "development", (store) => store.read(), missing),
      ).rejects.toMatchObject({ reason: "store_unavailable" })
      await expect(
        withAccountStore(dir, "development", (store) => store.write({ phase: "verifying", grant }), missing),
      ).rejects.toMatchObject({ reason: "store_unavailable" })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test(platform + " native failure is never reported as a signed-out account", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kilo-uts-locked-"))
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
      await rm(dir, { recursive: true, force: true })
    }
  })

  test(platform + " clear verifies deletion instead of assuming it succeeded", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kilo-uts-delete-"))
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
      await rm(dir, { recursive: true, force: true })
    }
  })

  test(platform + " refuses a record larger than the native credential limit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kilo-uts-large-"))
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
      await rm(dir, { recursive: true, force: true })
    }
  })
}
