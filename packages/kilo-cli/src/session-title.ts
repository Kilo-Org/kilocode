export * as KiloSessionTitle from "./session-title"

import { Bus } from "@opencode/core/bus"
import { KV } from "@opencode/core/kv"
import { Location } from "@opencode/core/location"
import { SessionEvent } from "@opencode/core/session/event"
import type { SessionMessage } from "@opencode/core/session/message"
import { SessionStore } from "@opencode/core/session/store"
import { SessionTitle } from "@opencode/core/session/title"
import type { Session } from "@opencode/schema/session"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Cause, DateTime, Effect, FiberMap, Layer, Option, Schema, Stream } from "effect"

const PREFIX = "kilo:session-title:"
const MIN_USER_TURNS = 3
const MIN_FIRST_MESSAGE_CHARS = 200

const State = Schema.Union([
  Schema.Struct({ status: Schema.tag("initial"), title: Schema.String }),
  Schema.Struct({ status: Schema.tag("done") }),
])
const decodeState = Schema.decodeUnknownOption(State)

const key = (sessionID: Session.ID) => `${PREFIX}${sessionID}`

const sameLocation = (a: Location.Ref, b: Location.Info) =>
  a.directory === b.directory && a.workspaceID === b.workspaceID

const isSucceededIdle = (session: Session.Info) => {
  if (session.outcome !== "succeeded" || !session.time.idle) return false
  if (!session.time.busy) return true
  return DateTime.toEpochMillis(session.time.idle) >= DateTime.toEpochMillis(session.time.busy)
}

/**
 * Decides whether a session with an initial auto-generated title has accumulated enough
 * conversation context for its one-time refinement pass.
 */
export function shouldRefine(messages: readonly SessionMessage.Info[]) {
  const users = messages.filter((message) => message.type === "user")
  const first = users[0]
  if (!first) return false
  if (users.length >= MIN_USER_TURNS) return true
  if (first.text.trim().length >= MIN_FIRST_MESSAGE_CHARS) return false
  return messages.some(
    (message) =>
      message.type === "assistant" &&
      message.content.some((part) => part.type === "tool" && part.state.status === "completed"),
  )
}

// kilo_port(session-title:e36c9670caf8)
const layer = Layer.effect(
  SessionTitle.Service,
  Effect.gen(function* () {
    const inner = yield* SessionTitle.Service
    const bus = yield* Bus.Service
    const store = yield* SessionStore.Service
    const location = yield* Location.Service
    const kv = yield* KV.Service
    const refinements = yield* FiberMap.make<Session.ID, void, never>()

    const read = (sessionID: Session.ID) =>
      kv.get(key(sessionID)).pipe(Effect.map((value) => Option.getOrUndefined(decodeState(value))))

    const maybeRefine = Effect.fn("KiloSessionTitle.maybeRefine")(function* (sessionID: Session.ID) {
      const state = yield* read(sessionID)
      if (!state || state.status !== "initial") return
      const session = yield* store.get(sessionID)
      if (!session || session.parentID !== undefined || !sameLocation(session.location, location)) return
      if (session.title !== state.title) {
        yield* kv.set(key(sessionID), { status: "done" })
        return
      }
      const messages = yield* store.context(sessionID).pipe(Effect.orElseSucceed(() => undefined))
      if (!messages || !shouldRefine(messages)) return
      yield* kv.set(key(sessionID), { status: "done" })
      yield* FiberMap.run(
        refinements,
        sessionID,
        inner.generate(sessionID).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning("session title refinement failed", { sessionID, cause }),
          ),
        ),
        { onlyIfMissing: true },
      )
    })

    yield* bus.subscribe([SessionEvent.Execution.Succeeded, SessionEvent.Deleted]).pipe(
      Stream.runForEach((event) => {
        if (event.type === "session.deleted") {
          return FiberMap.remove(refinements, event.data.sessionID).pipe(
            Effect.andThen(kv.remove(key(event.data.sessionID))),
          )
        }
        return maybeRefine(event.data.sessionID).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning("session title refinement check failed", {
                  sessionID: event.data.sessionID,
                  cause,
                }),
          ),
        )
      }),
      Effect.forkScoped({ startImmediately: true }),
    )

    const generate = Effect.fn("KiloSessionTitle.generate")(function* (sessionID: Session.ID) {
      const before = yield* store.get(sessionID)
      const untitled = !!before && SessionTitle.isUntitled(before)
      yield* inner.generate(sessionID)
      const after = yield* store.get(sessionID)
      if (!after) return
      if (untitled && after.title && after.title !== before.title) {
        yield* kv.set(key(sessionID), { status: "initial", title: after.title })
        // If the turn already succeeded while Pass 1 was in flight, evaluate refinement immediately.
        if (isSucceededIdle(after)) yield* maybeRefine(sessionID)
        return
      }
      if (!untitled) yield* kv.set(key(sessionID), { status: "done" })
    })

    return SessionTitle.Service.of({ generate })
  }),
)

const base = SessionTitle.node.mapLayer((value) => value)

export const node = makeLocationNode({
  service: SessionTitle.Service,
  layer,
  deps: [base, Bus.node, SessionStore.node, Location.node, KV.node],
})
