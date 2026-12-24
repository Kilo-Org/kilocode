import type { JsonValue, OpenCodeClient, SessionInfo } from "@opencode/client"
import { getErrorMessage } from "./errors"
import { LOCAL_TARGET, type AgentManagerOutMessage } from "./types"
import { initContextState } from "./project/init"
import { pathKey } from "./project/paths"
import { sessionMissing } from "./prune-subagents"
import { settleMove } from "./session-move"
import type { ProjectContext } from "./project/context"
import type { ManagedSession, Worktree, WorktreeStateManager } from "./WorktreeStateManager"
import type { WorktreeManager } from "./WorktreeManager"
import type { CreateWorktreeOnDiskOptions, CreateWorktreeOnDiskResult } from "./worktree-create"
import { recordPromotionHandoff } from "./promotion-handoff"
import { Timing } from "./creation-timing"
import { plan, type Start } from "./creation-plan"
import { copyEnvFiles } from "./env-copy"
import { runWorktreeSetupScript } from "./setup-script-task"
import { broken } from "./worktree-reconcile"
import { sessionCreateBody } from "./session-create"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import type { CreateWorktreeResult } from "./WorktreeManager"
import { cascade, withDeleting } from "./coordination/cascade"
import { ownedLink, restoredTab, sharedTab } from "./coordination/links"
import { deletionScope, type WorktreeDeletion } from "../shared/worktree-ownership"

export async function runLifecycleSetup(
  input: Parameters<typeof runWorktreeSetupScript>[0],
  env: Parameters<typeof runWorktreeSetupScript>[1],
  output: (message: string) => void,
  early?: () => Promise<void>,
): Promise<void> {
  await copyEnvFiles(env.repoPath, env.worktreePath, (msg) => output(`[EnvCopy] ${msg}`))
  if (!input.service?.hasScript()) await early?.()
  try {
    await runWorktreeSetupScript(input, env)
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    output(`[AgentManager] Setup script error: ${msg}`)
    input.post({
      type: "agentManager.worktreeSetup",
      status: "error",
      message: `Setup script failed: ${msg}`,
      projectId: input.projectId,
      branch: input.branch,
      worktreeId: input.worktreeId,
    })
  }
}

/** Setup calls the optional early step only after copying .env files. */
export async function prepareSession(
  start: Start,
  setup: (early?: () => Promise<void>) => Promise<void>,
  create: () => Promise<SessionInfo | null>,
) {
  const result = Promise.withResolvers<{ session: SessionInfo | null; ready: Promise<void>; done: Promise<void> }>()
  const ready = Promise.withResolvers<void>()
  const pending = { created: false }
  const provision = async () => {
    if (pending.created) return
    pending.created = true
    const session = await create()
    ready.resolve()
    result.resolve({ session, ready: ready.promise, done })
  }
  const done = Promise.resolve()
    .then(() => setup(start === "immediate" ? provision : undefined))
    .then(provision)
  // The caller owns completion, including failures after the early result.
  void done.catch(result.reject)
  return result.promise
}

/** A preparation step started before session creation and awaited when the session is created. */
export interface CreationBoot {
  /** A delegated assignment already has a name; reuse it instead of generating another title. */
  title?: string
  /** Timing clock reading captured when the boot request started. */
  at: number
  metadata: () => Promise<Record<string, JsonValue>>
}

/**
 * Start a directory boot without blocking its caller. The error is retained and
 * rethrown when `metadata` is awaited, so a failure before that point cannot
 * leave an unhandled rejection.
 */
export function beginBoot(
  start: () => Promise<Record<string, JsonValue>>,
  timing?: Timing,
): CreationBoot {
  const at = timing?.now() ?? performance.now()
  const pending = (async () => start())()
  void pending.catch(() => undefined)
  return { at, metadata: () => pending }
}

/**
 * Provider capabilities the worktree lifecycle needs beyond project state.
 * State is reached through the ProjectContext the handler receives; this host
 * carries the shared creation helpers, poller skips, diff controller, and the
 * webview boundary.
 */
