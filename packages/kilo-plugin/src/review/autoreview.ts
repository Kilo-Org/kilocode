import type { Bus } from "@opencode/core/bus"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionID } from "@opencode/schema/session-id"
import { SessionEvent } from "@opencode/schema/session-event"
import type { SessionMessage } from "@opencode/schema/session-message"
import { TuiEvent } from "@opencode/schema/tui-event"
import { Cause, Effect, Option, Schema, Stream } from "effect"
import type { Env } from "./env"
import { buildChangeGraph, type ChangeGraph } from "./graph"
import { packReviewBatches } from "./graph-format"
import type { ReviewStore } from "./graph-tools"
import { generatePrompt } from "./prompt"
import { initScope, type Scope } from "./scope"

export const AUTOREVIEW_COMMAND = "autoreview"
export const AUTOREVIEW_DESCRIPTION = "toggle opt-in automatic code review after coding turns (--enable | --disable)"
export const AUTOREVIEW_STORAGE_KEY = "autoreview/enabled"
export const MAX_AUTOREVIEW_CYCLES = 2

const AutoReviewConfig = Schema.Struct({
  enabled: Schema.Boolean,
}).annotate({ identifier: "KiloReview.AutoReviewConfig" })

const decodeAutoReviewConfig = Schema.decodeUnknownOption(AutoReviewConfig)

const AutoReviewAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("enable") }),
  Schema.Struct({ kind: Schema.Literal("disable") }),
  Schema.Struct({ kind: Schema.Literal("status") }),
  Schema.Struct({ kind: Schema.Literal("help"), error: Schema.optionalKey(Schema.String) }),
]).pipe(Schema.toTaggedUnion("kind"))
export type AutoReviewAction = typeof AutoReviewAction.Type

export function parseAutoReviewArgs(raw: string): AutoReviewAction {
  const token = raw.trim()
  if (token === "--enable" || token === "enable") return { kind: "enable" }
  if (token === "--disable" || token === "disable") return { kind: "disable" }
  if (token === "" || token === "--status" || token === "status") return { kind: "status" }
  if (token === "--help" || token === "-h" || token === "help") return { kind: "help" }
  return { kind: "help", error: `Unknown /autoreview option: ${token}` }
}

export function autoReviewHelp(error?: string) {
  const prefix = error ? `${error}\n\n` : ""
  return `${prefix}Usage: /autoreview [--enable | --disable | --status | --help]

- \`--enable\`  Opt in to automatic ChangeGraph code review + self-fix after coding turns (max ${MAX_AUTOREVIEW_CYCLES} cycles per turn).
- \`--disable\` Opt out of automatic code review.
- \`--status\`  Show whether automatic code review is currently enabled.`
}

export function readAutoReviewEnabled(storage: Context["storage"]) {
  return storage.get(AUTOREVIEW_STORAGE_KEY).pipe(
    Effect.map((raw) => {
      const decoded = decodeAutoReviewConfig(raw)
      return Option.isSome(decoded) ? decoded.value.enabled : false
    }),
    Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(false))),
  )
}

export function writeAutoReviewEnabled(storage: Context["storage"], enabled: boolean) {
  return storage.set(AUTOREVIEW_STORAGE_KEY, { enabled })
}

type SessionCycleState = {
  busy: boolean
  inFlight: boolean
  cycles: number
  lastReviewedHash?: string
  lastUserPromptId?: string
}

export type AutoReviewDecision =
  | { readonly kind: "run"; readonly cycle: number }
  | { readonly kind: "skip"; readonly reason: "in-flight" | "unchanged" }
  | { readonly kind: "limit-reached"; readonly cycles: number }

/**
 * Pure per-session state machine enforcing bounded auto-review cycles:
 * - Only triggers on `busy -> idle` transitions.
 * - Resets cycle count when a new human prompt arrives.
 * - Skips immediately when `contentHash` is unchanged (zero self-trigger / infinite-loop risk).
 * - Hard-caps at `MAX_AUTOREVIEW_CYCLES` per turn before escalating to the user.
 */
