export * as KiloReview from "./index"

import { define, type Context } from "@opencode/plugin/effect/plugin"
import type { CommandInvocation } from "@opencode/plugin/effect/command"
import { KiloPromptInjected } from "@opencode/core/kilocode/session/injected"
import { Bus } from "@opencode/core/bus"
import { SessionInbox } from "@opencode/core/session/inbox"
import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { SessionEvent } from "@opencode/schema/session-event"
import type { SessionID } from "@opencode/schema/session-id"
import type { SessionMessage } from "@opencode/schema/session-message"
import { TuiEvent } from "@opencode/schema/tui-event"
import { Cause, Effect } from "effect"
import { help, parseCommand, type Args } from "./args"
import { publishNotice, registerAutoReview } from "./autoreview"
import { createAutoReviewFixGuard } from "./autoreview-fix-guard"
import { createReviewController, type ActiveReviewHandle } from "./controller"
import { initEnv } from "./env"
import { buildChangeGraph, type ChangeGraph } from "./graph"
import { MAX_CONCURRENT_BATCHES, packReviewBatches, unindexedFiles } from "./graph-format"
import {
  formatCleanApprovalReport,
  formatManualReviewSynthesisPrompt,
  hasConfiguredReviewModel,
  resolveReviewContextTokens,
  resolveReviewModel,
  resolveReviewParallelism,
  runHarnessBatchFanOut,
  validateReviewModelOverride,
} from "./graph-runner"
import {
  createReviewGraphStore,
  publishReviewGraphNotice,
  publishReviewStatusNotice,
  stripUiOnlyReviewMessages,
  type ReviewGraphStore,
} from "./graph-summary"
import { createReviewStore, makeReviewTools, type ReviewRun } from "./graph-tools"
import { resolvePolicySource } from "./policyText"
import { initScope, type Scope } from "./scope"
import { resolveCallerDiscoveryAccess } from "./permissions"
import { generatePrompt } from "./prompt"
import { readReviewSettings, writeReviewSettings } from "./settings"
import { loadRenames, type RenameQuery } from "./snapshot"

export const name = "review"
export const description = "review changes; use --help for targets, options, and guidance"

