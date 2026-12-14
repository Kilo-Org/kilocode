import type { FileDiff } from "@opencode/schema/file-diff"
import type { Vcs } from "@opencode/schema/vcs"
import path from "node:path"
import { Effect } from "effect"
import type { Args, Target } from "./args"
import type { Env, VcsHandle } from "./env"
import { loadLocal, loadPullRequest, loadSplit } from "./snapshot"
import { readWorktreeBase } from "./worktree"

export type Size = {
  readonly lines: number
  readonly files: number
  readonly tier: "small" | "medium" | "large"
}

/** The PR as the harness sees it, with the local anchors computed from the repository. */
export type PullRequest = {
  readonly number: number
  readonly base: string
  readonly url: string
  readonly head: string
  readonly localHead?: string
  readonly localBase?: string
  readonly baseRef?: string
}

/** Repository context rendered into the prompt. Carried by `Scope` so the prompt takes no other argument. */
export type ScopeContext = {
  readonly upstream?: string | null
  readonly ahead?: number
  readonly behind?: number
  readonly pullRequest?: PullRequest
}

/** The ref a branch or worktree review compares against, and where it came from. */
export type Base = {
  readonly ref: string
  readonly source: "reflog" | "default" | "argument" | "worktree" | "pull-request"
}

type Changes = {
  readonly files: readonly Vcs.FileStatus[]
  readonly size: Size
  /** The diff `ctx.vcs` produced, so the prompt can carry it and the model needs no shell to read it. */
  readonly patches?: readonly FileDiff.Info[]
  /**
   * Set when the session is in a subdirectory: `ctx.vcs` only sees that directory, so `files` and `size` may be
   * partial and the model reads the complete diff from the worktree root.
   */
  readonly visible?: string
  /** Files with both staged and unstaged changes, read separately because their net patch can hide the staged edit. */
  readonly split?: readonly string[]
}

type Diverged = { readonly branch: string; readonly base: Base } & Changes

/** One code review that can run: what to review and how big it is. */
type ScopeBody =
  /** Staged, unstaged and untracked changes. */
  | ({ readonly target: "uncommitted" } & Changes)
  /** Every change on the branch since it left `base`, committed or not. */
  | ({ readonly target: "branch" } & Diverged)
  /** Every change in an Agent Manager worktree since it left its recorded parent branch, committed or not. */
  | ({ readonly target: "worktree" } & Diverged)
  /** One commit: `HEAD` when no base is known, or the commit the user named. */
  | { readonly target: "commit"; readonly ref: string }
  /** Only the staged changes. Requested explicitly; the model reads the diff, since `ctx.vcs` has no staged view. */
  | { readonly target: "staged" }
  /** Local commits not yet pushed. Requested explicitly; the model reads the diff, since `ctx.vcs` has no upstream. */
  | { readonly target: "unpushed" }
  /** A GitHub pull request. Requested explicitly; the model reads it with `gh`. */
  | { readonly target: "pull-request"; readonly ref: string }
  | { readonly target: "pull-request-local"; readonly ref: string; readonly head: string; readonly localBase: string }

/** A resolved review plus the repository context the prompt renders. */
export type Scope = ScopeBody & { readonly context?: ScopeContext }

type ScopeInput = {
  readonly info: Vcs.Info
  readonly status: readonly Vcs.FileStatus[]
  /** The base for a branch or worktree review: the one the user named, the worktree's parent, or the inferred one. */
  readonly base: Base | null
  /** `diff({ mode: "branch", base })`: every change since the merge base with `base`. Undefined when it failed. */
  readonly branchDiff?: readonly FileDiff.Info[]
  /** `diff({ mode: "working" })`, the uncommitted changes with their patches. */
  readonly working?: readonly FileDiff.Info[]
  /** Files with both staged and unstaged changes; undefined when Git could not be read. */
  readonly split?: readonly string[]
  /** The session's subdirectory, relative to the worktree root, when `ctx.vcs` sees only that part of the checkout. */
  readonly visible?: string
  readonly target?: Target
  /** The repository context gathered for this review; its `pullRequest` drives PR inference. */
  readonly context?: ScopeContext
}

/**
 * Without a requested target, uncommitted work wins, because it is what the user is iterating on.
 *
 * A clean branch with commits since its base, is a branch review.
 *
 * On the default branch, the base is its remote ref, so the same rule reviews unpushed commits.
 *
 * Without a base (detached HEAD, a branch whose origin is unknown), the latest commit is reviewed instead.
 *
 * A requested target the repository cannot satisfy is `unavailable`, never silently replaced by another one. A requested
 * target the harness cannot resolve (staged, unpushed, pull request) still runs: the model gathers its diff.
 *
 * From a subdirectory (`visible`), an empty view is not evidence of an empty checkout: the review runs and the model
 * reads the diff from the worktree root.
 */
