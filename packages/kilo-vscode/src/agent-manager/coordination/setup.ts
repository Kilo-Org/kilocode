// Builds agent coordination from the Agent Manager provider. Kept out of the provider so its file does not grow.
import type { AgentManagerConnection } from "../connection"
import type { ProjectContexts } from "../project/contexts"
import type { PRStatusBridge } from "../pr-status-bridge"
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
    inventory: () => inventory(p.contexts),
    prs: () => p.prBridge.snapshot(),
    refresh: (id) => p.prBridge.poller.refreshChild(id),
    client: () => p.connection.client(),
    onEvent: (listener) => p.connection.onEvent(listener),
    free: (child) => p.childWorktrees.free({ sessionId: child.sessionId }),
    log: (...args) => p.log(...args),
  })
}

function inventory(contexts: ProjectContexts) {
  const children: Child[] = []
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
      retained.add(wt.ownerSessionId)
      if (!session?.parentSessionId) continue
      retained.add(session.parentSessionId)
      if (session.worktreeId !== wt.id || !ownedLink(state, session)) continue
      children.push({
        sessionId: session.id,
        parentSessionId: session.parentSessionId,
        worktreeId: wt.id,
        name: wt.label ?? wt.branch,
      })
    }
    // A merge notification is delivered after cleanup, when only the freed record remains.
    for (const child of state.getFreed()) {
      retained.add(child.id)
      retained.add(child.parentSessionId)
      if (!state.getSession(child.parentSessionId)) continue
      children.push({ sessionId: child.id, parentSessionId: child.parentSessionId, name: child.label ?? child.branch })
    }
  }
  return { children, retained: loading ? undefined : retained }
}
