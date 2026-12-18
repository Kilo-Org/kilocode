import type { Database } from "@opencode/core/database/database"
import { Effect } from "effect"

export const reclaim = Effect.fn("KiloRetention.reclaim")(
  function* (db: Database.Interface["db"]) {
    const before = yield* db.get<{ size: number; pages: number }>(`
    SELECT page_size AS size, page_count AS pages
    FROM pragma_page_size, pragma_page_count, pragma_freelist_count, pragma_database_list
    WHERE name = 'main' AND file <> ''
      AND freelist_count * page_size >= 16 * 1024 * 1024 AND freelist_count * 5 >= page_count
  `)
    if (!before) return
    yield* db.run("VACUUM")
    // In WAL mode the rebuilt pages otherwise remain in the journal until a later checkpoint.
    yield* db.run("PRAGMA wal_checkpoint(TRUNCATE)")
    const after = yield* db.get<{ page_count: number }>("PRAGMA page_count")
    if (after) return Math.max(0, before.pages - after.page_count) * before.size
  },
  Effect.catch((error) =>
    Effect.logWarning("Session retention could not reclaim database space", error).pipe(Effect.as(undefined)),
  ),
)