export interface LifecycleHost {
  createOnDisk: (opts?: CreateWorktreeOnDiskOptions) => Promise<CreateWorktreeOnDiskResult | null>
  hasScript: () => boolean
  runSetup: (dir: string, branch: string, id: string, early?: () => Promise<void>) => Promise<void>
  createSession: (
    dir: string,
    branch: string,
    id: string,
    timing?: Timing,
    model?: { providerID: string; modelID: string; variant?: string },
    requestId?: string,
    groupId?: string,
    boot?: CreationBoot,
  ) => Promise<SessionInfo | null>
  notifyReady: (
    sessionId: string,
    result: CreateWorktreeResult,
    worktreeId?: string,
    background?: boolean,
    requestId?: string,
  ) => void
  abort: (sessionIds: string[]) => Promise<void>
  push: () => void
  register: (sessionId: string, dir: string) => void
  skipStats: (worktreeId: string, projectId: string) => void
  unskipStats: (worktreeId: string, projectId: string) => void
  removePR: (worktreeId: string, projectId: string) => void
  checkChild: (worktree: Worktree, projectId: string) => Promise<string | undefined>
  removeRun: (worktreeId: string) => Promise<void>
  /** Stop the run script's terminal; false aborts the worktree removal. */
  clearRun: (worktreeId: string) => Promise<boolean>
  forgetName: (worktreeId: string) => void
  stopDiffs: (path: string, orphaned: ManagedSession[]) => void
  autoName: () => { enabled: boolean }
  client: () => Promise<OpenCodeClient>
  acquirePtyCleanup: (directory: string) => Promise<() => void>
  post: (message: AgentManagerOutMessage) => void
  notify: (message: string) => void
  log: (...args: unknown[]) => void
}

/** Create a new worktree with an auto-created first session. */
export async function createLifecycleWorktree(
  ctx: ProjectContext,
  host: LifecycleHost,
  opts: { baseBranch?: string; branchName?: string; requestId?: string },
): Promise<{ session: SessionInfo; ready: Promise<void> } | null> {
  const timing = Timing.start(`create ${opts.branchName ?? "worktree"}`, host.log)

  await initContextState(ctx, host.log)
  timing.mark("context")

  const created = await host.createOnDisk({
    baseBranch: opts.baseBranch,
    branchName: opts.branchName,
    requestId: opts.requestId,
  })
  timing.mark("create")
  if (!created) {
    timing.end()
    return null
  }

  const prepared = await prepareSession(
    plan({ setupScript: host.hasScript() }),
    async (early) => {
      await host.runSetup(created.result.path, created.result.branch, created.worktree.id, early)
      timing.mark("setup")
    },
    () => host.createSession(created.result.path, created.result.branch, created.worktree.id, timing, undefined, opts.requestId),
  )
  const { session, ready } = prepared
  await prepared.done
  if (!session) {
    let releasePtyCleanup: () => void
    try {
      releasePtyCleanup = await host.acquirePtyCleanup(created.result.path)
    } catch (error) {
      host.log("Failed to remove worktree PTYs:", error)
      timing.mark("cleanup")
      timing.end()
      return null
    }
    try {
      await ctx.worktreeManager().removeWorktree(created.result.path, created.result.branch)
      await removeWorktreeSnapshot(host, ctx.root, created.result.path)
      ctx.peekState()?.removeWorktree(created.worktree.id)
      host.push()
    } catch (error) {
      host.log("Failed to remove worktree after session creation failed:", error)
    } finally {
      releasePtyCleanup()
    }
    timing.mark("cleanup")
    timing.end()
    return null
  }

  const state = ctx.peekState()!
  state.addSession(session.id, created.worktree.id)
  if (!opts.branchName && host.autoName().enabled) state.armAutoName(created.worktree.id, session.id)
  host.register(session.id, created.result.path)
  timing.mark("state")
  // Push state before the webview receives the initial message so the worktree mapping exists.
  host.notifyReady(session.id, created.result, created.worktree.id, undefined, opts.requestId)
  timing.mark("ready")
  timing.end()
  host.log(`Created worktree ${created.worktree.id} with session ${session.id}`)
  return { session, ready }
}

/**
 * Remove a worktree's snapshot repository. Teardown must still complete if removal fails. Resolves true when no
 * checkpoint data is left: the repository is created lazily, so `removed: false` from the RPC means there was none.
 */
export async function removeWorktreeSnapshot(host: LifecycleHost, root: string, dir: string): Promise<boolean> {
  try {
    const client = await host.client()
    await client.rpc(KiloAgentManagerRpc.Definition).removeSnapshot({ worktree: dir }, { location: { directory: root } })
    return true
  } catch (error) {
    host.log(`Failed to remove worktree snapshots: ${error}`)
    return false
  }
}

