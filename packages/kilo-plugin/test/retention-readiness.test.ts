import { expect, test } from "bun:test"
import { Database } from "@opencode/core/database/database"
import { SessionID } from "@opencode/schema/session-id"
import { Global } from "@opencode/util/global"
import { Effect, Layer } from "effect"
import { protectedSessions } from "../src/retention-readiness"

test("reads current transcript, instruction and pending work for just the candidate family", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const sql = db.$client
      const id = SessionID.create()
      const family = new Set([id])
      const protectedIDs = protectedSessions(db, 100, family)
      yield* sql`INSERT INTO project (id, worktree, time_created, time_updated, sandboxes)
        VALUES ('test', '/', 1, 1, '[]')`
      yield* sql`INSERT INTO session_v2 (id, project_id, slug, directory, version, time_created, time_updated)
        VALUES (${id}, 'test', 'test', '/', '0', 1, 1)`
      yield* sql`INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
        VALUES ('skill', ${id}, 'skill', 1, 101, 101, '{}')`
      expect(yield* protectedIDs).toEqual(family)
      expect(yield* protectedSessions(db, 100, new Set([SessionID.create()]))).toEqual(new Set())
      yield* sql`UPDATE session_message SET time_created = 100, time_updated = 100`
      expect(yield* protectedIDs).toEqual(new Set())

      yield* sql`INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
        VALUES ('shell', ${id}, 'shell', 2, 1, 1, '{"status":"running"}')`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`UPDATE session_message SET data = '{"status":"exited"}', time_updated = 101 WHERE id = 'shell'`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`UPDATE session_message SET time_updated = 1 WHERE id = 'shell'`
      expect(yield* protectedIDs).toEqual(new Set())

      yield* sql`INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
        VALUES ('assistant', ${id}, 'assistant', 3, 1, 1, '{}')`
      yield* sql`INSERT INTO session_part (message_id, session_id, ordinal, type, time_created, time_updated, data)
        VALUES ('assistant', ${id}, 0, 'text', 1, 101, '{}')`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`UPDATE session_part SET time_updated = 1`
      yield* sql`INSERT INTO instruction_entry (session_id, key, time_created, time_updated)
        VALUES (${id}, 'key', 1, 101)`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`UPDATE instruction_entry SET time_updated = 1`
      expect(yield* protectedIDs).toEqual(new Set())
      yield* sql`INSERT INTO session_inbox (id, session_id, type, payload, delivery, enqueued_seq, time_created)
        VALUES ('pending', ${id}, 'user', '{}', 'queue', 4, 1)`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`DELETE FROM session_inbox`
      yield* sql`INSERT INTO automation
        (id, project_id, session_id, directory, name, trigger, tz, action, status, time_created, time_updated)
        VALUES ('timer', 'test', ${id}, '/', 'test', '{}', 'UTC', '{}', 'active', 1, 1)`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`UPDATE automation SET status = 'paused'`
      expect(yield* protectedIDs).toEqual(new Set())
      const relative = SessionID.create()
      yield* sql`UPDATE session_v2 SET parent_id = ${relative} WHERE id = ${id}`
      expect(yield* protectedIDs).toEqual(new Set())
      yield* sql`INSERT INTO session_v2 (id, project_id, slug, directory, version, time_created, time_updated)
        VALUES (${relative}, 'test', 'relative', '/', '0', 1, 1)`
      expect(yield* protectedIDs).toEqual(family)
      expect(yield* protectedSessions(db, 100, new Set([relative]))).toEqual(new Set([relative]))
      yield* sql`UPDATE session_v2 SET parent_id = NULL, fork_session_id = ${relative} WHERE id = ${id}`
      expect(yield* protectedSessions(db, 100, new Set([relative]))).toEqual(new Set([relative]))
      expect(yield* protectedSessions(db, 100, new Set([relative, id]))).toEqual(new Set())
      yield* sql`UPDATE automation SET status = 'active', action = ${JSON.stringify({
        type: "prompt",
        to: { session: relative },
        prompt: "future work",
      })}`
      expect(yield* protectedSessions(db, 100, new Set([relative, id]))).toEqual(new Set([relative, id]))
    }).pipe(Effect.provide(Database.layer().pipe(Layer.provide(Global.layerWith({}))))),
  )
})

test("each activity signal protects on its own, and malformed JSON never aborts the probe", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const sql = db.$client
      const id = SessionID.create()
      const family = new Set([id])
      const protectedIDs = protectedSessions(db, 100, family)
      yield* sql`INSERT INTO project (id, worktree, time_created, time_updated, sandboxes)
        VALUES ('test', '/', 1, 1, '[]')`
      yield* sql`INSERT INTO session_v2 (id, project_id, slug, directory, version, time_created, time_updated)
        VALUES (${id}, 'test', 'test', '/', '0', 1, 1)`
      expect(yield* protectedIDs).toEqual(new Set())

      yield* sql`UPDATE session_v2 SET time_updated = 101`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`UPDATE session_v2 SET time_updated = 1, time_suspended = 1`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`UPDATE session_v2 SET time_suspended = NULL`

      yield* sql`INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
        VALUES ('created', ${id}, 'user', 1, 101, 1, '{}')`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`DELETE FROM session_message`

      yield* sql`INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
        VALUES ('compaction', ${id}, 'compaction', 1, 1, 1, '{"status":"running"}')`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`UPDATE session_message SET data = '{"status":"completed"}'`
      expect(yield* protectedIDs).toEqual(new Set())
      // A running-state row that cannot be read is treated as running.
      yield* sql`UPDATE session_message SET type = 'shell', data = '{"status":'`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`DELETE FROM session_message`

      yield* sql`INSERT INTO automation
        (id, project_id, directory, name, trigger, tz, action, status, time_created, time_updated)
        VALUES ('target', 'test', '/', 'test', '{}', 'UTC', ${JSON.stringify({ to: { session: id } })}, 'paused', 1, 1)`
      expect(yield* protectedIDs).toEqual(new Set())
      yield* sql`UPDATE automation SET status = 'active'`
      expect(yield* protectedIDs).toEqual(family)
      yield* sql`UPDATE automation SET action = '{"to":'`
      expect(yield* protectedIDs).toEqual(new Set())
    }).pipe(Effect.provide(Database.layer().pipe(Layer.provide(Global.layerWith({}))))),
  )
})
