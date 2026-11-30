export * as KiloReview from "./index"

import { define } from "@opencode/plugin/effect/plugin"
import { KiloPromptInjected } from "@opencode/core/kilocode/session/injected"
import { Bus } from "@opencode/core/bus"
import { SessionEvent } from "@opencode/schema/session-event"
import path from "node:path"
import { Effect } from "effect"
import type { Vcs } from "@opencode/schema/vcs"
import { help, resolveArgs, type Target } from "./args"
import { resolveScope, type Base, type Scope } from "./scope"
import { readWorktreeBase } from "./worktree"
import { generatePrompt } from "./prompt"
import { ghStatus, repository, type Repository } from "./repository"

export const name = "review"
export const description = "review changes; --help for options"

type Resolved = ReturnType<typeof resolveScope>

function shouldInfer(target: Target | undefined, visible: string | undefined, changes: number, info: Vcs.Info) {
  return !target && visible === undefined && changes === 0 && !!info.branch.current
}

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
    const bus = yield* Bus.Service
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
    const gather = (target: Target | undefined, info: Vcs.Info, ghAvailable: boolean) =>
      Effect.gen(function* () {
        const subdirectory = path.relative(ctx.location.project.directory, ctx.location.directory)
        const visible = subdirectory === "" ? undefined : subdirectory
        const status = !target || target.kind === "uncommitted" ? (yield* ctx.vcs.status()).data : []
        const state = yield* repository(
          ctx.location.project.directory,
          process.env.PATH,
          ghAvailable && shouldInfer(target, visible, status.length, info),
        )
        const branch =
          target?.kind === "branch" ||
          target?.kind === "worktree" ||
          (!target && status.length === 0 && !!info.branch.current)
        const base = branch ? yield* reviewBase(target, state, visible) : null
        if (base && "reason" in base) return yield* Effect.fail(new Error(base.reason))
        // `branch` mode diffs the merge base against the working tree, so a branch review includes work in progress.
        const branchDiff =
          branch && base && info.branch.current ? yield* diff({ mode: "branch", base: base.ref }) : undefined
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
            if (input.prompt.text.trim() === "--help") {
              const text = help()
              yield* bus.publish(SessionEvent.Synthetic, { sessionID: input.sessionID, text, description: text })
              return
            }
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
            const gh = yield* ghStatus(
              ctx.location.project.directory,
              process.env.PATH,
              args.target?.kind === "pull-request" ? args.target.ref : undefined,
            )
            if (gh.status === "unauthenticated") {
              const text = `GitHub CLI is not authenticated for ${gh.host}; run gh auth login --hostname ${gh.host}. GitHub review context is unavailable.`
              yield* bus.publish(SessionEvent.Synthetic, { sessionID: input.sessionID, text, description: text })
            }
            const gathered = yield* gather(args.target, info, gh.status === "authenticated")
            const scope = resolveScope(gathered)
            if (!isReview(scope)) return yield* Effect.fail(new Error(noReview(scope) ?? "Nothing to review."))
            if (scope.target === "pull-request" || scope.target === "pull-request-local") {
              if (gh.status === "missing")
                return yield* Effect.fail(new Error("GitHub CLI (gh) is required to review a pull request."))
              if (gh.status === "unauthenticated")
                return yield* Effect.fail(
                  new Error(`GitHub CLI authentication for ${gh.host} is required to review a pull request.`),
                )
            }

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
