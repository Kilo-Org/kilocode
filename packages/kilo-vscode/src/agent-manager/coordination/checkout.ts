import type { PRStatus } from "../types"
import type { Worktree } from "../WorktreeStateManager"
import { ownedLink } from "./links"
import type { ChildSource } from "./release"

/** The project of a session, with its filing and worktree, or its record as a freed child. */
export function locate(p: ChildSource, sessionId: string) {
  for (const ctx of p.contexts.values()) {
    const state = ctx.peekState()
    if (!state) continue
    const session = state.getSession(sessionId)
    const freed = state.getFreedChild(sessionId)
    if (!session && !freed) continue
    if (freed && !state.getSession(freed.parentSessionId)) continue
    const worktree = session && ownedLink(state, session)?.worktree
    return { ctx, state, session, freed, worktree }
  }
}

/** A saved badge alone cannot establish which commits the merge included. */
export async function unsaved(
  p: Pick<ChildSource, "gitOps" | "projectPollers">,
  wt: Worktree,
  projectId: string,
  automatic = false,
  verified?: PRStatus,
): Promise<string | undefined> {
  const pr = verified ?? p.projectPollers.get(projectId)?.pr.snapshot().get(wt.id)
  // Teardown runs this check both before stopping services and immediately before detach.
  if (automatic && !(await matchesMerge(p.gitOps, wt, pr))) return "the checkout could not be matched to the merged PR"
  if (verified && (!verified.headRefOid || verified.headRefOid !== (await p.gitOps.head(wt.path))))
    return "HEAD does not match the merged PR"
  const work = await p.gitOps
    .unsaved(wt.path, pr?.state === "merged" ? pr.headRefOid : undefined)
    .catch(() => undefined)
  if (!work) return "Agent Manager could not check it for uncommitted work"
  const commits = work.commits
  const parts = [
    ...(work.files > 0 ? [`${work.files} uncommitted ${work.files === 1 ? "file" : "files"}`] : []),
    ...(commits > 0 ? [`${commits} ${commits === 1 ? "commit" : "commits"} that were never pushed`] : []),
  ]
  return parts.length > 0 ? `it has ${parts.join(" and ")}` : undefined
}

async function matchesMerge(git: ChildSource["gitOps"], wt: Worktree, pr?: PRStatus) {
  const branch = await git.currentBranch(wt.path)
  return branch && branch !== "HEAD" && branch === wt.branch && pr?.state === "merged" && branch === pr.headRefName
}
