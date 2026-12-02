import { Effect } from "effect"
import { run } from "./exec"
import type { Github, PullRequest as RawPullRequest } from "./github"
import type { PullRequest } from "./scope"

/** Local git context that needs no provider: the upstream ref and how far HEAD diverges from it. */
export type LocalRepository = {
  readonly upstream: string | null | undefined
  readonly ahead?: number
  readonly behind?: number
}

/** Reads the local upstream/divergence context. Undefined fields mean the read failed; `null` means no upstream. */
export function loadLocal(directory: string, path = process.env.PATH): Effect.Effect<LocalRepository> {
  return Effect.promise(async () => {
    const command = (args: string[]) => run({ directory, path, command: "git", args })
    const branch = await command(["symbolic-ref", "--quiet", "HEAD"])
    const upstream = branch ? await command(["for-each-ref", "--format=%(upstream:short)", branch]) : undefined
    const counts = upstream ? await command(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]) : undefined
    const match = counts?.match(/^(\d+)\s+(\d+)$/)
    return {
      upstream: upstream === "" ? null : upstream,
      ...(match ? { ahead: Number(match[1]), behind: Number(match[2]) } : {}),
    }
  })
}

/**
 * Files with both staged and unstaged changes. Their net working-tree patch can hide the staged edit (staged, then
 * reverted in the working tree), so such a review must read the index and the working tree separately. Undefined when
 * Git cannot be read. `git diff --cached` compares against the empty tree before the first commit, so this needs no HEAD.
 */
export function loadSplit(directory: string, path = process.env.PATH): Effect.Effect<readonly string[] | undefined> {
  return Effect.promise(async () => {
    const names = (args: string[]) =>
      run({
        directory,
        path,
        command: "git",
        args: ["diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", ...args],
      })
    const [staged, unstaged] = await Promise.all([names(["--cached"]), names([])])
    if (staged === undefined || unstaged === undefined) return undefined
    const working = new Set(unstaged.split("\0").filter(Boolean))
    return staged.split("\0").filter((file) => file && working.has(file))
  })
}

/** Fetches the open PR and adds the local anchors that PR inference compares against. */
export function loadPullRequest(
  remote: Github,
  directory: string,
  path = process.env.PATH,
): Effect.Effect<PullRequest | undefined> {
  return Effect.gen(function* () {
    const pr = yield* remote.pullRequest()
    if (!pr) return undefined
    return yield* anchors(pr, directory, path)
  })
}

const anchors = (pr: RawPullRequest, directory: string, path: string | undefined): Effect.Effect<PullRequest> =>
  Effect.promise(async () => {
    const command = (args: string[]) => run({ directory, path, command: "git", args })
    const [localHead, localBase, baseMerge] = await Promise.all([
      command(["rev-parse", "--verify", "HEAD^{commit}"]),
      command(["merge-base", pr.head, "HEAD"]),
      command(["merge-base", pr.baseRefOid, "HEAD"]),
    ])
    return {
      number: pr.number,
      base: pr.base,
      url: pr.url,
      head: pr.head,
      ...(localHead ? { localHead } : {}),
      ...(localBase ? { localBase } : {}),
      ...(baseMerge ? { baseRef: pr.baseRefOid } : {}),
    }
  })
