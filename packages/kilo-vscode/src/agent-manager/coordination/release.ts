// A session owns the worktrees of the children it starts: the user cannot delete them, so they are freed when no
// longer needed. Agent Manager frees a child's worktree when its pull request merges, and its parent frees one with
// the agent_manager tool. A freed child stays listed under its parent with its conversation and pull request, and
// reopen gives it a new worktree from the latest base branch. Stopping a child removes it altogether, worktree and all.
import type { GitOps } from "../GitOps"
import type { ProjectContext } from "../project/context"
import type { ProjectContexts } from "../project/contexts"
import type { ProjectScope } from "../project/scope"
import { promoteLifecycleSession, teardownWorktree, type LifecycleHost, type Teardown } from "../provider-lifecycle"
import type { PRStatus } from "../types"
import type { Worktree } from "../WorktreeStateManager"
import { cascade, isDeletingSession, withDeleting } from "./cascade"
import { ownedLink } from "./links"

export interface ChildSource {
  readonly contexts: ProjectContexts
  readonly projectScope: ProjectScope
  readonly lifecycleHost: LifecycleHost
  readonly gitOps: Pick<GitOps, "unsaved" | "currentBranch">
  readonly projectPollers: { get(id: string): { pr: { snapshot(): Map<string, PRStatus> } } | undefined }
  readonly panel: { readonly visible: boolean } | undefined
  syncWorktrees(): Promise<void>
  pushState(ctx?: ProjectContext): void
}

export interface Children {
  /**
   * Frees a child's worktree. A parent names itself as `caller`; without one, Agent Manager frees a merged child and
   * waits while the user has it open. Resolves with why the worktree was kept, or nothing once it is freed.
   */
  free(input: { sessionId: string; caller?: string; force?: boolean }): Promise<string | undefined>
  /** Gives a freed child of `caller` a new worktree, or says why it could not. */
  reopen(input: { sessionId: string; caller: string }): Promise<{ worktreeId: string; branch: string } | string>
  /**
   * Removes a child of `caller` from Agent Manager: its own worktree goes, refusing work that exists only there, and it
   * is no longer listed. Resolves with false for a session that is not such a child, which stops the usual way.
   */
  stop(input: { sessionId: string; caller: string }): Promise<boolean | string>
}

export function createChildren(p: ChildSource): Children {
  return {
    free: (input) => free(p, input),
    reopen: (input) => reopen(p, input),
    stop: (input) => stop(p, input),
  }
}

async function free(p: ChildSource, input: { sessionId: string; caller?: string; force?: boolean }) {
  const found = locate(p, input.sessionId)
  if (!found) return "it is not a session Agent Manager manages"
  const parent = found.session?.parentSessionId ?? found.freed?.parentSessionId
  if (!parent || (input.caller && parent !== input.caller)) return "it is not a session you started"
  if (found.freed) return "its worktree is already freed"
  const worktree = found.worktree
  // A child started in an existing worktree, such as the user's or its parent's, works there as a guest.
  if (!worktree) return "it works in a worktree Agent Manager did not create for it"
  const keepOpen = () => {
    if (!input.caller && focused(p, found.ctx, worktree)) return "the user has it open; it is freed once they leave it"
  }
  const open = keepOpen()
  if (open) return open
  // Forcing stops an agent that still works, and discards what only its worktree holds.
  return release(p, found.ctx, worktree, {
    free: true,
    keepOpen,
    interrupt: input.force ? input.sessionId : undefined,
    check: input.force ? undefined : (wt) => unsaved(p, wt, found.ctx.id, !input.caller),
  })
}

async function stop(p: ChildSource, input: { sessionId: string; caller: string }): Promise<boolean | string> {
  const found = locate(p, input.sessionId)
  const parent = found?.session?.parentSessionId ?? found?.freed?.parentSessionId
  if (!found || parent !== input.caller) return false
  const state = found.ctx.peekState()
  if (found.freed) {
    state?.forgetFreed(input.sessionId)
    p.pushState(found.ctx)
    return true
  }
  const worktree = found.worktree
  // A child in a worktree it does not own stops the usual way; that worktree stays.
  if (!worktree) return false
  const kept = await release(p, found.ctx, worktree, {
    check: (wt) => unsaved(p, wt, found.ctx.id),
    interrupt: input.sessionId,
  })
  return kept ?? true
}

