/**
 * Repository-local state initialization for one Agent Manager project context.
 *
 * Extracted from AgentManagerProvider so the same sequence runs for the
 * active project (full panel wiring follows) and for expanded background
 * projects (state push only). Ordering matters: the git exclude update must
 * land before the persisted state file is read.
 */

import * as fs from "fs"
import * as path from "path"
import type { SessionInfo } from "@opencode/client"
import { KILO_DIR, STATE_FILE } from "../constants"
import { isRestrictedRoot } from "../home-workspace"
import { agentManagerStateReady } from "./migration-hold"
import type { AgentManagerOutMessage } from "../types"
import { restoreWorktrees } from "../state-recovery"
import { reconcileWorktrees, summarize, type WorktreeHealthReport } from "../worktree-reconcile"
import { trackOrphanSizes } from "../orphans/sizing"
import { pathKey, samePath } from "./paths"
import type { ProjectSessionView } from "./session-view"
import type { ProjectContext, ProjectInitResult } from "./context"

async function loadPersistedState(
  ctx: ProjectContext,
  generation: number,
  log: (...args: unknown[]) => void,
  onLoaded?: () => void,
) {
  const manager = ctx.worktreeManager()
  const state = ctx.stateManager()
  const exclude = manager.ensureGitExclude().catch((err) => log("Failed to update git exclude:", err))
  const hasStateFile = fs.existsSync(path.join(ctx.root, KILO_DIR, STATE_FILE))
  if (!hasStateFile) {
    await exclude
    if (!ctx.isCurrent(generation)) return undefined
  }
  const loaded = await state.load()
  if (!ctx.isCurrent(generation)) return undefined
  if (loaded.status === "loaded" && (state.getWorktrees().length > 0 || state.getSessions().length > 0)) {
    await clearMissingBases(ctx, generation, log)
    if (!ctx.isCurrent(generation)) return undefined
    onLoaded?.()
  }
  if (hasStateFile) {
    await exclude
    if (!ctx.isCurrent(generation)) return undefined
  }
  return loaded
}

/** Use one successful ref listing for the whole project; an unavailable Git must not erase saved choices. */
async function clearMissingBases(ctx: ProjectContext, generation: number, log: (...args: unknown[]) => void) {
  const state = ctx.stateManager()
  const saved = state.getWorktrees().filter((wt) => wt.diffBase)
  if (!saved.length) return
  const refs = await ctx.worktreeManager().comparisonBranches().catch((err) => log("Failed to check comparison branches:", err))
  if (!refs || !ctx.isCurrent(generation)) return
  for (const wt of saved) {
    if (wt.diffBase && !refs.has(wt.diffBase)) state.setDiffBase(wt.id, undefined)
  }
}

export async function initContextState(
  ctx: ProjectContext,
  log: (...args: unknown[]) => void,
  opts?: { warm?: boolean; onLoaded?: () => void },
): Promise<ProjectInitResult> {
  if (isRestrictedRoot(ctx.root)) return { ok: false, refsFixed: 0, current: true }
  // Before the move to Kilo v2 the state file is Kilo v1's: no git exclude, load or save until the machine has moved.
  await agentManagerStateReady()
  // Cached hydration is read-only with respect to the pool. User activation can request warming explicitly.
  const warm = opts?.warm === true || (opts?.warm !== false && ctx.lifecycle === "cold")
  const generation = ctx.generation
  const result = await ctx.ensureReady(async (generation) => {
    const manager = ctx.worktreeManager()
    const state = ctx.stateManager()
    const loaded = await loadPersistedState(ctx, generation, log, opts?.onLoaded)
    if (!loaded) return { ok: false, refsFixed: 0 }
    manager.cleanupOrphanedTempDirs()

    if (loaded.status === "failed" && !(await state.prepareRecovery())) return { ok: false, refsFixed: 0 }
    if (!ctx.isCurrent(generation)) return { ok: false, refsFixed: 0 }

    const registered = await manager.registeredWorktrees()
    if (!ctx.isCurrent(generation)) return { ok: false, refsFixed: 0 }

    const infos = await manager.discoverWorktrees({ registered }).catch((err) => {
      log("Failed to discover worktrees during state recovery:", err)
      return []
    })
    if (!ctx.isCurrent(generation)) return { ok: false, refsFixed: 0 }
    if (infos.length > 0) {
      const recovered = restoreWorktrees(state, infos)
      if (recovered.worktrees > 0 || recovered.sessions > 0) {
        log(`Recovered ${recovered.worktrees} worktree(s) and ${recovered.sessions} session(s) from disk`)
        await state.flush()
      }
    }

    const health = await reconcileProject(ctx, log, registered)
    if (!ctx.isCurrent(generation)) return { ok: false, refsFixed: 0 }
    if (health && health.dropped.length > 0) await state.flush()
    return { ok: true, refsFixed: loaded.refsFixed, health }
  })
  if (warm && result.ok && result.current && ctx.isCurrent(generation)) ctx.warmPool()
  return result
}

