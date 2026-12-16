/**
 * Per-project stats/PR pollers for expanded background projects, plus the
 * factory for the provider's poller trio (extracted from AgentManagerProvider
 * for its file-size cap).
 *
 * The active project is served by the singleton `stats`/`pr` pollers (their
 * getters follow the active context). `ProjectPollers` creates one poller pair
 * per expanded or supervised non-active project so every visible project accordion receives
 * live worktree stats, local stats, and PR statuses, each tagged with the
 * owning projectId. VS Code-free and unit-testable: the poller pair factory is
 * injectable.
 */

import type { GitOps } from "../GitOps"
import type { Host } from "../host"
import { GitStatsPoller, type LocalStats, type WorktreePresenceResult, type WorktreeStats } from "../GitStatsPoller"
import { PRStatusBridge } from "../pr-status-bridge"
import type { AgentManagerOutMessage, PRStatus } from "../types"
import type { ProjectContext } from "./context"
import type { ProjectContexts } from "./contexts"
import type { Semaphore } from "../semaphore"
import type { WorktreeStateManager } from "../WorktreeStateManager"
import { broken } from "../worktree-reconcile"

export interface PollerPair {
  stats: Pick<GitStatsPoller, "setEnabled" | "setVisible" | "stop" | "snapshot" | "revive" | "skipWorktree" | "unskipWorktree">
  pr: Pick<PRStatusBridge, "snapshot" | "remove"> & {
    poller: Pick<
      PRStatusBridge["poller"],
      "setEnabled" | "setVisible" | "stop" | "refreshChild" | "refreshPRs" | "refresh" | "refreshAll"
    >
    replay?(): void
  }
}

export type StatsOutMessage =
  | { type: "agentManager.worktreeStats"; projectId?: string; stats: WorktreeStats[] }
  | { type: "agentManager.localStats"; projectId?: string; stats: LocalStats }
  | { type: "agentManager.prStatus"; projectId?: string; worktreeId: string; pr: PRStatus | null }
  | { type: "agentManager.prError"; projectId?: string; error: "gh_missing" | "gh_auth" | "fetch_failed" }

type StatsMessage = Extract<AgentManagerOutMessage, { type: "agentManager.worktreeStats" | "agentManager.localStats" }>

interface PollerDeps {
  active?: (id: string) => PollerPair | undefined
  supervising?: () => boolean
  dirtyFiles?: () => string[]
  git: GitOps
  semaphore: Semaphore
  hot?: () => Set<string>
  post: (msg: StatsOutMessage) => void
  openExternal: (url: string) => void
  visible: () => boolean
  log: (...args: unknown[]) => void
  mergeMethods?: Pick<Host, "getPRMergeMethod" | "savePRMergeMethod">
}

/** True when the last reconcile decided this worktree cannot answer a git or gh query. */
function unhealthyWorktree(ctx: ProjectContext, id: string): boolean {
  const entry = ctx.report?.entries.find((item) => item.id === id)
  return entry !== undefined && broken(entry.health)
}

function hot(state: WorktreeStateManager | undefined): Set<string> {
  const result = new Set<string>()
  const target = state?.getActiveTarget()
  if (target?.kind === "worktree") result.add(target.worktreeId)
  if (target?.kind === "session") {
    const id = state?.getSession(target.sessionId)?.worktreeId
    if (id) result.add(id)
  }
  return result
}

interface ProjectSource {
  state: () => WorktreeStateManager | undefined
  root: () => string | undefined
  projectId: () => string | undefined
  isUnhealthy?: (worktreeId: string) => boolean
  expanded?: () => boolean
  postToWebview: (msg: AgentManagerOutMessage) => void
}

