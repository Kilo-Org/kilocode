export * as RetentionRemoval from "./retention-removal.js"

import { Event } from "@opencode/schema/event"
import { SessionEvent } from "@opencode/schema/session-event"
import type { SessionID } from "@opencode/schema/session-id"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { sql } from "drizzle-orm"
import { Context, Effect, Layer, Option } from "effect"
import { Bus } from "../../bus.js"
import { Database } from "../../database/database.js"
import { SessionEnvironment } from "../../session/environment.js"
import { SessionModelTransport } from "../../session/model-transport.js"

const skipped = Symbol("Session no longer eligible for retention")
const Admission = Context.Reference<{ id: Event.ID; check: Effect.Effect<void> } | undefined>(
  "@kilocode/RetentionRemoval/Admission",
  { defaultValue: () => undefined },
)

/** Install before the native delete projector, in its transaction and before any data is lost. */
export const guardLayer = <A, E, R>(native: Layer.Layer<A, E, R>) =>
  native.pipe(
    Layer.provideMerge(
      Layer.effectDiscard(
        Effect.gen(function* () {
          const bus = yield* Effect.serviceOption(Bus.Service)
          if (Option.isNone(bus)) return yield* Effect.die(new Error("Session retention requires the native Bus"))
          yield* bus.value.project(SessionEvent.Deleted, (event) =>
            Effect.gen(function* () {
              const admission = yield* Admission
              if (admission?.id === event.id) yield* admission.check
            }),
          )
        }),
      ),
    ),
  )

export class Service extends Context.Service<
  Service,
  {
    readonly removeLeaf: (sessionID: SessionID, eligible: Effect.Effect<boolean>) => Effect.Effect<boolean>
  }
>()("@kilocode/RetentionRemoval") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const bus = yield* Bus.Service
    const environments = yield* SessionEnvironment.Service
    const transport = yield* SessionModelTransport.Service

    const removeLeaf = Effect.fn("RetentionRemoval.removeLeaf")(function* (
      sessionID: SessionID,
      eligible: Effect.Effect<boolean>,
    ) {
      const id = Event.ID.create()
      let admitted = false
      const current = db.get(sql`SELECT 1 FROM session_v2 WHERE id = ${sessionID}`).pipe(Effect.orDie)
      const check = Effect.gen(function* () {
        // session_v2 has no fork_session_id index, so the fork probe scans the table: about 1 ms at 50,000 sessions.
        const leaf = yield* db
          .get(
            sql`SELECT 1 FROM session_v2 WHERE id = ${sessionID} AND time_suspended IS NULL
              AND NOT EXISTS (SELECT 1 FROM session_v2 WHERE parent_id = ${sessionID} OR fork_session_id = ${sessionID})
              AND NOT EXISTS (SELECT 1 FROM job WHERE session_id = ${sessionID} OR child_session_id = ${sessionID})`,
          )
          .pipe(Effect.orDie)
        if (!leaf || !(yield* eligible)) return yield* Effect.die(skipped)
        admitted = true
      })
      const removed = yield* bus
        .publish(
          SessionEvent.Deleted,
          { sessionID },
          {
            id,
            global: true,
            commit: () =>
              Effect.gen(function* () {
                if (!admitted || (yield* current))
                  return yield* Effect.die(new Error("Retention deletion was not projected"))
              }),
          },
        )
        .pipe(
          Effect.provideService(Admission, { id, check }),
          Effect.as(true),
          Effect.catchDefect((error) => (error === skipped ? Effect.succeed(false) : Effect.die(error))),
        )
      if (!removed) return false
      // Session IDs can be supplied by callers. Preserve an ID recreated after notification.
      // The deletion has committed; a cleanup failure must not report it as a failed removal.
      yield* db
        .transaction(
          () =>
            Effect.gen(function* () {
              if (yield* current) return
              yield* environments.clear(sessionID)
              yield* transport.close(sessionID)
              yield* bus.remove(sessionID)
            }),
          { behavior: "immediate" },
        )
        .pipe(Effect.catchCause((cause) => Effect.logWarning("Session retention cleanup failed", { sessionID, cause })))
      return true
    }, Effect.uninterruptible)
    return Service.of({ removeLeaf })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [Bus.node, Database.node, SessionEnvironment.node, SessionModelTransport.node],
})
