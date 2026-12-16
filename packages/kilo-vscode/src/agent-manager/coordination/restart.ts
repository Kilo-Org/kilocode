import type { OpenCodeClient, SessionInfo } from "@opencode/client"
import { getErrorMessage } from "../errors"
import { pathKey } from "../project/paths"
import { sessionMissing } from "../prune-subagents"
import { finishPromotion, inspectWorktree, teardownWorktree } from "../provider-lifecycle"
import { settleMove } from "../session-move"
import type { PRStatus } from "../types"
import type { CreateWorktreeOnDiskResult } from "../worktree-create"
import { cascade, isDeletingSession, isDeletingWorktree } from "./cascade"
import { locate, unsaved } from "./checkout"
import type { ChildSource } from "./release"

export type Restart = { sessionId: string; caller?: string; projectId?: string; signal?: AbortSignal }
export type RestartResult = { worktreeId: string; branch: string; queued: boolean } | string
type Worker = NonNullable<ReturnType<typeof locate>>

/** Keep the old checkout until the server actually runs the same conversation in the new one. */
export async function restartWorker(
  p: ChildSource,
  input: Restart,
  parent: string,
  releasing: Promise<unknown> | undefined,
  done: () => void,
): Promise<RestartResult> {
  const id = input.sessionId
  await releasing?.catch(p.lifecycleHost.log)
  const result = await prepare().catch(getErrorMessage)
  if (typeof result === "string" || !result.queued) done()
  return result

  async function prepare() {
    const worker = locate(p, id)
    if (!worker || (!worker.freed && !worker.worktree)) return "the agent has no owned checkout or release record"
    if (input.projectId && worker.ctx.id !== input.projectId) return "the agent belongs to another project"
    return p.projectScope.run(worker.ctx, async () => {
      const old = worker.worktree
      const expected = old?.prNumber
      const pr = old && (await p.projectPollers.refreshPRs(worker.ctx.id, [old.id])).get(old.id)
      if (old && pr?.state !== "merged") return "a verified merged pull request is required"
      if (expected && pr?.number !== expected) return "the pull request changed"
      const client = await p.lifecycleHost.client()
      const check = () => verify(p, client, input, parent, worker, pr ?? undefined)
      const session = await check()
      if (typeof session === "string") return session
      const base = old ?? worker.freed!
      const created = await p.lifecycleHost.createOnDisk({
        baseBranch: base.parentBranch ?? worker.state.getDefaultBaseBranch(),
        freshBase: { remote: base.remote },
        label: base.label,
      })
      if (!created) return "could not create a worktree from the latest base"
      return handoff(p, client, input, parent, worker, created, check, pr ?? undefined, done)
    })
  }
}

async function verify(
  p: ChildSource,
  client: OpenCodeClient,
  input: Restart,
  parent: string,
  worker: Worker,
  pr?: PRStatus,
) {
  const id = input.sessionId
  const old = worker.worktree
  if (input.signal?.aborted || [id, parent].some(isDeletingSession))
    return "the operation was cancelled or a session is being deleted"
  if (!sameAssignment(locate(p, id), worker, parent)) return "the agent’s assignment changed"
  const [session, active, inbox] = await Promise.all([
    client.session.get({ sessionID: id }),
    client.session.active(),
    client.session.inbox.list({ sessionID: id }),
  ])
  if (inbox.some((item) => item.type === "move")) return "the agent already has a pending move"
  if (
    session.parentID ||
    session.time.archived ||
    pathKey(session.location.directory) !== pathKey(old?.path ?? worker.ctx.root)
  )
    return "the agent is no longer in its expected directory"
  if (input.caller !== id && Object.hasOwn(active, id)) return "the agent is still running"
  if (!old) return session
  return (await checkCheckout(p, client, worker, id, active, pr)) ?? session
}

async function checkCheckout(
  p: ChildSource,
  client: OpenCodeClient,
  worker: Worker,
  id: string,
  active: Record<string, unknown>,
  pr?: PRStatus,
) {
  const old = worker.worktree
  if (!old || !pr || old.originalBranch || old.branchOwned === false)
    return "the agent’s branch changed or is not managed"
  if (cascade(worker.state, old.id).descendants.length) return "release its child worktrees first"
  const sessions = worker.state.getSessions(old.id)
  if (sessions.some((s) => s.id !== id)) return "another session shares the checkout"
  // Only the calling worker can be running. Never exempt its subagents or other sessions.
  const others = { ...active }
  delete others[id]
  const inspected = await inspectWorktree(client, old, sessions, others, {})
  if ("error" in inspected) return inspected.error
  return unsaved(p, old, worker.ctx.id, true, pr)
}

function sameAssignment(current: Worker | undefined, worker: Worker, parent: string, destination?: string) {
  if (current?.state !== worker.state || !current.state.getSession(parent)) return false
  if ((current.session?.parentSessionId ?? current.freed?.parentSessionId) !== parent) return false
  if (current.freed !== worker.freed) return false
  if (current.worktree === worker.worktree) return true
  // The normal session.moved listener may have filed this session in the destination
  // already. Ownership stays on the original checkout until finishPromotion.
  const old = worker.worktree
  return (
    !!old &&
    !!destination &&
    current.session?.worktreeId === destination &&
    current.state.getWorktree(old.id) === old &&
    old.ownerSessionId === current.session.id
  )
}

