// Kilo's session database file (host composition, rung 2). The host chooses the store before a server starts and gives
// it to the server as OPENCODE_DB, so the file name depends only on the Kilo build channel. A git branch or an upstream
// file name never selects it, and a rebuild from another branch opens the same sessions.
//
// The store is `kilo.db` in the `kilo` data directory, the file Kilo v1 uses. Opening a store runs the v2 schema
// migrations, the import of `auth.json` and upstream's startup conversion, which rewrite a v1 store in place, so the host
// gives the server an in-memory store until `v2-install.json` says the user confirmed the move and any backup passed
// (design: migration-tracking/technical-notes/v1-to-v2-migration.md, "Which store the server uses"). The guard fails
// closed: a store it cannot read, or one that is locked, counts as unconverted v1 data.
export * as KiloDatabase from "./database"

import {
  chmodSync,
  existsSync,
  linkSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { Global } from "@opencode/util/global"
import { Option, Schema } from "effect"

declare const KILO_BUILD_CHANNEL: string | undefined

/** The build channel (`KILO_CHANNEL` when `script/build.ts` ran). A run from source is `local`. */
export const channel = typeof KILO_BUILD_CHANNEL === "string" ? KILO_BUILD_CHANNEL : "local"

/** The release channels share `kilo.db`. Each other channel has its own file, so a preview never migrates it. */
const release = ["latest", "beta", "prod"]

/** The store a server gets while the session store may hold Kilo v1 data the user has not moved. */
export const memory = ":memory:"

/**
 * Sets OPENCODE_DB to the store the server opens and returns it: the Kilo database file, or `:memory:` while that file
 * may hold Kilo v1 data the user has not moved to v2 (see the file comment). `KILO_DB` (copied to OPENCODE_DB by ./env)
 * wins, and a child process keeps another store its parent named. An inherited default store, or an in-memory store the
 * gate gave the parent, goes through the gate again. `KILO_DISABLE_CHANNEL_DB` puts every channel in `kilo.db`.
 */
export async function select(
  env: Record<string, string | undefined>,
  input = { data: Global.Path.data, channel },
): Promise<string> {
  if (env.OPENCODE_DB === memory && env[HELD] !== "1") return memory
  const file = storeFile(env, input)
  // A store named by `KILO_DB` is refused when it is a Kilo v1 store: the server would migrate it in place, and only
  // the move to v2 converts the v1 store. The default store, which a child inherits from the process that selected it
  // (a service started by the CLI), goes through the store gate again instead: the move may have opened it since.
  if (env.OPENCODE_DB && env.OPENCODE_DB !== memory && path.resolve(env.OPENCODE_DB) !== path.resolve(file)) {
    await refuseV1Store(env.OPENCODE_DB)
    return env.OPENCODE_DB
  }
  const held = await hold(file, input.data)
  if (held) console.error(`kilo: ${held} This run keeps its sessions in memory, so they are gone when it stops.`)
  env.OPENCODE_DB = held ? memory : file
  if (held) env[HELD] = "1"
  else delete env[HELD]
  return env.OPENCODE_DB
}

/**
 * Set beside OPENCODE_DB when the store gate gave the in-memory store, so a child that inherits it applies the gate
 * again, and a server knows it must start again on the store once the move opens it (./migration/restart).
 */
const HELD = "KILO_STORE_HELD"

/** Whether the store gate keeps this process in memory because the session store is not open to it yet. */
export function held(env: Record<string, string | undefined>) {
  return env.OPENCODE_DB === memory && env[HELD] === "1"
}

/** Whether `v2-install.json` in `data` opens the session store: the user confirmed the move and any backup passed. */
export function opens(data: string) {
  const install = readInstall(data)
  return install.kind !== "missing" && confirmed(install) === "open"
}

/**
 * The session store file of this build when `KILO_DB` names none: `kilo.db` for the release channels and with
 * `KILO_DISABLE_CHANNEL_DB`, `kilo-<channel>.db` otherwise. The move to v2 converts this file.
 */
export function storeFile(env: Record<string, string | undefined>, input = { data: Global.Path.data, channel }) {
  const shared = env.KILO_DISABLE_CHANNEL_DB === "1" || env.KILO_DISABLE_CHANNEL_DB === "true"
  // kilo_port(unattributed:core/database:a155cf41e765)
  return shared || release.includes(input.channel)
    ? path.join(input.data, "kilo.db")
    : path.join(input.data, `kilo-${safe(input.channel)}.db`)
}

function safe(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]/g, "-")
}

