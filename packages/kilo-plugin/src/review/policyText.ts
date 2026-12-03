import fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { githubPullRequestRepo } from "./github"
import type { Scope } from "./scope"

const FILE = "REVIEW.md"

/**
 * Whether the repository has a usable `REVIEW.md` at the worktree root for the model to read via the `read` tool.
 *
 * Returns `false` when the file is missing, empty, not a regular file (including symlinks, directories, and named
 * pipes), or when the target is an explicit cross-repository GitHub PR URL.
 */
export const hasPolicyFile = Effect.fn("KiloReview.hasPolicyFile")(function* (input: {
  readonly directory: string
  readonly scope?: Scope
  readonly githubRepos?: ReadonlySet<string>
}) {
  if (input.scope && isCrossRepoPullRequest(input.scope, input.githubRepos ?? new Set())) return false
  return yield* Effect.promise(async () => {
    const stat = await fs.lstat(path.join(input.directory, FILE)).catch(() => undefined)
    return stat !== undefined && stat.isFile() && stat.size > 0
  })
})

function isCrossRepoPullRequest(scope: Scope, githubRepos: ReadonlySet<string>): boolean {
  if (scope.target !== "pull-request") return false
  // An inferred PR belongs to the current checkout (including fork PRs targeting an upstream base repo).
  if (scope.context?.pullRequest?.url === scope.ref) return false
  const repo = githubPullRequestRepo(scope.ref)
  return repo !== undefined && !githubRepos.has(repo)
}
