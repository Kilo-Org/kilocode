// Agent Manager can free a child's worktree after a merge, or its parent can free it with the agent_manager tool.
// A freed child stays listed with its conversation and pull request. Reopen gives it a new worktree from the
// latest base branch. Stopping the child or manually deleting its worktree removes it from the group.
import type { GitOps } from "../GitOps"
import type { AgentManagerConnection } from "../connection"
import type { PRStatusPoller } from "../PRStatusPoller"
import type { ProjectContext } from "../project/context"
import type { ProjectContexts } from "../project/contexts"
import type { ProjectScope } from "../project/scope"
import {
  promoteLifecycleSession,
  teardownChild,
  teardownWorktree,
  type LifecycleHost,
  type Teardown,
} from "../provider-lifecycle"
import type { PRStatus } from "../types"
import type { Worktree } from "../WorktreeStateManager"
import { isDeletingSession } from "./cascade"
import { locate, unsaved } from "./checkout"
import { restartWorker, type Restart, type RestartResult } from "./restart"

export interface ChildSource {
  readonly contexts: ProjectContexts
  readonly projectScope: ProjectScope
  readonly lifecycleHost: LifecycleHost
  readonly gitOps: Pick<GitOps, "unsaved" | "currentBranch" | "head">
  readonly connection: Pick<AgentManagerConnection, "onEvent" | "onState">
  readonly projectPollers: {
    get(
      id: string,
    ): { pr: { snapshot(): Map<string, PRStatus>; poller?: Pick<PRStatusPoller, "refreshPRs"> } } | undefined
  }
  readonly panel: { readonly visible: boolean } | undefined
  syncWorktrees(): Promise<void>
  pushState(ctx?: ProjectContext): void
}

export interface Children {
  /**
   * Frees a child's worktree. A parent names itself as `caller`; without one, Agent Manager frees a merged child and
   * waits while the user has it open. Resolves with why the worktree was kept, or nothing once it is freed.
   */
  free(input: { sessionId: string; caller?: string; force?: boolean; worktreeId?: string }): Promise<string | undefined>
  restart(input: Restart): Promise<RestartResult>
  /** Gives a freed child of `caller` a new worktree, or says why it could not. */
  reopen(input: { sessionId: string; caller: string }): Promise<{ worktreeId: string; branch: string } | string>
  /**
   * Removes a child of `caller` from Agent Manager: its own worktree goes, refusing work that exists only there, and it
   * is no longer listed. Resolves with false for a session that is not such a child, which stops the usual way.
   */
  stop(input: { sessionId: string; caller: string }): Promise<boolean | string>
}

export function createChildren(p: ChildSource): Children {
  const releasing = new Map<string, Promise<string | undefined>>()
  const restarting = new Map<string, Promise<RestartResult>>()
  const changing = new Set<string>()
  const busy = "the worker is changing worktrees"
  function exclusive<T>(id: string, operation: () => Promise<T>) {
    if (changing.has(id) || restarting.has(id) || releasing.has(id)) return Promise.resolve(busy)
    changing.add(id)
    return operation().finally(() => changing.delete(id))
  }
  return {
    async free(input) {
      const id = input.sessionId
      if (changing.has(id) || restarting.has(id) || releasing.has(id)) return busy
      const task = free(p, input).finally(() => releasing.delete(id))
      releasing.set(id, task)
      return task
    },
    async restart(input) {
      const id = input.sessionId
      const found = locate(p, id)
      const parent = found?.session?.parentSessionId ?? found?.freed?.parentSessionId
      if (!parent || (input.caller !== undefined && input.caller !== parent && input.caller !== id))
        return "only a worker or its direct parent can restart it"
      if (changing.has(id)) return busy
      if (input.projectId && found?.ctx.id !== input.projectId) return "the worker belongs to another project"
      const pending = restarting.get(id)
      if (pending) return pending
      const task = restartWorker(p, input, parent, releasing.get(id), () => restarting.delete(id))
      restarting.set(id, task)
      return task
    },
    reopen: (input) => exclusive(input.sessionId, () => reopen(p, input)),
    stop: (input) => exclusive(input.sessionId, () => stop(p, input)),
  }
}

async function free(p: ChildSource, input: Parameters<Children["free"]>[0]) {
  const found = locate(p, input.sessionId)
  if (!found) return "it is not a session Agent Manager manages"
  const parent = found.session?.parentSessionId ?? found.freed?.parentSessionId
  if (!parent || (input.caller && parent !== input.caller)) return "it is not a session you started"
  if (found.freed) return "its worktree is already freed"
  const worktree = found.worktree
  // A child started in an existing worktree, such as the user's or its parent's, works there as a guest.
  if (!worktree) return "it works in a worktree Agent Manager did not create for it"
  if (input.worktreeId && input.worktreeId !== worktree.id) return "the worker has already changed worktrees"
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
  const kept = await p.projectScope.run(ctx, () => teardownChild(ctx, p.lifecycleHost, worktree, opts))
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

/** Whether the user looks at the worktree in Agent Manager right now. */
function focused(p: ChildSource, ctx: ProjectContext, worktree: Worktree): boolean {
  if (!p.panel?.visible || p.contexts.active()?.id !== ctx.id) return false
  const state = ctx.peekState()
  const target = state?.getActiveTarget()
  if (target?.kind === "worktree") return target.worktreeId === worktree.id
  return target?.kind === "session" && state?.getSession(target.sessionId)?.worktreeId === worktree.id
}
