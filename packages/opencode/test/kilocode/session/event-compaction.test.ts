import { afterAll, afterEach, describe, expect, it } from "bun:test"
import path from "path"
import { Deferred, Effect, Fiber, Layer, Option } from "effect"
import { asc, eq } from "drizzle-orm"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2 } from "@opencode-ai/core/event"
import { EventSequenceTable, EventTable } from "@opencode-ai/core/event/sql"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { AppProcess } from "@opencode-ai/core/process"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { ProjectV2 } from "@opencode-ai/core/project"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { WorkspaceV2 } from "@opencode-ai/core/workspace"
import { KiloEventCompaction } from "../../../src/kilocode/session/event-compaction"
import { KiloSessionLocks } from "../../../src/kilocode/session/locks"
import { MessageID, PartID, SessionID } from "../../../src/session/schema"
import { testInstanceStoreLayer, tmpdirScoped } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"

const env = Layer.mergeAll(
  LayerNode.compile(
    LayerNode.group([FSUtil.node, AppProcess.node, EffectFlock.node, Database.node, CrossSpawnSpawner.node]),
  ),
  testInstanceStoreLayer,
)
const dbIt = testEffect(env)

const NOW = 1_700_000_000_000
const HOUR = 3_600_000
const DISABLE_ENV = "KILO_EVENT_COMPACTION_DISABLED"

const compactionState = (at: number): KiloEventCompaction.State => ({
  at,
  scannedSessions: 1,
  compactedSessions: 1,
  prunedEvents: 1,
  durationMs: 1,
})

const snapshotRow = (
  type: string,
  seq: number,
  entityID: string,
  id = `evt_row_${seq}_${entityID}`,
): KiloEventCompaction.EventRow => ({
  id,
  seq,
  type,
  data:
    type === KiloEventCompaction.MESSAGE_UPDATED_TYPE
      ? { sessionID: "ses_pure", info: { id: entityID } }
      : { sessionID: "ses_pure", part: { id: entityID }, time: seq },
})

describe("entityKey", () => {
  it("reads the entity id from message and part snapshots", () => {
    expect(
      KiloEventCompaction.entityKey({
        type: KiloEventCompaction.MESSAGE_UPDATED_TYPE,
        data: { sessionID: "ses_1", info: { id: "msg_1" } },
      }),
    ).toBe("msg_1")
    expect(
      KiloEventCompaction.entityKey({
        type: KiloEventCompaction.PART_UPDATED_TYPE,
        data: { sessionID: "ses_1", part: { id: "prt_1" }, time: 1 },
      }),
    ).toBe("prt_1")
  })

  it("returns undefined for other types and unreadable or non-string ids", () => {
    expect(KiloEventCompaction.entityKey({ type: "message.removed.1", data: { sessionID: "ses_1" } })).toBeUndefined()
    expect(KiloEventCompaction.entityKey({ type: "session.created.1", data: {} })).toBeUndefined()
    expect(
      KiloEventCompaction.entityKey({ type: KiloEventCompaction.MESSAGE_UPDATED_TYPE, data: { sessionID: "ses_1" } }),
    ).toBeUndefined()
    expect(
      KiloEventCompaction.entityKey({
        type: KiloEventCompaction.MESSAGE_UPDATED_TYPE,
        data: { sessionID: "ses_1", info: null },
      }),
    ).toBeUndefined()
    expect(
      KiloEventCompaction.entityKey({
        type: KiloEventCompaction.MESSAGE_UPDATED_TYPE,
        data: { sessionID: "ses_1", info: { id: 7 } },
      }),
    ).toBeUndefined()
    expect(
      KiloEventCompaction.entityKey({
        type: KiloEventCompaction.PART_UPDATED_TYPE,
        data: { sessionID: "ses_1", part: "nope" },
      }),
    ).toBeUndefined()
    expect(
      KiloEventCompaction.entityKey({
        type: KiloEventCompaction.PART_UPDATED_TYPE,
        data: { sessionID: "ses_1", part: { id: 4 } },
      }),
    ).toBeUndefined()
  })
})

