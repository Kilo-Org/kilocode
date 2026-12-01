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
