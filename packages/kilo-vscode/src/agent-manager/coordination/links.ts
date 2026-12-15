import type { ManagedSession, WorktreeStateManager } from "../WorktreeStateManager"

/** A Local session can coordinate worktrees, but a Local or guest worker does not own one. */
export function ownedLink(state: WorktreeStateManager, session: ManagedSession) {
  if (!session.parentSessionId || !session.worktreeId) return
  const worktree = state.getWorktree(session.worktreeId)
  if (worktree?.ownerSessionId !== session.id) return
  const parent = state.getSession(session.parentSessionId)
  if (!parent || parent.worktreeId === worktree.id) return
  return { parent, worktree }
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
