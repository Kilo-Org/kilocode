import type { Database } from "@opencode/core/database/database"
import type { SessionID } from "@opencode/schema/session-id"
import { Effect } from "effect"

export const protectedSessions = Effect.fn("KiloRetention.protectedSessions")(function* (
  db: Database.Interface["db"],
  cutoff: number,
  family: ReadonlySet<SessionID>,
) {
  // Skills, shells, instruction edits and streamed parts can change without touching the session row.
  // Probe this family's activity via session-leading indexes; pending work has no expiry.
  const rows = yield* db.$client<{ id: SessionID }>`
    WITH family(id) AS (SELECT value FROM json_each(${JSON.stringify([...family])}))
    SELECT s.id FROM session_v2 AS s
    WHERE s.id IN family
      AND (s.time_updated > ${cutoff} OR s.time_suspended IS NOT NULL
        OR EXISTS (SELECT 1 FROM session_v2 AS parent
          WHERE parent.id IN (s.parent_id, s.fork_session_id) AND parent.id NOT IN family)
        OR EXISTS (SELECT 1 FROM session_inbox WHERE session_id = s.id)
        OR EXISTS (SELECT 1 FROM automation WHERE session_id = s.id AND status = 'active')
        OR s.id IN (SELECT CASE WHEN json_valid(action) THEN json_extract(action, '$.to.session') END
          FROM automation WHERE status = 'active')
        OR EXISTS (SELECT 1 FROM session_message WHERE session_id = s.id
          AND (time_created > ${cutoff} OR time_updated > ${cutoff}))
        OR EXISTS (SELECT 1 FROM session_message WHERE session_id = s.id
          AND type IN ('shell', 'compaction')
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.status') = 'running' ELSE 1 END)
        OR EXISTS (SELECT 1 FROM session_part WHERE session_id = s.id AND time_updated > ${cutoff})
        OR EXISTS (SELECT 1 FROM instruction_entry WHERE session_id = s.id AND time_updated > ${cutoff}))
    UNION ALL
    SELECT parent_id FROM session_v2 WHERE parent_id IN family AND id NOT IN family
    UNION ALL
    SELECT fork_session_id FROM session_v2 WHERE fork_session_id IN family AND id NOT IN family
  `.pipe(Effect.orDie)
  return new Set(rows.map((row) => row.id))
})
