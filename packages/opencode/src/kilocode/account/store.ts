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
/** A credential record as stored for one Kilo account; consumers use this instead of an inferred helper type. */
export type AccountRecord = Record
const Handle = z.string().uuid()
const Metadata = z.object({
  handle: Handle.nullable(),
  revoking: z.literal([0, 1]).default(0),
  verified_sub: z.string().min(1).nullable().default(null),
  published: z.literal([0, 1]).nullable().default(null),
})

function accountVersion(row: unknown): string | null {
  const { handle, revoking } = Metadata.parse(row)
  return handle && revoking ? `revoking:${handle}` : handle
}
const Retired = z.array(z.object({ handle: Handle }))
export type AccountStore = {
  version: () => string | null
  /**
   * Subject of the last grant this store published as active. The publisher is the verified profile exchange in
   * serve.ts, so a reconnect can only compare against an identity the issuer already confirmed.
   */
  verifiedSubject: () => string | null
  /** Records the issuer-verified subject for the next active publish; an active write without one is refused. */
  verify: (subject: string) => void
  read: (signal?: AbortSignal) => Promise<Record | undefined>
  write: (record: Record, signal?: AbortSignal) => Promise<void>
  fenceRevocation: () => void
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

function readMetadata(dir: string, env: Environment) {
  const file = join(dir, env + ".keyring.sqlite")
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
    throw new AccountError("Kilo account metadata is not private", "store_unavailable")
  }
  using metadata = new Database(file, { readonly: true })
  return Metadata.parse(metadata.query("SELECT * FROM account WHERE id = 1").get())
}

export function accountStoreVersion(dir: string, env: Environment) {
  const row = readMetadata(dir, env)
  return row && accountVersion(row)
}

export function accountStoreOwnsGateway(dir: string, env: Environment) {
  const row = readMetadata(dir, env)
  return !!row?.handle && (row.published === null ? row.verified_sub !== null : row.published === 1)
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
      "CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY CHECK (id = 1), handle TEXT, revoking INTEGER NOT NULL DEFAULT 0, verified_sub TEXT, published INTEGER) STRICT;" +
        "CREATE TABLE IF NOT EXISTS retired (handle TEXT PRIMARY KEY, confirmed INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0) STRICT;" +
        "INSERT OR IGNORE INTO account (id) VALUES (1);",
    )
    if (!metadata.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'revoking'").get()) {
      metadata.run("ALTER TABLE account ADD COLUMN revoking INTEGER NOT NULL DEFAULT 0")
    }
    if (!metadata.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'verified_sub'").get()) {
      metadata.run("ALTER TABLE account ADD COLUMN verified_sub TEXT")
    }
    if (!metadata.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'published'").get()) {
      metadata.run("ALTER TABLE account ADD COLUMN published INTEGER")
    }
    return await fn(credentialStore(metadata, env, native))
  } finally {
    lock.run("ROLLBACK")
  }
}

function credentialStore(metadata: Database, env: Environment, native: typeof keyring): AccountStore {
  const pointer = metadata.query("SELECT * FROM account WHERE id = 1")
  let verified: string | undefined
  // The verified subject rides the same transaction as the pointer it belongs to, so a metadata reader never sees
  // the id of one account beside the handle of another.
  const publish = metadata.transaction((next: string | null, verified: string | undefined) => {
    const { handle: previous } = Metadata.parse(pointer.get())
    if (previous) metadata.run("INSERT INTO retired (handle, confirmed) VALUES (?, 1)", [previous])
    metadata.run("UPDATE account SET handle = ?, revoking = 0, published = ? WHERE id = 1", [
      next,
      verified === undefined ? 0 : 1,
    ])
    if (verified !== undefined) metadata.run("UPDATE account SET verified_sub = ? WHERE id = 1", [verified])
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
    version: () => accountVersion(pointer.get()),
    verifiedSubject: () => Metadata.parse(pointer.get()).verified_sub,
    verify(subject: string) {
      verified = subject
    },
    fenceRevocation() {
      if (!metadata.run("UPDATE account SET revoking = 1 WHERE id = 1 AND handle IS NOT NULL").changes) {
        throw new AccountError("Kilo account credential is missing", "store_unavailable")
      }
    },
    async read(signal?: AbortSignal) {
      const { handle, revoking } = Metadata.parse(pointer.get())
      if (!handle) return undefined
      const raw = await native(env, handle).read(signal)
      if (raw === undefined) return undefined
      const parsed = Record.safeParse(JSON.parse(raw))
      if (!parsed.success) throw new AccountError("Invalid Kilo account credential record")
      const record = parsed.data
      if (revoking && (record.phase === "verifying" || record.phase === "active")) {
        return { phase: "revoking", refresh: record.grant.refresh }
      }
      return record
    },
    async write(record: Record, signal?: AbortSignal) {
      const handle = randomUUID()
      // A timed-out D-Bus request can still finish. Its handle stays retired unless readback succeeds and we publish it.
      metadata.run("INSERT INTO retired (handle, confirmed) VALUES (?, 0)", [handle])
      await native(env, handle).write(JSON.stringify(record), signal)
      signal?.throwIfAborted()
      const subject = record.phase === "active" ? verified : undefined
      if (record.phase === "active" && subject === undefined) {
        throw new AccountError("Kilo account publish requires a verified subject", "store_unavailable")
      }
      verified = undefined
      const previous = publish(handle, subject)
      // No asynchronous cleanup after committing an active pointer; the older handle is retired until logout.
      if (record.phase === "active") return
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
        metadata.run("UPDATE account SET handle = NULL, revoking = 0, published = 0 WHERE id = 1")
      }
      await cleanupUncertain(signal)
    },
  }
}
