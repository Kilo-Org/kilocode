// The read-only inventory of a Kilo v1 install behind `kilocode.migration` `inspect`. It reads the v1 session store
// through one read-only connection (./sqlite-readonly: no file appears beside an at-rest store) and never writes a v1
// file. Sizes are what the move converts: the session rows, messages and parts. It never queries the v1 event journal
// (`event`, `event_sequence`), which can hold almost all of a large store and never moves; reading its `data` column in
// bulk used all the memory of a test machine.
export * as MigrationInventory from "./inventory"

import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { lstat, readdir, statfs } from "node:fs/promises"
import path from "node:path"
import { changed, openReadonly } from "../sqlite-readonly"

/** One v1 session: its parent, its times in milliseconds, and the bytes of its row, messages and parts. */
export type Session = {
  readonly id: string
  readonly parent?: string
  readonly created: number
  readonly updated: number
  readonly bytes: number
}

/** What one Kilo-only table of the store holds: its rows and their stored bytes. */
export type Table = { readonly rows: number; readonly bytes: number }

/** One read of the store: its sessions, its Kilo-only tables that exist, and the project folders it knows. */
export type Store = {
  readonly sessions: Session[]
  readonly tables: Readonly<Record<string, Table>>
  readonly projects: readonly string[]
}

export type Summary = { count: number; oldest?: string; newest?: string; bytes: number }

export type Size = { files: number; bytes: number }

/**
 * Sessions per query. Each query blocks the event loop, and one session can hold hundreds of megabytes of parts, so the
 * scan reads a few sessions at a time and yields between them.
 */
const CHUNK = 25

/** Reads of a store that a writer changed meanwhile, before the scan gives up. */
const ATTEMPTS = 3

/**
 * The tables only Kilo v1 creates in the store, by the v1 schema migrations (`kilo_board`, `kilo_board_message`,
 * `kilo_continuation_intent`) or at first use (`kilo_session_billing`). They are small: a board holds at most 2 MiB.
 */
export const kiloTables = [
  "kilo_board",
  "kilo_board_message",
  "kilo_continuation_intent",
  "kilo_session_billing",
] as const

/** The sessions, Kilo-only tables and project folders of the v1 store at `file`. A store that changed under an at-rest read is read again. */
export async function scan(file: string): Promise<Store> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const store = await read(file)
    if (store) return store
  }
  throw changed(file)
}

/** One snapshot of the store, or undefined when an at-rest read saw the store change. */
async function read(file: string): Promise<Store | undefined> {
  const reader = openReadonly(file)
  const db = reader.db
  try {
    db.run("PRAGMA busy_timeout = 5000")
    // One read transaction across every chunk, so all of them see the same snapshot while a v1 app writes.
    db.run("BEGIN")
    const sessions = await readSessions(db)
    const store = { sessions, tables: readTables(db), projects: readProjects(db) }
    db.run("COMMIT")
    return reader.unchanged() ? store : undefined
  } catch (error) {
    // An at-rest read takes no locks, so a writer that starts meanwhile can make it fail; read again then.
    if (!reader.unchanged()) return undefined
    throw error
  } finally {
    db.close()
  }
}

type Reader = ReturnType<typeof openReadonly>["db"]

async function readSessions(db: Reader) {
  const sessionBytes = rowBytes(db, "session")
  const select = db.query<
    { id: string; parent_id: string | null; time_created: number; time_updated: number; bytes: number },
    [string]
  >(
    `SELECT id, parent_id, time_created, time_updated, ${sessionBytes} AS bytes FROM session WHERE id > ? ORDER BY id LIMIT ${CHUNK}`,
  )
  const children = ["message", "part"].map((table) =>
    db.query<{ id: string; bytes: number }, [string]>(
      `SELECT session_id AS id, sum(${rowBytes(db, table)}) AS bytes FROM ${quote(table)} WHERE session_id IN (SELECT value FROM json_each(?)) GROUP BY session_id`,
    ),
  )
  const sessions: Session[] = []
  for (let chunk = select.all(""); chunk.length > 0; chunk = select.all(chunk.at(-1)!.id)) {
    const ids = JSON.stringify(chunk.map((row) => row.id))
    const extra = new Map<string, number>()
    for (const query of children)
      for (const row of query.all(ids)) extra.set(row.id, (extra.get(row.id) ?? 0) + row.bytes)
    sessions.push(
      ...chunk.map((row) => ({
        id: row.id,
        parent: row.parent_id ?? undefined,
        created: row.time_created,
        updated: row.time_updated,
        bytes: row.bytes + (extra.get(row.id) ?? 0),
      })),
    )
    await new Promise((resolve) => setImmediate(resolve))
  }
  return sessions
}

/** Rows and stored bytes of each Kilo-only table the store has. */
function readTables(db: Reader) {
  const present = new Set(
    db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name),
  )
  return Object.fromEntries(
    kiloTables
      .filter((table) => present.has(table))
      .map((table) => {
        const row = db
          .query<
            { rows: number; bytes: number | null },
            []
          >(`SELECT count(*) AS rows, sum(${rowBytes(db, table)}) AS bytes FROM ${quote(table)}`)
          .get()
        return [table, { rows: row?.rows ?? 0, bytes: row?.bytes ?? 0 }]
      }),
  )
}