/** Re-home sessions to the project root so they stay reachable under Local. Never rejects. */
async function moveSessionsToRoot(
  client: OpenCodeClient,
  host: LifecycleHost,
  root: string,
  ids: Iterable<string>,
): Promise<void> {
  const results = await Promise.allSettled(
    [...ids].map((sessionID) => client.session.move({ sessionID, directory: root })),
  )
  const failed = results.filter((result) => result.status === "rejected")
  for (const result of failed) host.log(`Failed to move a worktree session to Local: ${result.reason}`)
  if (failed.length === 0) return
  host.notify(
    "The worktree was deleted, but some conversations could not be moved to Local. Conversation history is preserved.",
  )
}

/** List all sessions at the worktree root and in subdirectories discovered from filed sessions. */
async function worktreeSessions(client: OpenCodeClient, directory: string, managed: ManagedSession[]): Promise<string[]> {
  // Omit archive and parent filters to include closed tabs, archived sessions, and children.
  const list = (directory: string) => client.session.list({ directory, limit: Number.MAX_SAFE_INTEGER })
  const listed = new Set((await list(directory)).data.map((session) => session.id))
  const root = pathKey(directory)
  // The directory filter is exact. Use omitted filings to discover worktree subdirectories, but
  // trust the server's location so a stale filing never moves a session from elsewhere.
  const nested = await Promise.all(
    managed
      .filter((session) => !listed.has(session.id))
      .map((session) =>
        client.session.get({ sessionID: session.id }).catch((error: unknown) => {
          if (sessionMissing(error)) return undefined
          throw error
        }),
      ),
  )
  const directories = new Map<string, string>()
  for (const session of nested) {
    if (!session) continue
    const location = session.location.directory
    const key = pathKey(location)
    if (key !== root && !key.startsWith(`${root}/`)) continue
    listed.add(session.id)
    if (location !== directory) directories.set(key, location)
  }
  // Subagents are never filed, so list each discovered directory to include them in the safety check and move.
  const pages = await Promise.all([...directories.values()].map(list))
  for (const page of pages) for (const session of page.data) listed.add(session.id)
  return [...listed]
}

/** Only an unowned checkout can be the root of an explicit family deletion. */
export async function deleteLifecycleWorktree(
  ctx: ProjectContext,
  host: LifecycleHost,
  target: WorktreeDeletion,
): Promise<null> {
  const state = ctx.peekState()
  if (!state) return null
  const worktreeId = target.worktreeId
  const worktree = state.getWorktree(worktreeId)
  if (!worktree) {
    host.log(`Worktree ${worktreeId} not found in state`)
    return null
  }
  const fail = (message: string) =>
    host.post({ type: "error", code: "agentManager.worktreeDeleteFailed", projectId: ctx.id, worktreeId, message })
  if (target.scope !== deletionScope(worktree)) {
    host.log(`Rejected ${target.scope} deletion of ${worktreeId}: worktree ownership changed or unavailable`)
    // Cancel a stale confirmation and clear the row's optimistic busy state without attempting teardown.
    fail("")
    return null
  }
  const child = target.scope === "worker"
  const error = child
    ? await teardownChild(ctx, host, worktree, { check: (wt) => host.checkChild(wt, ctx.id) })
    : await deleteFamily(ctx, host, state, worktree)
  if (error) fail(child ? childFailure(worktree, error) : error)
  return null
}

function childFailure(child: Worktree, error: string) {
  return `Failed to delete child worktree "${child.label ?? child.branch}": ${error}`
}

export async function teardownChild(ctx: ProjectContext, host: LifecycleHost, worktree: Worktree, opts: Teardown) {
  const state = ctx.peekState()
  if (!state) return "its project is no longer available"
  const targets = cascade(state, worktree.id)
  if (targets.descendants.length) return "release its child worktrees first"
  return withDeleting(targets.sessions, [worktree], () => teardownWorktree(ctx, host, worktree.id, opts))
}

async function deleteFamily(ctx: ProjectContext, host: LifecycleHost, state: WorktreeStateManager, worktree: Worktree) {
  const targets = cascade(state, worktree.id)
  return withDeleting(targets.sessions, [worktree, ...targets.descendants], async () => {
    const blocked = await teardownDescendants(ctx, host, targets.descendants, worktree)
    if (blocked) return blocked
    return teardownWorktree(ctx, host, worktree.id, {})
  })
}