describe("selectPrunable", () => {
  it("keeps only the highest-seq snapshot per message and part without mixing the two groups", () => {
    const rows = [
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 1, "msg_a", "evt_1"),
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 2, "msg_a", "evt_2"),
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 3, "msg_a", "evt_3"),
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 4, "msg_b", "evt_4"),
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 5, "msg_b", "evt_5"),
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 6, "msg_b", "evt_6"),
      snapshotRow(KiloEventCompaction.PART_UPDATED_TYPE, 7, "prt_a", "evt_7"),
      snapshotRow(KiloEventCompaction.PART_UPDATED_TYPE, 8, "prt_a", "evt_8"),
      snapshotRow(KiloEventCompaction.PART_UPDATED_TYPE, 9, "prt_b", "evt_9"),
      snapshotRow(KiloEventCompaction.PART_UPDATED_TYPE, 10, "prt_b", "evt_10"),
    ]
    const prunable = KiloEventCompaction.selectPrunable(rows)
    expect(prunable.sort()).toEqual(["evt_1", "evt_2", "evt_4", "evt_5", "evt_7", "evt_9"])
    for (const kept of ["evt_3", "evt_6", "evt_8", "evt_10"]) expect(prunable).not.toContain(kept)
  })

  it("never selects non-snapshot types, corrupted rows, or the newest valid snapshot", () => {
    const rows: KiloEventCompaction.EventRow[] = [
      { id: "evt_removed", seq: 1, type: "message.removed.1", data: { sessionID: "ses_1" } },
      { id: "evt_created", seq: 2, type: "session.created.1", data: { sessionID: "ses_1" } },
      { id: "evt_broken_msg", seq: 3, type: KiloEventCompaction.MESSAGE_UPDATED_TYPE, data: { sessionID: "ses_1" } },
      {
        id: "evt_broken_part",
        seq: 4,
        type: KiloEventCompaction.PART_UPDATED_TYPE,
        data: { sessionID: "ses_1", part: "nope" },
      },
      {
        id: "evt_number_id",
        seq: 5,
        type: KiloEventCompaction.MESSAGE_UPDATED_TYPE,
        data: { sessionID: "ses_1", info: { id: 9 } },
      },
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 6, "msg_keep", "evt_keep"),
    ]
    expect(KiloEventCompaction.selectPrunable(rows)).toEqual([])
  })

  it("keeps message and part snapshots separate when both entities share the same id string", () => {
    const sharedID = "same-id"
    const rows = [
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 1, sharedID, "msg_evt_1"),
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 2, sharedID, "msg_evt_2"),
      snapshotRow(KiloEventCompaction.PART_UPDATED_TYPE, 3, sharedID, "part_evt_1"),
      snapshotRow(KiloEventCompaction.PART_UPDATED_TYPE, 4, sharedID, "part_evt_2"),
    ]
    const prunable = KiloEventCompaction.selectPrunable(rows)
    expect(prunable.sort()).toEqual(["msg_evt_1", "part_evt_1"])
    // The newest snapshot of each entity type must survive, regardless of cross-type seq order.
    for (const kept of ["msg_evt_2", "part_evt_2"]) expect(prunable).not.toContain(kept)
  })

  it("returns nothing for an empty slice or entities with empty-string ids", () => {
    expect(KiloEventCompaction.selectPrunable([])).toEqual([])
    const emptyID: KiloEventCompaction.EventRow[] = [
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 1, "", "empty_1"),
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 2, "", "empty_2"),
    ]
    expect(KiloEventCompaction.selectPrunable(emptyID)).toEqual([])
  })

  it("still prunes valid snapshots when corrupted rows are mixed into the same aggregate", () => {
    const rows: KiloEventCompaction.EventRow[] = [
      { id: "broken", seq: 1, type: KiloEventCompaction.MESSAGE_UPDATED_TYPE, data: { sessionID: "ses_1" } },
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 2, "msg_ok", "ok_1"),
      snapshotRow(KiloEventCompaction.MESSAGE_UPDATED_TYPE, 3, "msg_ok", "ok_2"),
    ]
    expect(KiloEventCompaction.selectPrunable(rows)).toEqual(["ok_1"])
  })
})

