import type { FileDiff } from "@opencode/schema/file-diff"
import type { Vcs } from "@opencode/schema/vcs"

/** What `/review` reviews, with the data narrowed while choosing it. */
export type Scope =
  /** No VCS provider is active, so the model has nothing to diff. */
  | { readonly kind: "no-repository" }
  /** Staged, unstaged and untracked changes. */
  | { readonly kind: "uncommitted"; readonly files: readonly Vcs.FileStatus[] }
  /** The commits since the branch left `base`. */
  | {
      readonly kind: "branch"
      readonly branch: string
      readonly base: Vcs.Base
      readonly files: readonly FileDiff.Info[]
    }
  /** The latest commit, when no base is known to compare a branch against. */
  | { readonly kind: "commit"; readonly branch?: string }
  /** Clean tree and no commits since the base. */
  | { readonly kind: "empty"; readonly branch?: string }

/**
 * Uncommitted work wins, because it is what the user is iterating on. A clean branch with commits since its base is
 * a branch review. On the default branch, the base is its remote ref, so the same rule reviews unpushed commits.
 * Without a base (detached HEAD, a branch whose origin is unknown), the latest commit is reviewed instead.
 */
export function resolveScope(input: {
  info: Vcs.Info
  status: readonly Vcs.FileStatus[]
  base: Vcs.Base | null
  committed?: readonly FileDiff.Info[]
}): Scope {
  if (!input.info.provider) return { kind: "no-repository" }
  if (input.status.length > 0) return { kind: "uncommitted", files: input.status }

  const branch = input.info.branch.current
  if (!branch || !input.base) return { kind: "commit", branch }
  if (input.committed && input.committed.length > 0) {
    return { kind: "branch", branch, base: input.base, files: input.committed }
  }
  return { kind: "empty", branch }
}
