// Throwaway Kilo v1 machines for the migration tests: the Kilo folders in a temporary directory and a v1 session store
// built from the v1 schema fixture. Nothing here reaches a real Kilo folder.
import { Database as SQLite } from "bun:sqlite"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const dirs: string[] = []
const open: SQLite[] = []

/** Closes every store and removes every machine the tests made; call it in `afterEach`. */
export async function cleanup() {
  for (const db of open.splice(0)) db.close()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
}

/** Closes the stores still open, as quitting every Kilo app does. */
export function closeAll() {
  for (const db of open.splice(0)) db.close()
}

export const day = 86_400_000
export const now = Date.UTC(2026, 11, 12)

/** A machine's Kilo folders in a temporary directory: `<root>/data/kilo`, `<root>/config/kilo`, `<root>/state/kilo`. */
export async function machine() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-migration-")))
  dirs.push(root)
  const paths = {
    data: path.join(root, "data", "kilo"),
    config: path.join(root, "config", "kilo"),
    state: path.join(root, "state", "kilo"),
  }
  await Promise.all(Object.values(paths).map((dir) => mkdir(dir, { recursive: true })))
  return { root, paths, home: path.join(root, "home"), store: path.join(paths.data, "kilo.db") }
}

/**
 * A Kilo v1 store with a session tree: a recent session with an old child and a recent grandchild, a recent child of an
 * old parent, and an old session no recent session reaches. Each session has a message and a part, and the event
 * journal holds a large row for each session, as a real v1 store does. The writer stays open in WAL mode.
 */
export async function v1Store(file: string) {
  const db = new SQLite(file)
  open.push(db)
  db.run("PRAGMA journal_mode = WAL")
  db.run("PRAGMA wal_autocheckpoint = 0")
  db.exec(await Bun.file(path.join(import.meta.dir, "..", "fixture", "kilo-v1-schema.sql")).text())
  db.run("INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('prj', '/', 1, 2, '[]')")
  const sessions = [
    ["ses_old_root", null, now - 90 * day, now - 40 * day],
    ["ses_unrelated", null, now - 60 * day, now - 30 * day],
    ["ses_recent", null, now - 10 * day, now],
    ["ses_child_of_old", "ses_old_root", now - 50 * day, now],
    ["ses_child_of_recent", "ses_recent", now - 25 * day, now - 20 * day],
    ["ses_grandchild", "ses_child_of_recent", now - 2 * day, now],
  ] as const
  for (const [id, parent, created, updated] of sessions) {
    db.run(
      "INSERT INTO session (id, project_id, parent_id, slug, directory, path, title, version, time_created, time_updated) VALUES (?, 'prj', ?, ?, '/', '', ?, '7.0.0', ?, ?)",
      [id, parent, id, `Title ${id}`, created, updated],
    )
    db.run("INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, 1, 2, ?)", [
      `msg_${id}`,
      id,
      JSON.stringify({ role: "user" }),
    ])
    db.run("INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, 1, 2, ?)", [
      `prt_${id}`,
      `msg_${id}`,
      id,
      JSON.stringify({ type: "text", text: `hello from ${id}` }),
    ])
    db.run(
      "INSERT INTO event (id, aggregate_id, seq, type, data) VALUES (?, ?, 0, 'message.part.updated', ?)",
      [`evt_${id}`, id, JSON.stringify({ text: "x".repeat(1_000_000) })],
    )
  }
  return db
}

