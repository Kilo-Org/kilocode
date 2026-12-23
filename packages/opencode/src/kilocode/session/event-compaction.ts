import path from "path"
import { Cause, Effect, Semaphore } from "effect"
import { and, asc, count, eq, gt, inArray, isNull, sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import type { EventV2 } from "@opencode-ai/core/event"
import { EventSequenceTable, EventTable } from "@opencode-ai/core/event/sql"
import { Global } from "@opencode-ai/core/global"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import * as Log from "@opencode-ai/core/util/log"
import type { SessionID } from "@/session/schema"
import { SessionStatus } from "@/session/status"
import { KiloSessionLocks } from "./locks"

/**
 * State-preserving compaction for the append-only durable event log.
 *
 * Every `message.updated` / `message.part.updated` event stores a full snapshot
 * of its entity, so a long streaming session accumulates thousands of redundant
 * rows per message/part. The materialized message/part tables are upsert
 * projections where the newest snapshot is the final state, so older snapshots
 * of the same entity can be pruned without changing any readable state. Only
 * idle, never-remote (local) sessions are touched because remote workspace sync
 * replays the log with strict contiguous-sequence checks.
 */
export namespace KiloEventCompaction {
  const log = Log.create({ service: "session.event-compaction" })

  export const MESSAGE_UPDATED_TYPE = "message.updated.1"
  export const PART_UPDATED_TYPE = "message.part.updated.1"
  const SNAPSHOT_TYPES: string[] = [MESSAGE_UPDATED_TYPE, PART_UPDATED_TYPE]

  const entityID = sql<string | null>`case
    when json_valid(${EventTable.data}) then
      case
        when ${EventTable.type} = ${MESSAGE_UPDATED_TYPE}
          and typeof(json_extract(${EventTable.data}, '$.info.id')) = 'text'
          and length(json_extract(${EventTable.data}, '$.info.id')) > 0
          then json_extract(${EventTable.data}, '$.info.id')
        when ${EventTable.type} = ${PART_UPDATED_TYPE}
          and typeof(json_extract(${EventTable.data}, '$.part.id')) = 'text'
          and length(json_extract(${EventTable.data}, '$.part.id')) > 0
          then json_extract(${EventTable.data}, '$.part.id')
        else null
      end
    else null
  end`

  const snapshots = (sessionID: SessionID) =>
    and(
      eq(EventTable.aggregate_id, sessionID),
      inArray(EventTable.type, SNAPSHOT_TYPES),
      sql`${entityID} is not null`,
    )

  /** Sessions with fewer prunable snapshot rows than this are left untouched. */
  export const MIN_PRUNABLE_PER_SESSION = 100
  export const DELETE_BATCH = 500
  /** Matches the retention pass cadence; a disabled retention policy still gets daily upkeep. */
  export const MIN_SPACING_MS = 23 * 60 * 60 * 1000
  /** Mirrors KiloSessionRetention.BUSY_WINDOW_MS: recent writes mean the session may be active. */
  const BUSY_WINDOW_MS = 60 * 60 * 1000
  const DISABLE_ENV = "KILO_EVENT_COMPACTION_DISABLED"

  export interface EventRow {
    id: string
    seq: number
    type: string
    data: Record<string, unknown>
  }

  export interface State {
    at: number
    scannedSessions: number
    compactedSessions: number
    prunedEvents: number
    durationMs: number
  }

  export type Outcome = { ran: false; reason: "disabled" | "recent" | "failed" } | { ran: true; result: State }

  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

  const nonEmptyID = (value: unknown): string | undefined =>
    typeof value === "string" && value.length > 0 ? value : undefined

  /**
   * Stable identity of the entity a snapshot event describes. Message snapshots
   * key on the message id (`data.info.id`), part snapshots on the part id
   * (`data.part.id`). Rows whose key cannot be read are protected from pruning.
   */
  export function entityKey(row: Pick<EventRow, "type" | "data">): string | undefined {
    if (row.type === MESSAGE_UPDATED_TYPE) {
      const info = row.data?.info
      return isRecord(info) ? nonEmptyID(info.id) : undefined
    }
    if (row.type === PART_UPDATED_TYPE) {
      const part = row.data?.part
      return isRecord(part) ? nonEmptyID(part.id) : undefined
    }
    return undefined
  }

  /**
   * Grouping key namespaced by snapshot type so a message and a part that happen
   * to share an id string are never folded into the same entity.
   */
  type SelectionRow = Pick<EventRow, "id" | "seq" | "type"> & {
    data?: Record<string, unknown>
    entityID?: string | null
  }

  const groupKey = (row: SelectionRow): string | undefined => {
    const id = row.data ? entityKey(row as EventRow) : nonEmptyID(row.entityID)
    return id ? `${row.type}:${id}` : undefined
  }

  /**
   * Pure snapshot pruning: for every entity keep only the event with the highest
   * seq and return the ids of the redundant older snapshots. Non-snapshot types,
   * unreadable rows, and the newest snapshot per entity are never selected.
   */
  export function selectPrunable(rows: readonly SelectionRow[]): string[] {
    const latest = new Map<string, { seq: number; id: string }>()
    for (const row of rows) {
      const key = groupKey(row)
      if (!key) continue
      const current = latest.get(key)
      if (!current || row.seq > current.seq) latest.set(key, { seq: row.seq, id: row.id })
    }
    const keep = new Set([...latest.values()].map((entry) => entry.id))
    const prunable: string[] = []
    for (const row of rows) {
      if (groupKey(row) !== undefined && !keep.has(row.id)) prunable.push(row.id)
    }
    return prunable
  }

  /** Spacing/opt-out gate, pure so the cadence is testable without a database. */
  export function shouldRun(
    state: State | null,
    input: { force?: boolean; now: number },
  ): { ok: boolean; reason?: "disabled" | "recent" } {
    if (process.env[DISABLE_ENV] === "1") return { ok: false, reason: "disabled" }
    if (!input.force && state && input.now - state.at < MIN_SPACING_MS) return { ok: false, reason: "recent" }
    return { ok: true }
  }

  const lock = Semaphore.makeUnsafe(1)
  const defaultStatePath = () => path.join(Global.Path.data, "event-compaction", "state.json")

  const readState = Effect.fn("KiloEventCompaction.readState")(function* (statePath: string) {
    const file = Bun.file(statePath)
    if (!(yield* Effect.promise(() => file.exists()))) return null
    return yield* Effect.promise(() => file.json()).pipe(
      Effect.map((raw) => raw as State),
      Effect.catch(() => Effect.succeed(null)),
    )
  })

  const writeState = Effect.fn("KiloEventCompaction.writeState")(function* (statePath: string, state: State) {
    yield* Effect.promise(() => Bun.write(statePath, JSON.stringify(state, null, 2)))
  })

  /**
   * Whether one candidate session has message/part writes inside the busy
   * window. Indexed LIMIT 1 probes (mirrors KiloSessionRetention.busySessions)
   * avoid loading the whole message/part history just to build a busy set.
   */
  const looksBusy = Effect.fn("KiloEventCompaction.looksBusy")(function* (sessionID: SessionID, cutoff: number) {
    const { db } = yield* Database.Service
    const message = yield* db
      .select({ id: MessageTable.id })
      .from(MessageTable)
      .where(and(eq(MessageTable.session_id, sessionID), gt(MessageTable.time_created, cutoff)))
      .limit(1)
      .get()
      .pipe(Effect.orDie)
    if (message) return true
    const part = yield* db
      .select({ id: PartTable.id })
      .from(PartTable)
      .where(and(eq(PartTable.session_id, sessionID), gt(PartTable.time_updated, cutoff)))
      .limit(1)
      .get()
      .pipe(Effect.orDie)
    return part !== undefined
  })

  /**
   * Prune redundant snapshot events for one aggregate. Returns the number of
   * deleted rows. The `event_sequence` high-water mark is never modified, so new
   * events keep allocating the next seq after the existing tail.
   *
   * Every delete batch runs in an immediate transaction that re-checks the
   * session is still local (`workspace_id IS NULL`). A concurrent sessionWarp
   * links the session to a remote workspace before replaying its log, so the
   * moment that flips this pass must stop deleting: remote replay requires a
   * contiguous, complete log.
   */
  export const compactSession = Effect.fn("KiloEventCompaction.compactSession")(function* (
    sessionID: SessionID,
    options: { readonly minPrunable?: number; readonly shouldStop?: () => boolean } = {},
  ) {
    // Hold the per-session lock for the whole read/delete critical section so a
    // concurrent remote sessionWarp cannot observe a half-compacted log.
    return yield* KiloSessionLocks.withLock(
      sessionID,
      Effect.gen(function* () {
        const minPrunable = options.minPrunable ?? MIN_PRUNABLE_PER_SESSION
        if (options.shouldStop?.()) return 0
        const { db } = yield* Database.Service
        const duplicates = db
          .select({ type: EventTable.type, entityID: entityID.as("entity_id"), n: count().as("n") })
          .from(EventTable)
          .where(snapshots(sessionID))
          .groupBy(EventTable.type, entityID)
          .having(gt(count(), 1))
          .as("duplicate_snapshot_entities")
        const tally = yield* db
          .select({ prunable: sql<number>`coalesce(sum(${duplicates.n} - 1), 0)` })
          .from(duplicates)
          .get()
          .pipe(Effect.orDie)
        if (!tally || tally.prunable < minPrunable) return 0

        const rows = yield* db
          .select({ id: EventTable.id, seq: EventTable.seq, type: EventTable.type, entityID })
          .from(EventTable)
          .innerJoin(
            duplicates,
            and(eq(duplicates.type, EventTable.type), eq(duplicates.entityID, entityID)),
          )
          .where(snapshots(sessionID))
          .orderBy(asc(EventTable.seq))
          .all()
          .pipe(Effect.orDie)
        const prunable = selectPrunable(rows)
        if (prunable.length < minPrunable) return 0
        let removed = 0
        let aborted = false
        for (let start = 0; start < prunable.length; start += DELETE_BATCH) {
          if (options.shouldStop?.()) break
          const chunk = prunable.slice(start, start + DELETE_BATCH)
          const verdict = yield* db
            .transaction(
              (tx) =>
                Effect.gen(function* () {
                  const session = yield* tx
                    .select({ workspaceID: SessionTable.workspace_id })
                    .from(SessionTable)
                    .where(eq(SessionTable.id, sessionID))
                    .get()
                  if (!session || session.workspaceID !== null) return "aborted" as const
                  // RETURNING gives the real delete count, and the aggregate id
                  // scopes the statement as defense in depth alongside the row ids.
                  const deleted = yield* tx
                    .delete(EventTable)
                    .where(and(eq(EventTable.aggregate_id, sessionID), inArray(EventTable.id, chunk as EventV2.ID[])))
                    .returning({ id: EventTable.id })
                    .all()
                  return { deleted: deleted.length } as const
                }),
              { behavior: "immediate" },
            )
            .pipe(Effect.orDie)
          if (verdict === "aborted") {
            aborted = true
            log.info("compaction stopped: session became workspace-linked mid-pass", { sessionID, removed })
            break
          }
          removed += verdict.deleted
          // Let status/health requests run between batches (mirrors the retention sweep).
          yield* Effect.sleep("1 millis")
        }
        if (aborted && removed === 0) return 0
        const highWater = yield* db
          .select({ seq: EventSequenceTable.seq })
          .from(EventSequenceTable)
          .where(eq(EventSequenceTable.aggregate_id, sessionID))
          .get()
          .pipe(Effect.orDie)
        if (removed > 0)
          log.info("compacted redundant session snapshot events", {
            sessionID,
            removed,
            highWaterSeq: highWater?.seq,
          })
        return removed
      }),
    )
  })

  /**
   * Maintenance pass over every idle local session. Remote (workspace-linked),
   * busy, and small sessions are skipped. Best effort: a failing session never
   * fails the pass, but an unexpected pass-level defect is reported as
   * `reason: "failed"` rather than disguised as a gate decision. The caller owns
   * VACUUM/reclaim.
   */
  export const run = Effect.fn("KiloEventCompaction.run")(
    function* (input: {
      readonly force?: boolean
      readonly now?: number
      readonly statePath?: string
      readonly shouldStop?: () => boolean
    } = {}) {
      const now = input.now ?? Date.now()
      const target = input.statePath ?? defaultStatePath()
      const previous = yield* readState(target)
      const gate = shouldRun(previous, { force: input.force, now })
      if (!gate.ok) return { ran: false as const, reason: gate.reason! }

      const pass = Effect.gen(function* () {
        const { db } = yield* Database.Service
        // Remote workspaces replay the event log with strict contiguous-seq
        // checks, so only local (never workspace-linked) sessions are eligible.
        const sessions = yield* db
          .select({ id: SessionTable.id })
          .from(SessionTable)
          .where(isNull(SessionTable.workspace_id))
          .all()
          .pipe(Effect.orDie)

        const cutoff = now - BUSY_WINDOW_MS
        const memory = yield* SessionStatus.busyAll()
        const busyInMemory = new Set<string>([...memory].map(String))

        let compactedSessions = 0
        let prunedEvents = 0
        let scanned = 0
        for (const session of sessions) {
          if (input.shouldStop?.()) break
          if (scanned++ % 32 === 0) yield* Effect.sleep("1 millis")
          if (busyInMemory.has(session.id)) continue
          // A probe failure means "do not touch this session": skip it and keep
          // scanning the rest instead of failing the whole pass.
          const busyOnDisk = yield* looksBusy(session.id, cutoff).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.sync(() => {
                    log.error("session busy probe failed, skipping session", { sessionID: session.id, cause })
                    return true
                  }),
            ),
          )
          if (busyOnDisk) continue
          const removed = yield* compactSession(session.id, { shouldStop: input.shouldStop }).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.sync(() => {
                    log.error("session event compaction failed", { sessionID: session.id, cause })
                    return 0
                  }),
            ),
          )
          if (removed > 0) {
            compactedSessions += 1
            prunedEvents += removed
          }
        }

        const state: State = {
          at: now,
          scannedSessions: sessions.length,
          compactedSessions,
          prunedEvents,
          durationMs: Date.now() - now,
        }
        yield* writeState(target, state).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.sync(() => log.error("compaction state write failed", { cause })),
          ),
        )
        log.info("event compaction pass complete", { ...state })
        return { ran: true as const, result: state }
      })

      return yield* pass.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.sync(() => {
                log.error("event compaction pass failed", { cause })
                return { ran: false as const, reason: "failed" as const }
              }),
        ),
      )
    },
    (
      effect,
      _input: {
        readonly force?: boolean
        readonly now?: number
        readonly statePath?: string
        readonly shouldStop?: () => boolean
      } = {},
    ) => lock.withPermit(effect),
  )
}