describe("shouldRun", () => {
  afterEach(() => {
    delete process.env[DISABLE_ENV]
  })
  afterAll(() => {
    delete process.env[DISABLE_ENV]
  })

  it("blocks every run while the opt-out env var is set, even when forced", () => {
    process.env[DISABLE_ENV] = "1"
    expect(KiloEventCompaction.shouldRun(null, { now: NOW })).toEqual({ ok: false, reason: "disabled" })
    expect(KiloEventCompaction.shouldRun(compactionState(NOW - 100), { force: true, now: NOW })).toEqual({
      ok: false,
      reason: "disabled",
    })
  })

  it("blocks scheduled runs inside the spacing window and allows them after it", () => {
    expect(KiloEventCompaction.shouldRun(compactionState(NOW - 10 * HOUR), { now: NOW })).toEqual({
      ok: false,
      reason: "recent",
    })
    expect(
      KiloEventCompaction.shouldRun(compactionState(NOW - KiloEventCompaction.MIN_SPACING_MS), { now: NOW }),
    ).toEqual({ ok: true })
  })

  it("lets a forced pass through and runs fresh when no state exists", () => {
    expect(KiloEventCompaction.shouldRun(compactionState(NOW - 100), { force: true, now: NOW })).toEqual({
      ok: true,
    })
    expect(KiloEventCompaction.shouldRun(null, { now: NOW })).toEqual({ ok: true })
  })
})

const seedProject = Effect.fn("event-compaction-test.seedProject")(function* (directory: string) {
  const { db } = yield* Database.Service
  const project = ProjectV2.ID.make(`proj_ec_${crypto.randomUUID()}`)
  const now = Date.now()
  yield* db
    .insert(ProjectTable)
    .values({
      id: project,
      worktree: AbsolutePath.make(directory),
      vcs: "git",
      time_created: now,
      time_updated: now,
      sandboxes: [],
    })
    .run()
    .pipe(Effect.orDie)
  return project
})

const seedSession = Effect.fn("event-compaction-test.seedSession")(function* (input: {
  id: SessionID
  project: ProjectV2.ID
  directory: string
  workspaceID?: WorkspaceV2.ID
}) {
  const { db } = yield* Database.Service
  const now = Date.now()
  yield* db
    .insert(SessionTable)
    .values({
      id: input.id,
      project_id: input.project,
      workspace_id: input.workspaceID ?? null,
      slug: String(input.id),
      directory: input.directory,
      title: String(input.id),
      version: "test",
      time_created: now,
      time_updated: now,
    })
    .run()
    .pipe(Effect.orDie)
})

const seedEvents = Effect.fn("event-compaction-test.seedEvents")(function* (input: {
  sessionID: SessionID
  highWater: number
  rows: ReadonlyArray<{ seq: number; type: string; data: Record<string, unknown> }>
}) {
  const { db } = yield* Database.Service
  yield* db
    .insert(EventSequenceTable)
    .values({ aggregate_id: input.sessionID, seq: input.highWater })
    .run()
    .pipe(Effect.orDie)
  yield* db
    .insert(EventTable)
    .values(
      input.rows.map((row) => ({
        id: EventV2.ID.make(`evt_${input.sessionID}_${row.seq}_${crypto.randomUUID()}`),
        aggregate_id: input.sessionID,
        seq: row.seq,
        type: row.type,
        data: row.data,
      })),
    )
    .run()
    .pipe(Effect.orDie)
})

const messageSnapshots = (sessionID: string, messageID: string, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    seq: index + 1,
    type: KiloEventCompaction.MESSAGE_UPDATED_TYPE,
    data: { sessionID, info: { id: messageID, revision: index + 1 } },
  }))

const eventCount = Effect.fn("event-compaction-test.eventCount")(function* (sessionID: SessionID) {
  const { db } = yield* Database.Service
  const rows = yield* db
    .select({ id: EventTable.id })
    .from(EventTable)
    .where(eq(EventTable.aggregate_id, sessionID))
    .all()
    .pipe(Effect.orDie)
  return rows.length
})

