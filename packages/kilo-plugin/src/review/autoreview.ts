import type { Bus } from "@opencode/core/bus"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { FileDiff } from "@opencode/schema/file-diff"
import type { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import type { SessionID } from "@opencode/schema/session-id"
import { SessionEvent } from "@opencode/schema/session-event"
import type { SessionMessage } from "@opencode/schema/session-message"
import { TuiEvent } from "@opencode/schema/tui-event"
import { Cause, Effect, Exit, Stream } from "effect"
import { createReviewController, type ReviewRunController, type ReviewRunOutcome } from "./controller"
import type { Env } from "./env"
import { buildChangeGraph, computePatchesHash, type ChangeGraph } from "./graph"
import { packReviewBatches } from "./graph-format"
import { extractCurrentTurnTouchedFiles, isManualReviewPrompt, isReviewPrompt } from "./graph-provenance"
import {
  formatBlockingFixDirective,
  isHarnessReviewSession,
  resolveReviewContextTokens,
  resolveReviewModel,
  resolveReviewParallelism,
  runHarnessBatchFanOut,
} from "./graph-runner"
import { publishReviewGraphNotice, publishReviewStatusNotice, type ReviewGraphStore } from "./graph-summary"
import type { ReviewStore } from "./graph-tools"
import { generatePrompt } from "./prompt"
import { initScope, size, type Scope } from "./scope"
import {
  AUTOREVIEW_MODEL_STORAGE_KEY,
  AUTOREVIEW_STORAGE_KEY,
  formatModelRef,
  formatParallelism,
  MAX_REVIEW_PARALLELISM,
  MIN_REVIEW_PARALLELISM,
  parseModelFlag,
  parseParallelismFlag,
  readAutoReviewEnabled,
  readReviewSettings,
  writeAutoReviewEnabled,
  writeStoredModel,
  writeStoredParallelism,
} from "./settings"

export { AUTOREVIEW_STORAGE_KEY, readAutoReviewEnabled, writeAutoReviewEnabled }

export const AUTOREVIEW_COMMAND = "autoreview"
export const AUTOREVIEW_DESCRIPTION = "toggle opt-in automatic code review after coding turns (--enable | --disable)"
export const MAX_AUTOREVIEW_CYCLES = 2
/** Attempts one `session.execution.succeeded` event may chain before it stops re-evaluating. */
export const MAX_AUTOREVIEW_RETRIGGERS = MAX_AUTOREVIEW_CYCLES + 1

/** A `CRITICAL`/`WARNING` below this confidence is surfaced to the operator but never auto-fixed. */
export const MIN_BLOCKING_CONFIDENCE = 80

export type AutoReviewAction =
  | { readonly kind: "enable" }
  | { readonly kind: "disable" }
  | { readonly kind: "status" }
  | { readonly kind: "cancel" }
  | { readonly kind: "model"; readonly value: string }
  | { readonly kind: "parallelism"; readonly value: string }
  | { readonly kind: "help"; readonly error?: string }

export function parseAutoReviewArgs(raw: string): AutoReviewAction {
  const token = raw.trim()
  if (token === "--enable" || token === "enable") return { kind: "enable" }
  if (token === "--disable" || token === "disable") return { kind: "disable" }
  if (token === "" || token === "--status" || token === "status") return { kind: "status" }
  if (token === "--cancel" || token === "cancel") return { kind: "cancel" }
  if (token === "--help" || token === "-h" || token === "help") return { kind: "help" }
  const modelMatch = token.match(/^(?:--model|model)(?:\s+|=)(.+)$/)
  if (modelMatch) return { kind: "model", value: modelMatch[1]!.trim() }
  const parallelismMatch = token.match(/^(?:--parallelism|parallelism)(?:\s+|=)(.+)$/)
  if (parallelismMatch) return { kind: "parallelism", value: parallelismMatch[1]!.trim() }
  return { kind: "help", error: `Unknown /autoreview option: ${token}` }
}

export function autoReviewHelp(error?: string) {
  const prefix = error ? `${error}\n\n` : ""
  return `${prefix}Usage: /autoreview [--enable | --disable | --status | --cancel | --model <provider/model | default> | --parallelism <${MIN_REVIEW_PARALLELISM}-${MAX_REVIEW_PARALLELISM} | default> | --help]

- \`--enable\`      Opt in to automatic ChangeGraph code review + self-fix after coding turns (max ${MAX_AUTOREVIEW_CYCLES} cycles per turn).
- \`--disable\`     Opt out of automatic code review.
- \`--status\`      Show whether automatic code review is currently enabled and active review settings.
- \`--cancel\`      Cancel an in-progress review for this session.
- \`--model\`       Set the auto-review model (\`<provider>/<model>\`) or \`default\` to use the harness fast/small model.
- \`--parallelism\` Set max parallel review sub-agents (\`${MIN_REVIEW_PARALLELISM}-${MAX_REVIEW_PARALLELISM}\`) or \`default\` to use config/default.`
}

type SessionCycleState = {
  inFlight: boolean
  aborted: boolean
  cycles: number
  lastReviewedHash?: string
  lastUserPromptId?: string
  previousHash?: string
  hasPendingCycle?: boolean
  pendingRerun?: boolean
}

export type AutoReviewDecision =
  | { readonly kind: "run"; readonly cycle: number }
  | { readonly kind: "skip"; readonly reason: "in-flight" | "unchanged" | "aborted" }
  | { readonly kind: "limit-reached"; readonly cycles: number }

/**
 * Pure per-session state machine enforcing bounded auto-review cycles:
 * - Triggered on durable `session.execution.succeeded` events (never on user interrupts or failed turns).
 * - Stopping or failing a cycle aborts auto-review for the remainder of that human turn (Cycle 2 will not start).
 * - Resets cycle count and aborted flag when a new human prompt arrives.
 * - Skips immediately when `contentHash` is unchanged (zero self-trigger / infinite-loop risk).
 * - Hard-caps at `MAX_AUTOREVIEW_CYCLES` per turn before escalating to the user.
 */
export function createAutoReviewTracker(maxCycles = MAX_AUTOREVIEW_CYCLES) {
  const sessions = new Map<string, SessionCycleState>()
  const getOrCreate = (sessionID: string): SessionCycleState => {
    const existing = sessions.get(sessionID)
    if (existing) return existing
    const fresh: SessionCycleState = { inFlight: false, aborted: false, cycles: 0 }
    sessions.set(sessionID, fresh)
    return fresh
  }

  return {
    evaluate: (input: {
      readonly sessionID: string
      readonly contentHash: string
      readonly latestUserPromptId?: string
    }): AutoReviewDecision => {
      const state = getOrCreate(input.sessionID)
      if (state.inFlight) {
        // Record a superseded human turn so it is evaluated once the active out-of-band cycle settles.
        if (input.latestUserPromptId && input.latestUserPromptId !== state.lastUserPromptId) {
          state.pendingRerun = true
        }
        return { kind: "skip", reason: "in-flight" }
      }
      if (input.latestUserPromptId && input.latestUserPromptId !== state.lastUserPromptId) {
        state.cycles = 0
        state.aborted = false
        state.lastUserPromptId = input.latestUserPromptId
      }
      if (state.aborted) return { kind: "skip", reason: "aborted" }
      if (state.lastReviewedHash === input.contentHash) return { kind: "skip", reason: "unchanged" }
      if (state.cycles >= maxCycles) return { kind: "limit-reached", cycles: state.cycles }
      return { kind: "run", cycle: state.cycles + 1 }
    },
    beginCycle: (sessionID: string, contentHash: string) => {
      const state = getOrCreate(sessionID)
      state.inFlight = true
      state.pendingRerun = false
      state.cycles += 1
      state.previousHash = state.lastReviewedHash
      state.hasPendingCycle = true
      state.lastReviewedHash = contentHash
    },
    finishCycle: (sessionID: string) => {
      const state = sessions.get(sessionID)
      if (!state) return
      state.inFlight = false
      state.previousHash = undefined
      state.hasPendingCycle = false
    },
    completeTurn: (sessionID: string) => {
      const state = getOrCreate(sessionID)
      state.inFlight = false
      state.aborted = true
    },
    consumePendingRerun: (sessionID: string) => {
      const state = sessions.get(sessionID)
      if (!state?.pendingRerun) return false
      state.pendingRerun = false
      return true
    },
    clearPendingRerun: (sessionID: string) => {
      const state = sessions.get(sessionID)
      if (state) state.pendingRerun = false
    },
    abortCycle: (sessionID: string) => {
      const state = getOrCreate(sessionID)
      state.inFlight = false
      state.aborted = true
      state.pendingRerun = false
      if (!state.hasPendingCycle) return
      state.cycles = Math.max(0, state.cycles - 1)
      state.lastReviewedHash = state.previousHash
      state.previousHash = undefined
      state.hasPendingCycle = false
    },
    abortTurn: (sessionID: string) => {
      const state = getOrCreate(sessionID)
      state.inFlight = false
      state.aborted = true
      state.pendingRerun = false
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
  readonly contextTokens?: number
}) {
  const max = input.maxCycles ?? MAX_AUTOREVIEW_CYCLES
  return generatePrompt(
    { target: { kind: "uncommitted" }, guidance: "" },
    input.scope,
    input.graph,
    input.reviewId,
    { autonomous: { cycle: input.cycle, maxCycles: max }, contextTokens: input.contextTokens },
  )
}

/**
 * Registers the `/autoreview` toggle command and the background `session.status` idle watcher inside `KiloReviewPlugin`.
 */
export const registerAutoReview = Effect.fn("KiloReview.registerAutoReview")(function* (input: {
  readonly ctx: Context
  readonly bus: Bus.Interface
  readonly env: Env | Effect.Effect<Env>
  readonly reviewStore: ReviewStore
  readonly graphStore?: ReviewGraphStore
  readonly controller?: ReviewRunController
  readonly onSettingsChanged?: (settings: KiloReviewRpc.ReviewSettings) => Effect.Effect<void, unknown>
}) {
  const { ctx, bus, env, reviewStore, graphStore, onSettingsChanged } = input
  const controller = input.controller ?? createReviewController()
  const tracker = createAutoReviewTracker()
  const notifySettings = () =>
    onSettingsChanged
      ? readReviewSettings(ctx.storage).pipe(Effect.flatMap(onSettingsChanged), Effect.ignore)
      : Effect.void

  yield* ctx.command.transform((editor) =>
    editor.add({
      name: AUTOREVIEW_COMMAND,
      description: AUTOREVIEW_DESCRIPTION,
      execute: (cmd) =>
        handleAutoReviewCommand({
          cmd,
          ctx,
          bus,
          tracker,
          controller,
          notifySettings,
        }),
    }),
  )

  if (!ctx.event) return

  const scope = yield* Effect.scope
  yield* ctx.event
    .subscribe({
      types: ["session.execution.succeeded", "session.execution.interrupted", "session.execution.failed", "session.deleted"],
    })
    .pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          switch (event.type) {
            case "session.deleted":
              tracker.forget(event.data.sessionID)
              yield* controller.cancel(event.data.sessionID)
              return
            case "session.execution.interrupted":
              if (event.data.reason === "user") {
                tracker.abortTurn(event.data.sessionID)
                yield* controller.cancel(event.data.sessionID)
              }
              return
            case "session.execution.failed":
              tracker.abortTurn(event.data.sessionID)
              return
            case "session.execution.succeeded":
              // Fork into the plugin scope so the watcher stream stays responsive to user interrupts, session
              // deletions, and other sessions' events while an auto-review fan-out is running.
              yield* maybeTriggerAutoReview({
                sessionID: event.data.sessionID,
                ctx,
                bus,
                env,
                reviewStore,
                graphStore,
                controller,
                tracker,
              }).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.interrupt
                    : Effect.logWarning("Auto-review trigger failed", {
                        sessionID: event.data.sessionID,
                        cause: Cause.pretty(cause),
                      }),
                ),
                Effect.forkIn(scope, { startImmediately: true }),
              )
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

const handleAutoReviewCommand = Effect.fn("KiloReview.handleAutoReviewCommand")(function* (input: {
  readonly cmd: { readonly sessionID: SessionID; readonly prompt: { readonly text: string } }
  readonly ctx: Context
  readonly bus: Bus.Interface
  readonly tracker: ReturnType<typeof createAutoReviewTracker>
  readonly controller: ReviewRunController
  readonly notifySettings: () => Effect.Effect<void>
}) {
  const { cmd, ctx, bus, tracker, controller, notifySettings } = input
  const action = parseAutoReviewArgs(cmd.prompt.text)
  switch (action.kind) {
    case "enable": {
      yield* writeAutoReviewEnabled(ctx.storage, true)
      yield* notifySettings()
      const text = `Auto-review enabled (max ${MAX_AUTOREVIEW_CYCLES} cycles per turn). Run \`/autoreview --disable\` to opt out.`
      yield* publishNotice(bus, cmd.sessionID, text, "Auto-review enabled")
      return
    }
    case "disable": {
      yield* writeAutoReviewEnabled(ctx.storage, false)
      yield* notifySettings()
      tracker.resetAll()
      const text = "Auto-review disabled."
      yield* publishNotice(bus, cmd.sessionID, text, "Auto-review disabled")
      return
    }
    case "cancel": {
      const cancelled = yield* controller.cancel(cmd.sessionID)
      if (!cancelled) {
        const text = "No review is currently running for this session."
        yield* bus.publish(SessionEvent.Synthetic, { sessionID: cmd.sessionID, text, description: text })
      }
      return
    }
    case "status": {
      const settings = yield* readReviewSettings(ctx.storage)
      const effectiveParallelism = yield* resolveReviewParallelism(ctx)
      const parallelismLabel = formatParallelism(settings.reviewParallelism, `default (${effectiveParallelism})`)
      const details = `Review model: \`${formatModelRef(settings.reviewModel, "active session model")}\` · Auto-review model: \`${formatModelRef(settings.autoReviewModel, "fast/small model (auto)")}\` · Parallelism: \`${parallelismLabel}\`.`
      const text = settings.autoReviewEnabled
        ? `Auto-review is currently **enabled** (max ${MAX_AUTOREVIEW_CYCLES} cycles per turn). ${details} Run \`/autoreview --disable\` to opt out or \`/review-model\` to change settings.`
        : `Auto-review is currently **disabled**. ${details} Run \`/autoreview --enable\` to opt in.`
      yield* bus.publish(SessionEvent.Synthetic, { sessionID: cmd.sessionID, text, description: text })
      return
    }
    case "model": {
      const parsed = parseModelFlag(action.value)
      if (parsed.kind === "invalid") {
        const text = `Invalid model \`${parsed.raw}\`. Use \`<provider>/<model>\` (e.g. \`anthropic/claude-haiku-4-5\`) or \`default\`.`
        yield* bus.publish(SessionEvent.Synthetic, { sessionID: cmd.sessionID, text, description: text })
        return
      }
      const next = parsed.kind === "set" ? parsed.model : null
      yield* writeStoredModel(ctx.storage, AUTOREVIEW_MODEL_STORAGE_KEY, next)
      yield* notifySettings()
      const label = formatModelRef(next, "fast/small model (auto)")
      const text = `Auto-review model set to \`${label}\` (applies immediately to the next auto-review).`
      yield* publishNotice(bus, cmd.sessionID, text, `Auto-review model: ${label}`)
      return
    }
    case "parallelism": {
      const parsed = parseParallelismFlag(action.value)
      if (parsed.kind === "invalid") {
        const text = `Invalid parallelism \`${parsed.raw}\`. Use a whole number from ${MIN_REVIEW_PARALLELISM} to ${MAX_REVIEW_PARALLELISM} or \`default\`.`
        yield* bus.publish(SessionEvent.Synthetic, { sessionID: cmd.sessionID, text, description: text })
        return
      }
      const next = parsed.kind === "set" ? parsed.value : null
      yield* writeStoredParallelism(ctx.storage, next)
      yield* notifySettings()
      const effective = yield* resolveReviewParallelism(ctx)
      const label = formatParallelism(next, `default (${effective})`)
      const text = `Review agent parallelism set to \`${label}\` (applies immediately to the next review).`
      yield* publishNotice(bus, cmd.sessionID, text, `Review parallelism: ${label}`)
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
})

type AutoReviewTriggerInput = {
  readonly sessionID: SessionID
  readonly ctx: Context
  readonly bus: Bus.Interface
  readonly env: Env | Effect.Effect<Env>
  readonly reviewStore: ReviewStore
  readonly graphStore?: ReviewGraphStore
  readonly controller: ReviewRunController
  readonly tracker: ReturnType<typeof createAutoReviewTracker>
}

const maybeTriggerAutoReview = Effect.fn("KiloReview.maybeTriggerAutoReview")(function* (input: AutoReviewTriggerInput) {
  // Re-evaluate immediately when a newer human turn completes during an out-of-band cycle that didn't queue a fix.
  // Bounded so a regression in prompt classification can never spin one event into back-to-back fan-outs.
  for (let attempt = 0; attempt < MAX_AUTOREVIEW_RETRIGGERS; attempt++) {
    if (!(yield* runAutoReviewAttempt(input))) return
  }
  yield* Effect.logWarning("Auto-review stopped re-triggering at its per-event limit", {
    sessionID: input.sessionID,
    limit: MAX_AUTOREVIEW_RETRIGGERS,
  })
})

const runAutoReviewAttempt = Effect.fn("KiloReview.runAutoReviewAttempt")(function* (input: AutoReviewTriggerInput) {
  const { sessionID, ctx, bus, reviewStore, graphStore, controller, tracker } = input
  if (isHarnessReviewSession(sessionID)) return false
  const enabled = yield* readAutoReviewEnabled(ctx.storage)
  if (!enabled) return false

  // Never trigger nested auto-reviews on child/sub-agent sessions.
  const session = yield* ctx.session.get({ sessionID }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Auto-review could not load session", { sessionID, cause: Cause.pretty(cause) }).pipe(
            Effect.as(undefined),
          ),
    ),
  )
  const expectedLocation = Effect.isEffect(input.env) ? ctx.location : input.env.location
  if (
    !session ||
    session.parentID ||
    session.location.directory !== expectedLocation.directory ||
    session.location.workspaceID !== expectedLocation.workspaceID
  ) {
    return false
  }
  const env = Effect.isEffect(input.env) ? yield* input.env : input.env

  const scope = yield* initScope({ target: { kind: "uncommitted" }, guidance: "" }, env).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Auto-review could not resolve uncommitted scope", {
            sessionID,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(undefined)),
    ),
  )
  if (!scope || !("patches" in scope) || !scope.patches || scope.patches.length === 0) return false

  const messages = yield* ctx.session.context({ sessionID }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Auto-review could not load session context", {
            sessionID,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as([] as SessionMessage.Info[])),
    ),
  )

  // Manual `/review` turns (including fixes applied via the post-review question tool) must not spawn `/autoreview`.
  if (isLatestUserMessageManualReview(messages)) return false

  const touchedFiles = extractCurrentTurnTouchedFiles({ messages, directory: env.directory })
  const scopedPatches = scope.patches.filter((patch) => touchedFiles.has(patch.file))
  if (scopedPatches.length === 0) return false

  const scopedScope = narrowUncommittedScope(scope, scopedPatches)
  const contentHash = computePatchesHash(scopedPatches)
  const latestUserPromptId = findLatestHumanPromptId(messages)
  const decision = tracker.evaluate({ sessionID, contentHash, latestUserPromptId })

  switch (decision.kind) {
    case "skip":
      return false
    case "limit-reached": {
      const text = `Auto-review cycle limit (${decision.cycles}/${MAX_AUTOREVIEW_CYCLES}) reached for this turn. Run \`/review\` manually to inspect remaining changes.`
      yield* bus.publish(SessionEvent.Synthetic, { sessionID, text, description: text })
      return false
    }
    case "run": {
      const outcome = yield* controller
        .run({
          sessionID,
          kind: "autoreview",
          work: (handle) =>
            Effect.gen(function* () {
              const graph = yield* buildChangeGraph({ patches: scopedPatches, directory: env.directory, messages }).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.interrupt
                    : Effect.logWarning("Auto-review could not build ChangeGraph", {
                        sessionID,
                        cause: Cause.pretty(cause),
                      }).pipe(Effect.as(undefined)),
                ),
              )
              if (!graph || graph.stats.totalHunks === 0) return false

              return yield* Effect.gen(function* () {
                const reviewModel = yield* resolveReviewModel(ctx, sessionID, true)
                const contextTokens = yield* resolveReviewContextTokens(ctx, sessionID, reviewModel)
                const run = reviewStore.register({ graph, batches: packReviewBatches(graph, { contextTokens }) })
                const description = `Auto-review cycle ${decision.cycle}/${MAX_AUTOREVIEW_CYCLES}`
                const statusText = `${description}: reviewing ${graph.stats.totalFiles} file(s), ${graph.stats.totalHunks} hunk(s) across ${run.batches.length} batch(es)...`
                // Register reviewId on the controller before publishing to graphStore so cancellation can never leave a pending graph orphaned.
                const started = yield* handle.setRunning({ reviewId: run.reviewId, totalBatches: run.batches.length })
                // Bind the cycle only once this run owns the session: recording the hash before that would leave the
                // content marked reviewed when another review won the handle, so the next trigger skips it as unchanged.
                if (!started) return false
                tracker.beginCycle(sessionID, contentHash)
                yield* publishReviewGraphNotice({
                  bus,
                  graphStore,
                  sessionID,
                  run,
                  graph,
                  statusText,
                })

                // Prefer harness-driven wave fan-out (zero Lead Turn 1 overhead, zero top-level wakeup when clean).
                if (typeof ctx.session.create === "function" && typeof ctx.session.wait === "function") {
                  const summary = yield* runHarnessBatchFanOut({
                    ctx,
                    bus,
                    graphStore,
                    parentSessionID: sessionID,
                    run,
                    scope: scopedScope,
                    preferSmallModel: true,
                    onBatchDone: handle.markBatchCompleted,
                  })
                  const blocking = summary.findings.filter(
                    (f) =>
                      (f.severity === "CRITICAL" || f.severity === "WARNING") && f.confidence >= MIN_BLOCKING_CONFIDENCE,
                  )
                  if (blocking.length > 0) {
                    const directive = formatBlockingFixDirective({
                      cycle: decision.cycle,
                      maxCycles: MAX_AUTOREVIEW_CYCLES,
                      findings: blocking,
                      missingBatches: summary.missingBatches,
                    })
                    yield* ctx.session.synthetic({ sessionID, text: directive, description, delivery: "queue" })
                    return true
                  }
                  // Never report APPROVE for a review that did not finish: a batch that failed, timed out, or never
                  // submitted leaves findings unknown, so the cycle has to say so instead of ending on approval.
                  if (summary.missingBatches.length > 0) {
                    tracker.completeTurn(sessionID)
                    const incomplete = `${description}: INCOMPLETE (${summary.submittedBatches.length}/${run.batches.length} batch(es) submitted; missing ${summary.missingBatches.join(", ")}). No approval issued — auto-review will not retry this turn; run \`/review\` to inspect the changes.`
                    yield* publishNotice(bus, sessionID, incomplete, description)
                    return false
                  }
                  // Clean pass: mark this human turn complete so no second auto-review cycle can ever fire on it.
                  tracker.completeTurn(sessionID)
                  const lowerConfidence = summary.findings.filter(
                    (f) => f.severity === "CRITICAL" || f.severity === "WARNING",
                  )
                  const caveat =
                    lowerConfidence.length > 0
                      ? ` ${lowerConfidence.length} lower-confidence finding(s) not auto-fixed — run \`/review\` to inspect.`
                      : ""
                  const approved = `${description}: APPROVE (0 blocking issues across ${summary.submittedBatches.length}/${run.batches.length} batch(es)).${caveat}`
                  yield* publishNotice(bus, sessionID, approved, description)
                  return false
                }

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
                const text = generateAutoReviewPrompt({
                  scope: scopedScope,
                  graph,
                  reviewId: run.reviewId,
                  cycle: decision.cycle,
                  contextTokens,
                })
                yield* ctx.session.synthetic({ sessionID, text, description, delivery: "queue" })
                return true
              }).pipe(
                Effect.onExit((exit) =>
                  Effect.sync(() => {
                    if (Exit.isSuccess(exit)) {
                      tracker.finishCycle(sessionID)
                      return
                    }
                    tracker.abortCycle(sessionID)
                  }),
                ),
              )
            }),
        })
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.sync(() => tracker.abortTurn(sessionID)).pipe(
                  Effect.andThen(
                    Effect.logWarning("Auto-review cycle failed", { sessionID, cause: Cause.pretty(cause) }),
                  ),
                  Effect.as({ kind: "completed" as const, value: false }),
                ),
          ),
        )
      return yield* settleAutoReviewOutcome({ outcome, sessionID, bus, graphStore, tracker })
    }
    default: {
      const _: never = decision
      throw new Error(`Unhandled autoreview decision: ${JSON.stringify(_)}`)
    }
  }
})