/**
 * Reconcile state rows, git registrations, and directories for one project, storing the verdict on
 * the context so pollers can skip worktrees that cannot answer.
 *
 * Failure here is never fatal: a project whose health is unknown keeps working, it just does not
 * get self-healing until the next pass.
 */
export async function reconcileProject(
  ctx: ProjectContext,
  log: (...args: unknown[]) => void,
  initialRegistered?: Map<string, { branch: string; detached: boolean }>,
): Promise<WorktreeHealthReport | undefined> {
  const manager = ctx.worktreeManager()
  const state = ctx.stateManager()
  let reused = initialRegistered ? new Set(initialRegistered.keys()) : undefined
  const report = await reconcileWorktrees({
    root: ctx.root,
    dir: manager.worktreesDir,
    rows: () => state.getWorktrees().map((wt) => ({ id: wt.id, path: wt.path, branch: wt.branch })),
    sessions: (id) => state.getSessions(id).length,
    registered: () => {
      if (reused) {
        const snapshot = reused
        reused = undefined
        return Promise.resolve(snapshot)
      }
      return manager.registeredPaths()
    },
    dirs: () => manager.worktreeDirs(),
    exists: (target) =>
      fs.promises.access(target).then(
        () => true,
        () => false,
      ),
    branchExists: (branch) => manager.branchExists(branch),
    prune: () => manager.pruneWorktrees(),
    drop: (id) => state.removeWorktree(id),
    log: (msg) => log(msg),
  }).catch((err: unknown) => {
    log("Failed to reconcile worktree health:", err)
    return undefined
  })
  if (!report) return undefined
  ctx.report = report
  log(`worktree health: ${summarize(report)}`)
  trackOrphanSizes(ctx, report.orphans, log)
  return report
}

/**
 * Fast reactivation of an already-initialized context: push in-memory state without re-running the
 * full initialization sequence. Returns false when the context is not ready and the caller must run
 * the full init.
 */
export function reactivateProject(ctx: ProjectContext, pushState: (ctx: ProjectContext) => void): boolean {
  if (ctx.lifecycle !== "ready" || !ctx.peekState()) return false
  pushState(ctx)
  return true
}

/**
 * Backend and delivery hooks for the sidebar session catalog.
 *
 * Session events reach {@link handleSessionLifecycle} without a host reference, so the provider
 * registers its single catalog host against its busy-session set. Events arrive only for a live
 * connection, and the set is the same instance the provider passes to the lifecycle handler.
 */
export interface SessionCatalogHost {
  /** Project context that owns a directory: its root or one of its worktree paths. */
  contextForDirectory(directory: string): ProjectContext | undefined
  /** Project context whose live session list contains the id. */
  contextForSession(sessionID: string): ProjectContext | undefined
  /** Root sessions listed from one directory by the backend. */
  list(directory: string): Promise<SessionInfo[]>
  /** One backend session, for create events that carry no full record. */
  get(sessionID: string): Promise<SessionInfo | undefined>
  /** One backend session list without the sidebar window, for the one-time filing repair. */
  listAll(directory: string): Promise<SessionInfo[]>
  /** File a session under the context that now runs it, after a move the server applied late. */
  moved(sessionID: string, directory: string): void
  /** Post one message to the webview. */
  post(message: AgentManagerOutMessage): void
  /** Report one catalog failure to the output channel. */
  log(...args: unknown[]): void
}

const catalogs = new WeakMap<Set<string>, SessionCatalogHost>()

export function registerSessionCatalogHost(busy: Set<string>, host: SessionCatalogHost | undefined): void {
  if (host) catalogs.set(busy, host)
  else catalogs.delete(busy)
}

export function sessionCatalogHost(busy: Set<string>): SessionCatalogHost | undefined {
  return catalogs.get(busy)
}

/**
 * Directories whose root sessions belong to this project: exactly the project root plus the path of
 * every tracked worktree. No workspace root is mixed in, so sessions from unrelated projects cannot
 * leak into the catalog.
 */
export function projectDirectories(ctx: ProjectContext): { directory: string; worktreeId: string | null }[] {
  const entries: { directory: string; worktreeId: string | null }[] = [{ directory: ctx.root, worktreeId: null }]
  for (const worktree of ctx.peekState()?.getWorktrees() ?? []) {
    if (worktree.path) entries.push({ directory: worktree.path, worktreeId: worktree.id })
  }
  return entries.filter(
    (entry, index) => entries.findIndex((item) => samePath(item.directory, entry.directory)) === index,
  )
}

/**
 * Collect live root sessions for this project by listing the project root and every worktree
 * directory. A failed listing resolves to [] for that directory and never erases the others.
 */
