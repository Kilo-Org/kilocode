import type { Bus } from "@opencode/core/bus"
import { Model } from "@opencode/core/model"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { SessionEvent } from "@opencode/schema/session-event"
import { SessionMessage } from "@opencode/schema/session-message"
import { Clock, Effect, Latch, Stream } from "effect"

const windowMs = 30_000

// The OpenAI provider and its subscription allowlist refresh independently. A selection that
// was available in the picker can be absent by the time the runner loads the promoted prompt.
// Only resample the live catalog: never replay delivery, resolution hooks, or a model request.
export function withModelAvailability(
  bus: Bus.Interface,
  runner: SessionRunnerModel.Interface,
): SessionRunnerModel.Interface["resolve"] {
  return (session, available, request) => {
    const ref = session.model
    if (request.kind !== "primary" || ref?.providerID !== "openai") return runner.resolve(session, available, request)
    const read = () =>
      available().pipe(
        Effect.map((models) =>
          models.find((model) => model.providerID === ref.providerID && model.id === ref.id && model.enabled),
        ),
      )
    const wait = Effect.gen(function* () {
      const changed = yield* Latch.make()
      yield* bus.subscribe(Model.Event.Updated).pipe(
        Stream.runForEach(() => changed.open),
        Effect.forkScoped({ startImmediately: true }),
      )
      // Subscribe before rereading so a refresh racing the initial miss cannot strand the prompt.
      const current = yield* read()
      if (current) return [current]
      const error = new SessionRunnerModel.ModelUnavailableError({ providerID: ref.providerID, modelID: ref.id })
      yield* bus.publish(SessionEvent.RetryScheduled, {
        sessionID: session.id,
        assistantMessageID: SessionMessage.ID.create(),
        attempt: 1,
        at: (yield* Clock.currentTimeMillis) + windowMs,
        error: { type: "provider.no-route", message: error.message },
      })
      while (true) {
        yield* changed.await
        yield* changed.close
        const model = yield* read()
        if (model) return [model]
      }
    })
    const sample = Effect.fnUntraced(function* () {
      const initial = yield* read()
      if (initial) return [initial]
      return yield* wait.pipe(
        Effect.scoped,
        Effect.timeoutOrElse({ duration: windowMs, orElse: () => Effect.succeed([]) }),
      )
    })
    return runner.resolve(session, sample, request)
  }
}
