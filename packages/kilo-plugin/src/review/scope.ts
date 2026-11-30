import type { FileDiff } from "@opencode/schema/file-diff"
import type { Vcs } from "@opencode/schema/vcs"
import type { Target } from "./args"

export type Size = {
  readonly lines: number
  readonly files: number
  readonly tier: "small" | "medium" | "large"
}

/** The ref a branch or worktree review compares against, and where it came from. */
export type Base = {
  readonly ref: string
  readonly source: "reflog" | "default" | "argument" | "worktree"
}

type Changes = {
  readonly files: readonly Vcs.FileStatus[]
  readonly size: Size
  /** The diff `ctx.vcs` produced, so the prompt can carry it and the model needs no shell to read it. */
  readonly patches?: readonly FileDiff.Info[]
}

type Diverged = { readonly branch: string; readonly base: Base } & Changes

/** One code review that can run: what to review and how big it is. */
export type Scope =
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

type ScopeInput = {
  readonly info: Vcs.Info
  readonly status: readonly Vcs.FileStatus[]
  /** The base for a branch or worktree review: the one the user named, the worktree's parent, or the inferred one. */
  readonly base: Base | null
  /** `diff({ mode: "branch", base })`: every change since the merge base with `base`. Undefined when it failed. */
  readonly branchDiff?: readonly FileDiff.Info[]
  /** `diff({ mode: "working" })`, the uncommitted changes with their patches. */
  readonly working?: readonly FileDiff.Info[]
  readonly target?: Target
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
      return uncommitted(input.status, input.working)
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
  if (input.status.length > 0) return uncommitted(input.status, input.working)
  if (!input.info.branch.current || !input.base || !input.branchDiff) return { target: "commit", ref: "HEAD" } as const
  return diverged("branch", input)
}

function uncommitted(files: readonly Vcs.FileStatus[], patches: readonly FileDiff.Info[] | undefined) {
  if (files.length === 0) return { target: "empty" } as const
  return { target: "uncommitted", files, size: size(files), patches } as const
}

function diverged(target: "branch" | "worktree", input: ScopeInput) {
  const current = input.info.branch.current
  if (!current) return { target: "unavailable", reason: `HEAD is detached, so there is no ${target} to review.` } as const
  if (!input.base) {
    return { target: "unavailable", reason: `No base branch was found to compare \`${current}\` against.` } as const
  }
  if (!input.branchDiff) {
    return {
      target: "unavailable",
      reason: `The base ref \`${input.base.ref}\` was not found or has no common history with \`${current}\`.`,
    } as const
  }
  if (input.branchDiff.length === 0) return { target: "empty" } as const
  return {
    target,
    branch: current,
    base: input.base,
    files: input.branchDiff,
    size: size(input.branchDiff),
    patches: input.branchDiff,
  } as const
}

// Small, medium and large decide how many track reviewers the prompt asks the model to spawn.
function size(files: readonly Vcs.FileStatus[]): Size {
  const lines = files.reduce((sum, file) => sum + file.additions + file.deletions, 0)
  const tier = lines < 100 && files.length <= 3 ? "small" : lines > 300 || files.length > 10 ? "large" : "medium"
  return { lines, files: files.length, tier }
}