function createPR(deps: PollerDeps, source: ProjectSource) {
  return PRStatusBridge.create({
    dirtyFiles: deps.dirtyFiles,
    getWorktrees: () => {
      const worktrees = source.state()?.getWorktrees() ?? []
      return source.expanded?.() === false ? worktrees.filter((wt) => wt.ownerSessionId) : worktrees
    },
    getWorkspaceRoot: source.root,
    projectId: source.projectId,
    isUnhealthy: source.isUnhealthy,
    postToWebview: source.postToWebview,
    updateWorktreePR: (id, n, u, s) => source.state()?.updateWorktreePR(id, n, u, s),
    hasPersistedPR: (id) => !!source.state()?.getWorktree(id)?.prNumber,
    openExternal: deps.openExternal,
    log: deps.log,
    semaphore: deps.semaphore,
    conflicts: (cwd, remote, base, head) => deps.git.conflicts(cwd, remote, base, head),
    getPRMergeMethod: (repo) => deps.mergeMethods?.getPRMergeMethod?.(repo),
    savePRMergeMethod: async (repo, method) => {
      await deps.mergeMethods?.savePRMergeMethod?.(repo, method)
    },
  })
}

/** Create the real poller pair for one project context. */
function createPollerPair(ctx: ProjectContext, deps: PollerDeps, expanded: () => boolean): PollerPair {
  const state = () => ctx.peekState()
  const stats = new GitStatsPoller({
    getWorktrees: () => state()?.getWorktrees() ?? [],
    getWorkspaceRoot: () => ctx.root,
    getHotWorktreeIds: deps.hot ?? (() => hot(state())),
    git: deps.git,
    semaphore: deps.semaphore,
    isUnhealthy: (id) => unhealthyWorktree(ctx, id),
    log: deps.log,
    onStats: (stats) => deps.post({ type: "agentManager.worktreeStats", projectId: ctx.id, stats }),
    onLocalStats: (stats) => deps.post({ type: "agentManager.localStats", projectId: ctx.id, stats }),
  })
  const pr = createPR(deps, {
    state,
    expanded,
    root: () => ctx.root,
    projectId: () => ctx.id,
    postToWebview: (m) => deps.post({ ...m, projectId: ctx.id } as StatsOutMessage),
    isUnhealthy: (id) => unhealthyWorktree(ctx, id),
  })
  return { stats, pr }
}

export class ProjectPollers {
  private readonly pollers = new Map<string, PollerPair>()
  private readonly collapsed = new Set<string>()
  private readonly cache = new Map<string, { worktrees?: StatsOutMessage; local?: StatsOutMessage }>()

  constructor(
    private readonly deps: PollerDeps,
    private readonly create: typeof createPollerPair = createPollerPair,
  ) {}

  private pair(id: string | undefined): PollerPair | undefined {
    if (id === undefined) return
    return this.deps.active?.(id) ?? this.pollers.get(id)
  }

  get(id: string): { stats: PollerPair["stats"]; pr: Pick<PRStatusBridge, "snapshot" | "remove"> } | undefined {
    return this.pair(id)
  }

  prs(projectId: string | undefined): Map<string, PRStatus> {
    return this.pair(projectId)?.pr.snapshot() ?? new Map()
  }

  async refreshChild(projectId: string, id: string) {
    return this.pair(projectId)?.pr.poller.refreshChild(id)
  }

  async refreshPRs(projectId: string | undefined, ids: string[]): Promise<Map<string, PRStatus | null>> {
    return this.pair(projectId)?.pr.poller.refreshPRs(ids) ?? new Map()
  }

  revive(projectId: string, worktreeId: string): void {
    const pair = this.pair(projectId)
    pair?.stats.revive(worktreeId)
    pair?.pr.poller.refresh(worktreeId, true)
  }

  /**
   * Record the latest stats per project on the way to the webview. A poller
   * only emits when something changed, so a webview that mounts (or reloads)
   * after an emit would otherwise keep its stats placeholders forever.
   */
  private recording(id: string): PollerDeps {
    return {
      ...this.deps,
      post: (msg) => {
        const entry = this.cache.get(id) ?? {}
        if (msg.type === "agentManager.worktreeStats") entry.worktrees = msg
        if (msg.type === "agentManager.localStats") entry.local = msg
        this.cache.set(id, entry)
        this.deps.post(msg)
      },
    }
  }

  /** Re-post the latest background project stats and PR statuses. */
  replay(): void {
    for (const [id, pair] of this.pollers) {
      const entry = this.cache.get(id)
      if (entry?.worktrees) this.deps.post(entry.worktrees)
      if (entry?.local) this.deps.post(entry.local)
      pair.pr.replay?.()
    }
  }

