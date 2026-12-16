export * as KiloSessionTitle from "./session-title"

import { Message, SystemPart } from "@opencode/ai/effect"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { llmClient } from "@opencode/core/effect/app-node-platform"
import { KV } from "@opencode/core/kv"
import { Location } from "@opencode/core/location"
import { SessionContext } from "@opencode/core/session/context"
import { SessionEvent } from "@opencode/core/session/event"
import type { SessionMessage } from "@opencode/core/session/message"
import type { SessionProjector } from "@opencode/core/session/projector"
import { SessionStore } from "@opencode/core/session/store"
import { SessionTitle } from "@opencode/core/session/title"
import type { Session } from "@opencode/schema/session"
import { makeGlobalNode, makeLocationNode } from "@opencode/util/effect/app-node"
import { Cause, Context, DateTime, Effect, FiberMap, Layer, Option, Schema, Stream } from "effect"

const PREFIX = "kilo:session-title:"
const MIN_USER_TURNS = 3
const MIN_FIRST_MESSAGE_CHARS = 200
const renameAborted = Symbol("Kilo session title rename aborted")

type RenameCall = { expectedTitle?: string; committed?: string }

const RenameTracker = Context.Reference<RenameCall | undefined>("@kilocode/SessionTitle/RenameTracker", {
  defaultValue: () => undefined,
})

const intent = `Name the user's original objective. Use later messages to clarify it, especially if the opening was vague.
Don't switch to a follow-up like testing, reviewing changes, or opening a PR unless that was the original task.`
const refine = `You are checking an existing title, not writing a new one. ${intent}
Return the current title exactly as written if it identifies the task. This takes priority over wording and length preferences.
Do not rename a reported symptom to a possible cause or suggested fix.
Only replace a misleading or vague title when the conversation establishes a clearer task, e.g. "Debugging help" becomes "Missing invoices in CSV exports".`

function titleRequest(request: SessionContext.Interface["request"]): SessionContext.Interface["request"] {
  return {
    ...request,
    title: Effect.fn("KiloSessionTitle.request")(function* (input) {
      if (!input.session.title || SessionTitle.isUntitled(input.session)) return yield* request.title(input)
      const call = yield* RenameTracker
      if (call?.expectedTitle === undefined) {
        return yield* request.title({ ...input, system: [...input.system, SystemPart.make(intent)] })
      }

      // Core frames the current title on the line before its regeneration instruction.
      // Only refinement owns that instruction. Keep the bounded conversation and title intact.
      const message = input.messages[0]
      const part = message?.content[0]
      if (message?.role !== "user" || part?.type !== "text") return yield* request.title(input)
      const marker = `${call.expectedTitle}\n`
      const boundary = part.text.lastIndexOf(marker)
      if (boundary < 0) return yield* request.title(input)
      const context = part.text.slice(0, boundary + marker.length)
      return yield* request.title({
        ...input,
        system: [...input.system, SystemPart.make(refine)],
        messages: [Message.user(`${context}Reply with only the title.`)],
      })
    }),
  }
}

const State = Schema.Union([
  Schema.Struct({ status: Schema.tag("initial"), title: Schema.String }),
  Schema.Struct({ status: Schema.tag("done") }),
])
const decodeState = Schema.decodeUnknownOption(State)
const decodeRenamed = Schema.decodeUnknownOption(SessionEvent.Renamed.data)
const decodeInjected = Schema.decodeUnknownOption(Schema.Struct({ injected: Schema.Struct({ title: Schema.String }) }))

// An expanded /review can fill the entire recent-history budget. Omit the review
// and its findings unless the review itself was the original task.
function titleContext(messages: SessionMessage.Info[]) {
  let hasRequest = messages[0]?.type === "compaction"
  let reviewing = false
  return messages.filter((message) => {
    if (message.type === "user") {
      const command = Option.getOrUndefined(decodeInjected(message.metadata?.kilo))?.injected.title
      reviewing = hasRequest && /^\/review(?:\s|$)/.test(command ?? "")
      hasRequest = true
    }
    return !reviewing
  })
}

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

const isEligible = Effect.fn("KiloSessionTitle.isEligible")(function* (
  store: SessionStore.Interface,
  sessionID: Session.ID,
) {
  // Read the uncompacted transcript so compaction cannot hide earlier user turns or shift the first prompt.
  const users = yield* store
    .messages({ sessionID, type: "user", order: "asc", limit: MIN_USER_TURNS })
    .pipe(Effect.orElseSucceed(() => undefined))
  if (!users) return false
  const first = users[0]
  if (!first || first.type !== "user") return false
  if (users.length >= MIN_USER_TURNS) return true
  if (first.text.trim().length >= MIN_FIRST_MESSAGE_CHARS) return false
  const assistants = yield* store
    .messages({ sessionID, type: "assistant", order: "asc" })
    .pipe(Effect.orElseSucceed(() => undefined))
  if (!assistants) return false
  return shouldRefine([...users, ...assistants])
})

