import { Database } from "bun:sqlite"
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, open } from "node:fs/promises"
import { join } from "node:path"
import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises"
import { z } from "zod"
import { AccountError, DeviceKey, Grant, PolicyGrant, RefreshToken, type Environment } from "./uts"
import { ensurePrivateDirectory, fileKeyring, privateDirectory } from "./file-store"
import { keyring, nativeKeyring, retainsCustody, selectCustody } from "./keyring"

const Record = z.discriminatedUnion("phase", [
  z.strictObject({ phase: z.literal("enrolling"), key: DeviceKey }),
  z.strictObject({ phase: z.literal("verifying"), grant: Grant }),
  z.strictObject({ phase: z.literal("active"), grant: Grant, policy: PolicyGrant.optional() }),
  z.strictObject({ phase: z.literal("revoking"), refresh: RefreshToken, policy: PolicyGrant.optional() }),
])
type Record = z.infer<typeof Record>
export const MAX_CACHED_POLICIES = 16
const Handle = z.string().uuid()
const Backend = z.literal(["keyring", "file", "mac-keychain", "windows-credential-manager"])
type Backend = z.infer<typeof Backend>
const LegacyCleanup = z.object({ database: z.string().min(1), ids: z.array(z.string().min(1)).min(1) })
export type LegacyCleanup = z.infer<typeof LegacyCleanup>
const DurableCleanup = { issuer_revoked: 2, enrollment_abandoned: 3 } as const
export type CleanupReason = keyof typeof DurableCleanup
const Metadata = z.object({
  handle: Handle.nullable(),
  // 1 fences grant use; either durable cleanup state applies only to the current handle.
  revoking: z.literal([0, 1, DurableCleanup.issuer_revoked, DurableCleanup.enrollment_abandoned]).default(0),
  verified_sub: z.string().min(1).nullable().default(null),
  // Which custody holds the live record. A restored keyring must not read a file-backed grant as absent.
  backend: Backend.default("keyring"),
  legacy_cleanup: z.string().nullable().default(null),
})
const Retired = z.array(z.object({ handle: Handle, backend: Backend.default("keyring") }))
const Revocations = z.array(
  z.object({
    handle: Handle,
    backend: Backend.nullable()
      .default("keyring")
      .transform((value) => value ?? "keyring"),
    stored: z.literal([0, 1]),
    publication_version: z.string().nullable(),
  }),
)
const CachedPolicyRow = z.object({
  org: z.uuid(),
  sid: Handle,
  sub: z.string().min(1),
  backend: Backend,
})
const WindowDefaultRow = z.object({
  org: z.uuid().nullable(),
})
export type PolicyRecovery = "complete" | "incomplete" | "missing"
export type PolicyRevocations = {
  grants: { sid: string; refresh: string }[]
  recovery: PolicyRecovery
  failed: boolean
}
// `accountId` is the subject of the last grant this store published as active. The publisher is the verified
// profile exchange in managed.ts, so a reconnect can only compare against an identity the issuer already confirmed.
export type AccountMetadata = {
  handle: string | null
  revoking: boolean
  accountId: string | null
  legacyCleanup: LegacyCleanup | null
}

function decodeMetadata(row: unknown): AccountMetadata {
  const parsed = Metadata.parse(row)
  return {
    handle: parsed.handle,
    revoking: parsed.revoking !== 0,
    accountId: parsed.verified_sub,
    legacyCleanup: parsed.legacy_cleanup === null ? null : LegacyCleanup.parse(JSON.parse(parsed.legacy_cleanup)),
  }
}

async function protect(file: string) {
  const fd = await open(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
  try {
    const stat = await fd.stat()
    if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
      throw new AccountError("Kilo account store is not private")
    }
  } finally {
    await fd.close()
  }
}