/** Why the server must keep off `file`, or undefined when it may open it. */
async function hold(file: string, data: string) {
  const install = readInstall(data)
  if (install.kind !== "missing") {
    const state = confirmed(install)
    if (state === "open") return undefined
    if (state === "unreadable")
      return `${install.file} could not be read, so ${file} stays closed until the file is valid again.`
    return `The move to Kilo v2 has not passed its backup yet, so ${file} stays as it is.`
  }
  if (!existsSync(file)) return undefined
  const { KiloV1Store } = await import("./v1-store")
  if (KiloV1Store.holdsV2Store(file)) return undefined
  return `${file} holds Kilo v1 data that has not moved to Kilo v2, or could not be read, so it stays as it is.`
}

const decodeInstall = Schema.decodeUnknownOption(Schema.fromJsonString(KiloMigrationRpc.InstallRecord))

/** `v2-install.json` in the data directory: missing, present but not a valid record, or the record. */
export type Install =
  | { readonly kind: "missing"; readonly file: string }
  | { readonly kind: "unreadable"; readonly file: string }
  | { readonly kind: "found"; readonly file: string; readonly record: KiloMigrationRpc.InstallRecord }

/** Reads `v2-install.json` from `data`. It only reads: the store gate and the migration service share it. */
export function readInstall(data = Global.Path.data): Install {
  const file = path.join(data, KiloMigrationRpc.InstallFile)
  if (!existsSync(file)) return { kind: "missing", file }
  const text = (() => {
    try {
      return readFileSync(file, "utf8")
    } catch {
      return undefined
    }
  })()
  const decoded = text === undefined ? Option.none() : decodeInstall(text)
  if (Option.isNone(decoded)) return { kind: "unreadable", file }
  return { kind: "found", file, record: decoded.value }
}

/** States after which the backup passed (or was not asked for) and the server may open `kilo.db`. */
const opened = new Set<KiloMigrationRpc.State>(["no_v1_data", "restarting", "converting", "cleaning", "done"])

/**
 * Whether `v2-install.json` opens the store: the user confirmed the move and any backup passed. A move that failed
 * during the backup left the store as it was, so it stays closed; a record that cannot be read keeps it closed too.
 */
function confirmed(install: Exclude<Install, { kind: "missing" }>): "open" | "closed" | "unreadable" {
  if (install.kind === "unreadable") return "unreadable"
  const migration = install.record.migration
  if (opened.has(migration.state)) return "open"
  if (migration.state === "failed" && migration.error && opened.has(migration.error.during)) return "open"
  return "closed"
}

export type ImportResult = { readonly imported: number; readonly skipped: boolean }

/**
 * Imports the Kilo v1 store at `store` into a new store at `file`, and returns the session count. One process converts
 * while the others wait for it, so parallel imports do not repeat the work. A failed import leaves no store behind and
 * throws. The v1 store is only read, also while `since` builds a windowed copy of it.
 */
export async function importV1(input: {
  readonly store: string
  readonly file: string
  readonly data: string
  readonly since?: number
  readonly log?: (line: string) => void
  readonly onStart?: () => void
  readonly progress?: (done: number, total: number) => void
}): Promise<ImportResult> {
  const lock = `${input.file}.import.lock`
  try {
    if (!(await acquire(lock, input.file, input.log))) return { imported: 0, skipped: true }
    if (existsSync(input.file)) return { imported: 0, skipped: true }
    input.onStart?.()
    const { KiloV1Store } = await import("./v1-store")
    // The copy, the Kilo steps and the conversion run one after another, and the copy and the Kilo steps block the
    // process, so no timer can refresh the lock during them. Progress before and after each phase, and every copied
    // batch, keeps the lock fresh as long as no single step takes longer than STALE.
    const imported = await copy(input.store, input.file, {
      since: input.since,
      onProgress: () => touch(lock),
      check: (copy) =>
        KiloV1Store.convert(copy, {
          data: input.data,
          progress: (done, total) => {
            touch(lock)
            input.progress?.(done, total)
          },
        }),
    })
    if (imported === undefined) return { imported: 0, skipped: true }
    return { imported, skipped: false }
  } finally {
    if (readOwner(lock) === process.pid) releaseLock(lock, input.log)
  }
}

/**
 * Imports the Kilo v1 store at `store` into the existing Kilo v2 store at `file`, and returns the number of sessions it
 * added. The window is converted into a private store beside `file` first, so a failed conversion leaves `file` as it
 * is. Sessions `file` already holds are kept as they are, so running it again only adds new sessions.
 */
