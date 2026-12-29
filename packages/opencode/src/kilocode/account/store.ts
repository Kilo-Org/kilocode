import { Database } from "bun:sqlite"
import { randomUUID } from "node:crypto"
import { constants, lstatSync } from "node:fs"
import { lstat, mkdir, open, rename } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { z } from "zod"
import { AccountError, DeviceKey, Grant, PolicyGrant, RefreshToken, type Environment } from "./uts"
import { privateDirectory } from "./file"
import { keyring, type AccountBackend, type KeyringFactory } from "./keyring"
import { windowsAccountDirectory, windowsAccountFile } from "./windows-path"

const OrganizationRequired = z.enum(["organization_locked", "personal_account_disabled"])
export type OrganizationRequired = z.infer<typeof OrganizationRequired>

const Record = z.discriminatedUnion("phase", [
  z.strictObject({ phase: z.literal("enrolling"), key: DeviceKey }),
  z.strictObject({ phase: z.literal("verifying"), grant: Grant }),
  z
    .strictObject({
      phase: z.literal("active"),
      grant: Grant,
      policy: PolicyGrant.optional(),
      organizationRequired: OrganizationRequired.optional(),
    })
    .refine((value) => !(value.policy && value.organizationRequired)),
  z.strictObject({ phase: z.literal("revoking"), refresh: RefreshToken, policy: PolicyGrant.optional() }),
])
type Record = z.infer<typeof Record>
/** A credential record as stored for one Kilo account; consumers use this instead of an inferred helper type. */
export type AccountRecord = Record
const Handle = z.string().uuid()
const Metadata = z.object({
  handle: Handle.nullable(),
  revoking: z.literal([0, 1]).default(0),
  verified_sub: z.string().min(1).nullable().default(null),
  backend: z.enum(["native", "file"]).nullable().default(null),
})

const foreignBackends: string[] = ["keyring", "mac-keychain", "windows-credential-manager"]

/**
 * A metadata row written by a pre-isolation v2 preview build, which shared this file but wrote
 * backend names and revoking values v1 never writes. Valid v1 rows (backend null, "native", or
 * "file", and revoking 0 or 1) never match.
 */
function isForeignV2Row(row: unknown): boolean {
  const parsed = z
    .looseObject({ id: z.unknown().optional(), backend: z.unknown().optional(), revoking: z.unknown().optional() })
    .safeParse(row)
  if (!parsed.success || parsed.data.id !== 1) return false
  const { backend, revoking } = parsed.data
  return (typeof backend === "string" && foreignBackends.includes(backend)) || revoking === 2 || revoking === 3
}

/**
 * Whether a metadata database was written by a pre-isolation v2 preview build, which shared
 * this file but with its own schema: a `legacy_cleanup` column, a `mac_keychain_items` table,
 * or an account row [isForeignV2Row] matches. A real v1 database never matches.
 */