export function createAutoReviewTracker(maxCycles = MAX_AUTOREVIEW_CYCLES) {
  const sessions = new Map<string, SessionCycleState>()
  const getOrCreate = (sessionID: string): SessionCycleState => {
    const existing = sessions.get(sessionID)
    if (existing) return existing
    const fresh: SessionCycleState = { busy: false, inFlight: false, cycles: 0 }
    sessions.set(sessionID, fresh)
    return fresh
  }

  return {
    markBusy: (sessionID: string) => {
      getOrCreate(sessionID).busy = true
    },
    consumeIdleAfterBusy: (sessionID: string): boolean => {
      const state = sessions.get(sessionID)
      if (!state || !state.busy) return false
      state.busy = false
      return true
    },
    evaluate: (input: {
      readonly sessionID: string
      readonly contentHash: string
      readonly latestUserPromptId?: string
    }): AutoReviewDecision => {
      const state = getOrCreate(input.sessionID)
      if (state.inFlight) return { kind: "skip", reason: "in-flight" }
      if (input.latestUserPromptId && input.latestUserPromptId !== state.lastUserPromptId) {
        state.cycles = 0
        state.lastUserPromptId = input.latestUserPromptId
      }
      if (state.lastReviewedHash === input.contentHash) return { kind: "skip", reason: "unchanged" }
      if (state.cycles >= maxCycles) return { kind: "limit-reached", cycles: state.cycles }
      return { kind: "run", cycle: state.cycles + 1 }
    },
    beginCycle: (sessionID: string, contentHash: string) => {
      const state = getOrCreate(sessionID)
      state.inFlight = true
      state.cycles += 1
      state.lastReviewedHash = contentHash
    },
    finishCycle: (sessionID: string) => {
      const state = sessions.get(sessionID)
      if (state) state.inFlight = false
    },
    forget: (sessionID: string) => {
      sessions.delete(sessionID)
    },
    resetAll: () => {
      sessions.clear()
    },
  }
}

/**
 * Generates the agent-in-the-loop auto-review prompt. Reuses the exact `ChangeGraph` + Track 1 structured tool
 * pipeline from `/review`, replacing the human-facing `question` workflow with a bounded autonomous fix directive
 * scoped strictly to high-confidence `CRITICAL` and `WARNING` findings.
 */
export function generateAutoReviewPrompt(input: {
  readonly scope: Scope
  readonly graph: ChangeGraph
  readonly reviewId: string
  readonly cycle: number
  readonly maxCycles?: number
}) {
  const max = input.maxCycles ?? MAX_AUTOREVIEW_CYCLES
  const guidance = [
    `AUTONOMOUS AUTO-REVIEW CYCLE ${input.cycle}/${max}.`,
    "Do NOT call the question tool.",
    "After reviewing the findings from review_get_results, filter strictly to high-confidence CRITICAL and WARNING findings (ignore SUGGESTIONs).",
    `If there are 0 CRITICAL/WARNING findings, reply briefly with "Auto-review cycle ${input.cycle}/${max}: APPROVE (no blocking issues)." and make NO file edits.`,
    "If there are >= 1 CRITICAL/WARNING findings, fix them directly in the codebase, run relevant verification (typecheck/tests), and summarize the fixes concisely.",
  ].join(" ")
  return generatePrompt(
    { target: { kind: "uncommitted" }, effort: "normal", guidance },
    input.scope,
    input.graph,
    input.reviewId,
  )
}

/**
 * Registers the `/autoreview` toggle command and the background `session.status` idle watcher inside `KiloReviewPlugin`.
 */
export const registerAutoReview = Effect.fn("KiloReview.registerAutoReview")(function* (input: {
  readonly ctx: Context
  readonly bus: Bus.Interface
  readonly env: Env
  readonly reviewStore: ReviewStore
}) {
  const { ctx, bus, env, reviewStore } = input
  const tracker = createAutoReviewTracker()

  yield* ctx.command.transform((editor) =>
    editor.add({
      name: AUTOREVIEW_COMMAND,
      description: AUTOREVIEW_DESCRIPTION,
      execute: (cmd) =>
        Effect.gen(function* () {
          const action = parseAutoReviewArgs(cmd.prompt.text)
          switch (action.kind) {
            case "enable": {
              yield* writeAutoReviewEnabled(ctx.storage, true)
              const text = `Auto-review enabled (max ${MAX_AUTOREVIEW_CYCLES} cycles per turn). Run \`/autoreview --disable\` to opt out.`
              yield* publishNotice(bus, cmd.sessionID, text, "Auto-review enabled")
              return
            }
            case "disable": {
              yield* writeAutoReviewEnabled(ctx.storage, false)
              tracker.resetAll()
              const text = "Auto-review disabled."
              yield* publishNotice(bus, cmd.sessionID, text, "Auto-review disabled")
              return
            }
            case "status": {
              const enabled = yield* readAutoReviewEnabled(ctx.storage)
              const text = enabled
                ? `Auto-review is currently **enabled** (max ${MAX_AUTOREVIEW_CYCLES} cycles per turn). Run \`/autoreview --disable\` to opt out.`
                : "Auto-review is currently **disabled**. Run `/autoreview --enable` to opt in."
              yield* bus.publish(SessionEvent.Synthetic, { sessionID: cmd.sessionID, text, description: text })
              return
            }
            case "help": {
              const text = autoReviewHelp(action.error)
              yield* bus.publish(SessionEvent.Synthetic, { sessionID: cmd.sessionID, text, description: text })
              return
            }
            default: {
              const _: never = action
              throw new Error(`Unhandled autoreview action: ${JSON.stringify(_)}`)
            }
          }
        }),
    }),
  )

  if (!ctx.event) return

  yield* ctx.event.subscribe({ types: ["session.status", "session.deleted"] }).pipe(
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        switch (event.type) {
          case "session.deleted":
            tracker.forget(event.data.sessionID)
            return
          case "session.status":
            yield* handleStatusEvent({
              sessionID: event.data.sessionID,
              status: event.data.status,
              ctx,
              bus,
              env,
              reviewStore,
              tracker,
            })
            return
          default: {
            const _: never = event
            throw new Error(`Unhandled autoreview event: ${JSON.stringify(_)}`)
          }
        }
      }),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Auto-review event watcher stopped", { cause: Cause.pretty(cause) }),
    ),
    Effect.forkScoped({ startImmediately: true }),
  )
})

