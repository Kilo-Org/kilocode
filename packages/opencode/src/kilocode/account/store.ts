import { Database } from "bun:sqlite"
import { randomUUID } from "node:crypto"
import { constants, lstatSync } from "node:fs"
import { lstat, mkdir, open } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { AccountError, DeviceKey, Grant, RefreshToken, type Environment } from "./uts"
import { keyring } from "./keyring"

const Record = z.discriminatedUnion("phase", [
  z.strictObject({ phase: z.literal("enrolling"), key: DeviceKey }),
  z.strictObject({ phase: z.literal("verifying"), grant: Grant }),
  z.strictObject({ phase: z.literal("active"), grant: Grant }),
  z.strictObject({ phase: z.literal("revoking"), refresh: RefreshToken }),
])
type Record = z.infer<typeof Record>
const Handle = z.string().uuid()
const Metadata = z.object({ handle: Handle.nullable() })
const Retired = z.array(z.object({ handle: Handle }))
export type AccountStore = {
  version: () => string | null
  read: (signal?: AbortSignal) => Promise<Record | undefined>
  write: (record: Record, signal?: AbortSignal) => Promise<void>
  clear: (signal?: AbortSignal) => Promise<void>
}

async function protect(file: string) {
  const fd = await open(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
  try {
    const stat = await fd.stat()
    if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
      throw new AccountError("Kilo account store is not private", "store_unavailable")
    }
  } finally {
    await fd.close()
  }
}

export function accountStoreVersion(dir: string, env: Environment): string | null {
  const file = join(dir, env + ".keyring.sqlite")
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
    throw new AccountError("Kilo account metadata is not private", "store_unavailable")
  }
  using metadata = new Database(file, { readonly: true })
  const row = metadata.query("SELECT handle FROM account WHERE id = 1").get()
  return Metadata.parse(row).handle
}

export async function withAccountStore<T>(
  dir: string,
  env: Environment,
  fn: (store: AccountStore) => Promise<T>,
  native = keyring,
) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const stat = await lstat(dir)
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
    throw new AccountError("Kilo account directory is not private", "store_unavailable")
  }
  const lockPath = join(dir, env + ".lock.sqlite")
  await protect(lockPath)
  using lock = new Database(lockPath)
  try {
    lock.run("BEGIN IMMEDIATE")
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "SQLITE_BUSY") {
      throw new AccountError("Another Kilo account operation is running", "account_busy")
    }
    throw error
  }
  try {
    // Keep the lifetime lock separate from metadata so pointer commits never release it.
    const metadataPath = join(dir, env + ".keyring.sqlite")
    await protect(metadataPath)
    using metadata = new Database(metadataPath)
    metadata.exec("PRAGMA synchronous = EXTRA")
    metadata.exec(
      "CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY CHECK (id = 1), handle TEXT) STRICT;" +
        "CREATE TABLE IF NOT EXISTS retired (handle TEXT PRIMARY KEY, confirmed INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0) STRICT;" +
        "INSERT OR IGNORE INTO account (id) VALUES (1);",
    )
    return await fn(credentialStore(metadata, env, native))
  } finally {
    lock.run("ROLLBACK")
  }
}

function credentialStore(metadata: Database, env: Environment, native: typeof keyring) {
  const pointer = metadata.query("SELECT handle FROM account WHERE id = 1")
  const publish = metadata.transaction((next: string | null) => {
    const { handle: previous } = Metadata.parse(pointer.get())
    if (previous) metadata.run("INSERT INTO retired (handle, confirmed) VALUES (?, 1)", [previous])
    metadata.run("UPDATE account SET handle = ? WHERE id = 1", [next])
    if (next) metadata.run("DELETE FROM retired WHERE handle = ?", [next])
    return previous
  })

  async function cleanup(handle: string, confirmed: boolean, signal?: AbortSignal) {
    const removed = await native(env, handle).clear(signal)
    if (removed || confirmed) metadata.run("DELETE FROM retired WHERE handle = ?", [handle])
    else metadata.run("UPDATE retired SET checked = ? WHERE handle = ?", [Date.now(), handle])
  }

  async function cleanupUncertain(signal?: AbortSignal) {
    const [first] = Retired.parse(
      metadata.query("SELECT handle FROM retired WHERE confirmed = 0 ORDER BY checked LIMIT 1").all(),
    )
    if (first)
      await cleanup(first.handle, false, signal).catch(() => {
        metadata.run("UPDATE retired SET checked = ? WHERE handle = ?", [Date.now(), first.handle])
      })
  }

  return {
    version: () => Metadata.parse(pointer.get()).handle,
    async read(signal?: AbortSignal) {
      const { handle } = Metadata.parse(pointer.get())
      if (!handle) return undefined
      const raw = await native(env, handle).read(signal)
      if (raw === undefined) return undefined
      const parsed = Record.safeParse(JSON.parse(raw))
      if (!parsed.success) throw new AccountError("Invalid Kilo account credential record")
      return parsed.data
    },
    async write(record: Record, signal?: AbortSignal) {
      const handle = randomUUID()
      // A timed-out D-Bus request can still finish. Its handle stays retired unless readback succeeds and we publish it.
      metadata.run("INSERT INTO retired (handle, confirmed) VALUES (?, 0)", [handle])
      await native(env, handle).write(JSON.stringify(record), signal)
      signal?.throwIfAborted()
      const previous = publish(handle)
      // A failed deletion stays in the retired table, without delaying issuer revocation beyond the helper deadline.
      if (previous) await cleanup(previous, true, signal).catch(() => undefined)
      await cleanupUncertain(signal).catch(() => undefined)
    },
    async clear(signal?: AbortSignal) {
      signal?.throwIfAborted()
      const retired = Retired.parse(metadata.query("SELECT handle FROM retired WHERE confirmed = 1 LIMIT 8").all())
      for (const { handle } of retired) await cleanup(handle, true, signal)
      if (metadata.query("SELECT 1 FROM retired WHERE confirmed = 1 LIMIT 1").get()) {
        throw new AccountError("Kilo sign-out cleanup is pending; run account logout again")
      }
      const { handle } = Metadata.parse(pointer.get())
      if (handle) {
        await native(env, handle).clear(signal)
        metadata.run("UPDATE account SET handle = NULL WHERE id = 1")
      }
      await cleanupUncertain(signal)
    },
  }
}
