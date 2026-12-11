import { expect, test } from "bun:test"
import { rejects } from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { envelopeKeyring, type KeyringFactory } from "../../src/kilocode/account/keyring"

const env = "development"

/**
 * A native credential store that records every call, standing in for the Keychain or Credential Manager. Its writes
 * overwrite, like Secret Service and Credential Manager. Passing `items` shares them with another process's store.
 */
function nativeStore(items = new Map<string, string>()) {
  const calls: string[] = []
  const factory: KeyringFactory = (env, handle) => ({
    async read() {
      calls.push("read:" + handle)
      return items.get(env + ":" + handle)
    },
    async write(value) {
      calls.push("write:" + handle)
      items.set(env + ":" + handle, value)
    },
    async clear() {
      calls.push("clear:" + handle)
      return items.delete(env + ":" + handle)
    },
  })
  return { items, calls, factory }
}

async function vaultDir() {
  return mkdtemp(join(tmpdir(), "kilo-envelope-vault-"))
}

const sealed = (dir: string, handle: string) => join(dir, "vault", `${env}-${handle}.enc`)

test("every handle write reuses one fixed native vault key and seals the record in a private file", async () => {
  const dir = await vaultDir()
  const native = nativeStore()
  try {
    const vault = envelopeKeyring(dir, native.factory)
    const handles = [randomUUID(), randomUUID(), randomUUID()]
    for (const handle of handles) await vault(env, handle).write(JSON.stringify({ phase: "enrolling", handle }))

    expect([...native.items.keys()]).toEqual([`${env}:vault-key`])
    // The key is read again under the creation lock before it is written once.
    const created = ["read:vault-key", "read:vault-key", "write:vault-key"]
    expect(native.calls).toEqual(created)
    for (const handle of handles) {
      const file = sealed(dir, handle)
      const content = await readFile(file, "utf8")
      expect(content.startsWith("v1.")).toBe(true)
      expect(content).not.toContain(handle)
      if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600)
      expect(await vault(env, handle).read()).toBe(JSON.stringify({ phase: "enrolling", handle }))
    }
    // An active session keeps the key in memory, so reads make no further native calls.
    expect(native.calls).toEqual(created)

    // A new process reads the same key once and opens every record.
    const restarted = nativeStore()
    for (const [name, value] of native.items) restarted.items.set(name, value)
    const reopened = envelopeKeyring(dir, restarted.factory)
    for (const handle of handles)
      expect(await reopened(env, handle).read()).toBe(JSON.stringify({ phase: "enrolling", handle }))
    expect(restarted.calls).toEqual(["read:vault-key"])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("concurrent lookups in one process share one native read and one key creation", async () => {
  const dir = await vaultDir()
  const native = nativeStore()
  try {
    const vault = envelopeKeyring(dir, native.factory)
    const handles = [randomUUID(), randomUUID(), randomUUID()]
    await Promise.all(handles.map((handle) => vault(env, handle).write(handle)))
    expect(native.calls).toEqual(["read:vault-key", "read:vault-key", "write:vault-key"])
    for (const handle of handles) expect(await vault(env, handle).read()).toBe(handle)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("two processes creating the vault key at once agree on one key", async () => {
  const dir = await vaultDir()
  const first = nativeStore()
  const second = nativeStore(first.items)
  try {
    const [a, b] = [randomUUID(), randomUUID()]
    await Promise.all([
      envelopeKeyring(dir, first.factory)(env, a).write("first-record"),
      envelopeKeyring(dir, second.factory)(env, b).write("second-record"),
    ])
    const writes = [...first.calls, ...second.calls].filter((call) => call === "write:vault-key")
    expect(writes).toEqual(["write:vault-key"])
    const reader = envelopeKeyring(dir, nativeStore(first.items).factory)
    expect(await reader(env, a).read()).toBe("first-record")
    expect(await reader(env, b).read()).toBe("second-record")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a stale vault-key lock file (>30s) is recovered deterministically and creates one key", async () => {
  const dir = await vaultDir()
  const native = nativeStore()
  try {
    const folder = join(dir, "vault")
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const lockPath = join(folder, ".key.lock")
    await writeFile(lockPath, "", { mode: 0o600 })
    const past = new Date(Date.now() - 60_000)
    await utimes(lockPath, past, past)

    const handle = randomUUID()
    const vault = envelopeKeyring(dir, native.factory)
    await vault(env, handle).write("after-stale-lock")
    expect(await vault(env, handle).read()).toBe("after-stale-lock")
    expect([...native.items.keys()]).toEqual([`${env}:vault-key`])
    await expect(stat(lockPath)).rejects.toThrow()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a tampered record or one moved to another handle is refused as unrecoverable, so logout can reset it", async () => {
  const dir = await vaultDir()
  const native = nativeStore()
  try {
    const vault = envelopeKeyring(dir, native.factory)
    const [first, second] = [randomUUID(), randomUUID()]
    await vault(env, first).write("first-secret")
    await vault(env, second).write("second-secret")

    const original = await readFile(sealed(dir, first), "utf8")
    const at = original.length - 5
    const tampered = original.slice(0, at) + (original[at] === "A" ? "B" : "A") + original.slice(at + 1)
    await writeFile(sealed(dir, first), tampered, { mode: 0o600 })
    await rejects(vault(env, first).read(), { reason: "store_inconsistent" })

    // The handle is authenticated data: a record copied under another handle cannot be opened there.
    await writeFile(sealed(dir, second), original, { mode: 0o600 })
    await rejects(vault(env, second).read(), { reason: "store_inconsistent" })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a record from before the vault is read from its native item once, then sealed and cleared with it", async () => {
  const dir = await vaultDir()
  const native = nativeStore()
  try {
    const handle = randomUUID()
    native.items.set(`${env}:${handle}`, "legacy-record")
    const vault = envelopeKeyring(dir, native.factory)

    expect(await vault(env, handle).read()).toBe("legacy-record")
    expect(native.calls).toEqual([`read:${handle}`, "read:vault-key", "read:vault-key", "write:vault-key"])
    native.calls.length = 0
    expect(await vault(env, handle).read()).toBe("legacy-record")
    expect(native.calls).toEqual([])

    expect(await vault(env, handle).clear()).toBe(true)
    expect(native.items.has(`${env}:${handle}`)).toBe(false)
    expect(native.items.has(`${env}:vault-key`)).toBe(true)
    expect(await vault(env, handle).read()).toBeUndefined()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