type Keyring = {
  read(signal?: AbortSignal): Promise<string | undefined>
  write(value: string, signal?: AbortSignal): Promise<void>
  clear(signal?: AbortSignal, allowMissing?: boolean): Promise<boolean>
}
type KeyringFactory = (env: Environment, handle: string) => Keyring
type KeyringFor = (backend: Backend) => KeyringFactory
type FileKeyring = (dir: string, env: Environment, handle: string) => Keyring
const scheduledFileCleanup = new Map<string, Promise<void>>()

export async function drainAccountMaintenance() {
  await Promise.all(scheduledFileCleanup.values())
}

// One construction site for the account databases; every open below goes through it.
function openDatabase(path: string, options?: ConstructorParameters<typeof Database>[1]): Database {
  return new Database(path, options)
}

export async function accountMetadata(dir: string, env: Environment): Promise<AccountMetadata> {
  const stat = await lstat(dir).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  })
  if (!stat) return { handle: null, revoking: false, accountId: null, legacyCleanup: null }
  await privateDirectory(dir)
  const file = join(dir, env + ".keyring.sqlite")
  let descriptor
  try {
    descriptor = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return { handle: null, revoking: false, accountId: null, legacyCleanup: null }
    throw error
  }
  try {
    const info = await descriptor.stat()
    if (!info.isFile() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) {
      throw new AccountError("Kilo account store is not private")
    }
  } finally {
    await descriptor.close()
  }
  using metadata = openDatabase(file, { readonly: true })
  metadata.run("PRAGMA busy_timeout = 1000")
  return decodeMetadata(metadata.query("SELECT * FROM account WHERE id = 1").get())
}

