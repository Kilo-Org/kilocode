// Agent Manager can free a child's worktree after a merge, or its parent can free it with the agent_manager tool.
// A freed child stays listed with its conversation and pull request. Reopen gives it a new worktree from the
// latest base branch. Stopping the child or manually deleting its worktree removes it from the group.
import type { OpenCodeClient } from "@opencode/client"
import type { GitOps } from "../GitOps"
import type { AgentManagerConnection } from "../connection"
import { getErrorMessage } from "../errors"
import { pathKey } from "../project/paths"
import type { ProjectPollers } from "../project/pollers"
import type { ProjectContext } from "../project/context"
import type { ProjectContexts } from "../project/contexts"
import type { ProjectScope } from "../project/scope"
import {
  finishPromotion,
  inspectWorktree,
  promoteLifecycleSession,
  teardownChild,
  teardownWorktree,
  type LifecycleHost,
  type Teardown,
} from "../provider-lifecycle"
import type { Worktree } from "../WorktreeStateManager"
import type { PRStatus } from "../types"
import { cascade, isDeletingSession, isDeletingWorktree } from "./cascade"
import { ownedLink } from "./links"
import { moveWorker } from "./restart"

type Restart = { sessionId: string; caller?: string; projectId?: string; signal?: AbortSignal }
type RestartResult = { worktreeId: string; branch: string; queued: boolean } | string
type Worker = NonNullable<ReturnType<typeof locate>>

export interface ChildSource {
  readonly contexts: ProjectContexts
  readonly projectScope: ProjectScope
  readonly lifecycleHost: LifecycleHost
  readonly gitOps: Pick<GitOps, "unsaved" | "currentBranch" | "head">
  readonly connection: Pick<AgentManagerConnection, "onEvent" | "onState">
  readonly projectPollers: Pick<ProjectPollers, "prs" | "refreshPRs">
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
  // Only restart can follow an in-flight release or join another restart.
  const changes = new Map<string, "exclusive" | { release: Promise<unknown> } | { restart: Promise<RestartResult> }>()
  const busy = "the agent is changing worktrees"
  function run<T>(id: string, kind: "free" | "stop" | "reopen", operation: () => Promise<T>) {
    if (changes.has(id)) return Promise.resolve(busy)
    const task = operation()
    const change = kind === "free" ? { release: task } : "exclusive"
    changes.set(id, change)
    return task.finally(() => {
      if (changes.get(id) === change) changes.delete(id)
    })
  }
  return {
    free: (input) => run(input.sessionId, "free", () => free(p, input)),
    reopen: (input) => run(input.sessionId, "reopen", () => reopen(p, input)),
    stop: (input) => run(input.sessionId, "stop", () => stop(p, input)),
    async restart(input) {
      const id = input.sessionId
      const found = locate(p, id)
      const parent = found?.parent
      if (!parent || (input.caller !== undefined && input.caller !== parent && input.caller !== id))
        return "only the agent or its direct parent can move this session to a new worktree"
      if (input.projectId && found?.ctx.id !== input.projectId) return "the agent belongs to another project"
      const pending = changes.get(id)
      if (pending === "exclusive") return busy
      if (pending && "restart" in pending) return pending.restart
      const done = () => changes.delete(id)
      const restart = restartWorker(p, input, parent, pending?.release, done).catch(getErrorMessage)
      changes.set(id, { restart })
      const result = await restart
      if (typeof result === "string" || !result.queued) done()
      return result
    },
  }
}

async function free(p: ChildSource, input: Parameters<Children["free"]>[0]) {
  const found = locate(p, input.sessionId)
  if (!found) return "it is not a session Agent Manager manages"
  if (!found.parent || (input.caller && found.parent !== input.caller)) return "it is not a session you started"
  if (found.freed) return "its worktree is already freed"
  const worktree = found.worktree
  // A child started in an existing worktree, such as the user's or its parent's, works there as a guest.
  if (!worktree) return "it works in a worktree Agent Manager did not create for it"
  if (input.worktreeId && input.worktreeId !== worktree.id) return "the agent has already changed worktrees"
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
    check: input.force ? undefined : (wt) => unsaved(p, wt, found.ctx.id, input.caller ? undefined : "automatic"),
  })
}