export function resolveScope(
  input: ScopeInput,
):
  | Scope
  | { readonly target: "no-repository" }
  | { readonly target: "empty" }
  | { readonly target: "unavailable"; readonly reason: string } {
  if (!input.info.provider) return { target: "no-repository" }
  switch (input.target?.kind) {
    case "commit":
    case "pull-request":
      return { target: input.target.kind, ref: input.target.ref }
    case "staged":
    case "unpushed":
      return { target: input.target.kind }
    case "uncommitted":
      return uncommitted(input)
    case "branch":
    case "worktree":
      return diverged(input.target.kind, input)
    case undefined:
      return infer(input)
    default: {
      const _: never = input.target
      throw new Error(`Unhandled review target: ${JSON.stringify(_)}`)
    }
  }
}

function infer(input: ScopeInput) {
  if (input.status.length > 0) return uncommitted(input)
  const pr = input.visible === undefined && input.info.branch.current ? inferredPullRequest(input) : undefined
  if (pr) return pr
  const hasBranch = !!input.info.branch.current && !!input.base && !!input.branchDiff
  // From a subdirectory a clean view may hide changes elsewhere. A branch review read from the root covers both its
  // commits and any work in progress there; without a branch, the working tree is the best guess.
  if (hasBranch && ((input.branchDiff?.length ?? 0) > 0 || input.visible !== undefined))
    return diverged("branch", input)
  if (input.visible !== undefined) return uncommitted(input)
  if (!hasBranch) return { target: "commit", ref: "HEAD" } as const
  return diverged("branch", input)
}

function inferredPullRequest(input: ScopeInput) {
  const pr = input.context?.pullRequest
  if (!pr) return undefined
  if (
    pr.localHead === pr.head &&
    pr.baseRef &&
    pr.localBase === pr.head &&
    input.base?.source === "pull-request" &&
    input.branchDiff
  ) {
    return diverged("branch", input)
  }
  if (pr.localHead && (pr.localHead === pr.head || pr.localHead === pr.localBase)) {
    return { target: "pull-request", ref: pr.url } as const
  }
  if (pr.localHead && pr.localBase) {
    return { target: "pull-request-local", ref: pr.url, head: pr.head, localBase: pr.localBase } as const
  }
  return {
    target: "unavailable",
    reason:
      "The current pull request was found, but its head cannot be compared with local commits. Fetch the PR head or review the PR explicitly.",
  } as const
}

function uncommitted(input: ScopeInput) {
  if (input.visible !== undefined) {
    return { target: "uncommitted", files: input.status, size: size(input.status), visible: input.visible } as const
  }
  if (input.status.length === 0) return { target: "empty" } as const
  const changes = { target: "uncommitted", files: input.status, size: size(input.status) } as const
  // The net patch is only the whole change when no file is split between the index and the working tree.
  if (input.split?.length === 0) return { ...changes, patches: input.working }
  return input.split ? { ...changes, split: input.split } : changes
}

function diverged(target: "branch" | "worktree", input: ScopeInput) {
  const current = input.info.branch.current
  if (!current)
    return { target: "unavailable", reason: `HEAD is detached, so there is no ${target} to review.` } as const
  if (!input.base) {
    return { target: "unavailable", reason: `No base branch was found to compare \`${current}\` against.` } as const
  }
  if (!input.branchDiff) {
    return {
      target: "unavailable",
      reason: `The base ref \`${input.base.ref}\` was not found or has no common history with \`${current}\`.`,
    } as const
  }
  const changes =
    input.visible !== undefined
      ? { files: input.branchDiff, size: size(input.branchDiff), visible: input.visible }
      : { files: input.branchDiff, size: size(input.branchDiff), patches: input.branchDiff }
  if (input.branchDiff.length === 0 && input.visible === undefined) return { target: "empty" } as const
  return { target, branch: current, base: input.base, ...changes } as const
}

// Small, medium and large decide how many track reviewers to spawn.
export function size(files: readonly Vcs.FileStatus[]): Size {
  const lines = files.reduce((sum, file) => sum + file.additions + file.deletions, 0)
  const tier = lines < 100 && files.length <= 3 ? "small" : lines > 300 || files.length > 10 ? "large" : "medium"
  return { lines, files: files.length, tier }
}

const PR_REQUIRED = "GitHub CLI (`gh`) with an authenticated account is required to review a pull request."

/** From a clean, full view with no requested target, the open PR is worth looking up. */
function shouldInfer(target: Target | undefined, visible: string | undefined, changes: number, info: Vcs.Info) {
  return !target && visible === undefined && changes === 0 && !!info.branch.current
}

/** The session's subdirectory relative to the worktree root, when `ctx.vcs` sees only that part of the checkout. */
function visiblePath(location: Env["location"]) {
  const relative = path.relative(location.project.directory, location.directory)
  // Git pathspecs and the prompt use `/`; `path.relative` returns `\` on Windows.
  return relative === "" ? undefined : relative.split(path.sep).join("/")
}

const diff = (vcs: VcsHandle, input: Parameters<VcsHandle["diff"]>[0]) =>
  vcs.diff(input).pipe(
    Effect.map((result) => result.data),
    Effect.orElseSucceed(() => undefined),
  )