export const Plugin = define({
  id: "kilocode.review",
  effect: Effect.fn(function* (ctx) {
    const bus = yield* Bus.Service
    // Probe git remotes and gh auth once, when a review actually needs repository context.
    const env = yield* Effect.cached(initEnv(ctx, bus))
    const reviewStore = createReviewStore()
    const graphStore = createReviewGraphStore()
    const fixGuard = createAutoReviewFixGuard()
    const inbox = yield* Effect.serviceOption(SessionInbox.Service)
    // Coordinates one active review per session across manual /review and /autoreview, allowing cancellation at any
    // stage (scope gathering, ChangeGraph build, or mid-fan-out before later batches allocate sub-agents).
    const controller = createReviewController()
    let emitSettings: (settings: KiloReviewRpc.ReviewSettings) => Effect.Effect<void, unknown> = () => Effect.void
    const publishSettings = (settings: KiloReviewRpc.ReviewSettings) =>
      emitSettings(settings).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Could not emit review settings RPC update", { cause: Cause.pretty(cause) }),
        ),
      )

    yield* ctx.rpc
      .register(KiloReviewRpc.Definition, {
        getGraph: ({ sessionID }) => Effect.succeed(graphStore.get(sessionID)),
        getStatus: ({ sessionID }) => Effect.succeed(controller.getStatus(sessionID)),
        cancel: ({ sessionID }) => controller.cancel(sessionID).pipe(Effect.map((cancelled) => ({ cancelled }))),
        getSettings: () => readReviewSettings(ctx.storage),
        setSettings: (patch) =>
          writeReviewSettings(ctx.storage, patch).pipe(
            Effect.tap(() =>
              patch.autoReviewEnabled === false
                ? controller.cancelByKind("autoreview").pipe(Effect.andThen(fixGuard.retractAll(ctx, inbox)), Effect.asVoid)
                : Effect.void,
            ),
            Effect.tap(publishSettings),
          ),
      })
      .pipe(
        Effect.tap((registration) =>
          Effect.sync(() => {
            graphStore.setEmitter((event) => registration.events.emit("graphUpdated", event).pipe(Effect.asVoid))
            graphStore.setDeltaEmitters({
              batchUpdated: (event) => registration.events.emit("batchUpdated", event).pipe(Effect.asVoid),
              graphCancelled: (event) => registration.events.emit("graphCancelled", event).pipe(Effect.asVoid),
            })
            controller.setEmitter((event) => registration.events.emit("statusUpdated", event).pipe(Effect.asVoid))
            emitSettings = (settings) => registration.events.emit("settingsUpdated", settings).pipe(Effect.asVoid)
          }),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Could not register kilocode.review RPC", { cause: Cause.pretty(cause) }),
        ),
      )

    for (const hookName of ["compaction", "generate", "title"] as const) {
      yield* ctx.session
        .hook(hookName, (draft) => Effect.sync(() => stripUiOnlyReviewMessages(draft)))
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(`Could not register /review ${hookName} context filter`, {
                  cause: Cause.pretty(cause),
                }),
          ),
        )
    }

    if (ctx.tool) {
      yield* ctx.tool
        .transform((editor) => {
          if (!reviewStore.hasRuns()) return
          for (const tool of makeReviewTools(reviewStore)) editor.add(tool)
        })
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Could not register /review structured graph tools", { cause: Cause.pretty(cause) }),
          ),
        )
    }

    yield* ctx.command.transform((editor) =>
      editor.add({
        name,
        description,
        execute: (input) =>
          Effect.gen(function* () {
            const parsed = parseCommand(input.prompt.text)
            if ("reason" in parsed) return yield* Effect.fail(new Error(parsed.reason))
            if (parsed.kind === "help") {
              const text = help()
              yield* bus.publish(SessionEvent.Synthetic, { sessionID: input.sessionID, text, description: text })
              return
            }
            if (parsed.kind === "cancel") {
              const cancelled = yield* controller.cancel(input.sessionID)
              if (!cancelled) {
                yield* publishReviewStatusNotice({
                  bus,
                  sessionID: input.sessionID,
                  description: "No review is currently running for this session.",
                })
              }
              return
            }
            const args = parsed.args
            yield* validateReviewModelOverride(ctx, input.sessionID, args)

            const outcome = yield* controller.run({
              sessionID: input.sessionID,
              kind: "manual",
              work: (handle) =>
                Effect.gen(function* () {
                  yield* publishReviewStatusNotice({
                    bus,
                    sessionID: input.sessionID,
                    description: "Preparing /review: gathering changes...",
                  })
                  // Give the durable notice to the event loop before the slow scope and graph work begins.
                  yield* Effect.yieldNow

                  const resolvedEnv = yield* env
                  const scope = yield* initScope(args, resolvedEnv)
                  const policy = yield* resolvePolicyWithToast(bus, resolvedEnv, scope, args.localPolicy)
                  const patches = "patches" in scope ? scope.patches : undefined
                  const shouldBuildGraph = Boolean(patches && patches.length > 0)
                  const messages = shouldBuildGraph
                    ? yield* ctx.session.context({ sessionID: input.sessionID }).pipe(
                        Effect.catchCause((cause) => {
                          if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
                          return Effect.logWarning("Could not load session history for /review provenance", {
                            sessionID: input.sessionID,
                            cause: Cause.pretty(cause),
                          }).pipe(Effect.as([] as SessionMessage.Info[]))
                        }),
                      )
                    : []
                  const renameQuery = scopeRenameQuery(scope)
                  const [access, renames] = shouldBuildGraph
                    ? yield* Effect.all([
                        resolveCallerDiscoveryAccess(ctx, input.sessionID, resolvedEnv.directory),
                        renameQuery ? loadRenames(resolvedEnv.directory, renameQuery) : Effect.succeed(undefined),
                      ])
                    : [undefined, undefined]
                  const graph = shouldBuildGraph
                    ? yield* buildChangeGraph({
                        patches: patches!,
                        directory: resolvedEnv.directory,
                        sessionDirectory: resolvedEnv.location.directory,
                        access,
                        renames,
                        messages,
                      }).pipe(
                          // The builder wraps promises, so a rejection is a defect that only a cause handler sees.
                          Effect.catchCause((cause) => {
                            if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
                            const message = `Could not build the change graph for /review: ${Cause.pretty(cause)}`
                            return bus
                              .publish(TuiEvent.ToastShow, { message, variant: "error", duration: 10_000 })
                              .pipe(Effect.andThen(Effect.fail(new Error(message))))
                          }),
                        )
                      : undefined
                  const subagentModel = yield* resolvePromptSubagentModel(ctx, input.sessionID, args)
                  const contextTokens = yield* resolveReviewContextTokens(ctx, input.sessionID, subagentModel)
                  const useHarness = policy.kind === "none" && graph !== undefined && graph.stats.totalHunks > 0
                  if (useHarness && typeof ctx.session.create === "function" && typeof ctx.session.wait === "function") {
                    const run = reviewStore.register({
                      graph,
                      batches: packReviewBatches(graph, { contextTokens }),
                      parentSessionID: input.sessionID,
                    })
                    const handled = yield* tryManualHarnessFanOut({ ctx, bus, scope, args, graph, run, graphStore, handle, input }).pipe(
                      Effect.ensuring(Effect.sync(() => run.close())),
                    )
                    if (handled) return
                  } else if (graph && graph.stats.totalHunks > 0) {
                    const reviewId = `preview_${crypto.randomUUID()}`
                    if (!(yield* handle.bindReview(reviewId))) return
                    yield* publishReviewGraphNotice({
                      bus,
                      graphStore,
                      sessionID: input.sessionID,
                      graph,
                      run: { reviewId, batches: packReviewBatches(graph, { contextTokens }) },
                      statusText: `Review graph preview: ${graph.stats.totalFiles} file(s), ${graph.stats.totalHunks} hunk(s)`,
                      preview: true,
                    })
                  }
                  const resolvedParallelism = yield* resolveReviewParallelism(ctx, args.parallelism)
                  const promptParallelism =
                    args.parallelism !== undefined || resolvedParallelism !== MAX_CONCURRENT_BATCHES
                      ? resolvedParallelism
                      : undefined
                  const text = generatePrompt(args, scope, graph, undefined, {
                    parallelism: promptParallelism,
                    subagentModel,
                    inheritModel: args.inheritModel,
                    contextTokens,
                    disableDelegation: useHarness,
                    policy,
                  })

                  yield* ctx.session
                    .prompt({
                      ...input.prompt,
                      sessionID: input.sessionID,
                      text,
                      metadata: KiloPromptInjected.command(name, input.prompt.text),
                      delivery: input.delivery,
                    })
                    .pipe(Effect.asVoid)
                }),
            })

            if (outcome.kind === "busy") {
              yield* publishReviewStatusNotice({
                bus,
                sessionID: input.sessionID,
                description:
                  "A /review is already running for this session. Run /review --cancel or press Esc to cancel it.",
              })
              return
            }
            if (outcome.kind === "cancelled") {
              if (outcome.reviewId) {
                reviewStore.get(outcome.reviewId)?.close()
                yield* graphStore.markCancelled({ sessionID: input.sessionID, reviewId: outcome.reviewId })
              }
              yield* publishReviewStatusNotice({
                bus,
                sessionID: input.sessionID,
                description: "Review cancelled.",
              })
            }
          }),
      }),
    )
    yield* registerAutoReview({
      ctx,
      bus,
      env,
      reviewStore,
      graphStore,
      controller,
      fixGuard,
      onSettingsChanged: publishSettings,
    })
  }),
})