  /** Collapsed projects only need PR polling while they own supervised checkouts. */
  sync(contexts: ProjectContexts): void {
    const remaining = new Set(this.pollers.keys())
    for (const snap of contexts.snapshots()) {
      if (snap.active || snap.missing) continue
      const ctx = contexts.get(snap.id)
      if (!ctx) continue
      remaining.delete(ctx.id)
      this.background(contexts, ctx)
    }
    for (const id of remaining) this.stop(id)
  }

  /** A worker can start or finish after its project was collapsed. */
  background(contexts: ProjectContexts, ctx: ProjectContext): void {
    const state = ctx.peekState()
    if (!state || contexts.get(ctx.id) !== ctx) return
    const expanded = contexts.isExpanded(ctx.id)
    if (!expanded && !(this.deps.supervising?.() && state.getWorktrees().some((wt) => wt.ownerSessionId))) {
      return this.stop(ctx.id)
    }
    const existing = this.pollers.get(ctx.id)
    if (!expanded) this.collapsed.add(ctx.id)
    if (existing) {
      existing.stats.setEnabled(expanded)
      if (expanded && this.collapsed.delete(ctx.id)) existing.pr.poller.refreshAll()
      return
    }
    const pair = this.create(ctx, this.recording(ctx.id), () => contexts.isExpanded(ctx.id))
    pair.stats.setVisible(this.deps.visible())
    pair.pr.poller.setVisible(this.deps.visible())
    pair.stats.setEnabled(expanded)
    pair.pr.poller.setEnabled(true)
    this.pollers.set(ctx.id, pair)
  }

  private stop(id: string): void {
    const pair = this.pollers.get(id)
    pair?.stats.stop()
    pair?.pr.poller.stop()
    this.pollers.delete(id)
    this.collapsed.delete(id)
    this.cache.delete(id)
  }

  setVisible(visible: boolean): void {
    for (const pair of this.pollers.values()) {
      pair.stats.setVisible(visible)
      pair.pr.poller.setVisible(visible)
    }
  }

  dispose(): void {
    for (const id of this.pollers.keys()) this.stop(id)
  }
}

interface ActivePollerDeps extends Omit<PollerDeps, "active" | "post"> {
  supervising: () => boolean
  state: () => WorktreeStateManager | undefined
  root: () => string | undefined
  activeId: () => string | undefined
  post: (msg: AgentManagerOutMessage) => void
  cache: (msg: StatsMessage) => void
  presence: (result: WorktreePresenceResult) => void
  /** Worktrees the health reconcile says cannot answer; skipped instead of polled. */
  isUnhealthy?: (worktreeId: string) => boolean
}

/** Create the provider's poller trio: singleton active-project pollers plus per-project background pollers. */
export function createPollers(opts: ActivePollerDeps) {
  const stats = new GitStatsPoller({
    getWorktrees: () => opts.state()?.getWorktrees() ?? [],
    getWorkspaceRoot: opts.root,
    getHotWorktreeIds: opts.hot ?? (() => hot(opts.state())),
    semaphore: opts.semaphore,
    onStats: (stats) => {
      const msg = { type: "agentManager.worktreeStats" as const, projectId: opts.activeId(), stats }
      opts.cache(msg)
      opts.post(msg)
    },
    onLocalStats: (stats) => {
      const msg = { type: "agentManager.localStats" as const, projectId: opts.activeId(), stats }
      opts.cache(msg)
      opts.post(msg)
    },
    onWorktreePresence: opts.presence,
    isUnhealthy: opts.isUnhealthy,
    log: opts.log,
    git: opts.git,
  })
  const pr = createPR(opts, {
    state: opts.state,
    root: opts.root,
    postToWebview: (m) => opts.post(m.type === "agentManager.prStatus" ? { ...m, projectId: opts.activeId() } : m),
    isUnhealthy: opts.isUnhealthy,
    projectId: opts.activeId,
  })
  const projects = new ProjectPollers({
    ...opts,
    active: (id) => opts.activeId() === id ? { stats, pr } : undefined,
  })
  return { stats, pr, projects }
}
