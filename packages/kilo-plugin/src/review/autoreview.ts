import type { Bus } from "@opencode/core/bus"
import { SessionInbox } from "@opencode/core/session/inbox"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import type { SessionID } from "@opencode/schema/session-id"
import { SessionEvent } from "@opencode/schema/session-event"
import { TuiEvent } from "@opencode/schema/tui-event"
import { Cause, Effect, Exit, Option, Stream } from "effect"
import {
  AUTOREVIEW_FIX_SOURCE,
  createAutoReviewFixGuard,
  type AutoReviewFixGuard,
} from "./autoreview-fix-guard"
import {
  findLatestHumanPromptId,
  isLatestUserMessageManualReview,
  loadCurrentTurnMessages,
  resolveAutoReviewModelStrict,
  resolveScopedAutoReview,
  revalidateBeforeFixEnqueue,
  selectAutoReviewBatches,
} from "./autoreview-scope"
import { createReviewController, type ReviewRunController, type ReviewRunOutcome } from "./controller"
import type { Env } from "./env"
import { buildChangeGraph, computePatchesHash, type ChangeGraph } from "./graph"
import { packReviewBatches, unindexedFiles } from "./graph-format"
import { extractCurrentTurnTouchedFiles } from "./graph-provenance"
import {
  formatBlockingFixDirective,
  isHarnessReviewSession,
  resolveReviewContextTokens,
  resolveReviewParallelism,
  runHarnessBatchFanOut,
} from "./graph-runner"
import { publishReviewGraphNotice, publishReviewStatusNotice, stripUiOnlyReviewMessages, type ReviewGraphStore } from "./graph-summary"
import type { ReviewStore } from "./graph-tools"
import { resolveCallerDiscoveryAccess } from "./permissions"
import { generatePrompt } from "./prompt"
import { AUTO_REVIEW_CYCLE_MARKER } from "./prompt-safety"
import type { Scope } from "./scope"
import { loadRenames } from "./snapshot"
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
/** Maximum sub-agent batches automatic review will dispatch per turn; remainder is handed off to manual `/review`. */
export const MAX_AUTOREVIEW_BATCHES_PER_TURN = 12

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
  dispatchedBatches: number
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
    const fresh: SessionCycleState = { inFlight: false, aborted: false, cycles: 0, dispatchedBatches: 0 }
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
        state.dispatchedBatches = 0
        state.aborted = false
        state.lastUserPromptId = input.latestUserPromptId
      }
      if (state.aborted) return { kind: "skip", reason: "aborted" }
      if (state.lastReviewedHash === input.contentHash) return { kind: "skip", reason: "unchanged" }
      if (state.cycles >= maxCycles) return { kind: "limit-reached", cycles: state.cycles }
      return { kind: "run", cycle: state.cycles + 1 }
    },
    remainingBatches: (sessionID: string) => MAX_AUTOREVIEW_BATCHES_PER_TURN - getOrCreate(sessionID).dispatchedBatches,
    beginCycle: (sessionID: string, contentHash: string, dispatchedBatches = 0) => {
      const state = getOrCreate(sessionID)
      state.inFlight = true
      state.pendingRerun = false
      state.cycles += 1
      state.dispatchedBatches += dispatchedBatches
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
    /** Re-arms the same turn for a stale-delivery re-evaluation while keeping cycle and batch budgets intact. */
    resetForReevaluation: (sessionID: string) => {
      const state = sessions.get(sessionID)
      if (!state) return
      state.inFlight = false
      state.aborted = false
      state.lastReviewedHash = undefined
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

/** Reports inline when the host cannot run and validate assigned workers. */
export function generateAutoReviewPrompt(input: {
  readonly scope: Scope
  readonly graph: ChangeGraph
  readonly cycle: number
}) {
  const prompt = generatePrompt(
    { target: { kind: "uncommitted" }, guidance: "" },
    input.scope,
    input.graph,
    undefined,
    { disableDelegation: true, reportOnly: true },
  )
  return `${AUTO_REVIEW_CYCLE_MARKER} ${input.cycle}/${MAX_AUTOREVIEW_CYCLES} (inline report only)\n\n` + prompt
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
  readonly fixGuard?: AutoReviewFixGuard
  readonly onSettingsChanged?: (settings: KiloReviewRpc.ReviewSettings) => Effect.Effect<void, unknown>
}) {
  const { ctx, bus, env, reviewStore, graphStore, onSettingsChanged } = input
  const controller = input.controller ?? createReviewController()
  const fixGuard = input.fixGuard ?? createAutoReviewFixGuard()
  const inbox = yield* Effect.serviceOption(SessionInbox.Service)
  const tracker = createAutoReviewTracker()
  const scope = yield* Effect.scope
  const notifySettings = () =>
    onSettingsChanged
      ? readReviewSettings(ctx.storage).pipe(Effect.flatMap(onSettingsChanged), Effect.ignore)
      : Effect.void

  const scheduleTrigger = (sessionID: SessionID) =>
    maybeTriggerAutoReview({
      sessionID,
      ctx,
      bus,
      env,
      reviewStore,
      graphStore,
      controller,
      fixGuard,
      inbox,
      tracker,
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Auto-review trigger failed", {
              sessionID,
              cause: Cause.pretty(cause),
            }),
      ),
      Effect.forkIn(scope, { startImmediately: true }),
      Effect.asVoid,
    )

  yield* installAutoReviewFixHooks({
    ctx,
    bus,
    env,
    fixGuard,
    inbox,
    // When an event stream is attached, wait for the interrupted fix turn to settle (`session.execution.interrupted`)
    // before scheduling re-evaluation so our own interrupt never cancels the follow-up review.
    onStaleDelivery: ctx.event
      ? undefined
      : (sessionID) =>
          Effect.sync(() => tracker.resetForReevaluation(sessionID)).pipe(Effect.andThen(scheduleTrigger(sessionID))),
  })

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
          fixGuard,
          inbox,
          notifySettings,
        }),
    }),
  )

  if (!ctx.event) return

  yield* ctx.event
    .subscribe({
      types: [
        "session.execution.succeeded",
        "session.execution.interrupted",
        "session.execution.failed",
        "session.deleted",
        "session.inbox.cancelled",
      ],
    })
    .pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          switch (event.type) {
            case "session.deleted":
              tracker.forget(event.data.sessionID)
              fixGuard.forget(event.data.sessionID)
              yield* controller.cancel(event.data.sessionID)
              return
            case "session.inbox.cancelled":
              fixGuard.onInboxCancelled(event.data.sessionID, event.data.inboxID)
              return
            case "session.execution.interrupted": {
              fixGuard.onExecutionSettled(event.data.sessionID, "interrupted")
              const selfInterrupt = fixGuard.consumeSelfInterrupt(event.data.sessionID, event.data.reason)
              if (selfInterrupt === "reevaluate") {
                tracker.resetForReevaluation(event.data.sessionID)
                yield* scheduleTrigger(event.data.sessionID)
                return
              }
              if (selfInterrupt === "retracted") return
              if (event.data.reason === "user") {
                tracker.abortTurn(event.data.sessionID)
                yield* controller.cancel(event.data.sessionID)
                yield* fixGuard.retractSession(event.data.sessionID, ctx, inbox)
              }
              return
            }
            case "session.execution.failed":
              fixGuard.onExecutionSettled(event.data.sessionID, "failed")
              tracker.abortTurn(event.data.sessionID)
              return
            case "session.execution.succeeded":
              fixGuard.onExecutionSettled(event.data.sessionID, "succeeded")
              // Fork into the plugin scope so the watcher stream stays responsive to user interrupts, session
              // deletions, and other sessions' events while an auto-review fan-out is running.
              yield* scheduleTrigger(event.data.sessionID)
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

const installAutoReviewFixHooks = Effect.fn("KiloReview.installAutoReviewFixHooks")(function* (input: {
  readonly ctx: Context
  readonly bus: Bus.Interface
  readonly env: Env | Effect.Effect<Env>
  readonly fixGuard: AutoReviewFixGuard
  readonly inbox: Option.Option<SessionInbox.Interface>
  readonly onStaleDelivery?: (sessionID: SessionID) => Effect.Effect<void>
}) {
  const { ctx, bus, env, fixGuard, inbox, onStaleDelivery } = input
  if (ctx.permission && typeof ctx.permission.hook === "function") {
    yield* ctx.permission
      .hook("evaluate", (event) => Effect.sync(() => fixGuard.onPermissionEvaluate(event)))
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Could not register auto-review permission scope guard", { cause: Cause.pretty(cause) }),
        ),
      )
  }
  if (ctx.tool && typeof ctx.tool.hook === "function") {
    yield* ctx.tool
      .hook("execute.after", (event) => Effect.sync(() => fixGuard.onToolExecuteAfter(event)))
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Could not register auto-review read-before-edit tracker", { cause: Cause.pretty(cause) }),
        ),
      )
  }
  if (typeof ctx.session.hook === "function") {
    yield* ctx.session
      .hook("prompt", (event) => fixGuard.retractSession(event.sessionID, ctx, inbox).pipe(Effect.asVoid))
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Could not register auto-review prompt retraction hook", { cause: Cause.pretty(cause) }),
        ),
      )
    yield* ctx.session
      .hook("context", (draft) =>
        Effect.sync(() => stripUiOnlyReviewMessages(draft)).pipe(
          Effect.andThen(fixGuard.onContext(draft, { ctx, bus, env, onStaleDelivery })),
        ),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Could not register auto-review delivery snapshot guard", { cause: Cause.pretty(cause) }),
        ),
      )
  }
})