/** Verify a worktree has no active or waiting sessions. Returns retained session IDs or why it must stay. */
export async function inspectWorktree(
  client: OpenCodeClient,
  worktree: Worktree,
  managed: ManagedSession[],
  active: Record<string, unknown>,
  opts: Teardown,
): Promise<{ retained: string[] } | { error: string }> {
  const [permissions, forms, sessions] = await Promise.all([
    client.permission.request.list({ location: { directory: worktree.path } }),
    client.form.list({ location: { directory: worktree.path } }),
    worktreeSessions(client, worktree.path, managed),
  ])
  const busy = occupied(opts, sessions, managed, active, [...permissions.data, ...forms.data])
  if (busy) return { error: busy }
  return { retained: sessions }
}

/** Pre-flight all targets and tear down owned child worktrees deepest-first so a failure leaves the parent intact. */
async function teardownDescendants(
  ctx: ProjectContext,
  host: LifecycleHost,
  descendants: readonly Worktree[],
  parent: Worktree,
): Promise<string | undefined> {
  if (descendants.length === 0) return undefined
  const state = ctx.peekState()
  if (!state) return undefined
  const blocked = await preflightCascade(host, state, descendants, parent)
  if (blocked) return blocked
  // Explicit deletion covers local changes in every owned checkout, just as it does in the parent.
  for (const child of descendants) {
    const error = await teardownWorktree(ctx, host, child.id, { interrupt: child.ownerSessionId })
    if (error) return childFailure(child, error)
  }
  return undefined
}

async function preflightCascade(
  host: LifecycleHost,
  state: WorktreeStateManager,
  descendants: readonly Worktree[],
  parent: Worktree,
): Promise<string | undefined> {
  try {
    const client = await host.client()
    const active = await client.session.active()
    for (const wt of [parent, ...descendants]) {
      const interrupt = wt === parent ? undefined : wt.ownerSessionId
      const checked = await inspectWorktree(client, wt, state.getSessions(wt.id), active, { interrupt })
      if ("error" in checked) {
        if (wt === parent) return checked.error
        return `Cannot delete worktree while child worktree "${wt.label ?? wt.branch}" is active or waiting for input`
      }
    }
    return undefined
  } catch (error) {
    host.log(`Failed to verify worktree deletion safety: ${error}`)
    return "Cannot verify worktree sessions before deletion"
  }
}

export interface Teardown {
  /** Restart may retire a checkout only once every session has left it. */
  requireEmpty?: boolean
  /** Keep the children filed under the worktree listed under their parents instead of dropping them. */
  free?: boolean
  /** Runs once nothing works in the worktree and says why it must stay. */
  check?: (worktree: Worktree) => Promise<string | undefined>
  /** Automatic reclamation must yield if the user selected the worktree during cleanup. */
  keepOpen?: () => string | undefined
  /** The agent the teardown stops: it may still work. Any other session in the worktree still keeps it. */
  interrupt?: string
}