export async function collectProjectSessions(
  ctx: ProjectContext,
  list: ((directory: string) => Promise<SessionInfo[]>) | undefined,
  log: (...args: unknown[]) => void,
): Promise<{ views: ProjectSessionView[]; moved: string[] }> {
  if (!list) return { views: [], moved: [] }
  const generation = ctx.generation
  const byDirectory = await Promise.all(
    projectDirectories(ctx).map(async (entry) => ({
      ...entry,
      sessions: await list(entry.directory).catch((err: unknown) => {
        log(`Agent Manager: listing sessions for ${entry.directory} failed:`, err)
        return [] as SessionInfo[]
      }),
    })),
  )
  if (!ctx.isCurrent(generation)) return { views: [], moved: [] }
  const seen = new Set<string>()
  const views: ProjectSessionView[] = []
  const state = ctx.peekState()
  const home = homes(ctx)
  const moved: string[] = []
  for (const entry of byDirectory) {
    for (const session of entry.sessions) {
      if (session.parentID !== undefined && session.parentID !== null) continue
      if (seen.has(session.id)) continue
      seen.add(session.id)
      if (refile(ctx, session, home)) moved.push(session.id)
      // A Local filing (`null`) of a session that runs in a worktree is the user's choice, so only an unfiled session
      // takes the worktree of the directory that listed it.
      const filed = state?.getSession(session.id)
      views.push({
        ...session,
        parentID: undefined,
        worktreeId: filed ? filed.worktreeId : entry.worktreeId,
      })
    }
  }
  if (moved.length > 0) log(`Agent Manager: filed sessions under the worktree they run in: ${moved.join(", ")}`)
  return { views, moved }
}

/**
 * Repair filings from the server directory once per context lifetime. The sidebar catalog lists only its newest
 * window, so a session moved out of that window would keep a stale filing forever. Moves that land after a request
 * are handled by the `session.moved` event, so this full listing runs once instead of on every state push.
 */
export async function repairSessionFilings(
  ctx: ProjectContext,
  listAll: (directory: string) => Promise<SessionInfo[]>,
  log: (...args: unknown[]) => void,
): Promise<boolean> {
  const generation = ctx.generation
  if (!ctx.peekState()) return false
  const home = homes(ctx)
  let changed = false
  for (const entry of projectDirectories(ctx)) {
    const sessions = await listAll(entry.directory).catch((err: unknown) => {
      log(`Agent Manager: listing sessions for ${entry.directory} failed:`, err)
      return [] as SessionInfo[]
    })
    if (!ctx.isCurrent(generation)) return false
    for (const session of sessions) {
      if (session.parentID !== undefined && session.parentID !== null) continue
      if (refile(ctx, session, home)) changed = true
    }
  }
  return changed
}

/**
 * The context that owns a directory: a worktree id, `null` for the project root, or undefined when no tracked path
 * matches. Canonical keys are built once per collection, since resolving a path touches the file system.
 */
function homes(ctx: ProjectContext): (directory: string) => string | null | undefined {
  const root = pathKey(ctx.root)
  const worktrees = new Map((ctx.peekState()?.getWorktrees() ?? []).map((item) => [pathKey(item.path), item.id]))
  return (directory) => {
    const key = pathKey(directory)
    return key === root ? null : worktrees.get(key)
  }
}

/**
 * A worktree view reads from the store of its own directory, so a session filed under a worktree it does not run in
 * (by an older build) never receives its events there. Files it under the worktree it runs in, or under Local. A
 * Local filing stays: Local reads every session from the store of its own directory.
 */
function refile(ctx: ProjectContext, session: SessionInfo, home: ReturnType<typeof homes>): boolean {
  const state = ctx.peekState()
  const managed = state?.getSession(session.id)?.worktreeId
  if (!state || !managed) return false
  const target = home(session.location.directory)
  if (target === undefined || target === managed) return false
  state.moveSession(session.id, target)
  return true
}

/** How long a collected catalog is reused before the next push re-lists from the backend. */
const FRESH_MS = 2000

/**
 * Post this project's session catalog. A fresh catalog is re-posted from memory, so a webview that
 * mounted after the last push still learns the sessions; otherwise the backend is listed again.
 */
export async function pushProjectSessions(
  ctx: ProjectContext,
  list: ((directory: string) => Promise<SessionInfo[]>) | undefined,
  post: (message: AgentManagerOutMessage) => void,
  log: (...args: unknown[]) => void,
  repaired?: () => void,
): Promise<void> {
  const gone = () => ctx.lifecycle === "disposed" || ctx.lifecycle === "disposing"
  if (!list || gone()) return
  if (ctx.sessionsListedFresh(FRESH_MS)) {
    post({ type: "agentManager.projectSessions", projectId: ctx.id, sessions: [...ctx.sessions()] })
    return
  }
  const generation = ctx.generation
  const collected = await collectProjectSessions(ctx, list, log)
  if (gone()) return
  if (!ctx.isCurrent(generation)) return
  ctx.setSessions(collected.views)
  post({ type: "agentManager.projectSessions", projectId: ctx.id, sessions: [...collected.views] })
  // The state push went out before the catalog listed the sessions, so a repaired filing needs a new one.
  if (collected.moved.length > 0) repaired?.()
}