/** The project folders the store knows: each project's worktree root, and every directory recorded for it. */
function readProjects(db: Reader) {
  const hasDirectories = db
    .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_directory'")
    .get()
  const rows = db
    .query<
      { path: string },
      []
    >(hasDirectories ? "SELECT worktree AS path FROM project UNION SELECT directory AS path FROM project_directory" : "SELECT worktree AS path FROM project")
    .all()
  // The global project of sessions outside any repository has the root as its worktree; it is no project folder.
  return [...new Set(rows.map((row) => path.normalize(row.path)))]
    .filter((dir) => path.isAbsolute(dir) && path.dirname(dir) !== dir)
    .sort()
}

/** The stored bytes of a row of `table`: the length of each column as SQLite stores it. */
function rowBytes(db: Reader, table: string) {
  const columns = db
    .query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?)")
    .all(table)
    .map((column) => `coalesce(length(CAST(${quote(column.name)} AS BLOB)), 0)`)
  return columns.length ? `(${columns.join(" + ")})` : "0"
}

function quote(name: string) {
  return `"${name.replaceAll('"', '""')}"`
}

/** Count, oldest creation, newest update and bytes of `sessions`. */
export function summarize(sessions: readonly Session[]): Summary {
  if (sessions.length === 0) return { count: 0, bytes: 0 }
  return {
    count: sessions.length,
    oldest: time(sessions.reduce((min, session) => Math.min(min, session.created), Infinity)),
    newest: time(sessions.reduce((max, session) => Math.max(max, session.updated), -Infinity)),
    bytes: sessions.reduce((sum, session) => sum + session.bytes, 0),
  }
}

function time(ms: number) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}

/**
 * The sessions of the window that starts at `since`: every session updated at or after it, with the whole tree it
 * belongs to (its ancestors and every descendant of them), so a subagent tree stays complete.
 */
export function window(sessions: readonly Session[], since: number) {
  const byID = new Map(sessions.map((session) => [session.id, session]))
  const children = Map.groupBy(
    sessions.filter((session) => session.parent !== undefined),
    (session) => session.parent!,
  )
  const picked = new Set<string>()
  for (const recent of sessions.filter((session) => session.updated >= since)) {
    // Every pick climbs to its root, so a session already picked has its ancestors picked too.
    for (
      let at: Session | undefined = recent;
      at && !picked.has(at.id);
      at = at.parent ? byID.get(at.parent) : undefined
    )
      picked.add(at.id)
  }
  const stack = [...picked]
  while (stack.length > 0)
    for (const child of children.get(stack.pop()!) ?? [])
      if (!picked.has(child.id)) {
        picked.add(child.id)
        stack.push(child.id)
      }
  return sessions.filter((session) => picked.has(session.id))
}

/** The ids of the sessions `choice` picks. A window brings the whole tree of each session in it (`window`). */
export function chosen(sessions: readonly Session[], choice: KiloMigrationRpc.SessionChoice) {
  if (choice.kind === "none") return new Set<string>()
  if (choice.kind === "all") return new Set(sessions.map((session) => session.id))
  return new Set(window(sessions, Date.parse(choice.since)).map((session) => session.id))
}

/** Files and bytes under `target` (a file or a folder), without following symbolic links. Missing counts as empty. */
export async function size(target: string): Promise<Size> {
  const stat = await lstat(target).catch(() => undefined)
  if (!stat) return { files: 0, bytes: 0 }
  if (!stat.isDirectory()) return { files: 1, bytes: stat.size }
  const files = (await entries(target)).filter((entry) => !entry.isDirectory())
  const sizes = await statAll(files.map((entry) => path.join(entry.parentPath, entry.name)))
  return { files: sizes.length, bytes: sizes.reduce((sum, bytes) => sum + bytes, 0) }
}

/** The skill files under a config folder's `skill` and `skills` folders: every `SKILL.md`, and flat `*.md` files. */
export async function skills(config: string): Promise<Size> {
  const found = await Promise.all(
    ["skill", "skills"].map(async (name) => {
      const root = path.join(config, name)
      return (await entries(root))
        .filter((entry) => !entry.isDirectory())
        .filter((entry) => entry.name === "SKILL.md" || (entry.parentPath === root && entry.name.endsWith(".md")))
        .map((entry) => path.join(entry.parentPath, entry.name))
    }),
  )
  const sizes = await statAll(found.flat())
  return { files: sizes.length, bytes: sizes.reduce((sum, bytes) => sum + bytes, 0) }
}

async function entries(root: string) {
  return readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])
}

/** The sizes of `files`, a bounded number at a time; a file that went away meanwhile is left out. */
async function statAll(files: readonly string[]) {
  const sizes: number[] = []
  for (let index = 0; index < files.length; index += 256) {
    const stats = await Promise.all(files.slice(index, index + 256).map((file) => lstat(file).catch(() => undefined)))
    sizes.push(...stats.flatMap((stat) => (stat ? [stat.size] : [])))
  }
  return sizes
}

/** Free bytes for this user on the disk that holds `target`, or its nearest folder that exists. */
export async function free(target: string): Promise<number> {
  const existing = await nearest(target)
  const stat = await statfs(existing)
  return Number(stat.bavail) * Number(stat.bsize)
}

async function nearest(target: string): Promise<string> {
  if (
    await lstat(target).then(
      () => true,
      () => false,
    )
  )
    return target
  const parent = path.dirname(target)
  return parent === target ? target : nearest(parent)
}