/**
 * Summons the top-level agent after the harness returns usable results (or publishes a zero-token clean report).
 * A failed attempt falls back to inline review without reusing the run or delegating to unrestricted workers.
 */
const tryManualHarnessFanOut = Effect.fn("KiloReview.tryManualHarnessFanOut")(function* (params: {
  readonly ctx: Context
  readonly bus: Bus.Interface
  readonly scope: Scope
  readonly args: Args
  readonly graph: ChangeGraph
  readonly run: ReviewRun
  readonly graphStore: ReviewGraphStore
  readonly handle: ActiveReviewHandle
  readonly input: CommandInvocation
}) {
  const { ctx, bus, scope, args, graph, run, graphStore, handle, input } = params
  const statusText = `Running /review: ${graph.stats.totalFiles} file(s), ${graph.stats.totalHunks} hunk(s) across ${run.batches.length} batch(es)...`
  // Register reviewId on the controller before publishing to graphStore so cancellation can never leave a pending graph orphaned.
  const started = yield* handle.setRunning({ reviewId: run.reviewId, totalBatches: run.batches.length })
  if (!started) return true
  yield* publishReviewGraphNotice({
    bus,
    graphStore,
    sessionID: input.sessionID,
    run,
    graph,
    statusText,
  })
  const summary = yield* runHarnessBatchFanOut({
    ctx,
    bus,
    graphStore,
    parentSessionID: input.sessionID,
    run,
    scope,
    concurrency: args.parallelism,
    model: args.model,
    variant: args.variant,
    inheritModel: args.inheritModel,
    guidance: args.guidance,
    onBatchDone: handle.markBatchCompleted,
  })
  if (summary.delegationDenied) {
    const description = "Review: sub-agent delegation not permitted; reviewing inline"
    yield* publishNotice(
      bus,
      input.sessionID,
      `${description}. Continuing with an inline review without spawning sub-agents.`,
      description,
    )
    return false
  }
  if (summary.submittedBatches.length === 0) {
    const description = `Review: no results (0/${run.batches.length} batch(es))`
    yield* publishNotice(
      bus,
      input.sessionID,
      `${description}. The harness produced no usable submissions; continuing with an inline review.`,
      description,
    )
    return false
  }

  const unindexed = unindexedFiles(scope, graph)
  if (
    summary.findings.length === 0 &&
    unindexed.length === 0 &&
    summary.missingBatches.length === 0 &&
    summary.incompleteBatches.length === 0
  ) {
    const report = formatCleanApprovalReport({ scope, summary })
    yield* bus.publish(SessionEvent.Synthetic, {
      sessionID: input.sessionID,
      text: report,
      description: "Review: APPROVE (0 issues)",
    })
    return true
  }

  const synthesis = formatManualReviewSynthesisPrompt({
    scope,
    graph,
    summary,
    unindexed,
    guidance: args.guidance,
  })
  yield* ctx.session
    .prompt({
      ...input.prompt,
      sessionID: input.sessionID,
      text: synthesis,
      metadata: KiloPromptInjected.command(name, input.prompt.text),
      delivery: input.delivery,
    })
    .pipe(Effect.asVoid)
  return true
})