export async function withAccountStore<T>(
  dir: string,
  env: Environment,
  fn: (store: ReturnType<typeof credentialStore>) => Promise<T>,
  keys?: KeyringFactory,
  backendOverride?: Backend,
  files: FileKeyring = fileKeyring,
  lockTimeoutMs = 2_000,
) {
  await ensurePrivateDirectory(dir)
  const selected = backendOverride ?? (keys ? "keyring" : undefined)
  const lockPath = join(dir, env + ".lock.sqlite")
  await protect(lockPath)
  using lock = openDatabase(lockPath)
  // Two consumers can enter the store together, and cross-process operations (enroll/logout) hold the lock
  // across issuer I/O. Poll with async yields up to 2s instead of a synchronous SQLite busy_timeout so
  // lock contention never freezes the server event loop.
  lock.run("PRAGMA busy_timeout = 0")
  const deadline = performance.now() + lockTimeoutMs
  while (true) {
    try {
      lock.run("BEGIN IMMEDIATE")
      break
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "SQLITE_BUSY")) throw error
      if (performance.now() >= deadline) throw new AccountError("Another Kilo account operation is running")
      await sleep(25)
    }
  }
  try {
    // Keep the lifetime lock separate from metadata so pointer commits never release it.
    const metadataPath = join(dir, env + ".keyring.sqlite")
    await protect(metadataPath)
    using metadata = openDatabase(metadataPath)
    metadata.exec("PRAGMA synchronous = EXTRA")
    metadata.exec(
      "CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY CHECK (id = 1), handle TEXT, revoking INTEGER NOT NULL DEFAULT 0, verified_sub TEXT, legacy_cleanup TEXT) STRICT;" +
        "CREATE TABLE IF NOT EXISTS retired (handle TEXT PRIMARY KEY, confirmed INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0) STRICT;" +
        "CREATE TABLE IF NOT EXISTS mac_keychain_items (handle TEXT PRIMARY KEY, reference BLOB) STRICT;" +
        "CREATE TABLE IF NOT EXISTS policy_revocations (handle TEXT PRIMARY KEY, backend TEXT, stored INTEGER NOT NULL DEFAULT 0, publication_version TEXT) STRICT;" +
        "CREATE TABLE IF NOT EXISTS policy_cache (org TEXT PRIMARY KEY, sid TEXT NOT NULL UNIQUE, sub TEXT NOT NULL, backend TEXT NOT NULL, used_at INTEGER NOT NULL) STRICT;" +
        "CREATE TABLE IF NOT EXISTS window_default (id INTEGER PRIMARY KEY CHECK (id = 1), sub TEXT NOT NULL, org TEXT) STRICT;" +
        "CREATE TABLE IF NOT EXISTS window_session (window TEXT PRIMARY KEY, sub TEXT NOT NULL, sid TEXT NOT NULL, org TEXT) STRICT;" +
        "CREATE TABLE IF NOT EXISTS account_organization (sub TEXT PRIMARY KEY, org TEXT) STRICT;" +
        "INSERT OR IGNORE INTO account_organization (sub, org) SELECT sub, org FROM window_default;" +
        "INSERT OR IGNORE INTO account (id) VALUES (1);",
    )
    if (!metadata.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'revoking'").get()) {
      metadata.run("ALTER TABLE account ADD COLUMN revoking INTEGER NOT NULL DEFAULT 0")
    }
    if (!metadata.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'verified_sub'").get()) {
      metadata.run("ALTER TABLE account ADD COLUMN verified_sub TEXT")
    }
    if (!metadata.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'backend'").get()) {
      metadata.run("ALTER TABLE account ADD COLUMN backend TEXT NOT NULL DEFAULT 'keyring'")
    }
    if (!metadata.query("SELECT 1 FROM pragma_table_info('account') WHERE name = 'legacy_cleanup'").get()) {
      metadata.run("ALTER TABLE account ADD COLUMN legacy_cleanup TEXT")
    }
    if (!metadata.query("SELECT 1 FROM pragma_table_info('retired') WHERE name = 'backend'").get()) {
      metadata.run("ALTER TABLE retired ADD COLUMN backend TEXT NOT NULL DEFAULT 'keyring'")
    }
    if (!metadata.query("SELECT 1 FROM pragma_table_info('policy_revocations') WHERE name = 'stored'").get()) {
      metadata.run("ALTER TABLE policy_revocations ADD COLUMN stored INTEGER NOT NULL DEFAULT 0")
    }
    if (
      !metadata.query("SELECT 1 FROM pragma_table_info('policy_revocations') WHERE name = 'publication_version'").get()
    ) {
      metadata.run("ALTER TABLE policy_revocations ADD COLUMN publication_version TEXT")
    }
    if (!metadata.query("SELECT 1 FROM pragma_table_info('policy_revocations') WHERE name = 'backend'").get()) {
      metadata.run("ALTER TABLE policy_revocations ADD COLUMN backend TEXT")
    }
    const result = await fn(credentialStore(metadata, env, dir, selected, keys, files))
    if (metadata.query("SELECT 1 FROM retired WHERE backend = 'file' LIMIT 1").get())
      scheduleFileCleanup(dir, env, lockPath, metadataPath, files)
    return result
  } finally {
    lock.run("ROLLBACK")
  }
}

function scheduleFileCleanup(
  dir: string,
  env: Environment,
  accountPath: string,
  metadataPath: string,
  files: FileKeyring,
) {
  if (scheduledFileCleanup.has(accountPath)) return
  const task = nextTurn()
    .then(() => retryRetiredFiles(dir, env, accountPath, metadataPath, files, AbortSignal.timeout(750)))
    .catch(() => undefined)
    .finally(() => {
      scheduledFileCleanup.delete(accountPath)
    })
  scheduledFileCleanup.set(accountPath, task)
}

