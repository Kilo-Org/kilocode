import { Effect } from "effect"
import { sql } from "drizzle-orm"
import { fail } from "./protocol"
import { Store } from "./store"

export const pinHistorySource = Effect.fn(function* (
  db: Pick<Store.DB, "run" | "all" | "get">,
  c: Store.Consent | undefined,
  alreadyLocal: boolean,
) {
  if (!c) return
  if (alreadyLocal) return yield* fail("already_local", "The session is already available locally.")
  // Remember the importing device without enabling background capture for the workspace.
  yield* db
    .run(
      sql`INSERT OR IGNORE INTO _kilo_sync_consent
    (directory,enabled,destination,local,organization_id,tenant_type,tenant_id,user_id,source_id)
    VALUES(${c.directory},0,${c.destination},${c.local},${c.organization_id},${c.tenant_type},${c.tenant_id},${c.user_id},${c.source_id})`,
    )
    .pipe(Effect.orDie)
  const saved = yield* Store.consent(db, c.directory)
  if (
    !saved ||
    saved.user_id !== c.user_id ||
    saved.tenant_id !== c.tenant_id ||
    saved.tenant_type !== c.tenant_type ||
    saved.destination !== c.destination ||
    saved.source_id !== c.source_id
  )
    return yield* fail(
      "consent_conflict",
      "This workspace has retained sync history for a different account or source.",
    )
})
