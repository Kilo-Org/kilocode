export * as KiloReview from "./index"

import { define } from "@opencode/plugin/effect/plugin"
import { KiloPromptInjected } from "@opencode/core/kilocode/session/injected"
import { Bus } from "@opencode/core/bus"
import { SessionEvent } from "@opencode/schema/session-event"
import type { SessionMessage } from "@opencode/schema/session-message"
import { TuiEvent } from "@opencode/schema/tui-event"
import { Cause, Effect } from "effect"
import { help, parseArgs } from "./args"
import { registerAutoReview } from "./autoreview"
import { initEnv } from "./env"
import { buildChangeGraph } from "./graph"
import { packReviewBatches } from "./graph-format"
import { createReviewStore, makeReviewTools } from "./graph-tools"
import { initScope } from "./scope"
import { generatePrompt } from "./prompt"

export const name = "review"
export const description = "review changes; use --help for targets, effort, and guidance"

export const Plugin = define({
  id: "kilocode.review",
  effect: Effect.fn(function* (ctx) {
    const bus = yield* Bus.Service
    const env = yield* initEnv(ctx, bus)
    const reviewStore = createReviewStore()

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
            if (input.prompt.text.trim() === "--help") {
              const text = help()
              yield* bus.publish(SessionEvent.Synthetic, { sessionID: input.sessionID, text, description: text })
              return
            }
            const refs = yield* ctx.vcs.branch.list().pipe(
              Effect.map((result) => new Set(result.data)),
              Effect.orElseSucceed(() => new Set<string>()),
            )
            const args = parseArgs(input.prompt.text, refs)
            if ("reason" in args) return yield* Effect.fail(new Error(args.reason))
            const scope = yield* initScope(args, env)
            const patches = "patches" in scope ? scope.patches : undefined
            const shouldBuildGraph = args.effort !== "quick" && Boolean(patches && patches.length > 0)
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
            const graph = shouldBuildGraph
              ? yield* buildChangeGraph({ patches: patches!, directory: env.directory, messages }).pipe(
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
            const run =
              graph && graph.stats.totalHunks > 0
                ? reviewStore.register({ graph, batches: packReviewBatches(graph) })
                : undefined
            if (run && ctx.tool) {
              yield* ctx.tool.reload().pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.interrupt
                    : Effect.logWarning("Could not reload /review structured graph tools", { cause: Cause.pretty(cause) }),
                ),
              )
            }
            const text = generatePrompt(args, scope, graph, run?.reviewId)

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
      }),
    )
    yield* registerAutoReview({ ctx, bus, env, reviewStore })
  }),
})