async function retryRetiredFiles(
  dir: string,
  env: Environment,
  accountPath: string,
  metadataPath: string,
  files: FileKeyring,
  signal: AbortSignal,
) {
  using metadata = openDatabase(metadataPath, { create: false, readwrite: true })
  if (!metadata.query("SELECT 1 FROM retired WHERE backend = 'file' LIMIT 1").get()) return
  const retirementPath = join(dir, env + ".retire.sqlite")
  await protect(retirementPath)
  signal.throwIfAborted()
  using retirement = openDatabase(retirementPath)
  retirement.run("BEGIN IMMEDIATE")
  let handles: string[]
  {
    using account = openDatabase(accountPath, { create: false, readwrite: true })
    account.run("BEGIN IMMEDIATE")
    // An unpublished handle is abandoned only once no writer can still publish it. Handles are never reused.
    const candidates = metadata
      .query<
        { handle: string },
        []
      >("SELECT handle FROM retired WHERE backend = 'file' AND handle IS NOT (SELECT handle FROM account WHERE id = 1) " + "ORDER BY checked, handle LIMIT 8")
      .all()
    handles = candidates.map(({ handle }) => Handle.parse(handle))
  }
  for (const handle of handles) {
    if (signal.aborted) break
    try {
      await files(dir, env, handle).clear(signal)
      metadata.run("DELETE FROM retired WHERE handle = ? AND backend = 'file'", [handle])
    } catch {
      metadata.run("UPDATE retired SET checked = ? WHERE handle = ? AND backend = 'file'", [Date.now(), handle])
    }
  }
}