export async function mergeV1(input: {
  readonly store: string
  readonly file: string
  readonly data: string
  readonly since?: number
  readonly progress?: (done: number, total: number) => void
}) {
  const { hasRecent } = await import("./import/extract")
  // An empty window adds nothing, so a repeated run in the same window reports 0 instead of failing.
  if (input.since !== undefined && !hasRecent(input.store, input.since)) return 0
  sweepScratch(input.file)
  const scratch = `${input.file}.${process.pid}.import`
  try {
    const { KiloV1Store } = await import("./v1-store")
    await copy(input.store, scratch, {
      since: input.since,
      check: (copy) => KiloV1Store.convert(copy, { data: input.data, progress: input.progress }),
    })
    const { merge } = await import("./import/merge")
    return merge(scratch, input.file)
  } finally {
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      if (!remove(`${scratch}${suffix}`))
        console.error(`kilo: could not remove ${scratch}${suffix}. Delete it by hand.`)
  }
}

/**
 * Removes the private stores of earlier merges that did not finish: those of a process that no longer runs, and one
 * named after this process, which is left over from an earlier process with the same PID. Otherwise `copy` would find
 * the old store in place and the merge would read its stale sessions.
 */
function sweepScratch(file: string) {
  const prefix = `${path.basename(file)}.`
  for (const name of readdirSync(path.dirname(file))) {
    const pid = name.startsWith(prefix) ? /^(\d+)\.import/.exec(name.slice(prefix.length))?.[1] : undefined
    if (pid === undefined || (Number(pid) !== process.pid && alive(Number(pid)))) continue
    const leftover = path.join(path.dirname(file), name)
    if (!remove(leftover))
      throw new Error(`kilo: could not remove ${leftover} of an earlier import. Delete it by hand.`)
  }
}

/**
 * A lock whose owner has not reported progress for this long is stale: its process is stuck, or it died and its PID now
 * belongs to another process. The owner touches the lock with every progress line, about every two seconds.
 */
const STALE = 120_000

/**
 * Takes the import lock. While another process holds it and keeps it fresh, waits until `file` exists, and returns false
 * then. A lock of a process that no longer runs, or a stale one, is taken over. Any other failure to take the lock
 * throws, so the caller starts with a new database instead of waiting.
 */
async function acquire(lock: string, file: string, log?: (line: string) => void) {
  const notice = { last: 0 }
  while (true) {
    if (existsSync(file)) return false
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" })
      holding.add(lock)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
    const held = inspect(lock)
    // The owner released the lock between the two calls.
    if (!held) continue
    // A lock that names this process but is not held here is left over from an earlier run, which this process cannot be
    // waiting for.
    const stale =
      (held.owner === process.pid && !holding.has(lock)) ||
      (held.owner !== undefined && !alive(held.owner)) ||
      Date.now() - held.touched > STALE
    if (stale) {
      removeLock(lock)
      continue
    }
    if (Date.now() - notice.last >= 5_000) {
      notice.last = Date.now()
      log?.(`kilo: importing Kilo v1 sessions in process ${held.owner ?? "?"}, waiting for it.`)
    }
    await Bun.sleep(250)
  }
}