async function release(p: ChildSource, ctx: ProjectContext, worktree: Worktree, opts: Teardown) {
  const state = ctx.peekState()
  if (!state) return "its project is no longer available"
  const targets = cascade(state, worktree.id)
  if (targets.descendants.length) return "release its child worktrees first"
  const kept = await withDeleting(targets.sessions, [worktree], () =>
    p.projectScope.run(ctx, () => teardownWorktree(ctx, p.lifecycleHost, worktree.id, opts)),
  )
  if (!kept) await p.projectScope.run(ctx, () => p.syncWorktrees())
  return kept
}

async function reopen(p: ChildSource, input: { sessionId: string; caller: string }) {
  const found = locate(p, input.sessionId)
  if (!found) return "it is not a session Agent Manager manages"
  if (!found.freed) return "its worktree was not freed"
  if (found.freed.parentSessionId !== input.caller) return "it is not a session you started"
  if (isDeletingSession(input.caller) || isDeletingSession(input.sessionId))
    return "its parent session is being deleted"
  const ctx = found.ctx
  const created = await p.projectScope.run(ctx, () => promoteLifecycleSession(ctx, p.lifecycleHost, input.sessionId))
  if (!created) return "Agent Manager could not create its worktree"
  if (isDeletingSession(input.caller) || !ctx.peekState()?.getSession(input.caller)) {
    await p.projectScope.run(ctx, () =>
      teardownWorktree(ctx, p.lifecycleHost, created.worktree.id, { interrupt: input.sessionId }),
    )
    await p.projectScope.run(ctx, () => p.syncWorktrees())
    return "its parent session was deleted"
  }
  await p.projectScope.run(ctx, () => p.syncWorktrees())
  return { worktreeId: created.worktree.id, branch: created.result.branch }
}

/** The project of a session, with its filing and worktree, or its record as a freed child. */
function locate(p: ChildSource, sessionId: string) {
  for (const ctx of p.contexts.values()) {
    const state = ctx.peekState()
    if (!state) continue
    const session = state.getSession(sessionId)
    const freed = state.getFreedChild(sessionId)
    if (!session && !freed) continue
    if (freed && !state.getSession(freed.parentSessionId)) continue
    const worktree = session && ownedLink(state, session)?.worktree
    return { ctx, session, freed, worktree }
  }
  return undefined
}

/** Whether the user looks at the worktree in Agent Manager right now. */
function focused(p: ChildSource, ctx: ProjectContext, worktree: Worktree): boolean {
  if (!p.panel?.visible || p.contexts.active()?.id !== ctx.id) return false
  const state = ctx.peekState()
  const target = state?.getActiveTarget()
  if (target?.kind === "worktree") return target.worktreeId === worktree.id
  return target?.kind === "session" && state?.getSession(target.sessionId)?.worktreeId === worktree.id
}

/** A saved badge alone cannot establish which commits the merge included. */
export async function unsaved(
  p: Pick<ChildSource, "gitOps" | "projectPollers">,
  wt: Worktree,
  projectId: string,
  automatic = false,
): Promise<string | undefined> {
  const pr = p.projectPollers.get(projectId)?.pr.snapshot().get(wt.id)
  // Teardown runs this check both before stopping services and immediately before detach.
  if (automatic) {
    const branch = await p.gitOps.currentBranch(wt.path)
    if (!branch || branch === "HEAD" || branch !== wt.branch || pr?.state !== "merged" || branch !== pr.headRefName)
      return "the checkout could not be matched to the merged PR"
  }
  const work = await p.gitOps.unsaved(wt.path, pr?.state === "merged" ? pr.headRefOid : undefined).catch(() => undefined)
  if (!work) return "Agent Manager could not check it for uncommitted work"
  const commits = work.commits
  const parts = [
    ...(work.files > 0 ? [`${work.files} uncommitted ${work.files === 1 ? "file" : "files"}`] : []),
    ...(commits > 0 ? [`${commits} ${commits === 1 ? "commit" : "commits"} that were never pushed`] : []),
  ]
  return parts.length > 0 ? `it has ${parts.join(" and ")}` : undefined
}
