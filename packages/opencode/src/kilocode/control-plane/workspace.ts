import { Effect } from "effect"
import { asc, eq } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { EventTable } from "@opencode-ai/core/event/sql"
import type { SessionID } from "@/session/schema"
import { KiloSessionLocks } from "@/kilocode/session/locks"

/**
 * Kilo-specific helpers for control-plane workspace operations, kept out of the
 * forked upstream `src/control-plane/workspace.ts` per the fork isolation rule.
 */
export namespace KiloControlPlaneWorkspace {
  export const withWarpLock = KiloSessionLocks.withLock

  export const findDatabaseSequenceGap = Effect.fn("KiloControlPlaneWorkspace.findDatabaseSequenceGap")(
    function* (db: Database.Interface["db"], sessionID: SessionID) {
      const rows = yield* db
        .select({ seq: EventTable.seq })
        .from(EventTable)
        .where(eq(EventTable.aggregate_id, sessionID))
        .orderBy(asc(EventTable.seq))
        .all()
        .pipe(Effect.orDie)
      return findSequenceGap(rows)
    },
  )

  /**
   * Remote `replayAll` requires the durable log to start at seq 0 and stay
   * contiguous. Compacted local sessions keep their high-water mark but drop
   * intermediate snapshot rows, which creates gaps. Returns the index of the
   * first row that breaks replayability, or undefined when the whole slice is
   * contiguous from zero. An empty slice has nothing to check here; the caller
   * turns that into its own not-found error.
   */
  export function findSequenceGap(rows: readonly { seq: number }[]): number | undefined {
    if (rows.length === 0) return undefined
    if (rows[0].seq !== 0) return 0
    for (let index = 1; index < rows.length; index++) {
      if (rows[index].seq !== rows[index - 1].seq + 1) return index
    }
    return undefined
  }
}