const handleAutoReviewCommand = Effect.fn("KiloReview.handleAutoReviewCommand")(function* (input: {
  readonly cmd: { readonly sessionID: SessionID; readonly prompt: { readonly text: string } }
  readonly ctx: Context
  readonly bus: Bus.Interface
  readonly tracker: ReturnType<typeof createAutoReviewTracker>
  readonly controller: ReviewRunController
  readonly fixGuard: AutoReviewFixGuard
  readonly inbox: Option.Option<SessionInbox.Interface>
  readonly notifySettings: () => Effect.Effect<void>
}) {
  const { cmd, ctx, bus, tracker, controller, fixGuard, inbox, notifySettings } = input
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
      yield* controller.cancel(cmd.sessionID)
      yield* controller.cancelByKind("autoreview")
      yield* fixGuard.retractAll(ctx, inbox)
      yield* notifySettings()
      tracker.resetAll()
      const text = "Auto-review disabled."
      yield* publishNotice(bus, cmd.sessionID, text, "Auto-review disabled")
      return
    }
    case "cancel": {
      const cancelled = yield* controller.cancel(cmd.sessionID)
      const retracted = yield* fixGuard.retractSession(cmd.sessionID, ctx, inbox)
      if (!cancelled && !retracted) {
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
  readonly fixGuard: AutoReviewFixGuard
  readonly inbox: Option.Option<SessionInbox.Interface>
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
  const { sessionID, ctx, bus, reviewStore, graphStore, controller, fixGuard, inbox, tracker } = input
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
  const messages = yield* loadCurrentTurnMessages(ctx, sessionID)

  // Manual `/review` turns (including fixes applied via the post-review question tool) must not spawn `/autoreview`.
  if (isLatestUserMessageManualReview(messages)) return false

  const touchedFiles = extractCurrentTurnTouchedFiles({ messages, directory: env.directory, sessionDirectory: session.location.directory })
  if (touchedFiles.size === 0) return false

  const resolvedScope = yield* resolveScopedAutoReview(env, sessionID, touchedFiles)
  if (resolvedScope.kind === "empty") return false
  if (resolvedScope.kind === "error") {
    yield* publishNotice(
      bus,
      sessionID,
      `Auto-review skipped: ${resolvedScope.reason} Run \`/review\` manually to inspect changes.`,
      "Auto-review skipped",
    )
    return false
  }
  const { scope: scopedScope, patches: scopedPatches } = resolvedScope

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
              const description = `Auto-review cycle ${decision.cycle}/${MAX_AUTOREVIEW_CYCLES}`
              const [access, renames] = yield* Effect.all([
                resolveCallerDiscoveryAccess(ctx, sessionID, env.directory),
                loadRenames(env.directory, { mode: "working" }),
              ])
              const graph = yield* buildChangeGraph({
                patches: scopedPatches,
                directory: env.directory,
                sessionDirectory: session.location.directory,
                access,
                renames,
                messages,
              }).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.interrupt
                    : Effect.logWarning("Auto-review could not build ChangeGraph", {
                        sessionID,
                        cause: Cause.pretty(cause),
                      }).pipe(Effect.as(undefined)),
                ),
              )
              if (!graph) return { enqueued: false, stale: false }
              const uncovered = unindexedFiles(scopedScope, graph)
              if (graph.stats.totalHunks === 0) {
                if (uncovered.length > 0) {
                  tracker.completeTurn(sessionID)
                  const notice = `${description}: INCOMPLETE (unindexed modified file(s): ${uncovered.join(", ")}). No approval issued — run \`/review\` manually to inspect them.`
                  yield* publishNotice(bus, sessionID, notice, description)
                }
                return { enqueued: false, stale: false }
              }

               return yield* Effect.gen(function* () {
                 if (typeof ctx.session.create !== "function" || typeof ctx.session.wait !== "function") {
                   const valid = yield* revalidateBeforeFixEnqueue({
                     ctx,
                     env,
                     sessionID,
                     handle,
                     touchedFiles,
                     latestUserPromptId,
                     contentHash,
                   })
                   if (valid.kind !== "ok") return { enqueued: false, stale: valid.kind === "stale" }
                   tracker.beginCycle(sessionID, contentHash)
                   const text = generateAutoReviewPrompt({ scope: scopedScope, graph, cycle: decision.cycle })
                   yield* ctx.session.synthetic({ sessionID, text, description, delivery: "queue" })
                   tracker.completeTurn(sessionID)
                   return { enqueued: true, stale: false }
                 }
                 const modelResolution = yield* resolveAutoReviewModelStrict(ctx, sessionID)
                if (modelResolution.kind === "no-small-model") {
                  tracker.completeTurn(sessionID)
                  const notice = `${description}: skipped (no fast/small model available for automatic dispatch; configure one with \`/autoreview --model <provider/model>\` or run \`/review\` manually).`
                  yield* publishNotice(bus, sessionID, notice, "Auto-review skipped")
                  return { enqueued: false, stale: false }
                }
                const reviewModel = modelResolution.model
                const contextTokens = yield* resolveReviewContextTokens(ctx, sessionID, reviewModel)
                const allBatches = packReviewBatches(graph, { contextTokens })
                const { dispatched, skipped: budgetSkipped } = selectAutoReviewBatches(
                  allBatches,
                   tracker.remainingBatches(sessionID),
                 )
                 if (dispatched.length === 0) {
                   tracker.completeTurn(sessionID)
                   const notice = `${description}: INCOMPLETE (per-turn batch budget exhausted). Run \`/review\` to inspect the remaining changes.`
                   yield* publishNotice(bus, sessionID, notice, description)
                   return { enqueued: false, stale: false }
                 }
                const run = reviewStore.register({ graph, batches: dispatched, parentSessionID: sessionID })
                const budgetNote =
                  budgetSkipped.length > 0
                    ? ` (capped at ${dispatched.length}/${allBatches.length} batch(es); ${budgetSkipped.length} deferred to manual /review)`
                    : ""
                const statusText = `${description}: reviewing ${graph.stats.totalFiles} file(s), ${graph.stats.totalHunks} hunk(s) across ${run.batches.length} batch(es)${budgetNote}...`
                // Register reviewId on the controller before publishing to graphStore so cancellation can never leave a pending graph orphaned.
                const started = yield* handle.setRunning({ reviewId: run.reviewId, totalBatches: run.batches.length })
                // Bind the cycle only once this run owns the session: recording the hash before that would leave the
                // content marked reviewed when another review won the handle, so the next trigger skips it as unchanged.
                if (!started) return { enqueued: false, stale: false }
                 tracker.beginCycle(sessionID, contentHash, dispatched.length)
                yield* publishReviewGraphNotice({
                  bus,
                  graphStore,
                  sessionID,
                  run,
                  graph,
                  statusText,
                })

                 // Harness-driven wave fan-out needs no top-level wakeup when clean.
                  const summary = yield* runHarnessBatchFanOut({
                    ctx,
                    bus,
                    graphStore,
                    parentSessionID: sessionID,
                    run,
                     scope: scopedScope,
                     model: reviewModel,
                     preferSmallModel: true,
                    onBatchDone: handle.markBatchCompleted,
                  })
                  if (summary.delegationDenied) {
                    tracker.completeTurn(sessionID)
                    const skippedMsg = `${description}: skipped (sub-agent delegation was denied). Run \`/review\` manually to inspect changes.`
                    yield* publishNotice(bus, sessionID, skippedMsg, "Auto-review skipped")
                    return { enqueued: false, stale: false }
                  }
                  const blocking = summary.findings.filter(
                    (f) =>
                      (f.severity === "CRITICAL" || f.severity === "WARNING") && f.confidence >= MIN_BLOCKING_CONFIDENCE,
                  )
                  if (blocking.length > 0) {
                    const valid = yield* revalidateBeforeFixEnqueue({
                      ctx,
                      env,
                      sessionID,
                      handle,
                      touchedFiles,
                      latestUserPromptId,
                      contentHash,
                    })
                    if (valid.kind === "abort") return { enqueued: false, stale: false }
                    if (valid.kind === "stale") return { enqueued: false, stale: true }
                    const reviewedFiles = [...new Set(dispatched.flatMap((batch) => batch.files))]
                    const directive = formatBlockingFixDirective({
                      cycle: decision.cycle,
                      maxCycles: MAX_AUTOREVIEW_CYCLES,
                      findings: blocking,
                      missingBatches: summary.missingBatches,
                      incompleteBatches: summary.incompleteBatches,
                      reviewedFiles,
                    })
                    const enqueued = yield* admitAutoReviewFixDirective({
                      ctx,
                      inbox,
                      fixGuard,
                      sessionID,
                      directory: env.directory,
                      sessionDirectory: session.location.directory,
                      directive,
                      description,
                      reviewedFiles,
                      touchedFiles,
                      contentHash,
                      latestUserPromptId,
                    })
                    return { enqueued, stale: false }
                  }
                  const incompleteReasons = collectIncompleteReasons({
                    missingBatches: summary.missingBatches,
                    incompleteBatches: summary.incompleteBatches,
                    uncoveredFiles: uncovered,
                    budgetSkippedCount: budgetSkipped.length,
                  })
                  if (incompleteReasons.length > 0) {
                    tracker.completeTurn(sessionID)
                    const incomplete = `${description}: INCOMPLETE (${incompleteReasons.join("; ")}). No approval issued — auto-review will not retry this turn; run \`/review\` to inspect remaining changes.`
                    yield* publishNotice(bus, sessionID, incomplete, description)
                    return { enqueued: false, stale: false }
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
                  return { enqueued: false, stale: false }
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
                  Effect.as({ kind: "completed" as const, value: { enqueued: false, stale: false } }),
                ),
          ),
        )
      return yield* settleAutoReviewOutcome({ outcome, sessionID, bus, reviewStore, graphStore, tracker })
    }
    default: {
      const _: never = decision
      throw new Error(`Unhandled autoreview decision: ${JSON.stringify(_)}`)
    }
  }
})