const handleStatusEvent = Effect.fn("KiloReview.handleAutoReviewStatus")(function* (input: {
  readonly sessionID: SessionID
  readonly status: { readonly type: "idle" | "busy" | "retry" }
  readonly ctx: Context
  readonly bus: Bus.Interface
  readonly env: Env
  readonly reviewStore: ReviewStore
  readonly tracker: ReturnType<typeof createAutoReviewTracker>
}) {
  switch (input.status.type) {
    case "busy":
      input.tracker.markBusy(input.sessionID)
      return
    case "retry":
      return
    case "idle":
      if (!input.tracker.consumeIdleAfterBusy(input.sessionID)) return
      yield* maybeTriggerAutoReview(input)
      return
    default: {
      const _: never = input.status.type
      throw new Error(`Unhandled session status type: ${String(_)}`)
    }
  }
})

const maybeTriggerAutoReview = Effect.fn("KiloReview.maybeTriggerAutoReview")(function* (input: {
  readonly sessionID: SessionID
  readonly ctx: Context
  readonly bus: Bus.Interface
  readonly env: Env
  readonly reviewStore: ReviewStore
  readonly tracker: ReturnType<typeof createAutoReviewTracker>
}) {
  const { sessionID, ctx, bus, env, reviewStore, tracker } = input
  const enabled = yield* readAutoReviewEnabled(ctx.storage)
  if (!enabled) return

  // Never trigger nested auto-reviews on child/sub-agent sessions.
  const session = yield* ctx.session.get({ sessionID }).pipe(
    Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(undefined))),
  )
  if (!session || session.parentID) return

  const scope = yield* initScope({ target: { kind: "uncommitted" }, effort: "normal", guidance: "" }, env).pipe(
    Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(undefined))),
  )
  if (!scope || !("patches" in scope) || !scope.patches || scope.patches.length === 0) return

  const messages = yield* ctx.session.context({ sessionID }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed([] as SessionMessage.Info[]),
    ),
  )

  const graph = yield* buildChangeGraph({ patches: scope.patches, directory: env.directory, messages }).pipe(
    Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(undefined))),
  )
  if (!graph || graph.stats.totalHunks === 0) return

  const latestUserPromptId = findLatestHumanPromptId(messages)
  const decision = tracker.evaluate({ sessionID, contentHash: graph.contentHash, latestUserPromptId })

  switch (decision.kind) {
    case "skip":
      return
    case "limit-reached": {
      const text = `Auto-review cycle limit (${decision.cycles}/${MAX_AUTOREVIEW_CYCLES}) reached for this turn. Run \`/review\` manually to inspect remaining changes.`
      yield* bus.publish(SessionEvent.Synthetic, { sessionID, text, description: text })
      return
    }
    case "run": {
      tracker.beginCycle(sessionID, graph.contentHash)
      yield* Effect.gen(function* () {
        const run = reviewStore.register({ graph, batches: packReviewBatches(graph) })
        if (ctx.tool) {
          yield* ctx.tool.reload().pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning("Could not reload /review structured tools for auto-review", {
                    cause: Cause.pretty(cause),
                  }),
            ),
          )
        }
        const text = generateAutoReviewPrompt({ scope, graph, reviewId: run.reviewId, cycle: decision.cycle })
        yield* ctx.session.prompt({ sessionID, text })
      }).pipe(
        Effect.ensuring(Effect.sync(() => tracker.finishCycle(sessionID))),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Auto-review cycle failed", { sessionID, cause: Cause.pretty(cause) }),
        ),
      )
      return
    }
    default: {
      const _: never = decision
      throw new Error(`Unhandled autoreview decision: ${JSON.stringify(_)}`)
    }
  }
})

function findLatestHumanPromptId(messages: readonly SessionMessage.Info[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.type === "user" && !msg.text.includes("AUTONOMOUS AUTO-REVIEW CYCLE")) return msg.id
  }
  return undefined
}

function publishNotice(bus: Bus.Interface, sessionID: SessionID, text: string, toastTitle: string) {
  return Effect.gen(function* () {
    yield* bus.publish(SessionEvent.Synthetic, { sessionID, text, description: text })
    yield* bus.publish(TuiEvent.ToastShow, { title: toastTitle, message: text, variant: "info", duration: 5000 })
  })
}
