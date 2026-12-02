// kilocode_change - new file
import { Database } from "bun:sqlite"
import { chmod, mkdir } from "node:fs/promises"
import { join } from "node:path"

/**
 * Publish a managed account pointer so a spawned CLI resolves the managed account. Only the metadata is written:
 * there is no keyring item behind it, so the grant itself reads as signed out and tests never need a real issuer.
 */
export async function seedManagedAccount(root: string, environment = "production") {
  const dir = join(root, "data", "kilo-uts")
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  const file = join(dir, environment + ".keyring.sqlite")
  const database = new Database(file)
  try {
    database.run(
      "CREATE TABLE account (id INTEGER PRIMARY KEY CHECK (id = 1), handle TEXT, revoking INTEGER NOT NULL DEFAULT 0, verified_sub TEXT) STRICT",
    )
    database.run(
      "CREATE TABLE retired (handle TEXT PRIMARY KEY, confirmed INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0) STRICT",
    )
    database.run("INSERT INTO account (id, handle) VALUES (1, ?)", ["00000000-0000-4000-8000-000000000000"])
  } finally {
    database.close()
  }
  await chmod(file, 0o600)
}