const settleAutoReviewOutcome = Effect.fn("KiloReview.settleAutoReviewOutcome")(function* (input: {
  readonly outcome: ReviewRunOutcome<boolean>
  readonly sessionID: SessionID
  readonly bus: Bus.Interface
  readonly graphStore?: ReviewGraphStore
  readonly tracker: ReturnType<typeof createAutoReviewTracker>
}) {
  const { outcome, sessionID, bus, graphStore, tracker } = input
  if (outcome.kind === "cancelled") {
    tracker.abortTurn(sessionID)
    if (outcome.reviewId && graphStore) {
      yield* graphStore.markCancelled({ sessionID, reviewId: outcome.reviewId })
    }
    yield* publishNotice(bus, sessionID, "Auto-review cancelled.", "Auto-review cancelled")
    return false
  }
  if (outcome.kind === "busy") {
    yield* publishReviewStatusNotice({
      bus,
      sessionID,
      description: "Auto-review skipped: another review is already running for this session.",
    })
    return false
  }
  if (outcome.value) {
    tracker.clearPendingRerun(sessionID)
    return false
  }
  return tracker.consumePendingRerun(sessionID)
})

function narrowUncommittedScope(scope: Scope, patches: readonly FileDiff.Info[]): Scope {
  if (scope.target !== "uncommitted") return scope
  const fileSet = new Set(patches.map((p) => p.file))
  const files = scope.files.filter((f) => fileSet.has(f.file))
  return { ...scope, files, patches, size: size(files) }
}

function isLatestUserMessageManualReview(messages: readonly SessionMessage.Info[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.type === "user") return isManualReviewPrompt(msg.text)
  }
  return false
}

function findLatestHumanPromptId(messages: readonly SessionMessage.Info[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.type === "user" && !isReviewPrompt(msg.text)) {
      return msg.id
    }
  }
  return undefined
}

export function publishNotice(bus: Bus.Interface, sessionID: SessionID, text: string, toastTitle: string) {
  return Effect.gen(function* () {
    yield* bus.publish(SessionEvent.Synthetic, { sessionID, text, description: text })
    yield* bus.publish(TuiEvent.ToastShow, { title: toastTitle, message: text, variant: "info", duration: 5000 })
  })
}
