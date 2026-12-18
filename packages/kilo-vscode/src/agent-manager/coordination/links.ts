import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import type { ManagedSession, WorktreeStateManager } from "../WorktreeStateManager"
import { ownedWorker } from "../../shared/worktree-ownership"
import { rootSession } from "./root-session"

export function childMetadata(state: WorktreeStateManager | undefined, sessionId?: string, owner?: string) {
  const epic = rootSession(state, sessionId)
  if (!epic) return {}
  // Only owned worktrees join the board. Local and guest sessions can still share the scratchpad.
  const swarm = state && owner && coordinationRoot(state, owner)
  return {
    [KiloAgentManagerRpc.SCRATCHPAD_METADATA_KEY]: epic,
    ...(swarm && { [KiloAgentManagerRpc.SWARM_METADATA_KEY]: swarm }),
  }
}

/** A Local session can coordinate worktrees, but a Local or guest worker does not own one. */
export function ownedLink(state: WorktreeStateManager, session: ManagedSession) {
  if (!session.worktreeId) return
  const child = ownedWorker(session, state.getWorktree(session.worktreeId))
  if (!child) return
  const parent = state.getSession(child.parentSessionId)
  if (!parent || parent.worktreeId === child.worktree.id) return
  return { parent, worktree: child.worktree }
}

/** Follow only owned worktree links. Sharing a checkout or a scratchpad is not a coordination link. */
export function coordinationRoot(state: WorktreeStateManager, id: string) {
  const seen = new Set<string>()
  let session = state.getSession(id)
  while (session && !seen.has(session.id)) {
    seen.add(session.id)
    const link = ownedLink(state, session)
    if (!link) return session.id
    session = link.parent
  }
}
