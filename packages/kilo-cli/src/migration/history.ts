// The part of a v1 session's history the conversion can't bring into v2 (host composition, rung 2; Plan step 25,
// Decisions of 2026-12-16). Kilo v1's core also wrote some messages, such as prompts, only to its own `session_message`
// table, which v2's schema upgrade replaces with v2's table the first time a v2 server opens `kilo.db`
// (packages/core/src/database/migration/20260804233008_loose_psylocke.ts). Before the move lets any server open the
// store, `keep` copies every row whose id isn't in v1's `message` table, verbatim, into the Kilo-owned table
// `kilo_v1_session_message`. The rows stay there as stored data, out of v2's history; the report names the moved
// sessions that have some, and the cleanup after the move then removes nothing.
export * as MigrationHistory from "./history"

import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { openReadonly } from "../sqlite-readonly"

/** The Kilo-owned table the rows are kept in. */
export const table = "kilo_v1_session_message"

/**
 * Keeps the rows only v1's `session_message` holds, while that table still has v1's shape (its sessions are v1's
 * `session` rows). Running it again adds nothing; a store with nothing to keep, or one v2 already upgraded, isn't
 * written to.
 */
export function keep(store: string) {
  if (!existsSync(store)) return 0
  const db = new Database(store, { readwrite: true, create: false })
  try {
    db.run("PRAGMA busy_timeout = 5000")
    if (!v1Shape(db)) return 0
    const only = exists(db, "message") ? "WHERE id NOT IN (SELECT id FROM message)" : ""
    // A store with nothing to keep stays byte for byte as v1 left it.
    const pending = db.query<{ n: number }, []>(`SELECT count(*) AS n FROM session_message ${only}`).get()?.n ?? 0
    if (pending === 0) return 0
    const tx = db.transaction(() => {
      db.run(`
        CREATE TABLE IF NOT EXISTS ${table} (
          id text PRIMARY KEY,
          session_id text NOT NULL,
          type text NOT NULL,
          seq integer,
          time_created integer NOT NULL,
          time_updated integer NOT NULL,
          data text NOT NULL
        )
      `)
      return db.run(`
        INSERT OR IGNORE INTO ${table} (id, session_id, type, seq, time_created, time_updated, data)
        SELECT id, session_id, type, seq, time_created, time_updated, data FROM session_message ${only}
      `).changes
    })
    return tx()
  } finally {
    db.close()
  }
}

/** The rows kept for each of `sessions`, with the session's title. */
export function kept(store: string, sessions: readonly string[]) {
  const db = openReadonly(store).db
  try {
    if (!exists(db, table)) return []
    const wanted = new Set(sessions)
    const titled = exists(db, "session")
    return db
      .query<{ session_id: string; count: number; title: string | null }, []>(
        `SELECT k.session_id, count(*) AS count, ${titled ? "s.title" : "NULL"} AS title FROM ${table} k
         ${titled ? "LEFT JOIN session s ON s.id = k.session_id" : ""} GROUP BY k.session_id ORDER BY k.session_id`,
      )
      .all()
      .filter((row) => wanted.has(row.session_id))
  } finally {
    db.close()
  }
}

/** Whether `session_message` is v1's: its foreign key points at v1's `session` table, not v2's `session_v2`. */
function v1Shape(db: Database) {
  if (!exists(db, "session_message")) return false
  const keys = db.query<{ table: string }, []>("PRAGMA foreign_key_list(session_message)").all()
  return keys.some((key) => key.table === "session")
}

function exists(db: Database, name: string) {
  return db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== null
}