async function stop(p: ChildSource, input: { sessionId: string; caller: string }): Promise<boolean | string> {
  const found = locate(p, input.sessionId)
  if (found?.parent !== input.caller) return false
  if (found.freed) {
    found.state.forgetFreed(input.sessionId)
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

async function restartWorker(
  p: ChildSource,
  input: Restart,
  parent: string,
  releasing: Promise<unknown> | undefined,
  done: () => void,
): Promise<RestartResult> {
  await releasing?.catch(p.lifecycleHost.log)
  const id = input.sessionId
  const worker = locate(p, id)
  const base = worker?.worktree ?? worker?.freed
  if (!worker || !base) return "the agent has no owned checkout or release record"
  const ctx = worker.ctx
  if (input.projectId && ctx.id !== input.projectId) return "the agent belongs to another project"
  return p.projectScope.run(ctx, async () => {
    const host = p.lifecycleHost
    const old = worker.worktree
    const expected = old?.prNumber
    const pr = old && (await p.projectPollers.refreshPRs(ctx.id, [old.id])).get(old.id)
    if (old && pr?.state !== "merged") return "a verified merged pull request is required"
    if (expected && pr?.number !== expected) return "the pull request changed"
    const client = await host.client()
    const check = () => verify(p, client, input, parent, worker, pr ?? undefined)
    const initial = await check()
    if (typeof initial === "string") return initial
    const created = await host.createOnDisk({
      baseBranch: base.parentBranch ?? worker.state.getDefaultBaseBranch(),
      freshBase: { remote: base.remote },
      label: base.label,
    })
    if (!created) return "could not create a worktree from the latest base"
    const result = { worktreeId: created.worktree.id, branch: created.result.branch }
    const available = () =>
      ctx.peekState()?.getWorktree(result.worktreeId) === created.worktree &&
      !created.worktree.ownerSessionId &&
      !isDeletingWorktree(result.worktreeId)

    const retire = async (wt: Worktree, merged?: PRStatus) => {
      const kept = await teardownWorktree(ctx, host, wt.id, {
        requireEmpty: true,
        check: (target) => unsaved(p, target, ctx.id, merged),
      })
      if (kept) host.notify(`Kept the ${merged ? "previous" : "new"} worktree: ${kept}`)
    }
    const rollback = async (reason: string) => {
      host.post({ type: "agentManager.worktreeSetup", status: "error", message: reason, projectId: ctx.id, ...result })
      if (available()) {
        await retire(created.worktree)
        await p.syncWorktrees()
      }
      return reason
    }
    const finish = async () => {
      if (!available() || !sameAssignment(p, worker, parent, result.worktreeId))
        return rollback("the agent’s assignment changed before the move completed")
      // The runner records the switch. A synthetic note could trigger a reply on the next move.
      await finishPromotion(ctx, host, id, created, { previous: old })
      if (old && pr && created.worktree.ownerSessionId === id) await retire(old, pr)
      await p.syncWorktrees()
    }

    const directory = created.result.path
    const session = await host.runSetup(directory, result.branch, result.worktreeId).then(check).catch(getErrorMessage)
    if (typeof session === "string") return rollback(session)
    if (input.signal?.aborted) return rollback("the move to the new worktree was cancelled")
    const move = await moveWorker(p, client, session, directory, input.caller === id).catch(getErrorMessage)
    if (typeof move === "string") return rollback(move)
    if (!move) return (await finish()) ?? { ...result, queued: false }
    void move.landed
      .then((landed) => (landed ? finish() : rollback("the move to the new worktree was cancelled")))
      .catch(host.log)
      .finally(() => {
        move.dispose()
        done()
      })
    return { ...result, queued: true }
  })
}

async function verify(p: ChildSource, client: OpenCodeClient, input: Restart, parent: string, worker: Worker, pr?: PRStatus) {
  const id = worker.id
  const old = worker.worktree
  if (input.signal?.aborted) return "the move to the new worktree was cancelled"
  if (!sameAssignment(p, worker, parent)) return "the agent’s assignment changed"
  const [session, active, inbox] = await Promise.all([
    client.session.get({ sessionID: id }),
    client.session.active(),
    client.session.inbox.list({ sessionID: id }),
  ])
  if (inbox.some((item) => item.type === "move")) return "the agent already has a pending move"
  const expected = old?.path ?? worker.ctx.root
  if (session.parentID || session.time.archived || pathKey(session.location.directory) !== pathKey(expected))
    return "the agent is no longer in its expected directory"
  if (input.caller !== id && Object.hasOwn(active, id)) return "the agent is still running"
  if (!old) return session
  if (!pr || old.originalBranch || old.branchOwned === false) return "the agent’s branch changed or is not managed"
  if (cascade(worker.state, old.id).descendants.length) return "release its child worktrees first"
  const sessions = worker.state.getSessions(old.id)
  if (sessions.some((s) => s.id !== id)) return "another session shares the checkout"
  // Only the calling agent can be running. Never exempt its subagents or other sessions.
  const others = { ...active }
  delete others[id]
  const inspected = await inspectWorktree(client, old, sessions, others, {})
  if ("error" in inspected) return inspected.error
  return (await unsaved(p, old, worker.ctx.id, pr)) ?? session
}

function sameAssignment(p: ChildSource, worker: Worker, parent: string, destination?: string) {
  const current = locate(p, worker.id)
  if (current?.state !== worker.state || current.parent !== parent || !current.state.getSession(parent)) return false
  if (current.freed !== worker.freed || [worker.id, parent].some(isDeletingSession)) return false
  if (current.worktree === worker.worktree) return true
  // The session.moved listener may have filed the session before finishPromotion transfers ownership.
  const old = worker.worktree
  if (!old || !destination || current.session?.worktreeId !== destination) return false
  return current.state.getWorktree(old.id) === old && old.ownerSessionId === worker.id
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
    const parent = session?.parentSessionId ?? freed?.parentSessionId
    return { id: sessionId, ctx, state, session, freed, worktree, parent }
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
  merge?: "automatic" | PRStatus,
): Promise<string | undefined> {
  const verified = merge === "automatic" ? undefined : merge
  const pr = verified ?? p.projectPollers.prs(projectId).get(wt.id)
  // Teardown runs this check both before stopping services and immediately before detach.
  if (merge && !(await matchesMerge(p.gitOps, wt, pr))) return "the checkout could not be matched to the merged PR"
  if (verified && (!verified.headRefOid || verified.headRefOid !== (await p.gitOps.head(wt.path))))
    return "HEAD does not match the merged PR"
  const work = await p.gitOps.unsaved(wt.path, pr?.state === "merged" ? pr.headRefOid : undefined).catch(() => undefined)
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