async function handoff(
  p: ChildSource,
  client: OpenCodeClient,
  input: Restart,
  parent: string,
  worker: Worker,
  created: CreateWorktreeOnDiskResult,
  check: () => Promise<SessionInfo | string>,
  pr: PRStatus | undefined,
  done: () => void,
) {
  const host = p.lifecycleHost
  const id = input.sessionId
  const ctx = worker.ctx
  const directory = created.result.path
  const result = { worktreeId: created.worktree.id, branch: created.result.branch }
  const available = () =>
    ctx.peekState()?.getWorktree(result.worktreeId) === created.worktree &&
    !created.worktree.ownerSessionId &&
    !isDeletingWorktree(result.worktreeId)
  const fail = (reason: string) => {
    host.post({ type: "agentManager.worktreeSetup", status: "error", message: reason, projectId: ctx.id, ...result })
    return reason
  }
  const rollback = async (reason: string) => {
    fail(reason)
    if (!available()) return reason
    const kept = await teardownWorktree(ctx, host, result.worktreeId, {
      requireEmpty: true,
      check: (wt) => unsaved(p, wt, ctx.id),
    })
    if (kept) host.notify(`Kept the new worktree: ${kept}`)
    await p.syncWorktrees()
    return reason
  }
  const finish = async (settled: boolean) => {
    if (
      [id, parent].some(isDeletingSession) ||
      !available() ||
      !sameAssignment(locate(p, id), worker, parent, result.worktreeId)
    )
      return rollback("the agent’s assignment changed before the move completed")
    await finishPromotion(ctx, host, client, id, created, settled, worker.worktree)
    if (worker.worktree && pr && created.worktree.ownerSessionId === id) {
      const kept = await teardownWorktree(ctx, host, worker.worktree.id, {
        requireEmpty: true,
        check: (wt) => unsaved(p, wt, ctx.id, true, pr),
      })
      if (kept) host.notify(`Kept the previous worktree: ${kept}`)
    }
    await p.syncWorktrees()
  }
  const session = await host.runSetup(directory, result.branch, result.worktreeId).then(check).catch(getErrorMessage)
  if (typeof session === "string") return rollback(session)
  if (input.signal?.aborted) return rollback("the move to the new worktree was cancelled")
  // A self-call cannot wait for its own step to end. Subscribe before admitting the move, reply
  // on admission, and hold the reservation through the server's step-boundary handoff.
  const pending = observeMove(p, id, directory)
  try {
    await client.session.move({ sessionID: id, directory })
    pending.admitted()
  } catch (error) {
    pending.dispose()
    return rollback(getErrorMessage(error))
  }
  const move = input.caller === id ? undefined : await settleMove(client, session, directory)
  if (move?.landed) {
    pending.dispose()
    return (await finish(move.settled)) ?? { ...result, queued: false }
  }
  void pending.landed
    .then(async (landed) => {
      if (landed === undefined) {
        // A transport failure does not prove that the queued move was cancelled.
        host.notify(fail("Could not confirm that the agent moved. Kept the new worktree."))
        return
      }
      if (!landed) return rollback("the move to the new worktree was cancelled")
      return finish(false)
    })
    .catch(host.log)
    .finally(() => {
      pending.dispose()
      done()
    })
  return { ...result, queued: true }
}

function observeMove(p: ChildSource, sessionID: string, directory: string) {
  const landed = Promise.withResolvers<boolean | undefined>()
  const admission = Promise.withResolvers<void>()
  const target = pathKey(directory)
  const reconcile = async () => {
    // An unrelated cancellation can arrive before our move is visible in the inbox.
    await admission.promise
    const client = await p.lifecycleHost.client()
    const pending = await client.session.inbox.list({ sessionID })
    if (pending.some((item) => item.type === "move" && pathKey(item.payload.location.directory) === target)) return
    const session = await client.session.get({ sessionID })
    landed.resolve(pathKey(session.location.directory) === target)
  }
  const refresh = () => {
    void reconcile().catch((error) => {
      p.lifecycleHost.log(error)
      landed.resolve(sessionMissing(error) ? false : undefined)
    })
  }
  const stop = p.connection.onEvent((event) => {
    if (event.type === "session.moved" && event.data.sessionID === sessionID)
      landed.resolve(pathKey(event.data.location.directory) === target)
    if (event.type === "session.deleted" && event.data.sessionID === sessionID) landed.resolve(false)
    if (event.type === "session.inbox.cancelled" && event.data.sessionID === sessionID) refresh()
  })
  const reconnect = p.connection.onState((status) => {
    if (status === "connected") refresh()
  })
  return {
    landed: landed.promise,
    admitted: admission.resolve,
    dispose() {
      stop()
      reconnect()
    },
  }
}
