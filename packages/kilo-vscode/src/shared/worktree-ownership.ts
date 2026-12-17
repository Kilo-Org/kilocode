import type { FreedChild, ManagedSession, WorktreeState } from "../agent-manager/worktree-state-types"

export interface AddSessionToWorktreeRequest {
  type: "agentManager.addSessionToWorktree"
  projectId?: string
  worktreeId: string
  sessionId?: string
  /** Requested for a new tab only. The host checks that this is still the sole coordinator. */
  sharedSessionId?: string
}

/** A guest, Local child or planning folder cannot establish a Swarm in a checkout. */
export function tabSwarm(
  worktreeId: string,
  worktrees: WorktreeState[],
  sessions: ManagedSession[],
  freed: FreedChild[],
) {
  const trees = new Map(worktrees.map((tree) => [tree.id, tree]))
  const tree = trees.get(worktreeId)
  if (!tree || tree.ownerSessionId) return
  const parents = new Set(freed.map((child) => child.parentSessionId))
  for (const session of sessions) {
    if (!session.worktreeId || session.worktreeId === worktreeId) continue
    const worker = ownedWorker(session, trees.get(session.worktreeId))
    if (worker) parents.add(worker.parentSessionId)
  }
  const roots = sessions.filter((s) =>
    s.worktreeId === worktreeId && !s.parentSessionId && !s.sharedSessionId && parents.has(s.id),
  )
  if (roots.length === 1) return roots[0]!.id
}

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
