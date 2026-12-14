export * as SessionOwnership from "./session-ownership"

import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { Instance } from "@opencode/core/instance/service"
import { Job } from "@opencode/core/job"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionInbox } from "@opencode/core/session/inbox"
import { SessionStore } from "@opencode/core/session/store"
import type { Session } from "@opencode/schema/session"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { sql } from "drizzle-orm"
import { Effect, Layer, Semaphore } from "effect"
import { retryLockTimeout } from "./sqlite-lock"
import { allocate, lock } from "./server-slot"

type DB = Database.Interface["db"]

// Slot allocation, stale-owner removal, and reservation all run under the main
// database's BEGIN IMMEDIATE. A slot cannot be recycled between probe and takeover.
function remove(db: DB, slot: number) {
  return Effect.gen(function* () {
    yield* db.run(sql`DELETE FROM _kilo_session_owner WHERE slot = ${slot}`)
    yield* db.run(sql`DELETE FROM _kilo_job_owner WHERE slot = ${slot}`)
  })
}

const make = Effect.gen(function* () {
  const db = (yield* Database.Service).db
  const [main] = yield* db.all<{ file: string }>("PRAGMA database_list").pipe(Effect.orDie)
  if (!main?.file) return undefined
  const file = main.file
  const atomic = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    db.transaction(() => effect, { behavior: "immediate" }).pipe(retryLockTimeout, Effect.orDie)
  // Acquire under the writer lock, but reuse the same handle if the boot transaction retries.
  const allocateOnce = yield* Effect.cached(
    Effect.acquireRelease(
      Effect.sync(() => allocate(file)),
      (owner) => Effect.sync(() => owner.handle.close()),
    ),
  )
  const slot = yield* atomic(
    Effect.gen(function* () {
      yield* db.run(`CREATE TABLE IF NOT EXISTS _kilo_session_owner (
          session_id TEXT PRIMARY KEY, slot INTEGER NOT NULL, reserved INTEGER NOT NULL)`)
      yield* db.run(`CREATE TABLE IF NOT EXISTS _kilo_job_owner (
          notification_id TEXT PRIMARY KEY REFERENCES job(notification_id) ON DELETE CASCADE, slot INTEGER NOT NULL)`)
      const owner = yield* allocateOnce
      yield* remove(db, owner.slot)
      // This connection's job inserts include foreground-to-background transitions and
      // settlement outbox rows. Tag them atomically, even when their session is idle.
      yield* db.run(`CREATE TEMP TRIGGER _kilo_job_insert AFTER INSERT ON main.job BEGIN
          INSERT INTO _kilo_job_owner VALUES (NEW.notification_id, ${owner.slot}); END`)
      return owner.slot
    }),
  )
  const live = Effect.fnUntraced(function* (other: number) {
    if (other === slot) return true
    const probe = lock(file, other)
    if (!probe) return true
    probe.close()
    yield* remove(db, other)
    return false
  })
  // A local wake racing the startup snapshot must wait for accounting and tool repair.
  const gate = yield* Semaphore.make(1)
  // Exhausted, cancelled and intentionally parked children never enter the coordinator.
  // Retry abandoned cleanup at the next sweep or admission before adopting a reservation.
  const cleanup = (id?: Session.ID) =>
    db.run(sql`DELETE FROM _kilo_session_owner WHERE slot = ${slot}
    ${id ? sql`AND session_id = ${id}` : sql`AND reserved = 1`}
    AND (reserved = 0 OR (
      NOT EXISTS (SELECT 1 FROM session_v2 WHERE id = _kilo_session_owner.session_id AND time_suspended IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM job WHERE child_session_id = _kilo_session_owner.session_id AND status = 'running')
    ))`)
  const reserve: SessionExecution.Ownership["reserve"] = (jobs, target) =>
    Effect.gen(function* () {
      yield* gate.takeScoped(1)
      yield* Effect.addFinalizer(() => cleanup().pipe(retryLockTimeout, Effect.orDie))
      const filter = target ? sql`AND id = ${target}` : sql``
      return yield* atomic(
        Effect.gen(function* () {
          yield* cleanup()
          const slots = yield* db.all<{ slot: number }>(
            "SELECT slot FROM _kilo_session_owner UNION SELECT slot FROM _kilo_job_owner",
          )
          for (const owner of slots) yield* live(owner.slot)
          yield* db.run(sql`UPDATE session_v2 SET time_suspended = NULL, resume_attempts = 0
              WHERE time_suspended IS NOT NULL AND parent_id NOT IN (SELECT id FROM session_v2)
              AND id NOT IN (SELECT session_id FROM _kilo_session_owner) ${filter}`)
          // A running child belongs to its job even before its first execution event.
          const rows = yield* db.all<{ session_id: Session.ID }>(sql`
              INSERT OR IGNORE INTO _kilo_session_owner SELECT id, ${slot}, 1 FROM session_v2
              WHERE (time_suspended IS NOT NULL OR id IN (SELECT child_session_id FROM job WHERE status = 'running'))
              AND id NOT IN (SELECT child_session_id FROM job JOIN _kilo_job_owner USING(notification_id)
                WHERE child_session_id IS NOT NULL AND status = 'running') ${filter}
              RETURNING session_id`)
          const suspended = new Set(rows.map((row) => row.session_id))
          const notifications = yield* db.all<{ notification_id: string }>(sql`
              INSERT INTO _kilo_job_owner SELECT notification_id, ${slot} FROM job
              WHERE notification_id NOT IN (SELECT notification_id FROM _kilo_job_owner)
              AND (child_session_id IS NULL OR child_session_id NOT IN
                (SELECT session_id FROM _kilo_session_owner WHERE slot != ${slot} OR reserved = 0))
              ${target ? sql`AND coalesce(child_session_id, session_id) = ${target}` : sql``}
              RETURNING notification_id`)
          const owned = new Set(notifications.map((row) => row.notification_id))
          const pending = (yield* jobs.pendingBackground).filter((job) => owned.has(job.notificationID))
          return { pending, suspended }
        }),
      )
    })

  let recover: ((id: Session.ID) => Effect.Effect<void>) | undefined
  const adopt = (id: Session.ID) =>
    db.get(sql`UPDATE _kilo_session_owner SET reserved = 0
    WHERE session_id = ${id} AND slot = ${slot} AND reserved = 1 RETURNING session_id`)
  const take = (id: Session.ID, force: boolean, joined: boolean) =>
    atomic(
      Effect.gen(function* () {
        // The local coordinator only starts a successor after settlement. An active
        // row for this same slot can only be left over from a failed release.
        yield* cleanup(id)
        if (yield* adopt(id)) return "reserved" as const
        const pending = yield* db.get(sql`SELECT 1 FROM session_inbox WHERE session_id = ${id}`)
        if (!force && !pending) return "done" as const
        const owners = yield* db.all<{ slot: number }>(sql`
            SELECT slot FROM _kilo_session_owner WHERE session_id = ${id}
            UNION SELECT slot FROM _kilo_job_owner JOIN job USING(notification_id)
              WHERE child_session_id = ${id} AND status = 'running' AND slot != ${slot}`)
        for (const other of owners) if (yield* live(other.slot)) return "busy" as const
        const orphan = yield* db.get(sql`SELECT 1 FROM session_v2 WHERE id = ${id} AND time_suspended IS NOT NULL
            UNION SELECT 1 FROM job WHERE child_session_id = ${id} AND status = 'running'
              AND notification_id NOT IN (SELECT notification_id FROM _kilo_job_owner)`)
        if (orphan && recover) return "recover" as const
        if (joined && !pending) return "done" as const
        yield* db.run(sql`INSERT INTO _kilo_session_owner VALUES (${id}, ${slot}, 0)`)
        return "acquired" as const
      }),
    )

  const guard: SessionExecution.Ownership["guard"] = (id, force, run) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        let result = yield* gate.withPermit(take(id, force, false))
        while (result === "busy") {
          // A foreign wake can land after the owner's final inbox read. Retry only
          // undelivered work; a concurrent forced resume joins instead of running twice.
          yield* restore(Effect.sleep("250 millis"))
          result = yield* gate.withPermit(take(id, force, true))
        }
        if (result === "done") return
        if (result === "recover" && recover) {
          yield* recover(id)
          // A competing sweep can win, or recovery can exhaust this execution's attempt budget.
          if (!(yield* adopt(id).pipe(retryLockTimeout, Effect.orDie))) return
        }
        const release = db.run(sql`DELETE FROM _kilo_session_owner WHERE session_id = ${id} AND slot = ${slot}`)
        yield* restore(run(force || result !== "acquired")).pipe(
          Effect.ensuring(release.pipe(retryLockTimeout, Effect.orDie)),
        )
      }),
    ).pipe(
      Effect.tapDefect((error) => Effect.logError("Failed to coordinate session execution", { sessionID: id, error })),
    )
  return {
    guard,
    reserve,
    register: (sweep) => {
      recover = sweep
    },
  } satisfies SessionExecution.Ownership
})

// Provide this exact layer object to both nodes. Effect memoizes it once per server
// graph, so job tagging and execution use the same slot, gate and recovery callback.
const ownership = Layer.effect(SessionExecution.Ownership, make)

// Keep the server's lock until both the coordinator and all background jobs stop.
export const overrides = [
  Job.node.replace(
    makeGlobalNode({
      service: Job.Service,
      deps: [Database.node, Bus.node],
      layer: Layer.effect(Job.Service, Job.make).pipe(Layer.provide(ownership)),
    }),
  ),
  SessionExecution.node.replace(
    makeGlobalNode({
      service: SessionExecution.Service,
      deps: [SessionStore.node, Instance.node, Bus.node, Database.node, Job.node, SessionInbox.node],
      layer: SessionExecution.layer.pipe(Layer.provide(ownership)),
    }),
  ),
]