function hasForeignV2Schema(db: Database): boolean {
  if (db.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'legacy_cleanup'").get()) return true
  if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mac_keychain_items'").get()) return true
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'account'").get()) return false
  const columns = db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('account')").all()
  if (!columns.some((column) => column.name === "backend")) return false
  return isForeignV2Row(db.query("SELECT * FROM account WHERE id = 1").get())
}

function openDb(path: string, options?: ConstructorParameters<typeof Database>[1]) {
  return new Database(path, options)
}

function openReadonly(path: string) {
  return openDb(path, { readonly: true })
}

const VAULT_LOCK_WAIT_MS = 10_000
const ACCOUNT_LOCK_WAIT_MS = 2_000
const ACCOUNT_LOCK_RETRY_MS = 25

type LockWaiter = { wake: () => void }
type InProcessLock = { held: boolean; queue: LockWaiter[] }
const inProcessLocks = new Map<string, InProcessLock>()

/**
 * Strict FIFO in-process mutex keyed by normalized lock-file path. Prevents concurrent callers inside one
 * process from starving queued operations while polling SQLite's cross-process lock.
 */
async function acquireInProcessLock(lockPath: string, deadline: number, busyMessage: string): Promise<() => void> {
  const key = resolve(lockPath)
  let slot = inProcessLocks.get(key)
  let waited = false
  if (!slot) {
    slot = { held: true, queue: [] }
    inProcessLocks.set(key, slot)
  } else if (!slot.held) {
    slot.held = true
  } else {
    const remaining = deadline - performance.now()
    if (remaining <= 0) throw new AccountError(busyMessage, "account_busy")
    waited = true
    const currentSlot = slot
    const { promise, resolve: resolveWait, reject: rejectWait } = Promise.withResolvers<void>()
    const waiter: LockWaiter = {
      wake: () => {
        clearTimeout(timer)
        resolveWait()
      },
    }
    const timer = setTimeout(() => {
      const idx = currentSlot.queue.indexOf(waiter)
      if (idx !== -1) currentSlot.queue.splice(idx, 1)
      if (!currentSlot.held && currentSlot.queue.length === 0 && inProcessLocks.get(key) === currentSlot) {
        inProcessLocks.delete(key)
      }
      rejectWait(new AccountError(busyMessage, "account_busy"))
    }, remaining)
    currentSlot.queue.push(waiter)
    await promise
  }
  const activeSlot = slot
  let released = false
  const release = () => {
    if (released) return
    released = true
    const next = activeSlot.queue.shift()
    if (next) {
      // Hand off ownership directly while keeping `held = true` so newcomers cannot barge ahead of queued waiters.
      next.wake()
    } else {
      activeSlot.held = false
      if (inProcessLocks.get(key) === activeSlot) inProcessLocks.delete(key)
    }
  }
  // If handoff arrived via microtask after the waiter's deadline elapsed (before its overdue timer fired),
  // pass ownership to the next waiter and report the timeout instead of running past `lockTimeoutMs`.
  if (waited && performance.now() >= deadline) {
    release()
    throw new AccountError(busyMessage, "account_busy")
  }
  return release
}

/**
 * Serializes first-time vault-key creation across processes with an OS-enforced SQLite immediate transaction lock.
 * The kernel releases the lock automatically if a holder exits or crashes, so there are no stale-lock races.
 */
export async function withVaultKeyLock<T>(vault: string, run: () => Promise<T>): Promise<T> {
  const lockPath = join(vault, ".key.lock.sqlite")
  const busyMessage = "Another Kilo process is creating the account vault key"
  const deadline = performance.now() + VAULT_LOCK_WAIT_MS
  const releaseInProcess = await acquireInProcessLock(lockPath, deadline, busyMessage)
  try {
    await privateDirectory(vault)
    await protect(lockPath)
    const db = openDb(lockPath)
    try {
      db.run("PRAGMA journal_mode = DELETE")
      for (;;) {
        try {
          db.run("BEGIN IMMEDIATE")
          break
        } catch (error) {
          if (performance.now() >= deadline) throw new AccountError(busyMessage, "account_busy")
          const message = error instanceof Error ? error.message : String(error)
          if (!message.includes("SQLITE_BUSY") && !message.includes("database is locked")) throw error
          await sleep(ACCOUNT_LOCK_RETRY_MS)
        }
      }
      return await run()
    } finally {
      // This database holds no writes; closing ends the immediate transaction and releases the OS lock without masking run().
      db.close()
    }
  } finally {
    releaseInProcess()
  }
}

function accountVersion(row: unknown): string | null {
  if (isForeignV2Row(row)) return null
  const { handle, revoking } = Metadata.parse(row)
  return handle && revoking ? `revoking:${handle}` : handle
}
const Backend = z.enum(["native", "file"])
const Custody = z.object({ handle: Handle, backend: Backend.nullable() })
const Retired = z.array(Custody)
const Revocations = z.array(Custody.extend({ stored: z.literal([0, 1]), publication_version: z.string().nullable() }))
const CachedPolicy = z.object({ sid: Handle, backend: Backend.nullable() })
const LatestCachedOrganization = z.object({ org: z.uuid() })
const WindowDefault = z.object({ org: z.uuid().nullable() })
// Organizations a user moves between; the least recently used grant beyond this is revoked by the next sweep.
const MAX_CACHED_POLICIES = 16
type PolicyRecovery = "complete" | "incomplete" | "missing"
export type PolicyRevocations = {
  grants: { sid: string; refresh: string }[]
  recovery: PolicyRecovery
  failed: boolean
}
export type AccountStore = {
  readonly location: { dir: string; env: Environment }
  version: () => string | null
  /** The custody backend recorded with this account, so a restart resolves the same store after a keyring outage. */
  backend: () => "native" | "file" | null
  /**
   * Subject of the last grant this store published as active. The publisher is the verified profile exchange in
   * serve.ts, so a reconnect can only compare against an identity the issuer already confirmed.
   */
  verifiedSubject: () => string | null
  /** Records the issuer-verified subject for the next active publish; an active write without one is refused. */
  verify: (subject: string) => void
  read: (signal?: AbortSignal, operation?: "logout") => Promise<Record | undefined>
  write: (record: Record, signal?: AbortSignal) => Promise<void>
  rememberPolicy: (policy: PolicyGrant, publicationVersion?: string) => Promise<void>
  /**
   * Keeps an organization grant for reuse when the account returns to its organization, instead of revoking it.
   * The grant stays journaled, so sign-out still revokes it; a selection sweep skips it.
   */
  cachePolicy: (policy: PolicyGrant) => Promise<void>
  /** The cached grant for an organization of this account, or undefined when none is stored. */
  cachedPolicy: (org: string, grant: Grant, signal?: AbortSignal) => Promise<PolicyGrant | undefined>
  /** The most recently used cached organization for this account, or undefined when none is cached. */
  latestCachedOrganization: (sub: string) => string | undefined
  /** Stops reusing a grant the issuer no longer honors; the next sweep revokes it. */
  evictPolicy: (org: string, sid: string) => void
  /** The last organization a window selected for this account (`null` for Personal), or undefined when unset. */
  windowOrganization: (sub: string) => { org: string | null } | undefined
  /** Records the default organization for new windows of this account without moving the shared store version. */
  rememberWindowOrganization: (sub: string, org: string | null) => void
  /** Drops the window default so new windows follow a newer global organization selection. */
  clearWindowOrganization: () => void
  acknowledgePolicy: (sid: string) => Promise<void>
  policyRevocations: (
    signal: AbortSignal,
    options?: { fallback?: PolicyGrant; except?: string; retiring?: boolean },
  ) => Promise<PolicyRevocations>
  fenceRevocation: () => void
  clear: (signal?: AbortSignal) => Promise<void>
}

async function protect(file: string) {
  if (process.platform === "win32") {
    windowsAccountFile(file)
    return
  }
  const flags = constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW
  const fd = await open(file, flags, 0o600)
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
  if (process.platform === "win32") {
    if (!windowsAccountDirectory(dir, false) || !windowsAccountFile(file)) return null
  } else {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return null
    if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
      throw new AccountError("Kilo account metadata is not private", "store_unavailable")
    }
  }
  using metadata = openReadonly(file)
  if (hasForeignV2Schema(metadata)) return null
  return accountVersion(metadata.query("SELECT * FROM account WHERE id = 1").get())
}