dbIt.live(
  "compactSession prunes older snapshots but keeps newest per entity, non-snapshot rows, and the high-water mark",
  () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const sid = SessionID.make(`ses_ec_compact_${crypto.randomUUID()}`)
      const directory = `/tmp/ec-compact-${crypto.randomUUID()}`
      const project = yield* seedProject(directory)
      yield* seedSession({ id: sid, project, directory })
      const messageID = `msg_ec_${crypto.randomUUID()}`
      const partID = `prt_ec_${crypto.randomUUID()}`
      const rows = [
        ...messageSnapshots(String(sid), messageID, 3),
        {
          seq: 4,
          type: KiloEventCompaction.PART_UPDATED_TYPE,
          data: { sessionID: sid, part: { id: partID, revision: 1 }, time: 4 },
        },
        {
          seq: 5,
          type: KiloEventCompaction.PART_UPDATED_TYPE,
          data: { sessionID: sid, part: { id: partID, revision: 2 }, time: 5 },
        },
        {
          seq: 6,
          type: KiloEventCompaction.PART_UPDATED_TYPE,
          data: { sessionID: sid, part: { id: partID, revision: 3 }, time: 6 },
        },
        { seq: 7, type: "message.removed.1", data: { sessionID: sid, messageID } },
        { seq: 8, type: "session.updated.1", data: { sessionID: sid, title: "t" } },
      ]
      yield* seedEvents({ sessionID: sid, highWater: 8, rows })

      const materializedMessageID = MessageID.make(`msg_ec_material_${crypto.randomUUID()}`)
      const materializedPartID = PartID.make(`prt_ec_material_${crypto.randomUUID()}`)
      const now = Date.now()
      const messageData = { role: "user", text: "unchanged" } as unknown as typeof MessageTable.$inferSelect.data
      const partData = { type: "text", text: "unchanged" } as unknown as typeof PartTable.$inferSelect.data
      yield* db
        .insert(MessageTable)
        .values({
          id: materializedMessageID,
          session_id: sid,
          data: messageData as never,
          time_created: now,
          time_updated: now,
        })
        .run()
        .pipe(Effect.orDie)
      yield* db
        .insert(PartTable)
        .values({
          id: materializedPartID,
          message_id: materializedMessageID,
          session_id: sid,
          data: partData as never,
          time_created: now,
          time_updated: now,
        })
        .run()
        .pipe(Effect.orDie)

      const removed = yield* KiloEventCompaction.compactSession(sid, { minPrunable: 1 })
      expect(removed).toBe(4)

      const remaining = yield* db
        .select({ seq: EventTable.seq, type: EventTable.type, data: EventTable.data })
        .from(EventTable)
        .where(eq(EventTable.aggregate_id, sid))
        .orderBy(asc(EventTable.seq))
        .all()
        .pipe(Effect.orDie)
      expect(remaining.map((row) => row.seq)).toEqual([3, 6, 7, 8])
      const messageSnapshot = remaining.find((row) => row.seq === 3)!
      expect(messageSnapshot.data.info).toMatchObject({ id: messageID, revision: 3 })
      const partSnapshot = remaining.find((row) => row.seq === 6)!
      expect(partSnapshot.data.part).toMatchObject({ id: partID, revision: 3 })
      expect(remaining.find((row) => row.seq === 7)?.type).toBe("message.removed.1")
      expect(remaining.find((row) => row.seq === 8)?.type).toBe("session.updated.1")

      const highWater = yield* db
        .select({ seq: EventSequenceTable.seq })
        .from(EventSequenceTable)
        .where(eq(EventSequenceTable.aggregate_id, sid))
        .get()
        .pipe(Effect.orDie)
      expect(highWater?.seq).toBe(8)

      const storedMessage = yield* db
        .select({ data: MessageTable.data })
        .from(MessageTable)
        .where(eq(MessageTable.id, materializedMessageID))
        .get()
        .pipe(Effect.orDie)
      expect(storedMessage?.data).toEqual(messageData)
      const storedPart = yield* db
        .select({ data: PartTable.data })
        .from(PartTable)
        .where(eq(PartTable.id, materializedPartID))
        .get()
        .pipe(Effect.orDie)
      expect(storedPart?.data).toEqual(partData)
    }),
)

dbIt.live("compactSession leaves sessions below the default prunable threshold untouched", () =>
  Effect.gen(function* () {
    const sid = SessionID.make(`ses_ec_threshold_${crypto.randomUUID()}`)
    const directory = `/tmp/ec-threshold-${crypto.randomUUID()}`
    const project = yield* seedProject(directory)
    yield* seedSession({ id: sid, project, directory })
    yield* seedEvents({
      sessionID: sid,
      highWater: 11,
      rows: messageSnapshots(String(sid), `msg_ec_${crypto.randomUUID()}`, 11),
    })

    const before = yield* eventCount(sid)
    const removed = yield* KiloEventCompaction.compactSession(sid)
    expect(removed).toBe(0)
    expect(yield* eventCount(sid)).toBe(before)
    expect(before).toBe(11)
  }),
)

