// Only the originating profile's confirmed Kilo credential IDs are removed. The credential value is never read.
import { Database } from "bun:sqlite"
import { realpath } from "node:fs/promises"
import { resolve } from "node:path"
import { Global } from "@opencode/util/global"
import { KiloDatabase } from "../database"
import type { LegacyCleanup } from "./store"

export const LEGACY_INTEGRATION_ID = "kilo"

export async function canonicalLegacyDatabase(file: string): Promise<string | undefined> {
  try {
    return await realpath(file)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}

export async function selectLegacyDatabase(): Promise<string | undefined> {
  const configured = process.env.OPENCODE_DB
  if (configured === KiloDatabase.memory) return undefined
  const file = await KiloDatabase.select({
    OPENCODE_DB: configured ? resolve(Global.Path.data, configured) : undefined,
    KILO_DISABLE_CHANNEL_DB: process.env.KILO_DISABLE_CHANNEL_DB,
  })
  // A store that may hold Kilo v1 data the user has not moved stays closed: the cleanup below writes it.
  return file === KiloDatabase.memory ? undefined : file
}

export async function readLegacyCleanup(file: string | undefined): Promise<LegacyCleanup | undefined> {
  const database = file && await canonicalLegacyDatabase(file)
  if (!database) return undefined
  using db = new Database(database, { readonly: true })
  db.run("PRAGMA busy_timeout = 2000")
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'credential'").get()) return undefined
  const ids = db.query<{ id: string }, [string]>("SELECT id FROM credential WHERE integration_id = ?")
    .all(LEGACY_INTEGRATION_ID).map((row) => row.id)
  return ids.length ? { database, ids } : undefined
}

export function cleanupLegacyDatabase(file: string, ids: readonly string[]) {
  using db = new Database(file, { readwrite: true })
  db.run("PRAGMA busy_timeout = 2000")
  db.run("DELETE FROM credential WHERE integration_id = ? AND id IN (SELECT value FROM json_each(?))", [
    LEGACY_INTEGRATION_ID, JSON.stringify(ids),
  ])
}