async function privateMetadata(path: string) {
  if (process.platform === "win32") {
    windowsAccountFile(path)
    return
  }
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (
    stat.isSymbolicLink() ||
    !stat.isFile() ||
    (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
  ) {
    throw new AccountError("Kilo account metadata is not private", "store_unavailable")
  }
}

/**
 * Move a pre-isolation v2 preview metadata database (and its sidecars) aside untouched under a
 * quarantine name, so v1 can start from a fresh store without discarding the preview's
 * revocation metadata. Only a foreign schema is quarantined; a v1 database is left exactly
 * as found. The caller holds the account lock, so no other process can race the rename.
 */
async function quarantineForeignMetadata(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size === 0) return
  const foreign = (() => {
    using db = openReadonly(path)
    return hasForeignV2Schema(db)
  })()
  if (!foreign) return
  const target = `${path}.v2-quarantine.${Date.now()}`
  await rename(path, target)
  for (const suffix of ["-wal", "-shm"]) {
    await rename(path + suffix, target + suffix).catch(() => undefined)
  }
  await protect(path)
}

export async function withAccountStore<T>(
  dir: string,
  env: Environment,
  fn: (store: AccountStore) => Promise<T>,
  native = keyring,
  select?: (saved: AccountBackend | null) => Promise<{ name: AccountBackend; factory: KeyringFactory }>,
  lockTimeoutMs = ACCOUNT_LOCK_WAIT_MS,
) {
  const lockPath = join(dir, env + ".lock.sqlite")
  const busyMessage = "Another Kilo account operation is running"
  const boundedTimeout = Number.isFinite(lockTimeoutMs) && lockTimeoutMs >= 0 ? lockTimeoutMs : ACCOUNT_LOCK_WAIT_MS
  const deadline = performance.now() + boundedTimeout
  const releaseInProcess = await acquireInProcessLock(lockPath, deadline, busyMessage)
  try {
    if (process.platform === "win32") windowsAccountDirectory(dir, true)
    else {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const stat = await lstat(dir)
      if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
        throw new AccountError("Kilo account directory is not private", "store_unavailable")
      }
    }
    await protect(lockPath)
    using lock = openDb(lockPath)
    // Poll with async yields instead of a synchronous SQLite busy_timeout so lock contention never stalls the event loop.
    lock.run("PRAGMA busy_timeout = 0")
    let attempts = 0
    while (true) {
      if (attempts > 0 && performance.now() >= deadline) {
        throw new AccountError(busyMessage, "account_busy")
      }
      attempts++
      try {
        lock.run("BEGIN IMMEDIATE")
        break
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "SQLITE_BUSY")) throw error
        if (performance.now() >= deadline) {
          throw new AccountError(busyMessage, "account_busy")
        }
        await sleep(ACCOUNT_LOCK_RETRY_MS)
      }
    }
    try {
      // Keep the lifetime lock separate from metadata so pointer commits never release it.
      const metadataPath = join(dir, env + ".keyring.sqlite")
      await privateMetadata(metadataPath)
      await quarantineForeignMetadata(metadataPath)
      await protect(metadataPath)
      using metadata = openDb(metadataPath)
      metadata.exec("PRAGMA busy_timeout = 1000; PRAGMA synchronous = EXTRA")
      metadata.exec(
        "CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY CHECK (id = 1), handle TEXT, revoking INTEGER NOT NULL DEFAULT 0, verified_sub TEXT, backend TEXT) STRICT;" +
          "CREATE TABLE IF NOT EXISTS retired (handle TEXT PRIMARY KEY, confirmed INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0, backend TEXT DEFAULT 'native') STRICT;" +
          "CREATE TABLE IF NOT EXISTS policy_revocations (handle TEXT PRIMARY KEY, backend TEXT, stored INTEGER NOT NULL DEFAULT 0, publication_version TEXT) STRICT;" +
          "CREATE TABLE IF NOT EXISTS policy_cache (org TEXT PRIMARY KEY, sid TEXT NOT NULL UNIQUE, sub TEXT NOT NULL, backend TEXT NOT NULL, used_at INTEGER NOT NULL) STRICT;" +
          "CREATE TABLE IF NOT EXISTS window_default (id INTEGER PRIMARY KEY CHECK (id = 1), sub TEXT NOT NULL, org TEXT) STRICT;" +
          "INSERT OR IGNORE INTO account (id) VALUES (1);",
      )
      if (!metadata.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'revoking'").get()) {
        metadata.run("ALTER TABLE account ADD COLUMN revoking INTEGER NOT NULL DEFAULT 0")
      }
      if (!metadata.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'verified_sub'").get()) {
        metadata.run("ALTER TABLE account ADD COLUMN verified_sub TEXT")
      }
      if (!metadata.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'backend'").get()) {
        metadata.run("ALTER TABLE account ADD COLUMN backend TEXT")
      }
      if (!metadata.query("SELECT 1 FROM pragma_table_info('retired') WHERE name = 'backend'").get()) {
        // One statement: an interrupted upgrade cannot add the column and then skip the backfill. The shipping base
        // wrote every retired handle to native custody before rows recorded their backend.
        metadata.run("ALTER TABLE retired ADD COLUMN backend TEXT DEFAULT 'native'")
      }
      if (!metadata.query("SELECT 1 FROM pragma_table_info('policy_revocations') WHERE name = 'stored'").get()) {
        metadata.run("ALTER TABLE policy_revocations ADD COLUMN stored INTEGER NOT NULL DEFAULT 0")
      }
      if (
        !metadata.query("SELECT 1 FROM pragma_table_info('policy_revocations') WHERE name = 'publication_version'").get()
      ) {
        metadata.run("ALTER TABLE policy_revocations ADD COLUMN publication_version TEXT")
      }
      // A foreign-backend row in an otherwise v1 database cannot be parsed by the custody
      // schemas below; drop only those rows (a foreign-schema database was quarantined whole
      // above, with its rows preserved).
      metadata.run("DELETE FROM retired WHERE backend IS NOT NULL AND backend NOT IN ('native', 'file')")
      metadata.run("DELETE FROM policy_revocations WHERE backend IS NOT NULL AND backend NOT IN ('native', 'file')")
      let factory = native
      let backendName: AccountBackend | null = null
      let chosenBackend: AccountBackend | undefined
      let resolve = async (_backend: AccountBackend | null): Promise<KeyringFactory> => native
      if (select) {
        const row = Metadata.parse(metadata.query("SELECT * FROM account WHERE id = 1").get())
        // Pre-upgrade handles were written to the native store; never infer that from a probe.
        let saved = row.backend
        if (row.handle && saved === null) {
          saved = "native"
          metadata.run("UPDATE account SET backend = ? WHERE id = 1", [saved])
        }
        const chosen = await select(saved)
        factory = chosen.factory
        backendName = chosen.name
        resolve = async (backend) =>
          backend === null || backend === chosen.name ? chosen.factory : (await select(backend)).factory
        // A read of an empty store must not pin custody: a keyring that exists now may be gone at first sign-in.
        // Choose the backend when a new enrollment writes its record, and keep an existing record's backend exactly.
        if (row.handle) {
          if (row.backend === null) metadata.run("UPDATE account SET backend = ? WHERE id = 1", [chosen.name])
        } else if (row.backend === null) chosenBackend = chosen.name
      }
      return await fn(credentialStore(metadata, metadataPath, env, factory, backendName, chosenBackend, resolve))
    } finally {
      lock.run("ROLLBACK")
    }
  } finally {
    releaseInProcess()
  }
}

