export * as KiloReview from "./index"

import { define } from "@opencode/plugin/effect/plugin"
import { KiloPromptInjected } from "@opencode/core/kilocode/session/injected"
import { Effect } from "effect"
import { resolveArgs, type Target } from "./args"
import { resolveScope, type Base } from "./scope"
import { readWorktreeBase } from "./worktree"
import { generatePrompt } from "./prompt"

export const name = "review"
export const description =
  "review changes [uncommitted|staged|unpushed|branch [base]|<commit>|<pr>] [quick|deep] [guidance], inferred when omitted"

// The command registry keeps the last definition of a name. This plugin runs after the built-in plugins and before the
// config plugins, so it replaces the built-in `review`, and a config-defined `review` still replaces it.
export const Plugin = define({
  id: "kilocode.review",
  effect: Effect.fn(function* (ctx) {
    // The user's base, the worktree's recorded parent, or the inferred base. A failed lookup is a normal state.
    const reviewBase = (target: Target | undefined) =>
      Effect.gen(function* () {
        if (target?.kind === "branch" && target.base) return { ref: target.base, source: "argument" } satisfies Base
        if (target?.kind === "worktree") {
          const recorded = yield* readWorktreeBase(ctx.location.directory)
          if ("reason" in recorded) return recorded
          return { ref: recorded.ref, source: "worktree" } satisfies Base
        }
        const inferred = yield* ctx.vcs.base().pipe(
          Effect.map((result) => result.data),
          Effect.orElseSucceed(() => null),
        )
        return inferred ? ({ ref: inferred.ref, source: inferred.source } satisfies Base) : null
      })

    yield* ctx.command.transform((editor) =>
      editor.add({
        name,
        description,
        execute: (input) =>
          Effect.gen(function* () {
            const info = (yield* ctx.vcs.get()).data
            if (!info.provider) return yield* Effect.fail(new Error("No repository to review."))
            const refs = yield* ctx.vcs.branch.list().pipe(
              Effect.map((result) => new Set(result.data)),
              Effect.orElseSucceed(() => new Set<string>()),
            )
            const args = yield* resolveArgs(
              {
                text: (prompt) => ctx.experimental.generate.text({ prompt }).pipe(Effect.map((result) => result.text)),
              },
              input.prompt.text,
              refs,
            )
            const status = (yield* ctx.vcs.status()).data
            const base = yield* reviewBase(args.target)
            if (base && "reason" in base) return yield* Effect.fail(new Error(base.reason))
            // `branch` mode diffs the merge base against the working tree, so a branch review includes work in progress.
            const branchDiff = base
              ? yield* ctx.vcs.diff({ mode: "branch", base: base.ref }).pipe(
                  Effect.map((result) => result.data),
                  Effect.orElseSucceed(() => undefined),
                )
              : undefined
            const working =
              status.length > 0
                ? yield* ctx.vcs.diff({ mode: "working" }).pipe(
                    Effect.map((result) => result.data),
                    Effect.orElseSucceed(() => undefined),
                  )
                : undefined

            const scope = resolveScope({ info, status, base, branchDiff, working, target: args.target })
            switch (scope.target) {
              case "no-repository":
                return yield* Effect.fail(new Error("No repository to review."))
              case "empty":
                return yield* Effect.fail(new Error("No changes to review."))
              case "unavailable":
                return yield* Effect.fail(new Error(scope.reason))
              case "uncommitted":
              case "branch":
              case "worktree":
              case "commit":
              case "staged":
              case "unpushed":
              case "pull-request":
                break
              default: {
                const _: never = scope
                throw new Error(`Unhandled review target: ${JSON.stringify(_)}`)
              }
            }

            const text = generatePrompt(scope, args)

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
  }),
})