function wrapBus(bus: Bus.Interface, store: SessionStore.Interface): Bus.Interface {
  return {
    ...bus,
    publish: (definition, data, options) => {
      if (definition.type !== SessionEvent.Renamed.type) return bus.publish(definition, data, options)
      return Effect.gen(function* () {
        const renamed = Option.getOrUndefined(decodeRenamed(data))
        const call = yield* RenameTracker
        if (renamed && call?.expectedTitle !== undefined) {
          const current = yield* store.get(renamed.sessionID)
          if (!current || current.title !== call.expectedTitle) return yield* Effect.die(renameAborted)
        }
        const published = yield* bus.publish(definition, data, options)
        if (renamed && call) call.committed = renamed.title
        return published
      })
    },
  }
}

// kilo_port(session-title:e36c9670caf8)
const layer = Layer.effect(
  SessionTitle.Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const store = yield* SessionStore.Service
    const context = yield* SessionContext.Service
    const location = yield* Location.Service
    const kv = yield* KV.Service
    const inner = yield* Layer.build(SessionTitle.layer).pipe(
      Effect.provideService(Bus.Service, wrapBus(bus, store)),
      Effect.provideService(SessionContext.Service, { ...context, request: titleRequest(context.request) }),
      Effect.provideService(SessionStore.Service, {
        ...store,
        context: (sessionID) => store.context(sessionID).pipe(Effect.map(titleContext)),
      }),
      Effect.map(Context.get(SessionTitle.Service)),
    )
    const refinements = yield* FiberMap.make<Session.ID, void, never>()

    const read = (sessionID: Session.ID) =>
      kv.get(key(sessionID)).pipe(Effect.map((value) => Option.getOrUndefined(decodeState(value))))

    const runRefinement = Effect.fn("KiloSessionTitle.runRefinement")(function* (
      sessionID: Session.ID,
      expectedTitle: string,
    ) {
      const current = yield* store.get(sessionID)
      if (!current || current.title !== expectedTitle) return
      const call: RenameCall = { expectedTitle }
      yield* inner.generate(sessionID).pipe(
        Effect.provideService(RenameTracker, call),
        Effect.catchDefect((defect) => (defect === renameAborted ? Effect.void : Effect.die(defect))),
      )
    })

    const maybeRefine = Effect.fn("KiloSessionTitle.maybeRefine")(function* (sessionID: Session.ID) {
      const state = yield* read(sessionID)
      if (!state || state.status !== "initial") return
      const session = yield* store.get(sessionID)
      if (!session || session.parentID !== undefined || !sameLocation(session.location, location)) return
      if (session.title !== state.title) {
        yield* kv.set(key(sessionID), { status: "done" })
        return
      }
      if (!(yield* isEligible(store, sessionID))) return
      yield* kv.set(key(sessionID), { status: "done" })
      yield* FiberMap.run(
        refinements,
        sessionID,
        runRefinement(sessionID, state.title).pipe(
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

    const generate = Effect.fn("KiloSessionTitle.generate")(function* (
      sessionID: Session.ID,
      options?: SessionTitle.GenerateOptions,
    ) {
      const manual = options?.source === "manual"
      const before = yield* store.get(sessionID)
      const untitled = !!before && SessionTitle.isUntitled(before)
      const call: RenameCall = {}
      yield* inner.generate(sessionID, options).pipe(Effect.provideService(RenameTracker, call))
      const after = yield* store.get(sessionID)
      if (!after) return
      if (manual) {
        if (call.committed || !untitled) yield* kv.set(key(sessionID), { status: "done" })
        return
      }
      if (!untitled || !call.committed) return
      yield* kv.set(key(sessionID), { status: "initial", title: call.committed })
      // If the turn already succeeded while Pass 1 was in flight, evaluate refinement immediately.
      if (isSucceededIdle(after)) yield* maybeRefine(sessionID)
    })

    return SessionTitle.Service.of({ generate })
  }),
)

/** Process-wide cleanup that removes KV title state even before any Location title subscriber starts. */
export const cleanupNode = (base: typeof SessionProjector.node) =>
  makeGlobalNode({
    name: "session-projector",
    layer: Layer.effectDiscard(
      Effect.gen(function* () {
        const bus = yield* Bus.Service
        const kv = yield* KV.Service
        yield* bus.project(SessionEvent.Deleted, (event) => kv.remove(key(event.data.sessionID)))
      }),
    ),
    deps: [base, Bus.node, KV.node],
  })

export const node = makeLocationNode({
  service: SessionTitle.Service,
  layer,
  deps: [Bus.node, llmClient, SessionContext.node, SessionStore.node, Database.node, Location.node, KV.node],
})
