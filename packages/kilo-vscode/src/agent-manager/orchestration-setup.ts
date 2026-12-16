import type { AgentManagerConnection } from "./connection"
import { AgentManagerOrchestrationBridge } from "./orchestration-bridge"
import type { ProjectContexts } from "./project/contexts"
import type { ProjectContext } from "./project/context"
import type { ProjectScope } from "./project/scope"
import type { WorktreeStateManager } from "./WorktreeStateManager"
import type { WorktreeStats, LocalStats } from "./GitStatsPoller"
import type { PollerPair } from "./project/pollers"
import { initContextState } from "./project/init"
import { pathKey } from "./project/paths"
import type { Children } from "./coordination/release"

export interface OrchestrationBridgeDeps {
  connection: AgentManagerConnection
  swarmWorktrees: () => boolean
  contexts: ProjectContexts
  projectScope: ProjectScope
  getRoot: () => string | undefined
  getState: () => WorktreeStateManager | undefined
  getStateReady: () => Promise<void> | undefined
  initStateReady: () => Promise<void>
  getStats: (projectId: string) => Promise<{ worktrees: WorktreeStats[]; local?: LocalStats }>
  prBridge: (projectId: string) => PollerPair["pr"] | undefined
  pushState: (ctx?: ProjectContext) => void
  hasPanelSession: (id: string) => boolean
  closeSession: (id: string) => Promise<unknown>
  postSessionClosed: (id: string, projectId?: string) => void
  prompted?: (sessionID: string, targetSessionID: string, reply: boolean) => void
  release?: (input: { sessionID: string; caller: string; force: boolean }) => Promise<string | undefined>
  stopChild?: (input: { sessionID: string; caller: string }) => Promise<boolean | string>
  reopen?: (input: { sessionID: string; caller: string }) => Promise<{ worktreeId: string; branch: string } | string>
  restart?: Children["restart"]
  log: (...args: unknown[]) => void
}

export function createOrchestrationBridge(deps: OrchestrationBridgeDeps): AgentManagerOrchestrationBridge {
  // The backend can report a realpath while the worktree was filed through a symlink.
  const project = (dir?: string) => {
    if (!dir) return
    const known = deps.contexts.byDirectory(dir)
    if (known) return known
    const key = pathKey(dir)
    return [...deps.contexts.values()].find((ctx) => pathKey(ctx.root) === key || ctx.peekState()?.findWorktreeByPath(dir))
  }
  return new AgentManagerOrchestrationBridge(deps.connection, {
    swarmWorktrees: deps.swarmWorktrees,
    root: (dir) => project(dir)?.root ?? deps.getRoot(),
    state: (dir) => project(dir)?.peekState() ?? deps.getState(),
    ready: async (dir) => {
      const ctx = project(dir)
      if (ctx && ctx.id !== deps.contexts.active()?.id) {
        await initContextState(ctx, (...args) => deps.log(...args))
        return ctx.stateManager()
      }
      const ready = deps.getStateReady() ?? deps.initStateReady()
      await ready
      return ctx ? ctx.peekState() : deps.getState()
    },
    stats: async (dir) => {
      const ctx = project(dir)
      return ctx ? deps.getStats(ctx.id) : { worktrees: [] }
    },
    prs: (dir) => {
      const ctx = project(dir)
      return (ctx && deps.prBridge(ctx.id)?.snapshot()) ?? new Map()
    },
    refreshPRs: async (dir, ids) => {
      const ctx = project(dir)
      return (ctx && deps.prBridge(ctx.id)?.poller.refreshPRs(ids)) ?? new Map()
    },
    push: (dir) => deps.pushState(project(dir)),
    resolve: (id, dir) => {
      const ctx = project(dir)
      const state = ctx?.peekState()
      if (state?.isSessionClosed(id)) return undefined
      const stored = state?.getSession(id)
      if (stored) return stored
      if (!ctx) return undefined
      const live = ctx.sessions().find((session) => session.id === id)
      if (!live?.worktreeId || !state?.getWorktree(live.worktreeId)) return undefined
      return { id, worktreeId: live.worktreeId, createdAt: String(live.time.created) }
    },
    managed: (id, dir) => {
      const ctx = project(dir)
      if (ctx) {
        const state = ctx.peekState()
        return !state?.isSessionClosed(id) && (!!state?.getSession(id) || ctx.hasLiveSession(id))
      }
      return deps.hasPanelSession(id) || !!deps.getState()?.getSession(id)
    },
    close: async (id, dir) => {
      const ctx = project(dir)
      if (ctx) {
        const state = ctx.peekState()
        const stored = state?.getSession(id)
        const live = ctx.sessions().find((session) => session.id === id)
        const wt = live?.worktreeId ? state?.getWorktree(live.worktreeId) : undefined
        await deps.projectScope.run(ctx, () => deps.closeSession(id))
        state?.closeSession(id, wt?.id ?? stored?.worktreeId ?? null)
        await state?.flush()
        ctx.removeLiveSession(id)
      } else {
        await deps.closeSession(id)
      }
      deps.postSessionClosed(id, ctx?.id)
    },
    directories: () => {
      const all: string[] = []
      for (const ctx of deps.contexts.values()) {
        all.push(ctx.root)
        for (const wt of ctx.peekState()?.getWorktrees() ?? []) {
          if (wt.path) all.push(wt.path)
        }
      }
      if (all.length === 0) {
        const root = deps.getRoot()
        if (root) all.push(root)
      }
      return all
    },
    prompted: deps.prompted,
    release: deps.release,
    stopChild: deps.stopChild,
    reopen: deps.reopen,
    restart: deps.restart,
    log: (...args) => deps.log(...args),
  })
}