// The user's base, the worktree's recorded parent, the inferred PR base, or the repository's inferred base.
const reviewBase = (
  env: Env,
  info: Vcs.Info,
  target: Target | undefined,
  context: ScopeContext,
  visible: string | undefined,
): Effect.Effect<Base | { readonly reason: string } | null> =>
  Effect.gen(function* () {
    if (target?.kind === "branch" && target.base) return { ref: target.base, source: "argument" } satisfies Base
    if (target?.kind === "worktree") {
      const recorded = yield* readWorktreeBase(env.directory)
      if ("reason" in recorded) return recorded
      return { ref: recorded.ref, source: "worktree" } satisfies Base
    }
    const pr = context.pullRequest
    if (!target && visible === undefined && pr?.baseRef && pr.localBase === pr.head) {
      return { ref: pr.baseRef, source: "pull-request" } satisfies Base
    }
    const inferred = yield* env.vcs.base().pipe(
      Effect.map((result) => result.data),
      Effect.orElseSucceed(() => null),
    )
    if (inferred) return { ref: inferred.ref, source: inferred.source } satisfies Base
    // A branch cut from `HEAD` has no named reflog origin; for an explicit `branch` review, fall back to the default
    // branch. The branch diff then verifies it. Inferred reviews keep failing over to `HEAD` instead.
    const fallback = info.branch.default
    if (target?.kind === "branch" && fallback && fallback !== info.branch.current) {
      return { ref: fallback, source: "default" } satisfies Base
    }
    return null
  })

/** Why a resolved scope cannot run, or undefined when it is a review. */
function rejection(resolved: ReturnType<typeof resolveScope>): string | undefined {
  switch (resolved.target) {
    case "no-repository":
      return "No repository to review."
    case "empty":
      return "No changes to review."
    case "unavailable":
      return resolved.reason
    default:
      return undefined
  }
}

const needsBase = (target: Target | undefined, changes: number, info: Vcs.Info) =>
  target?.kind === "branch" || target?.kind === "worktree" || (!target && changes === 0 && !!info.branch.current)

// Reads only what the target needs; this conditional order is the contract (see review-diff-selection.test.ts).
const gather = Effect.fn("KiloReview.gather")(function* (args: Args, env: Env, info: Vcs.Info) {
  const status = !args.target || args.target.kind === "uncommitted" ? (yield* env.vcs.status()).data : []
  const visible = visiblePath(env.location)
  const local = yield* loadLocal(env.directory)
  const pullRequest =
    env.remote !== undefined && shouldInfer(args.target, visible, status.length, info)
      ? yield* loadPullRequest(env.remote, env.directory)
      : undefined
  const context: ScopeContext = { ...local, ...(pullRequest ? { pullRequest } : {}) }
  return { status, visible, context }
})

type Gathered = {
  readonly status: ReadonlyArray<Vcs.FileStatus>
  readonly visible: string | undefined
  readonly context: ScopeContext
}

const loadDiffs = Effect.fn("KiloReview.loadDiffs")(function* (
  args: Args,
  env: Env,
  info: Vcs.Info,
  gathered: Gathered,
) {
  const branch = needsBase(args.target, gathered.status.length, info)
  const base = branch ? yield* reviewBase(env, info, args.target, gathered.context, gathered.visible) : null
  if (base && "reason" in base) return yield* Effect.fail(new Error(base.reason))
  // `branch` mode diffs the merge base against the working tree, so a branch review includes work in progress.
  const branchDiff =
    branch && base && info.branch.current ? yield* diff(env.vcs, { mode: "branch", base: base.ref }) : undefined
  const uncommitted = gathered.status.length > 0 && !gathered.visible
  const split = uncommitted ? yield* loadSplit(env.directory) : undefined
  // A split review never inlines the net patch, so only read it when it can be used.
  const working = uncommitted && split?.length === 0 ? yield* diff(env.vcs, { mode: "working" }) : undefined
  return { base, branchDiff, working, split }
})

/** The resolved review for this invocation: gathers what the target needs, then resolves it or fails. */
export const initScope = Effect.fn("KiloReview.initScope")(function* (args: Args, env: Env) {
  const info = (yield* env.vcs.get()).data
  if (!info.provider) return yield* Effect.fail(new Error("No repository to review."))

  const gathered = yield* gather(args, env, info)
  const { base, branchDiff, working, split } = yield* loadDiffs(args, env, info, gathered)

  if (args.target?.kind === "pull-request" && env.remote === undefined)
    return yield* Effect.fail(new Error(PR_REQUIRED))

  const resolved = resolveScope({
    info,
    status: gathered.status,
    base,
    branchDiff,
    working,
    split,
    visible: gathered.visible,
    target: args.target,
    context: gathered.context,
  })
  const reason = rejection(resolved)
  if (reason !== undefined) return yield* Effect.fail(new Error(reason))
  return { ...resolved, context: gathered.context } as Scope
})
