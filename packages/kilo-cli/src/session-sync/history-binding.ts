import { Effect } from "effect"
import { sql } from "drizzle-orm"
import { randomUUID } from "node:crypto"
import type { Store } from "./store"

const table = `CREATE TABLE IF NOT EXISTS _kilo_sync_history_source (
  directory TEXT NOT NULL, destination TEXT NOT NULL, user_id TEXT NOT NULL, tenant_type TEXT NOT NULL,
  tenant_id TEXT NOT NULL, source_id TEXT NOT NULL, PRIMARY KEY(directory,destination,user_id,tenant_type,tenant_id))`

// Persist the source before joining remotely, so another process or a retried download joins as the same device.
export const historySource = Effect.fn(function* (
  db: Pick<Store.DB, "run" | "get">,
  directory: string,
  destination: string,
  userID: string,
  tenant: { type: Store.Consent["tenant_type"]; id: string },
) {
  yield* db.run(sql.raw(table)).pipe(Effect.orDie)
  yield* db
    .run(
      sql`INSERT OR IGNORE INTO _kilo_sync_history_source(directory,destination,user_id,tenant_type,tenant_id,source_id)
    VALUES(${directory},${destination},${userID},${tenant.type},${tenant.id},coalesce((
      SELECT source_id FROM _kilo_sync_consent WHERE directory=${directory} AND destination=${destination}
      AND user_id=${userID} AND tenant_type=${tenant.type} AND tenant_id=${tenant.id}),${randomUUID()}))`,
    )
    .pipe(Effect.orDie)
  const row = yield* db
    .get<{ source_id: string }>(
      sql`SELECT source_id FROM _kilo_sync_history_source WHERE directory=${directory} AND destination=${destination}
    AND user_id=${userID} AND tenant_type=${tenant.type} AND tenant_id=${tenant.id}`,
    )
    .pipe(Effect.orDie)
  return row!.source_id
})