dbIt.live("run compacts only idle local sessions and skips workspace-linked and busy sessions", () =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const stateDir = yield* tmpdirScoped()
    const statePath = path.join(stateDir, "event-compaction-state.json")
    const directory = `/tmp/ec-run-${crypto.randomUUID()}`
    const project = yield* seedProject(directory)

    const idle = SessionID.make(`ses_ec_run_idle_${crypto.randomUUID()}`)
    const remote = SessionID.make(`ses_ec_run_remote_${crypto.randomUUID()}`)
    const busy = SessionID.make(`ses_ec_run_busy_${crypto.randomUUID()}`)
    yield* seedSession({ id: idle, project, directory })
    yield* seedSession({
      id: remote,
      project,
      directory,
      workspaceID: WorkspaceV2.ID.make(`wrk_ec_${crypto.randomUUID()}`),
    })
    yield* seedSession({ id: busy, project, directory })

    // (a) 101 snapshots of one entity: exactly 100 are redundant.
    yield* seedEvents({
      sessionID: idle,
      highWater: 101,
      rows: messageSnapshots(String(idle), `msg_ec_idle_${crypto.randomUUID()}`, 101),
    })
    // (b) Workspace-linked: same volume of redundancy, but never eligible.
    yield* seedEvents({
      sessionID: remote,
      highWater: 101,
      rows: messageSnapshots(String(remote), `msg_ec_remote_${crypto.randomUUID()}`, 101),
    })
    // (c) Local but busy: a part row updated inside the busy window plus a few snapshots.
    const busyMessageID = MessageID.make(`msg_ec_busy_${crypto.randomUUID()}`)
    const now = Date.now()
    yield* db
      .insert(MessageTable)
      .values({
        id: busyMessageID,
        session_id: busy,
        data: { role: "assistant" } as never,
        time_created: now - 2 * HOUR,
        time_updated: now - 2 * HOUR,
      })
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(PartTable)
      .values({
        id: PartID.make(`prt_ec_busy_${crypto.randomUUID()}`),
        message_id: busyMessageID,
        session_id: busy,
        data: { type: "text", text: "seed" } as never,
        time_created: now,
        time_updated: now,
      })
      .run()
      .pipe(Effect.orDie)
    yield* seedEvents({
      sessionID: busy,
      highWater: 5,
      rows: messageSnapshots(String(busy), `msg_ec_busy_snap_${crypto.randomUUID()}`, 5),
    })

    const outcome = yield* KiloEventCompaction.run({ statePath })
    expect(outcome.ran).toBe(true)
    if (!outcome.ran) return
    expect(outcome.result).toMatchObject({
      scannedSessions: 2,
      compactedSessions: 1,
      prunedEvents: 100,
    })

    expect(yield* eventCount(idle)).toBe(1)
    expect(yield* eventCount(remote)).toBe(101)
    expect(yield* eventCount(busy)).toBe(5)

    const file = Bun.file(statePath)
    expect(yield* Effect.promise(() => file.exists())).toBe(true)
    const written = yield* Effect.promise(() => file.json())
    expect(written).toMatchObject({ scannedSessions: 2, compactedSessions: 1, prunedEvents: 100 })
  }),
)

dbIt.live("compactSession never deletes from a session that is linked to a remote workspace", () =>
  Effect.gen(function* () {
    const sid = SessionID.make(`ses_ec_remote_${crypto.randomUUID()}`)
    const directory = `/tmp/ec-remote-${crypto.randomUUID()}`
    const project = yield* seedProject(directory)
    yield* seedSession({
      id: sid,
      project,
      directory,
      workspaceID: WorkspaceV2.ID.make(`wrk_ec_${crypto.randomUUID()}`),
    })
    yield* seedEvents({
      sessionID: sid,
      highWater: 101,
      rows: messageSnapshots(String(sid), `msg_ec_remote_${crypto.randomUUID()}`, 101),
    })

    const before = yield* eventCount(sid)
    const removed = yield* KiloEventCompaction.compactSession(sid, { minPrunable: 1 })
    expect(removed).toBe(0)
    // The in-transaction workspace re-check must veto every delete batch.
    expect(yield* eventCount(sid)).toBe(before)
    expect(before).toBe(101)
  }),
)