const resolvePromptSubagentModel = Effect.fn("KiloReview.resolvePromptSubagentModel")(function* (
  ctx: Context,
  sessionID: SessionID,
  args: Args,
) {
  if (args.model || args.variant || args.inheritModel) {
    return yield* resolveReviewModel(ctx, sessionID, false, {
      model: args.model,
      variant: args.variant,
      inheritModel: args.inheritModel,
    })
  }
  if (!(yield* hasConfiguredReviewModel(ctx))) return undefined
  return yield* resolveReviewModel(ctx, sessionID, false)
})

function resolvePolicyWithToast(
  bus: Bus.Interface,
  resolvedEnv: { readonly directory: string; readonly githubRepos?: ReadonlySet<string> },
  scope: Scope,
  localPolicy: boolean | undefined,
) {
  return Effect.gen(function* () {
    const policy = yield* resolvePolicySource({
      directory: resolvedEnv.directory,
      scope,
      githubRepos: resolvedEnv.githubRepos,
      localPolicy,
    })
    if (policy.kind === "none" && policy.reason) {
      yield* bus.publish(TuiEvent.ToastShow, {
        message: policy.reason,
        variant: "warning",
        duration: 10_000,
      })
    }
    return policy
  })
}

function scopeRenameQuery(scope: Scope): RenameQuery | undefined {
  switch (scope.target) {
    case "uncommitted":
      return { mode: "working" }
    case "staged":
      return { mode: "staged" }
    case "branch":
    case "worktree":
      return { mode: "branch", base: scope.base.ref }
    case "commit":
      return { mode: "commit", ref: scope.ref }
    case "unpushed":
    case "pull-request":
    case "pull-request-local":
      return undefined
  }
}
