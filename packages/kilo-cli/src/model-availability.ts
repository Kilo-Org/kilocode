import type { Bus } from "@opencode/core/bus"
import { Model } from "@opencode/core/model"
import type { SessionRunnerModel } from "@opencode/core/session/runner/model"
import type { Session } from "@opencode/schema/session"
import { SessionStatusEvent } from "@opencode/schema/session-status-event"
import { Clock, Effect, Latch, Stream } from "effect"

const windowMs = 30_000

export function withModelAvailability(
  bus: Bus.Interface,
  catalog: Model.Interface,
  runner: SessionRunnerModel.Interface,
): SessionRunnerModel.Interface {
  // SessionContext.select and load share the same immutable session snapshot. Only a
  // successful preflight for this preparation can establish a gap, never an old turn,
  // a picker in another worktree, or a plugin that has not activated yet.
  const prepared = new WeakSet<Session.Info>()
  return {
    select: (session, available) =>
      runner.select(session, available).pipe(
        Effect.map((selection) => {
          if (session.model?.providerID === "openai" && selection.info.enabled) prepared.add(session)
          return selection
        }),
      ),
    resolve: (session, available, request) => {
      const ref = session.model
      if (request.kind !== "primary" || !ref || !prepared.delete(session))
        return runner.resolve(session, available, request)
      const read = Effect.gen(function* () {
        const rows = yield* available()
        const current = rows.find((model) => model.providerID === ref.providerID && model.id === ref.id)
        if (current) return current.enabled ? [current] : []
        // A disconnected provider or an explicitly disabled row is not a refresh gap.
        if (!rows.some((model) => model.providerID === ref.providerID && model.enabled)) return []
        const latest = yield* catalog.get(ref.providerID, ref.id)
        if (latest) return latest.enabled ? [latest] : []
        return undefined
      })
      const sample = Effect.fnUntraced(function* () {
        const initial = yield* read
        if (initial) return initial
        return yield* waitForUpdate(bus, session.id, read).pipe(
          Effect.scoped,
          Effect.timeoutOrElse({ duration: windowMs, orElse: () => Effect.succeed([]) }),
        )
      })
      return runner.resolve(session, sample, request)
    },
  }
}

const waitForUpdate = Effect.fnUntraced(function* (
  bus: Bus.Interface,
  sessionID: Session.ID,
  read: Effect.Effect<readonly Model.Info[] | undefined>,
) {
  const changed = yield* Latch.make()
  yield* bus.subscribe(Model.Event.Updated).pipe(
    Stream.runForEach(() => changed.open),
    Effect.forkScoped({ startImmediately: true }),
  )
  const current = yield* read
  if (current) return current
  // No assistant step exists yet. Publish session-scoped progress and release it on
  // every exit, including interruption, before execution settles or starts a step.
  const next = (yield* Clock.currentTimeMillis) + windowMs
  yield* Effect.acquireRelease(
    bus.publish(SessionStatusEvent.Status, {
      sessionID,
      status: { type: "retry", attempt: 1, message: "provider.no-route", next },
    }),
    () => bus.publish(SessionStatusEvent.Status, { sessionID, status: { type: "busy" } }),
  )
  while (true) {
    yield* changed.await
    yield* changed.close
    const models = yield* read
    if (models) return models
  }
})