function collectIncompleteReasons(input: {
  readonly missingBatches: readonly string[]
  readonly incompleteBatches: readonly string[]
  readonly uncoveredFiles: readonly string[]
  readonly budgetSkippedCount: number
}): string[] {
  const reasons: string[] = []
  if (input.missingBatches.length > 0) reasons.push(`missing ${input.missingBatches.join(", ")}`)
  if (input.incompleteBatches.length > 0) reasons.push(`partial ${input.incompleteBatches.join(", ")}`)
  if (input.uncoveredFiles.length > 0) reasons.push(`unindexed ${input.uncoveredFiles.join(", ")}`)
  if (input.budgetSkippedCount > 0) {
    reasons.push(`${input.budgetSkippedCount} batch(es) exceeded per-turn auto-review budget`)
  }
  return reasons
}

const admitAutoReviewFixDirective = Effect.fn("KiloReview.admitAutoReviewFixDirective")(function* (input: {
  readonly ctx: Context
  readonly inbox: Option.Option<SessionInbox.Interface>
  readonly fixGuard: AutoReviewFixGuard
  readonly sessionID: SessionID
  readonly directory: string
  readonly sessionDirectory: string
  readonly directive: string
  readonly description: string
  readonly reviewedFiles: readonly string[]
  readonly touchedFiles: ReadonlySet<string>
  readonly contentHash: string
  readonly latestUserPromptId: string | undefined
}): Effect.fn.Return<boolean, unknown> {
  const { ctx, inbox, fixGuard, sessionID } = input
  const fixId = fixGuard.nextFixId()
  // Register before admission so an immediate `SessionExecution.wake` sees the tracked fix in `session.context`.
  fixGuard.register({
    fixId,
    sessionID,
    messageID: undefined,
    directory: input.directory,
    sessionDirectory: input.sessionDirectory,
    allowedFiles: input.reviewedFiles,
    touchedFiles: input.touchedFiles,
    contentHash: input.contentHash,
    latestUserPromptId: input.latestUserPromptId,
  })
  const admitted = yield* ctx.session
    .synthetic({
      sessionID,
      text: input.directive,
      description: input.description,
      delivery: "queue",
      metadata: { source: AUTOREVIEW_FIX_SOURCE, fixId },
    })
    .pipe(Effect.onError(() => Effect.sync(() => fixGuard.discardIfMatches(sessionID, fixId))))
  const attached = fixGuard.attachMessageID(sessionID, fixId, admitted?.id)
  // Close the TOCTOU window if opt-out or retraction raced with `ctx.session.synthetic` admission.
  if (attached === "attached" && (yield* readAutoReviewEnabled(ctx.storage))) return true
  const retracted = yield* fixGuard.retractSession(sessionID, ctx, inbox)
  if (!retracted && admitted?.id && Option.isSome(inbox)) {
    yield* inbox.value
      .cancel({ sessionID, id: admitted.id })
      .pipe(Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void)))
  }
  return false
})