/** The owner of an existing lock and when it last reported progress; undefined when the lock is gone. */
function inspect(lock: string) {
  try {
    const stat = statSync(lock)
    if (!stat.isFile()) throw new Error(`${lock} is not a lock file`)
    return { owner: readOwner(lock), touched: stat.mtimeMs }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

function touch(lock: string) {
  const now = new Date()
  try {
    utimesSync(lock, now, now)
  } catch {
    // A lock that another process took over is not ours to keep fresh, and reporting a lost lock here would turn every
    // progress report into an error. The publish step detects the loss instead.
  }
}

/**
 * Removes the lock when the import ends. A lock that stays behind is visible in the log: the next run of this process
 * takes it over at once, but another process waits for it to go stale.
 */
function releaseLock(lock: string, log?: (line: string) => void) {
  holding.delete(lock)
  try {
    rmSync(lock, { force: true })
  } catch (error) {
    log?.(`kilo: could not remove the import lock ${lock}: ${String(error)}`)
  }
}

/** The locks this process holds, so a lock left over by an earlier run here is told apart from a running import. */
const holding = new Set<string>()

/** Removes a stale lock. A lock that cannot be removed fails the import, so `acquire` cannot spin on the same lock. */
function removeLock(lock: string) {
  try {
    rmSync(lock, { force: true })
  } catch (error) {
    throw new Error(
      `kilo: could not remove the stale import lock ${lock}, so the import did not start. Delete it and run the import again: ${String(error)}`,
    )
  }
}

function readOwner(lock: string) {
  try {
    const pid = Number(readFileSync(lock, "utf8"))
    return Number.isInteger(pid) && pid > 0 ? pid : undefined
  } catch {
    return undefined
  }
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/**
 * The release session store of Kilo v1: `kilo.db` in the data directory. Kilo v2 shares the directory and the file, and
 * converts the v1 data in it in place once the user confirms the move.
 */
export function v1Store(data = Global.Path.data) {
  return path.join(data, "kilo.db")
}

/**
 * Refuses to open a Kilo v1 store named by `KILO_DB` (or inherited as OPENCODE_DB). The server would migrate that file
 * in place, which rewrites the user's only copy, and v1 could no longer read it; only the move to v2 converts the v1
 * store, after the user confirmed it.
 */
export async function refuseV1Store(file: string) {
  if (!existsSync(file)) return
  const { KiloV1Store } = await import("./v1-store")
  const verdict = KiloV1Store.inspect(file)
  // Silence is only safe when the file is known not to be a v1 store, so an unreadable file stops the start instead.
  if (verdict === "unreadable")
    throw new Error(
      `${file} could not be read, so Kilo cannot check that it is not a Kilo v1 session store. Fix its permissions or move it away, then start Kilo again.`,
    )
  if (verdict !== "v1") return
  throw new Error(
    `${file} is a Kilo v1 session store, and Kilo never opens it as KILO_DB: the server would migrate it in place and v1 could no longer read it. Point KILO_DB at another file, or unset it to use the store the move to Kilo v2 converts.`,
  )
}

/**
 * Copies the database at `source` to `file`. Without `since`, a read-only `VACUUM INTO` takes a consistent snapshot that
 * includes the pages still in the WAL; with `since`, ./import/extract builds the copy from the selected sessions only.
 * Either way the source database and its WAL are never written. The copy is written next to `file` and linked into
 * place, so a process that starts at the same time never opens a half-written file, and it is owner-only like the file
 * the server opens. `check` can change or reject the copy before it is reachable. No temporary copy stays behind.
 */
async function copy<A>(
  source: string,
  file: string,
  input: { since?: number; onProgress?: () => void; check?: (copy: string) => Promise<A> } = {},
): Promise<A | undefined> {
  const temp = `${file}.${process.pid}.adopt`
  // SQLite creates the copy with the process umask, and a full copy holds the v1 credentials until the Kilo steps clear
  // them, so the copy is written owner-only from the first byte instead of being tightened after it is complete.
  const umask = process.umask(0o077)
  try {
    if (input.since === undefined) {
      const { changed, openReadonly } = await import("./sqlite-readonly")
      const reader = openReadonly(source)
      try {
        // `VACUUM INTO` blocks for minutes on a large store, so the lock is refreshed on both sides of it.
        input.onProgress?.()
        reader.db.run("VACUUM INTO ?", [temp])
        input.onProgress?.()
      } finally {
        reader.db.close()
      }
      if (!reader.unchanged()) throw changed(source)
    } else {
      const { extract } = await import("./import/extract")
      extract(source, temp, input.since, input.onProgress)
    }
    // SQLite creates the copy with the process umask, so make it owner-only before it is reachable under `file`.
    ownerOnly(temp)
    const result = await input.check?.(temp)
    try {
      linkSync(temp, file)
    } catch (error) {
      // Another process published its copy first. That copy is the store, so this one has nothing left to do.
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return undefined
      throw error
    }
    ownerOnly(file)
    return result
  } finally {
    process.umask(umask)
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const leftover = `${temp}${suffix}`
      // A temporary copy that cannot be removed holds session data, so it is reported rather than dropped silently.
      if (!remove(leftover)) console.error(`kilo: could not remove the temporary copy ${leftover}. Delete it by hand.`)
    }
  }
}

function ownerOnly(file: string) {
  if (process.platform !== "win32") chmodSync(file, 0o600)
}

/**
 * Removes a temporary copy, which Windows can still hold for a moment after SQLite closes it. Returns whether the file
 * is gone, so the caller can report a copy that stays behind.
 */
function remove(file: string) {
  for (let attempt = 0; attempt <= 4; attempt++) {
    try {
      rmSync(file, { force: true })
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt === 4 || (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY")) return !existsSync(file)
      Bun.sleepSync(50)
    }
  }
  return !existsSync(file)
}
