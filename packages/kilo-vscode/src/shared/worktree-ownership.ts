export interface WorktreeDeletion {
  worktreeId: string
  scope: "worker" | "family"
}

export interface DeleteWorktreeRequest extends WorktreeDeletion {
  type: "agentManager.deleteWorktree"
  projectId?: string
}

/** Closing a coordinator tab ungroups its workers but never authorizes a family cascade from them. */
export function deletionScope(worktree: { ownerSessionId?: string }) {
  return worktree.ownerSessionId ? "worker" : "family"
}

/** A guest can have a parent without owning the checkout it runs in. */
export function ownedWorker<
  S extends { id: string; worktreeId: string | null; parentSessionId?: string },
  W extends { id: string; ownerSessionId?: string },
>(session: S, worktree: W | undefined) {
  if (!session.parentSessionId || !worktree || worktree.id !== session.worktreeId || worktree.ownerSessionId !== session.id)
    return
  return { session, parentSessionId: session.parentSessionId, worktree }
}