const settleAutoReviewOutcome = Effect.fn("KiloReview.settleAutoReviewOutcome")(function* (input: {
  readonly outcome: ReviewRunOutcome<{ readonly enqueued: boolean; readonly stale: boolean }>
  readonly sessionID: SessionID
  readonly bus: Bus.Interface
  readonly reviewStore: ReviewStore
  readonly graphStore?: ReviewGraphStore
  readonly tracker: ReturnType<typeof createAutoReviewTracker>
}) {
  const { outcome, sessionID, bus, reviewStore, graphStore, tracker } = input
  if (outcome.kind === "cancelled") {
    tracker.abortTurn(sessionID)
    if (outcome.reviewId) {
      reviewStore.get(outcome.reviewId)?.close()
      if (graphStore) yield* graphStore.markCancelled({ sessionID, reviewId: outcome.reviewId })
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
  if (outcome.value.stale) return true
  if (outcome.value.enqueued) {
    tracker.clearPendingRerun(sessionID)
    return false
  }
  return tracker.consumePendingRerun(sessionID)
})

export function publishNotice(bus: Bus.Interface, sessionID: SessionID, text: string, toastTitle: string) {
  return Effect.gen(function* () {
    yield* bus.publish(SessionEvent.Synthetic, { sessionID, text, description: text })
    yield* bus.publish(TuiEvent.ToastShow, { title: toastTitle, message: text, variant: "info", duration: 5000 })
  })
}
