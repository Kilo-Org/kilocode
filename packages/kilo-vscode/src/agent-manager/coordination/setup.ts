import { lstat, readFile } from "node:fs/promises"
import { join } from "node:path"
import { STATE_DIR } from "../constants"
import { isRestrictedRoot } from "../home-workspace"
import type { ProjectContext } from "../project/context"
import type { AgentManagerConnection } from "../connection"
import type { ProjectContexts } from "../project/contexts"
import type { ProjectPollers } from "../project/pollers"
import { ownedLink } from "./links"
import { recoverProject } from "./recovery"
import type { Children } from "./release"
import { AgentUpdates, type Child } from "./updates"

interface Source {
  readonly connection: AgentManagerConnection
  readonly contexts: ProjectContexts
  readonly projectPollers: Pick<ProjectPollers, "get">
  readonly childWorktrees: Children
  log(...args: unknown[]): void
}

export function recoverLoaded(p: Source & {
  panel?: object
  updates?: object
  removedSessions: ReadonlySet<string>
  pushState(ctx: ProjectContext): void
}) {
  if (!p.panel || !p.updates) return
  for (const ctx of p.contexts.values()) recoverProject(p, ctx, () => p.pushState(ctx))
}

/** On reload, find saved workers without expanding or initializing every registered repository. */
export async function restoreSupervision(p: {
  contexts: ProjectContexts
  panel: object | undefined
  updates?: object
  initExpanded(ctx: ProjectContext): void
}) {
  if (!p.panel || !p.updates) return
  const projects = p.contexts.snapshots().filter(
    (item) => !item.active && !item.expanded && !item.missing && !item.initialized && !isRestrictedRoot(item.root),
  )
  // Probe one file at a time. Larger projects still load normally when explicitly opened.
  for (const { id, root } of projects) {
    const saved = await hasWorkers(join(root, STATE_DIR, "agent-manager.json"))
    if (!p.panel || !p.updates) return
    if (!saved || p.contexts.isActive(id) || p.contexts.isExpanded(id)) continue
    const ctx = p.contexts.resolve(id)
    if (ctx && !ctx.loaded) p.initExpanded(ctx)
  }
}

async function hasWorkers(path: string) {
  const file = await lstat(path).catch(() => undefined)
  if (!file?.isFile() || file.size > 4 * 1024 * 1024) return false
  // Only a hint: normal initialization loads the state and verifies ownership links.
  const saved = await readFile(path, "utf8").catch(() => undefined)
  return saved?.includes('"ownerSessionId"')
}

export function createUpdates(p: Source): AgentUpdates {
  return new AgentUpdates({
    inventory: () => inventory(p.contexts),
    prs: (projectId) => p.projectPollers.get(projectId)?.pr.snapshot() ?? new Map(),
    refresh: async (projectId, id) => p.projectPollers.get(projectId)?.pr.poller.refreshChild(id),
    client: () => p.connection.client(),
    onEvent: (listener) => p.connection.onEvent(listener),
    free: (child) => p.childWorktrees.free({ sessionId: child.sessionId }),
    log: (...args) => p.log(...args),
  })
}

function inventory(contexts: ProjectContexts) {
  const children: Child[] = []
  const owners = new Set<string>()
  const retained = new Set<string>()
  let loading = false
  for (const ctx of contexts.values()) {
    // Cold projects may never open. Only an in-flight load can temporarily present an empty state.
    if (ctx.lifecycle === "initializing") loading = true
    const state = ctx.peekState()
    if (!state) continue
    // Closing a tab can temporarily hide the link without removing the worker's checkout.
    for (const wt of state.getWorktrees()) {
      if (!wt.ownerSessionId) continue
      const session = state.getSession(wt.ownerSessionId)
      if (!session && !state.isSessionClosed(wt.ownerSessionId)) continue
      owners.add(wt.ownerSessionId)
      retained.add(wt.ownerSessionId)
      if (!session?.parentSessionId) continue
      retained.add(session.parentSessionId)
      if (session.worktreeId !== wt.id || !ownedLink(state, session)) continue
      children.push({
        projectId: ctx.id,
        sessionId: session.id,
        parentSessionId: session.parentSessionId,
        worktreeId: wt.id,
        recovered: wt.recoveredOwner,
        name: wt.label ?? wt.branch,
      })
    }
    // A merge notification is delivered after cleanup, when only the freed record remains.
    for (const child of state.getFreed()) {
      retained.add(child.id)
      retained.add(child.parentSessionId)
      if (!state.getSession(child.parentSessionId)) continue
      children.push({
        projectId: ctx.id,
        sessionId: child.id,
        parentSessionId: child.parentSessionId,
        name: child.label ?? child.branch,
      })
    }
  }
  return { children, owners, retained: loading ? undefined : retained }
}
