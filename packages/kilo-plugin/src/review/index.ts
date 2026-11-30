export * as KiloReview from "./index"

import { define } from "@opencode/plugin/effect/plugin"
import { KiloPromptInjected } from "@opencode/core/kilocode/session/injected"
import path from "node:path"
import { Effect } from "effect"
import type { Vcs } from "@opencode/schema/vcs"
import { resolveArgs, type Target } from "./args"
import { resolveScope, type Base, type Scope } from "./scope"
import { readWorktreeBase } from "./worktree"
import { generatePrompt } from "./prompt"
import { repository, type Repository } from "./repository"

export const name = "review"
export const description =
  "review changes [uncommitted|staged|unpushed|branch [base]|<commit>|<pr>] [quick|deep] [guidance], inferred when omitted"

type Resolved = ReturnType<typeof resolveScope>

function isReview(resolved: Resolved): resolved is Scope {
  return noReview(resolved) === undefined
}

/** Why a resolved scope cannot run, or undefined when it is a review. */
function noReview(resolved: Resolved) {
  switch (resolved.target) {
    case "no-repository":
      return "No repository to review."
    case "empty":
      return "No changes to review."
    case "unavailable":
      return resolved.reason
    case "uncommitted":
    case "branch":
    case "worktree":
    case "commit":
    case "staged":
    case "unpushed":
    case "pull-request":
    case "pull-request-local":
      return undefined
    default: {
      const _: never = resolved
      throw new Error(`Unhandled review target: ${JSON.stringify(_)}`)
    }
  }
}

// The command registry keeps the last definition of a name. This plugin runs after the built-in plugins and before the
// config plugins, so it replaces the built-in `review`, and a config-defined `review` still replaces it.
export const Plugin = define({
  id: "kilocode.review",
  effect: Effect.fn(function* (ctx) {
    // The user's base, the worktree's recorded parent, or the inferred base. A failed lookup is a normal state.
    const reviewBase = (target: Target | undefined, state: Repository, visible: string | undefined) =>
      Effect.gen(function* () {
        if (target?.kind === "branch" && target.base) return { ref: target.base, source: "argument" } satisfies Base
        if (target?.kind === "worktree") {
          const recorded = yield* readWorktreeBase(ctx.location.project.directory)
          if ("reason" in recorded) return recorded
          return { ref: recorded.ref, source: "worktree" } satisfies Base
        }
        const pr = state.pullRequest
        if (!target && visible === undefined && pr?.baseRef && pr.localBase === pr.head) {
          return { ref: pr.baseRef, source: "pull-request" } satisfies Base
        }
        const inferred = yield* ctx.vcs.base().pipe(
          Effect.map((result) => result.data),
          Effect.orElseSucceed(() => null),
        )
        return inferred ? ({ ref: inferred.ref, source: inferred.source } satisfies Base) : null
      })

    // Reads only what the target needs. `ctx.vcs` lists only the session's directory, so from a subdirectory its view
    // may be partial; the host ignores the VCS `location` argument, so the review marks the view partial (`visible`)
    // instead of widening it.
    const gather = (target: Target | undefined, info: Vcs.Info) =>
      Effect.gen(function* () {
        const subdirectory = path.relative(ctx.location.project.directory, ctx.location.directory)
        const visible = subdirectory === "" ? undefined : subdirectory
        const status = !target || target.kind === "uncommitted" ? (yield* ctx.vcs.status()).data : []
        const state = yield* repository(
          ctx.location.project.directory,
          process.env.PATH,
          !target && visible === undefined && status.length === 0 && !!info.branch.current,
        )
        const branch =
          target?.kind === "branch" || target?.kind === "worktree" || (!target && status.length === 0 && !!info.branch.current)
        const base = branch ? yield* reviewBase(target, state, visible) : null
        if (base && "reason" in base) return yield* Effect.fail(new Error(base.reason))
        // `branch` mode diffs the merge base against the working tree, so a branch review includes work in progress.
        const branchDiff = branch && base && info.branch.current ? yield* diff({ mode: "branch", base: base.ref }) : undefined
        const working = status.length > 0 && !visible ? yield* diff({ mode: "working" }) : undefined
        return { info, status, base, branchDiff, working, visible, target, repository: state }
      })
    const diff = (input: Parameters<typeof ctx.vcs.diff>[0]) =>
      ctx.vcs.diff(input).pipe(
        Effect.map((result) => result.data),
        Effect.orElseSucceed(() => undefined),
      )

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
            const gathered = yield* gather(args.target, info)
            const scope = resolveScope(gathered)
            if (!isReview(scope)) return yield* Effect.fail(new Error(noReview(scope) ?? "Nothing to review."))

            const text = generatePrompt(scope, args, gathered.repository)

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
