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

/** The standalone command's cleanup in the same database, with the same exact predicate. */
export async function cleanupLegacyDatabase(env: Record<string, string | undefined> = process.env) {
  const file = await KiloDatabase.select(env)
  if (!existsSync(file)) return false
  const db = new Database(file)
  try {
    db.run("PRAGMA busy_timeout = 2000")
    return db.run("DELETE FROM credential WHERE integration_id = ?", [LEGACY_INTEGRATION_ID]).changes > 0
  } finally {
    db.close()
  }
}
