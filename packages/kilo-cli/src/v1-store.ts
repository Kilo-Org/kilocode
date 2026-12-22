// The guards that tell a Kilo v1 session store apart (host composition, rung 2). ./database keeps every server off a
// store that still holds v1 data until the move to Kilo v2 opens it, and refuses a v1 store named by `KILO_DB`; the
// server gate (./migration/gate) reads the same answer. Each check opens the store read-only and creates no file
// beside an at-rest store (./sqlite-readonly). The move itself converts the store (./migration).
export * as KiloV1Store from "./v1-store"

import { openReadonly } from "./sqlite-readonly"

/**
 * The store at `file` for the guard of a store named by `KILO_DB`: a Kilo v1 store, another SQLite database, or a file
 * that cannot be read, which the caller must not treat as a normal store. A v1 schema counts only with a table that only
 * Kilo v1 creates, so an older upstream `opencode.db` (which the server may still migrate in place) and a Kilo v2 store
 * from before the `session_v2` split do not stop a start. A store that another process holds is `other`: it is in use,
 * not a v1 store to protect. The default store has a stricter guard, `holdsV2Store`.
 */
export function inspect(file: string): "v1" | "other" | "unreadable" {
  try {
    const db = openReadonly(file).db
    try {
      // A v1 app checkpointing its WAL can hold the lock for a moment; wait for it instead of reading "busy" as "not a
      // v1 store", which would let the server open and migrate it.
      db.run("PRAGMA busy_timeout = 5000")
      const tables = new Set(
        db
          .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all()
          .map((table) => table.name),
      )
      const v1 = !tables.has("session_v2") && ["session", "message", "part", "project"].every((name) => tables.has(name))
      return v1 && kiloV1Tables.some((name) => tables.has(name)) ? "v1" : "other"
    } finally {
      db.close()
    }
  } catch (error) {
    return /locked|busy/i.test(String(error)) ? "other" : "unreadable"
  }
}

/**
 * Whether `file` can be read and holds the v2 session table, the guard of the default session store (./database). Only
 * that positive answer lets a server open the store before `v2-install.json` exists: a Kilo v1 store, a file without
 * tables, another file, and a store that is locked or cannot be read all count as unconverted v1 data. Kilo v1 never
 * creates `session_v2`. The read creates no file beside an at-rest store (./sqlite-readonly).
 */
export function holdsV2Store(file: string) {
  try {
    const db = openReadonly(file).db
    try {
      db.run("PRAGMA busy_timeout = 5000")
      return db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_v2'").get() !== null
    } finally {
      db.close()
    }
  } catch {
    return false
  }
}

/**
 * Tables that only a Kilo v1 store creates: its own migrations make these three, and the v2 schema never does. A v1
 * store from before them is not taken for a store to protect by `inspect`.
 */
const kiloV1Tables = ["kilo_board", "kilo_board_message", "kilo_continuation_intent"]
