// D312: the legacy Kilo credential row is removed only after a verified managed publish. The row is identified by its
// exact integration id; its value is never selected, decoded or printed. The host removes it through the live
// credential service, and a standalone `account login` removes it in the native database with the same predicate.
import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import type { Credential } from "@opencode/core/credential"
import { IntegrationID } from "@opencode/schema/integration-id"
import { KiloDatabase } from "../database"

export const LEGACY_INTEGRATION_ID = "kilo"

export const cleanupLegacyCredentials = (credentials: Credential.Interface) =>
  credentials.removeIntegration(IntegrationID.make(LEGACY_INTEGRATION_ID))

async function withLegacyDatabase(operation: (db: Database) => boolean) {
  const file = await KiloDatabase.select(process.env)
  if (!existsSync(file)) return false
  using db = new Database(file)
  db.run("PRAGMA busy_timeout = 2000")
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'credential'").get()) return false
  return operation(db)
}

export const legacyDatabasePresent = () => withLegacyDatabase((db) =>
  Boolean(db.query("SELECT 1 FROM credential WHERE integration_id = ? LIMIT 1").get(LEGACY_INTEGRATION_ID)),
)

export const cleanupLegacyDatabase = () => withLegacyDatabase((db) =>
  db.run("DELETE FROM credential WHERE integration_id = ?", [LEGACY_INTEGRATION_ID]).changes > 0,
)