async function prepareTeardown(host: LifecycleHost, worktree: Worktree, managed: ManagedSession[], opts: Teardown) {
  try {
    const client = await host.client()
    const active = await client.session.active()
    const checked = await inspectWorktree(client, worktree, managed, active, opts)
    if ("error" in checked) return checked.error
    if (opts.requireEmpty && (managed.length || checked.retained.length)) return "the worktree still contains sessions"
    if (opts.interrupt) {
      await Promise.all(checked.retained.map((sessionID) => client.session.interrupt({ sessionID })))
      // Interrupt only acknowledges the request. Finalizers can still write to the checkout.
      const deadline = Date.now() + 2_000
      while (await stillRunning(client, checked.retained)) {
        if (Date.now() >= deadline) return BUSY
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    const kept = (await opts.check?.(worktree)) ?? opts.keepOpen?.()
    return kept ?? { client, retained: checked.retained }
  } catch (error) {
    host.log(`Failed to verify worktree deletion safety: ${error}`)
    return "Cannot verify worktree sessions before deletion"
  }
}

async function stillRunning(client: OpenCodeClient, sessions: string[]) {
  const active = await client.session.active()
  return sessions.some((id) => Object.hasOwn(active, id))
}

async function beforeDetach(client: OpenCodeClient, sessions: string[], worktree: Worktree, opts: Teardown) {
  // Stopping run scripts and PTYs can change files or allow a queued prompt to start.
  if (sessions.length > 0 && (await stillRunning(client, sessions))) return BUSY
  return (await opts.check?.(worktree)) ?? opts.keepOpen?.()
}

/**
 * Tear a worktree down from its sessions to its directory and row, the way Delete worktree does. Returns why it could
 * not, for the caller to show.
 */
export async function teardownWorktree(
  ctx: ProjectContext,
  host: LifecycleHost,
  worktreeId: string,
  opts: Teardown,
): Promise<string | undefined> {
  const state = ctx.peekState()
  if (!state) return undefined
  const worktree = state.getWorktree(worktreeId)
  if (!worktree) {
    host.log(`Worktree ${worktreeId} not found in state`)
    return undefined
  }
  const managed = state.getSessions(worktreeId)
  const prepared = await prepareTeardown(host, worktree, managed, opts)
  if (typeof prepared === "string") return prepared
  // Stop pollers before cleanup. State is removed only after PTYs and disk are gone so a failed
  // process cleanup cannot leave a live shell rooted in an untracked worktree.
  try {
    host.skipStats(worktreeId, ctx.id)
    host.stopDiffs(worktree.path, managed)
    await host.removeRun(worktreeId)
  } catch (error) {
    host.unskipStats(worktreeId, ctx.id)
    host.log(`Failed to stop worktree services: ${error}`)
    return "Failed to stop worktree services before deletion"
  }
  const cleared = await host.clearRun(worktreeId).catch((error) => {
    host.log(`Failed to stop the Run script: ${error}`)
    return false
  })
  if (!cleared) {
    host.unskipStats(worktreeId, ctx.id)
    return "Failed to stop the Run script before deleting the worktree"
  }
  const branch = worktree.branchOwned === false ? undefined : (worktree.originalBranch ?? worktree.branch)
  let releasePtyCleanup: () => void
  try {
    if (!opts.interrupt) await host.abort(prepared.retained)
    releasePtyCleanup = await host.acquirePtyCleanup(worktree.path)
  } catch (error) {
    host.log(`Failed to stop worktree processes: ${error}`)
    host.unskipStats(worktreeId, ctx.id)
    return `Failed to stop worktree processes: ${getErrorMessage(error)}`
  }
  try {
    const kept = await beforeDetach(prepared.client, prepared.retained, worktree, opts)
    if (kept) {
      host.unskipStats(worktreeId, ctx.id)
      return kept
    }
    // The rename is the point of no return. Git bookkeeping (prune, branch delete) finishes under
    // the git lock afterwards so a pool refill in progress cannot block the deletion; the manager
    // flushes it on project dispose.
    await ctx.worktreeManager().detachWorktree(worktree.path, branch)
    // Drop the tabs before moving conversations into Local history. A session.moved event can
    // arrive before the move request returns and would otherwise reopen a tracked tab in Local.
    state[opts.free ? "freeWorktree" : "removeWorktree"](worktreeId)
    // A failed move still preserves history and must not leave a row for a deleted directory.
    // Scratchpads and boards belong to these sessions. Only session deletion should clean them up.
    await moveSessionsToRoot(prepared.client, host, ctx.root, prepared.retained)
    host.removePR(worktreeId, ctx.id)
    host.forgetName(worktreeId)
    ctx.invalidateSessions()
    host.post({ type: "agentManager.worktreeDeleted", projectId: ctx.id, worktreeId })
    host.push()
    host.log(`Deleted worktree ${worktreeId}${branch ? ` (${branch})` : ""}`)
    // Checkpoint cleanup verifies under its own lock that the worktree directory is absent, so it can run
    // after the row is gone. Failure only leaves checkpoint data behind.
    void removeWorktreeSnapshot(host, ctx.root, worktree.path).then((removed) => {
      if (removed) return
      host.notify(
        "The worktree was deleted, but its checkpoint data could not be removed. Conversation history is preserved.",
      )
    })
  } catch (error) {
    host.unskipStats(worktreeId, ctx.id)
    host.log(`Failed to delete worktree ${worktreeId}: ${error}`)
    return `Failed to delete worktree: ${getErrorMessage(error)}`
  } finally {
    releasePtyCleanup()
  }
  return undefined
}

const BUSY = "Cannot delete a worktree while a session is active or waiting for input"

/**
 * Why a session keeps the worktree: it works or waits for input. A stopped agent's own work does not count, nor that of
 * its subagents, which are not filed; another filed session, such as one the user added, does.
 */
function occupied(
  opts: Teardown,
  sessions: string[],
  managed: ManagedSession[],
  active: Record<string, unknown>,
  waits: Array<{ sessionID: string }>,
): string | undefined {
  const guarded = opts.interrupt
    ? new Set(managed.filter((item) => item.id !== opts.interrupt).map((item) => item.id))
    : new Set(sessions)
  const working = [...guarded].some((id) => Object.hasOwn(active, id))
  const waiting = waits.some((item) => !opts.interrupt || guarded.has(item.sessionID))
  if (!working && !waiting) return undefined
  if (opts.interrupt) return "another session in its worktree is working or waiting for the user"
  return opts.check ? "its agent is working or waiting for the user" : BUSY
}

/**
 * Remove a stale worktree entry from state without touching the filesystem.
 *
 * With `keepSessions`, the worktree's conversations are moved to Local instead of being dropped with
 * the row: the directory is unrecoverable, but the history is not, and losing it silently is worse
 * than an extra row under Local.
 */
export async function removeStaleLifecycleWorktree(
  ctx: ProjectContext,
  host: LifecycleHost,
  worktreeId: string,
  keepSessions = false,
): Promise<null> {
  const state = ctx.peekState()
  if (!state) return null
  // Either signal is proof enough: the presence probe saw it disappear, or the health reconcile
  // classified it as something that cannot answer.
  // `unavailable` is not proof of anything, so it must not authorize an entry-dropping removal.
  const unhealthy = ctx.report?.entries.some((entry) => entry.id === worktreeId && broken(entry.health)) === true
  if (!ctx.stale.has(worktreeId) && !unhealthy) {
    host.log(`Ignored stale removal for non-stale worktree ${worktreeId}`)
    return null
  }

  const worktree = state.getWorktree(worktreeId)
  if (!worktree) {
    ctx.stale.delete(worktreeId)
    host.push()
    return null
  }

  const sessions = state.getSessions(worktreeId).map((session) => session.id)
  return withDeleting(sessions, [worktree], () => removeStaleEntry(ctx, host, state, worktree, keepSessions))
}

async function removeStaleEntry(
  ctx: ProjectContext,
  host: LifecycleHost,
  state: WorktreeStateManager,
  worktree: Worktree,
  keepSessions: boolean,
): Promise<null> {
  const worktreeId = worktree.id
  await host.removeRun(worktreeId)
  if (!(await host.clearRun(worktreeId))) {
    host.post({ type: "error", message: "Failed to stop the Run script before removing the worktree" })
    return null
  }
  try {
    const releasePtyCleanup = await host.acquirePtyCleanup(worktree.path)
    releasePtyCleanup()
  } catch (error) {
    // Nothing on this path deletes files, so a terminal that cannot be stopped is not a reason to
    // refuse. Refusing was a dead end: for an `unregistered` worktree the directory still exists, so
    // dropping the row is the only action the UI offers, and it failed with a message about terminals
    // that the user cannot act on. The terminal keeps running against a directory that is still
    // there; the row is what they asked to remove.
    host.log(`Removing stale worktree ${worktreeId} without backend terminal cleanup: ${error}`)
  }
  host.forgetName(worktreeId)
  // A surviving worker needs its parent filing for supervision and reopening, even on a stale-row removal.
  const surviving = state.getSessions().filter((session) => session.worktreeId !== worktreeId)
  const parents = new Set([...surviving, ...state.getFreed()].map((session) => session.parentSessionId))
  const kept = state.getSessions(worktreeId).filter((session) => keepSessions || parents.has(session.id))
  // Local reads its sessions from the store of the project root, and the server runs a session only in its own
  // directory: a kept session must move to the root, or it stays in the dead directory and every prompt fails.
  // An `unregistered` worktree still has its directory, so a kept session can be running: stop it first, as a delete
  // does, so the move does not land in the middle of a drain.
  if (kept.length > 0) {
    const ids = kept.map((session) => session.id)
    const client = await host.client().catch((error: unknown) => {
      host.log(`Failed to move kept sessions to Local: ${error}`)
      return undefined
    })
    if (client) {
      await host.abort(ids)
      await moveSessionsToRoot(client, host, ctx.root, ids)
    }
  }
  // Detach before removing the row: removeWorktree() deletes the sessions that still point at it.
  for (const session of kept) state.moveSession(session.id, null)
  const orphaned = state.removeWorktree(worktreeId)
  host.stopDiffs(worktree.path, [...orphaned, ...kept])
  ctx.stale.delete(worktreeId)
  host.push()
  const suffix = kept.length > 0 ? `, kept ${kept.length} session(s) under Local` : ""
  host.log(`Removed stale worktree entry ${worktreeId} (${worktree.branch})${suffix}`)
  return null
}

/** Move a session into a new worktree from the default base branch. Resolves with the worktree once it holds it. */
export async function promoteLifecycleSession(
  ctx: ProjectContext,
  host: LifecycleHost,
  sessionId: string,
): Promise<CreateWorktreeOnDiskResult | null> {
  await initContextState(ctx, host.log)
  const created = await host.createOnDisk({})
  if (!created) return null

  // Run setup script for new worktree (blocks until complete, shows in overlay)
  await host.runSetup(created.result.path, created.result.branch, created.worktree.id)

  // File the session under the worktree only once the server runs it there: the worktree's view reads from the
  // store of its directory and would never receive the session's events otherwise. The server applies a move at the
  // next step boundary, so a running session is stopped first, as Continue in Worktree does.
  await host.abort([sessionId])
  let client: OpenCodeClient
  let session: SessionInfo
  try {
    client = await host.client()
    session = await client.session.get({ sessionID: sessionId })
    await client.session.move({ sessionID: session.id, directory: created.result.path })
  } catch (err) {
    host.log("Failed to move the session into the new worktree:", getErrorMessage(err))
    host.post({
      type: "agentManager.worktreeSetup",
      status: "error",
      message: "Failed to move the session into the new worktree",
      projectId: ctx.id,
      branch: created.result.branch,
      worktreeId: created.worktree.id,
    })
    // A move the server never queued leaves the worktree unused.
    await deleteLifecycleWorktree(ctx, host, { worktreeId: created.worktree.id, scope: "family" })
    host.push()
    return null
  }

  const result = await settleMove(client, session, created.result.path)
  if (!result.landed) {
    // The server accepted the move but applies it at the next step boundary, which can be minutes away. Keep the
    // worktree and finish filing the session when the `session.moved` event reports the new directory. Reporting a
    // failure here left the session in Local while it ran in the worktree, so it was in no tab strip.
    host.post({
      type: "agentManager.worktreeSetup",
      status: "ready",
      message: "Worktree ready. The conversation moves here when its current step finishes.",
      projectId: ctx.id,
      branch: created.result.branch,
      worktreeId: created.worktree.id,
    })
    host.log(`Promotion of ${sessionId} is queued for worktree ${created.worktree.id}; the filing follows the move`)
    host.push()
    return created
  }

  await finishPromotion(ctx, host, sessionId, created, { handoff: result.settled ? client : undefined })
  return created
}

/** File a promoted session under its worktree and report the worktree ready. */
export async function finishPromotion(
  ctx: ProjectContext,
  host: LifecycleHost,
  sessionId: string,
  created: CreateWorktreeOnDiskResult,
  options: { handoff?: OpenCodeClient; previous?: Worktree },
): Promise<void> {
  const state = ctx.peekState()
  if (!state) {
    host.post({
      type: "agentManager.worktreeSetup",
      status: "error",
      message: "Failed to file the promoted session",
      projectId: ctx.id,
      branch: created.result.branch,
      worktreeId: created.worktree.id,
    })
    host.log(`Could not file promoted session ${sessionId}: the project state is unavailable`)
    return
  }
  if (state.isSessionClosed(sessionId)) {
    // The user closed the session while the worktree was being prepared. The worktree is still usable; clear the
    // setup state instead of leaving the overlay spinning.
    host.post({
      type: "agentManager.worktreeSetup",
      status: "ready",
      message: "Worktree ready. The conversation was closed before it moved.",
      projectId: ctx.id,
      branch: created.result.branch,
      worktreeId: created.worktree.id,
    })
    host.log(`Kept worktree ${created.worktree.id}: session ${sessionId} was closed before the promotion finished`)
    return
  }
  // A freed child gets this new worktree as its own again.
  const freed = state.getFreedChild(sessionId)
  if (!state.getSession(sessionId)) {
    state.addSession(sessionId, created.worktree.id)
  } else {
    state.moveSession(sessionId, created.worktree.id)
  }
  if (freed || options.previous) {
    const addedByUser = options.previous?.addedByUser ?? freed?.addedByUser
    state.ownWorktree(created.worktree.id, sessionId, addedByUser, options.previous)
  }
  host.register(sessionId, created.result.path)
  // A note admitted while a drain still runs is delivered into it and starts a reply, so it waits for a settled move.
  // Without it the model still learns the new directory from the location switch the server records.
  if (options.handoff)
    await recordPromotionHandoff({
      client: options.handoff,
      sessionId,
      directory: created.result.path,
      branch: created.result.branch,
    }).catch((err: unknown) => host.log("Failed to record worktree promotion handoff:", getErrorMessage(err)))
  else host.log(`Skipped the worktree handoff note for ${sessionId}`)
  host.notifyReady(sessionId, created.result, created.worktree.id)
  host.log(`Promoted session ${sessionId} to worktree ${created.worktree.id}`)
}

/** Add a new or existing session to an existing worktree. */
export async function addSessionToLifecycleWorktree(
  ctx: ProjectContext,
  host: LifecycleHost,
  worktreeId: string,
  sessionId?: string,
  sharedSessionId?: string,
): Promise<null> {
  let client: OpenCodeClient
  try {
    client = await host.client()
  } catch (err) {
    host.log("onAddSessionToWorktree: client not available:", err)
    host.post({ type: "error", message: "Not connected to CLI backend" })
    return null
  }

  const state = ctx.peekState()
  if (!state) return null

  const worktree = state.getWorktree(worktreeId)
  if (!worktree) {
    host.log(`Worktree ${worktreeId} not found`)
    return null
  }

  if (sessionId) {
    // The server runs a session in its own directory, and only the store of that directory receives its events.
    // Tracking it under another worktree points that worktree's view at a store that never sees the session, so its
    // prompts look unsent. File it under the worktree that owns its directory, or under Local for the project root.
    // A failed read or a directory outside the project keeps the requested worktree, as before.
    const info = await client.session.get({ sessionID: sessionId }).catch(() => undefined)
    const directory = info?.location.directory
    const root = directory !== undefined && pathKey(directory) === pathKey(ctx.root)
    const owner = root ? undefined : ((directory ? state.findWorktreeByPath(directory) : undefined) ?? worktree)
    if (owner?.id !== worktreeId) host.log(`Session ${sessionId} runs in ${directory}, not ${worktree.path}`)
    if (!owner) {
      if (state.getSession(sessionId)) state.moveSession(sessionId, null)
      else state.addSession(sessionId, null)
      host.push()
      host.post({ type: "agentManager.sessionAdded", projectId: ctx.id, sessionId, worktreeId: LOCAL_TARGET })
      host.log(`Added existing session ${sessionId} to Local`)
      return null
    }
    if (state.getSession(sessionId)) state.moveSession(sessionId, owner.id)
    else state.addSession(sessionId, owner.id, undefined, restoredTab(info, owner))
    host.register(sessionId, owner.path)
    host.push()
    host.post({ type: "agentManager.sessionAdded", projectId: ctx.id, sessionId, worktreeId: owner.id })
    host.log(`Added existing session ${sessionId} to worktree ${owner.id}`)
    return null
  }

  const shared = await sharedTab(client, state, worktree, ctx.root, sharedSessionId)
  let session: SessionInfo
  try {
    const metadata = shared ? { [KiloAgentManagerRpc.SWARM_TAB_METADATA_KEY]: shared } : undefined
    session = await client.session.create(sessionCreateBody({ directory: worktree.path, metadata }))
  } catch (error) {
    const err = getErrorMessage(error)
    host.post({ type: "error", message: `Failed to create session: ${err}` })
    return null
  }

  state.addSession(session.id, worktreeId, undefined, shared?.sessionID)
  host.register(session.id, worktree.path)
  host.push()
  host.post({ type: "agentManager.sessionAdded", projectId: ctx.id, sessionId: session.id, worktreeId })
  host.log(`Added session ${session.id} to worktree ${worktreeId}`)
  return null
}

/** Stop a session and remove it from Agent Manager. */
export async function closeLifecycleSession(
  ctx: ProjectContext,
  host: LifecycleHost,
  sessionId: string,
): Promise<null> {
  const state = ctx.peekState()
  // Closing a tab must not interrupt a worker or discard its link to the coordinator.
  const session = state?.getSession(sessionId)
  if (state && session && ownedLink(state, session)) {
    // The webview also reports a missing transcript through this path.
    const client = await host.client()
    const missing = await client.session.get({ sessionID: sessionId }).then(() => false, sessionMissing)
    if (!missing) return null
  }
  await host.abort([sessionId])
  if (state) {
    // Git metadata still names the worktree's first session after a tab is closed. Mark the close so recovery
    // can distinguish it from a lost filing. History can still reopen it by filing it again.
    const worktreeId =
      state.getSession(sessionId)?.worktreeId ?? ctx.sessions().find((item) => item.id === sessionId)?.worktreeId
    state.closeSession(sessionId, worktreeId ?? null)
    host.push()
  }
  host.log(`Closed session ${sessionId}`)
  return null
}

export type { WorktreeManager }