function credentialStore(
  metadata: Database,
  metadataPath: string,
  env: Environment,
  native: typeof keyring,
  backendName: AccountBackend | null,
  chosenBackend: AccountBackend | undefined,
  resolve: (backend: AccountBackend | null) => Promise<KeyringFactory>,
): AccountStore {
  const pointer = metadata.query("SELECT * FROM account WHERE id = 1")
  let verified: string | undefined
  let pendingBackend = chosenBackend
  // The verified subject rides the same transaction as the pointer it belongs to, so a metadata reader never sees
  // the id of one account beside the handle of another. A new enrollment persists the custody it chose with its first
  // record, so a later restart resolves the same backend without probing.
  const publish = metadata.transaction((next: string | null, verified: string | undefined, backend?: AccountBackend) => {
    const { handle: previous, backend: previousBackend } = Metadata.parse(pointer.get())
    if (previous)
      metadata.run("INSERT INTO retired (handle, confirmed, backend) VALUES (?, 1, ?)", [
        previous,
        previousBackend ?? backendName,
      ])
    metadata.run("UPDATE account SET handle = ?, revoking = 0 WHERE id = 1", [next])
    if (verified !== undefined) {
      metadata.run("UPDATE account SET verified_sub = ? WHERE id = 1", [verified])
      metadata.run("DELETE FROM policy_cache WHERE sub <> ?", [verified])
      // Every active publish is either a new sign-in or a global organization switch; clear the window default
      // atomically with the pointer so fresh windows follow the newly published shared account state.
      metadata.run("DELETE FROM window_default")
    }
    if (backend !== undefined) metadata.run("UPDATE account SET backend = ? WHERE id = 1", [backend])
    if (next) metadata.run("DELETE FROM retired WHERE handle = ?", [next])
    return previous
  })

  async function cleanup(handle: string, confirmed: boolean, signal?: AbortSignal) {
    // A retired handle is removed through the custody that wrote it, even if the active account has since chosen a
    // different backend: a late native write cannot be found in the owner-only file store.
    const row = metadata.query("SELECT backend FROM retired WHERE handle = ?").get(handle) as
      | { backend: string | null }
      | null
    const stored = row?.backend
    const backend: AccountBackend | null = stored === "native" || stored === "file" ? stored : null
    const removed = await (await resolve(backend))(env, handle).clear(signal)
    if (removed || confirmed) metadata.run("DELETE FROM retired WHERE handle = ?", [handle])
    else metadata.run("UPDATE retired SET checked = ? WHERE handle = ?", [Date.now(), handle])
  }

  async function cleanupUncertain(signal?: AbortSignal) {
    const [first] = Retired.parse(
      metadata.query("SELECT handle, backend FROM retired WHERE confirmed = 0 ORDER BY checked LIMIT 1").all(),
    )
    if (first)
      await cleanup(first.handle, false, signal).catch(() => {
        metadata.run("UPDATE retired SET checked = ? WHERE handle = ?", [Date.now(), first.handle])
      })
  }

  async function readRecord(handle: string, signal?: AbortSignal) {
    const raw = await native(env, handle).read(signal)
    if (raw === undefined) return undefined
    const parsed = Record.safeParse(JSON.parse(raw))
    if (!parsed.success) throw new AccountError("Invalid Kilo account credential record")
    return parsed.data
  }

  const acknowledge = metadata.transaction((sid: string) => {
    metadata.run(
      "INSERT INTO retired (handle, confirmed, backend) SELECT handle, 0, backend FROM policy_revocations WHERE handle = ?",
      [sid],
    )
    metadata.run("DELETE FROM policy_cache WHERE sid = ?", [sid])
    return metadata.run("DELETE FROM policy_revocations WHERE handle = ?", [sid]).changes !== 0
  })

  async function rememberPolicy({ sid, refresh }: PolicyGrant, publicationVersion?: string) {
    // The credential journal uses short metadata writes, independent of the lifetime account lock.
    await privateMetadata(metadataPath)
    using journal = openDb(metadataPath, { readwrite: true, create: false })
    journal.exec("PRAGMA busy_timeout = 1000; PRAGMA synchronous = EXTRA")
    const inserted = journal.run(
      "INSERT OR IGNORE INTO policy_revocations (handle, backend, publication_version) VALUES (?, ?, ?)",
      [sid, backendName, publicationVersion ?? null],
    ).changes
    const item = native(env, sid)
    if (inserted || (await item.read()) !== refresh) await item.write(refresh)
    journal.run("UPDATE policy_revocations SET stored = 1 WHERE handle = ?", [sid])
  }

  function usedAt() {
    // Strictly increasing, so two selections in one millisecond still order by recency.
    const latest = metadata.query<{ used: number | null }, []>("SELECT MAX(used_at) AS used FROM policy_cache").get()
    return Math.max(Date.now(), (latest?.used ?? 0) + 1)
  }

  return {
    location: { dir: dirname(metadataPath), env },
    version: () => accountVersion(pointer.get()),
    backend: () => Metadata.parse(pointer.get()).backend,
    verifiedSubject: () => Metadata.parse(pointer.get()).verified_sub,
    verify(subject: string) {
      verified = subject
    },
    fenceRevocation() {
      if (!metadata.run("UPDATE account SET revoking = 1 WHERE id = 1 AND handle IS NOT NULL").changes) {
        throw new AccountError("Kilo account credential is missing", "store_unavailable")
      }
    },
    async read(signal, operation) {
      const { handle, revoking, verified_sub } = Metadata.parse(pointer.get())
      if (!handle) return undefined
      let record = await readRecord(handle, signal)
      if (!record && operation === "logout") {
        // Publication inserts its predecessor as the newest confirmed retirement in the same transaction.
        const [previous] = Retired.parse(
          metadata.query("SELECT handle, backend FROM retired WHERE confirmed = 1 ORDER BY rowid DESC LIMIT 1").all(),
        )
        const retained = previous && (await readRecord(previous.handle, signal))
        if (
          (retained?.phase === "verifying" || retained?.phase === "active") &&
          (verified_sub === null || retained.grant.sub === verified_sub)
        ) {
          record = retained
        }
      }
      if (!record) {
        throw new AccountError(
          "The saved Kilo credential is missing; run account logout to recover the account, then sign in again",
          "store_inconsistent",
        )
      }
      if (revoking && (record.phase === "verifying" || record.phase === "active")) {
        return {
          phase: "revoking",
          refresh: record.grant.refresh,
          ...(record.phase === "active" && record.policy && { policy: record.policy }),
        }
      }
      return record
    },
    rememberPolicy,
    async cachePolicy(policy) {
      await rememberPolicy(policy)
      metadata.run(
        "INSERT INTO policy_cache (org, sid, sub, backend, used_at) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(org) DO UPDATE SET sid = excluded.sid, sub = excluded.sub, backend = excluded.backend, used_at = excluded.used_at",
        [policy.org, policy.sid, policy.sub, backendName ?? "native", usedAt()],
      )
      metadata.run(
        "DELETE FROM policy_cache WHERE sid IN (SELECT sid FROM policy_cache ORDER BY used_at DESC LIMIT -1 OFFSET ?)",
        [MAX_CACHED_POLICIES],
      )
    },
    async cachedPolicy(org, grant, signal) {
      // The journal row names the custody that holds the grant; an acknowledged grant has neither row.
      const row = CachedPolicy.safeParse(
        metadata
          .query(
            "SELECT c.sid AS sid, r.backend AS backend FROM policy_cache c JOIN policy_revocations r ON r.handle = c.sid WHERE c.org = ? AND c.sub = ?",
          )
          .get(org, grant.sub),
      ).data
      if (!row) return undefined
      const refresh = await (await resolve(row.backend))(env, row.sid).read(signal)
      const policy = PolicyGrant.safeParse({ org, sub: grant.sub, sid: row.sid, refresh, key: grant.key })
      if (!policy.success) {
        metadata.run("DELETE FROM policy_cache WHERE sid = ?", [row.sid])
        return undefined
      }
      metadata.run("UPDATE policy_cache SET used_at = ? WHERE sid = ?", [usedAt(), row.sid])
      return policy.data
    },
    latestCachedOrganization(sub) {
      const row = LatestCachedOrganization.safeParse(
        metadata
          .query(
            "SELECT c.org AS org FROM policy_cache c JOIN policy_revocations r ON r.handle = c.sid WHERE c.sub = ? ORDER BY c.used_at DESC LIMIT 1",
          )
          .get(sub),
      ).data
      return row?.org
    },
    evictPolicy(org, sid) {
      metadata.run("DELETE FROM policy_cache WHERE org = ? AND sid = ?", [org, sid])
    },
    windowOrganization(sub) {
      const row = WindowDefault.safeParse(
        metadata.query("SELECT org FROM window_default WHERE id = 1 AND sub = ?").get(sub),
      ).data
      return row ? { org: row.org } : undefined
    },
    rememberWindowOrganization(sub, org) {
      const value = org === null ? null : z.uuid().parse(org).toLowerCase()
      metadata.run(
        "INSERT INTO window_default (id, sub, org) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET sub = excluded.sub, org = excluded.org",
        [sub, value],
      )
    },
    clearWindowOrganization() {
      metadata.run("DELETE FROM window_default")
    },
    async acknowledgePolicy(sid) {
      if (acknowledge(sid)) await cleanup(sid, false).catch(() => undefined)
    },
    async policyRevocations(signal, { fallback, except, retiring } = {}) {
      const pending = Revocations.parse(metadata.query("SELECT * FROM policy_revocations ORDER BY rowid").all())
      const grants: PolicyRevocations["grants"] = []
      let recovery: PolicyRecovery = "complete"
      let failed = false
      let active = fallback
      const version = retiring ? accountVersion(pointer.get()) : null
      // A selection sweep keeps grants cached for a return to their organization; sign-out revokes them all.
      const cached = new Set(
        retiring
          ? metadata
              .query<{ sid: string }, []>("SELECT sid FROM policy_cache")
              .all()
              .map((row) => row.sid)
          : [],
      )
      for (const { handle, backend, stored, publication_version } of pending) {
        // A grant can still be published only by the account generation that began its acquisition.
        if (handle === except || cached.has(handle) || (version !== null && publication_version === version)) continue
        if (handle === active?.sid) {
          grants.push(active)
          active = undefined
          continue
        }
        try {
          const raw = await (await resolve(backend))(env, handle).read(signal)
          const refresh = RefreshToken.safeParse(raw).data
          if (refresh) {
            if (!stored) metadata.run("UPDATE policy_revocations SET stored = 1 WHERE handle = ?", [handle])
            grants.push({ refresh, sid: handle })
          } else if (recovery !== "missing") recovery = stored ? "missing" : "incomplete"
        } catch (error) {
          // A record no key can open can never be revoked from here; sign-out reports it like a missing one.
          if (error instanceof AccountError && error.reason === "store_inconsistent") recovery = "missing"
          else failed = true
        }
      }
      if (active) grants.push(active)
      return { grants, recovery, failed }
    },
    async write(record: Record, signal?: AbortSignal) {
      const handle = randomUUID()
      // A timed-out D-Bus request can still finish. Its handle stays retired unless readback succeeds and we publish it.
      metadata.run("INSERT INTO retired (handle, confirmed, backend) VALUES (?, 0, ?)", [
        handle,
        pendingBackend ?? backendName ?? null,
      ])
      await native(env, handle).write(JSON.stringify(record), signal)
      signal?.throwIfAborted()
      const subject = record.phase === "active" ? verified : undefined
      if (record.phase === "active" && subject === undefined) {
        throw new AccountError("Kilo account publish requires a verified subject", "store_unavailable")
      }
      verified = undefined
      const previous = publish(handle, subject, pendingBackend)
      pendingBackend = undefined
      // Keep the preceding verifying grant so logout can still revoke if the published item disappears.
      if (record.phase === "active" && !record.policy) return
      // A failed deletion stays in the retired table, without delaying issuer revocation beyond the helper deadline.
      if (previous) await cleanup(previous, true, signal).catch(() => undefined)
      await cleanupUncertain(signal).catch(() => undefined)
    },
    async clear(signal?: AbortSignal) {
      signal?.throwIfAborted()
      const retired = Retired.parse(
        metadata.query("SELECT handle, backend FROM retired WHERE confirmed = 1 LIMIT 8").all(),
      )
      for (const { handle } of retired) await cleanup(handle, true, signal)
      if (metadata.query("SELECT 1 FROM retired WHERE confirmed = 1 LIMIT 1").get()) {
        throw new AccountError("Kilo sign-out cleanup is pending; run account logout again")
      }
      const clearPointer = metadata.transaction(() => {
        metadata.run("UPDATE account SET handle = NULL, revoking = 0, backend = NULL WHERE id = 1")
        metadata.run("DELETE FROM policy_cache")
        metadata.run("DELETE FROM window_default")
      })
      const { handle } = Metadata.parse(pointer.get())
      if (handle) {
        await native(env, handle).clear(signal)
        // With no active record there is no custody to remember: the next enrollment probes for its backend again.
        clearPointer()
        pendingBackend = backendName ?? undefined
      } else {
        metadata.run("DELETE FROM window_default")
      }
      await cleanupUncertain(signal)
    },
  }
}
