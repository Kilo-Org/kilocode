// Builds agent coordination from the Agent Manager provider. Kept out of the provider so its file does not grow.
import type { AgentManagerConnection } from "../connection"
import type { ProjectContexts } from "../project/contexts"
import type { PRStatusBridge } from "../pr-status-bridge"
import type { WorktreeStateManager } from "../WorktreeStateManager"
import { ownedLink } from "./links"
import type { Children } from "./release"
import { AgentUpdates, type Child } from "./updates"

interface Source {
  readonly connection: AgentManagerConnection
  readonly contexts: ProjectContexts
  readonly prBridge: PRStatusBridge
  readonly childWorktrees: Children
  log(...args: unknown[]): void
}

export function createUpdates(p: Source): AgentUpdates {
  return new AgentUpdates({
    children: () => [...p.contexts.values()].flatMap((ctx) => linkedChildren(ctx.peekState())),
    prs: () => p.prBridge.snapshot(),
    refresh: (id) => p.prBridge.poller.refreshChild(id),
    client: () => p.connection.client(),
    onEvent: (listener) => p.connection.onEvent(listener),
    free: (child) => p.childWorktrees.free({ sessionId: child.sessionId }),
    log: (...args) => p.log(...args),
  })
}

export function linkedChildren(state: WorktreeStateManager | undefined): Child[] {
  if (!state) return []
  const children = state.getSessions().flatMap((session): Child[] => {
    const link = ownedLink(state, session)
    if (!link) return []
    return [
      {
        sessionId: session.id,
        parentSessionId: link.parent.id,
        worktreeId: link.worktree.id,
        name: link.worktree.label ?? link.worktree.branch,
      },
    ]
  })
  // A merge notification is delivered after cleanup, when only the freed record remains.
  for (const child of state.getFreed()) {
    if (!state.getSession(child.parentSessionId)) continue
    children.push({ sessionId: child.id, parentSessionId: child.parentSessionId, name: child.label ?? child.branch })
  }
  return children
}