dbIt.live("run returns the disabled outcome without touching events when the opt-out env var is set", () =>
  Effect.gen(function* () {
    const stateDir = yield* tmpdirScoped()
    const statePath = path.join(stateDir, "event-compaction-disabled.json")
    const sid = SessionID.make(`ses_ec_disabled_${crypto.randomUUID()}`)
    const directory = `/tmp/ec-disabled-${crypto.randomUUID()}`
    const project = yield* seedProject(directory)
    yield* seedSession({ id: sid, project, directory })
    yield* seedEvents({
      sessionID: sid,
      highWater: 101,
      rows: messageSnapshots(String(sid), `msg_ec_disabled_${crypto.randomUUID()}`, 101),
    })

    process.env[DISABLE_ENV] = "1"
    try {
      const outcome = yield* KiloEventCompaction.run({ statePath, force: true })
      expect(outcome).toEqual({ ran: false, reason: "disabled" })
    } finally {
      delete process.env[DISABLE_ENV]
    }
    expect(yield* eventCount(sid)).toBe(101)
    expect(yield* Effect.promise(() => Bun.file(statePath).exists())).toBe(false)
  }),
)

dbIt.live("compactSession blocks on the per-session lock and proceeds once the warp-side holder releases", () =>
  Effect.gen(function* () {
    const sid = SessionID.make(`ses_ec_lock_${crypto.randomUUID()}`)
    const directory = `/tmp/ec-lock-${crypto.randomUUID()}`
    const project = yield* seedProject(directory)
    yield* seedSession({ id: sid, project, directory })
    yield* seedEvents({
      sessionID: sid,
      highWater: 101,
      rows: messageSnapshots(String(sid), `msg_ec_lock_${crypto.randomUUID()}`, 101),
    })

    const acquired = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    // Simulates a remote sessionWarp holding the session lock across its whole window.
    const warpHolder = yield* KiloSessionLocks.withLock(
      sid,
      Effect.gen(function* () {
        yield* Deferred.succeed(acquired, undefined)
        yield* Deferred.await(release)
      }),
    ).pipe(Effect.forkChild({ startImmediately: true }))
    yield* Deferred.await(acquired).pipe(Effect.timeout("2 seconds"))

    // The maintenance pass must not touch the log while the warp holds the lock.
    const compactor = yield* KiloEventCompaction.compactSession(sid, { minPrunable: 1 }).pipe(
      Effect.forkChild({ startImmediately: true }),
    )
    const blocked = yield* Fiber.join(compactor).pipe(Effect.timeoutOption("150 millis"))
    expect(Option.isNone(blocked)).toBe(true)
    expect(yield* eventCount(sid)).toBe(101)

    yield* Deferred.succeed(release, undefined)
    const removed = yield* Fiber.join(compactor).pipe(Effect.timeout("5 seconds"))
    expect(removed).toBe(100)
    expect(yield* eventCount(sid)).toBe(1)
    yield* Fiber.join(warpHolder).pipe(Effect.timeout("2 seconds"))
  }),
)

dbIt.live("the per-session lock is released when its holder fiber is interrupted", () =>
  Effect.gen(function* () {
    const sid = SessionID.make(`ses_ec_lock_interrupt_${crypto.randomUUID()}`)
    const directory = `/tmp/ec-lock-int-${crypto.randomUUID()}`
    const project = yield* seedProject(directory)
    yield* seedSession({ id: sid, project, directory })
    yield* seedEvents({
      sessionID: sid,
      highWater: 101,
      rows: messageSnapshots(String(sid), `msg_ec_lock_int_${crypto.randomUUID()}`, 101),
    })

    const acquired = yield* Deferred.make<void>()
    const neverRelease = yield* Deferred.make<void>()
    const holder = yield* KiloSessionLocks.withLock(
      sid,
      Effect.gen(function* () {
        yield* Deferred.succeed(acquired, undefined)
        yield* Deferred.await(neverRelease)
      }),
    ).pipe(Effect.forkChild({ startImmediately: true }))
    yield* Deferred.await(acquired).pipe(Effect.timeout("2 seconds"))

    yield* Fiber.interrupt(holder)
    // withPermit releases on interruption, so compaction can enter the critical section immediately.
    const removed = yield* KiloEventCompaction.compactSession(sid, { minPrunable: 1 }).pipe(Effect.timeout("5 seconds"))
    expect(removed).toBe(100)
    expect(yield* eventCount(sid)).toBe(1)
  }),
)