function credentialStore(
  metadata: Database,
  env: Environment,
  dir: string,
  selected: Backend | undefined,
  keys: KeyringFactory | undefined,
  files: FileKeyring,
) {
  const pointer = metadata.query("SELECT * FROM account WHERE id = 1")
  const metadataPath = join(dir, env + ".keyring.sqlite")
  const factory: KeyringFor = (backend) => {
    if (backend === "file") return (inner, handle) => files(dir, inner, handle)
    if (backend === "keyring") return keys ?? keyring
    return (inner, handle) => nativeKeyring(backend, dir, inner, handle)
  }
  // The verified subject rides the same transaction as the pointer it belongs to, so a metadata reader never sees
  // the id of one account beside the handle of another.
  const publish = metadata.transaction(
    (
      next: string,
      verified: string | undefined,
      session: string | undefined,
      backend: Backend,
      legacyCleanup: LegacyCleanup | undefined,
    ) => {
      const previous = Metadata.parse(pointer.get())
      if (previous.handle)
        metadata.run("INSERT INTO retired (handle, confirmed, backend) VALUES (?, 1, ?)", [
          previous.handle,
          previous.backend,
        ])
      metadata.run("UPDATE account SET handle = ?, revoking = 0, backend = ?, legacy_cleanup = ? WHERE id = 1", [
        next,
        backend,
        legacyCleanup ? JSON.stringify(legacyCleanup) : null,
      ])
      if (verified !== undefined) {
        metadata.run("UPDATE account SET verified_sub = ? WHERE id = 1", [verified])
        metadata.run("DELETE FROM policy_cache WHERE sub <> ?", [verified])
        // Every active publish clears window_default so new windows follow the newly published shared selection.
        // Per-window restart pins survive same-session global switches and drop atomically on any session change.
        metadata.run("DELETE FROM window_default")
        if (session !== undefined) {
          metadata.run("DELETE FROM window_session WHERE sub <> ? OR sid <> ?", [verified, session])
        } else {
          metadata.run("DELETE FROM window_session")
        }
      }
      metadata.run("DELETE FROM retired WHERE handle = ?", [next])
      // The retired item's custody, not the new selection's: a backend switch must clean the custody it is leaving.
      return previous.handle ? { handle: previous.handle, backend: previous.backend } : undefined
    },
  )

  function forgetRetired(handle: string, backend: Backend) {
    metadata.run("DELETE FROM retired WHERE handle = ?", [handle])
    // Pre-vault releases kept a Keychain reference per handle; drop the row with its handle.
    if (backend === "mac-keychain") metadata.run("DELETE FROM mac_keychain_items WHERE handle = ?", [handle])
  }

  const retire = metadata.transaction(forgetRetired)
  const clearPointer = metadata.transaction((handle: string | null, backend: Backend) => {
    metadata.run("UPDATE account SET handle = NULL, revoking = 0, legacy_cleanup = NULL WHERE id = 1")
    metadata.run("DELETE FROM policy_cache")
    metadata.run("DELETE FROM window_default")
    metadata.run("DELETE FROM window_session")
    if (handle) forgetRetired(handle, backend)
  })

  async function cleanup(
    handle: string,
    backend: Backend,
    confirmed: boolean,
    signal?: AbortSignal,
    issuerRevoked = false,
  ) {
    const removed = await factory(backend)(env, handle).clear(signal, issuerRevoked)
    if (removed || confirmed) retire(handle, backend)
    else metadata.run("UPDATE retired SET checked = ? WHERE handle = ?", [Date.now(), handle])
  }

  const acknowledge = metadata.transaction((sid: string) => {
    metadata.run(
      "INSERT INTO retired (handle, confirmed, backend) SELECT handle, 0, backend FROM policy_revocations WHERE handle = ?",
      [sid],
    )
    metadata.run("DELETE FROM policy_cache WHERE sid = ?", [sid])
    return metadata.run("DELETE FROM policy_revocations WHERE handle = ?", [sid]).changes !== 0
  })

  async function cleanupRetired(
    retired: z.infer<typeof Retired>,
    signal: AbortSignal | undefined,
    issuerRevoked: boolean,
  ) {
    for (const { handle, backend } of retired) {
      signal?.throwIfAborted()
      await cleanup(handle, backend, true, signal, issuerRevoked).catch(() => {
        metadata.run("UPDATE retired SET checked = ? WHERE handle = ?", [Date.now(), handle])
        signal?.throwIfAborted()
      })
    }
  }

  async function cleanupUncertain(signal?: AbortSignal) {
    const [first] = Retired.parse(
      metadata
        .query("SELECT handle, backend FROM retired WHERE confirmed = 0 AND backend <> 'file' ORDER BY checked LIMIT 1")
        .all(),
    )
    if (first)
      await cleanup(first.handle, first.backend, false, signal).catch(() => {
        metadata.run("UPDATE retired SET checked = ? WHERE handle = ?", [Date.now(), first.handle])
      })
  }

  async function rememberPolicy(policy: PolicyGrant, publicationVersion?: string) {
    const { sid, refresh } = policy
    // The credential journal uses short metadata writes, independent of the lifetime account lock, so an
    // in-flight browser authorization can journal its grant before any publish attempts the store lock.
    using journal = openDatabase(metadataPath, { readwrite: true, create: false })
    journal.exec("PRAGMA busy_timeout = 1000; PRAGMA synchronous = EXTRA")
    const existing = journal
      .query<{ backend: string | null }, [string]>("SELECT backend FROM policy_revocations WHERE handle = ?")
      .get(sid)
    const recorded = existing?.backend ? Backend.parse(existing.backend) : undefined
    const preferred = recorded ?? Metadata.parse(journal.query("SELECT * FROM account WHERE id = 1").get()).backend
    // An unsigned macOS build cannot write Keychain (`retainsCustody`), so its grants go to the custody it selects now.
    const backend = preferred === "file" || retainsCustody(preferred) ? preferred : await selectCustody(env)
    const inserted = existing
      ? 0
      : journal.run(
          "INSERT OR IGNORE INTO policy_revocations (handle, backend, publication_version) VALUES (?, ?, ?)",
          [sid, backend, publicationVersion ?? null],
        ).changes
    const item = factory(backend)(env, sid)
    if (inserted || (await item.read()) !== refresh) await item.write(refresh)
    if (recorded !== undefined && recorded !== backend) {
      // The journal follows the copy just written. Removing the old copy is best effort: it holds the same grant, which
      // sign-out revokes through the new copy.
      journal.run("UPDATE policy_revocations SET backend = ? WHERE handle = ?", [backend, sid])
      await factory(recorded)(env, sid)
        .clear()
        .catch(() => undefined)
    }
    journal.run("UPDATE policy_revocations SET stored = 1, backend = COALESCE(backend, ?) WHERE handle = ?", [
      backend,
      sid,
    ])
  }

  function nextCacheTimestamp() {
    const now = Date.now()
    const latest = metadata
      .query<{ used_at: number | null }, []>("SELECT MAX(used_at) AS used_at FROM policy_cache")
      .get()?.used_at
    return latest !== null && latest !== undefined && latest >= now ? latest + 1 : now
  }

  function activeCachedSids(sub: string | null) {
    if (sub === null) return undefined
    return new Set(
      metadata
        .query<{ sid: string }, [string]>("SELECT sid FROM policy_cache WHERE sub = ?")
        .all(sub)
        .map((row) => row.sid),
    )
  }
  return {
    async metadata(): Promise<AccountMetadata> {
      return decodeMetadata(pointer.get())
    },
    async clearCleanupPending() {
      metadata.run("UPDATE account SET legacy_cleanup = NULL WHERE id = 1")
    },
    async fenceRevocation() {
      if (!metadata.run("UPDATE account SET revoking = 1 WHERE id = 1 AND handle IS NOT NULL").changes)
        throw new AccountError("Kilo account credential is missing")
    },
    rememberPolicy,
    async acknowledgePolicy(sid: string) {
      const backend = Revocations.parse(
        metadata.query("SELECT * FROM policy_revocations WHERE handle = ?").all(sid),
      ).at(0)?.backend
      if (acknowledge(sid) && backend) await cleanup(sid, backend, false).catch(() => undefined)
    },
    async cachePolicy(policy: PolicyGrant) {
      await rememberPolicy(policy)
      const storedRow = metadata
        .query<{ backend: string | null }, [string]>("SELECT backend FROM policy_revocations WHERE handle = ?")
        .get(policy.sid)
      const backend = storedRow?.backend ? Backend.parse(storedRow.backend) : Metadata.parse(pointer.get()).backend
      const usedAt = nextCacheTimestamp()
      metadata.run(
        "INSERT INTO policy_cache (org, sid, sub, backend, used_at) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(org) DO UPDATE SET sid = excluded.sid, sub = excluded.sub, backend = excluded.backend, used_at = excluded.used_at",
        [policy.org, policy.sid, policy.sub, backend, usedAt],
      )
      // Evict least-recently-used entries past the cap; their sids remain in policy_revocations for retirement.
      const extra = metadata
        .query<
          { sid: string },
          [string, number]
        >("SELECT sid FROM policy_cache WHERE sid <> ? ORDER BY used_at DESC, rowid DESC LIMIT -1 OFFSET ?")
        .all(policy.sid, MAX_CACHED_POLICIES - 1)
      for (const { sid } of extra) {
        metadata.run("DELETE FROM policy_cache WHERE sid = ?", [sid])
      }
    },
    async cachedPolicy(org: string, grant: Grant, signal?: AbortSignal): Promise<PolicyGrant | undefined> {
      const row = CachedPolicyRow.safeParse(
        metadata.query("SELECT org, sid, sub, backend FROM policy_cache WHERE org = ? AND sub = ?").get(org, grant.sub),
      ).data
      if (!row) return undefined
      const raw = await factory(row.backend)(env, row.sid).read(signal)
      const parsed = PolicyGrant.safeParse({
        org: row.org,
        sub: grant.sub,
        sid: row.sid,
        refresh: raw,
        key: grant.key,
      })
      if (!parsed.success) {
        metadata.run("DELETE FROM policy_cache WHERE org = ? AND sid = ?", [row.org, row.sid])
        return undefined
      }
      metadata.run("UPDATE policy_cache SET used_at = ? WHERE org = ? AND sid = ?", [
        nextCacheTimestamp(),
        row.org,
        row.sid,
      ])
      return parsed.data
    },
    async evictPolicy(org: string, sid: string) {
      metadata.run("DELETE FROM policy_cache WHERE org = ? AND sid = ?", [org, sid])
      metadata.run("UPDATE policy_revocations SET publication_version = NULL WHERE handle = ?", [sid])
    },
    windowOrganization(sub: string) {
      const row = WindowDefaultRow.safeParse(
        metadata.query("SELECT org FROM window_default WHERE id = 1 AND sub = ?").get(sub),
      ).data
      return row ? { org: row.org } : undefined
    },
    rememberWindowOrganization(sub: string, org: string | null) {
      const value = org === null ? null : z.uuid().parse(org).toLowerCase()
      metadata.run(
        "INSERT INTO window_default (id, sub, org) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET sub = excluded.sub, org = excluded.org",
        [sub, value],
      )
    },
    clearWindowOrganization() {
      metadata.run("DELETE FROM window_default")
    },
    rememberedOrganization(sub: string) {
      const row = WindowDefaultRow.safeParse(
        metadata.query("SELECT org FROM account_organization WHERE sub = ?").get(sub),
      ).data
      return row ? { org: row.org } : undefined
    },
    rememberAccountOrganization(sub: string, org: string | null) {
      const value = org === null ? null : z.uuid().parse(org).toLowerCase()
      metadata.run(
        "INSERT INTO account_organization (sub, org) VALUES (?, ?) ON CONFLICT(sub) DO UPDATE SET org = excluded.org",
        [sub, value],
      )
    },
    windowSessionOrganization(window: string, sub: string, sid: string) {
      const id = z.uuid().safeParse(window).data?.toLowerCase()
      if (!id) return undefined
      const row = WindowDefaultRow.safeParse(
        metadata.query("SELECT org FROM window_session WHERE window = ? AND sub = ? AND sid = ?").get(id, sub, sid),
      ).data
      return row ? { org: row.org } : undefined
    },
    rememberWindowSessionOrganization(window: string, sub: string, sid: string, org: string | null) {
      const id = z.uuid().parse(window).toLowerCase()
      const value = org === null ? null : z.uuid().parse(org).toLowerCase()
      // Prune stale rows from prior sessions, but never evict rows in the active (sub, sid) session:
      // dropping a live window's pin would let its next watchdog restart adopt another window's default org.
      metadata.run("DELETE FROM window_session WHERE sub != ? OR sid != ?", [sub, sid])
      metadata.run("INSERT OR REPLACE INTO window_session (window, sub, sid, org) VALUES (?, ?, ?, ?)", [
        id,
        sub,
        sid,
        value,
      ])
    },
    async policyRevocations(
      signal: AbortSignal,
      options?: { fallback?: PolicyGrant; except?: string; retiring?: boolean },
    ): Promise<PolicyRevocations> {
      const { fallback, except, retiring } = options ?? {}
      const pending = Revocations.parse(metadata.query("SELECT * FROM policy_revocations ORDER BY rowid").all())
      const grants: PolicyRevocations["grants"] = []
      let recovery: PolicyRecovery = "complete"
      let failed = false
      let active = fallback
      const live = Metadata.parse(pointer.get())
      const version = retiring ? live.handle : null
      const cachedSids = retiring ? activeCachedSids(live.verified_sub) : undefined
      for (const { handle, backend, stored, publication_version } of pending) {
        // Cached per-org grants survive retirement sweeps; sign-out (retiring falsy) revokes them all.
        if (cachedSids?.has(handle)) {
          if (handle === active?.sid) active = undefined
          continue
        }
        if (handle === except || (version !== null && publication_version === version)) continue
        if (handle === active?.sid) {
          grants.push({ sid: active.sid, refresh: active.refresh })
          active = undefined
          continue
        }
        try {
          const raw = await factory(backend)(env, handle).read(signal)
          const refresh = RefreshToken.safeParse(raw).data
          if (refresh) {
            if (!stored) metadata.run("UPDATE policy_revocations SET stored = 1 WHERE handle = ?", [handle])
            grants.push({ refresh, sid: handle })
          } else if (recovery !== "missing") recovery = stored ? "missing" : "incomplete"
        } catch {
          failed = true
        }
      }
      if (active) grants.push({ sid: active.sid, refresh: active.refresh })
      return { grants, recovery, failed }
    },
    async read(signal?: AbortSignal) {
      const parsed = Metadata.parse(pointer.get())
      if (!parsed.handle || parsed.revoking >= DurableCleanup.issuer_revoked) return undefined
      const raw = await factory(parsed.backend)(env, parsed.handle).read(signal)
      if (raw === undefined) return undefined
      let value: unknown
      try {
        value = JSON.parse(raw)
      } catch {
        throw new AccountError("Invalid Kilo account credential record")
      }
      const record = Record.safeParse(value)
      if (!record.success) throw new AccountError("Invalid Kilo account credential record")
      if (parsed.revoking === 1 && (record.data.phase === "verifying" || record.data.phase === "active"))
        return {
          phase: "revoking" as const,
          refresh: record.data.grant.refresh,
          ...(record.data.phase === "active" && record.data.policy ? { policy: record.data.policy } : {}),
        }
      return record.data
    },
    async write(record: Record, signal?: AbortSignal, legacyCleanup?: LegacyCleanup) {
      signal?.throwIfAborted()
      const live = Metadata.parse(pointer.get())
      // An established native vault cannot silently downgrade on refresh or revocation when it becomes unavailable. An
      // unsigned macOS build is the exception: its Keychain access would prompt after every update.
      const backend =
        selected ??
        (live.handle && live.backend !== "file" && retainsCustody(live.backend)
          ? live.backend
          : await selectCustody(env))
      const handle = randomUUID()
      // A timed-out D-Bus request can still finish. Its handle stays retired unless readback succeeds and we publish it.
      metadata.run("INSERT INTO retired (handle, confirmed, backend) VALUES (?, 0, ?)", [handle, backend])
      await factory(backend)(env, handle).write(JSON.stringify(record), signal)
      signal?.throwIfAborted()
      const previous = publish(
        handle,
        record.phase === "active" ? record.grant.sub : undefined,
        record.phase === "active" ? record.grant.sid : undefined,
        backend,
        legacyCleanup,
      )
      if (record.phase === "active" || record.phase === "revoking") return handle
      if (previous && previous.backend !== "file")
        await cleanup(previous.handle, previous.backend, true, signal).catch(() => undefined)
      await cleanupUncertain(signal).catch(() => undefined)
      return handle
    },
    async clear(signal?: AbortSignal, completed?: CleanupReason) {
      signal?.throwIfAborted()
      const live = Metadata.parse(pointer.get())
      const cleanup =
        live.revoking >= DurableCleanup.issuer_revoked ? live.revoking : completed && DurableCleanup[completed]
      const resumable = live.backend === "mac-keychain" && live.handle !== null && cleanup !== undefined
      if (resumable && cleanup !== live.revoking)
        metadata.run("UPDATE account SET revoking = ? WHERE id = 1 AND handle = ?", [cleanup, live.handle])
      if (live.handle) {
        // Keep the pointer through native cleanup so an interrupted logout can resume against the same item.
        await factory(live.backend)(env, live.handle).clear(signal, resumable)
        signal?.throwIfAborted()
      }
      if (!resumable) clearPointer(live.handle, live.backend)
      const retired = Retired.parse(
        metadata
          .query(
            "SELECT handle, backend FROM retired WHERE confirmed = 1 OR backend = 'file' ORDER BY checked, handle LIMIT 8",
          )
          .all(),
      )
      await cleanupRetired(retired, signal, resumable && cleanup === DurableCleanup.issuer_revoked)
      if (metadata.query("SELECT 1 FROM retired WHERE confirmed = 1 OR backend = 'file' LIMIT 1").get()) {
        throw new AccountError("Kilo sign-out cleanup is pending; run account logout again")
      }
      if (resumable) clearPointer(live.handle, live.backend)
      await cleanupUncertain(signal)
    },
  }
}
