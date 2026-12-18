import type { Worktree, WorktreeStateManager } from "../WorktreeStateManager"
import { ownedWorker } from "../../shared/worktree-ownership"

/** Deletions can overlap, so a session stays guarded until the last one finishes. */
const deleting = new Map<string, number>()

export function isDeletingSession(sessionId: string): boolean {
  return deleting.has(sessionId)
}

export function isDeletingWorktree(worktreeId: string): boolean {
  return deleting.has(`worktree:${worktreeId}`)
}

/** Guard both the parent sessions and any destination a guest could join during teardown. */
export async function withDeleting<T>(sessions: Iterable<string>, worktrees: Worktree[], task: () => Promise<T>): Promise<T> {
  const unique = new Set([...sessions, ...worktrees.map((wt) => `worktree:${wt.id}`)])
  for (const id of unique) deleting.set(id, (deleting.get(id) ?? 0) + 1)
  try {
    return await task()
  } finally {
    for (const id of unique) {
      const next = (deleting.get(id) ?? 1) - 1
      if (next <= 0) deleting.delete(id)
      else deleting.set(id, next)
    }
  }
}

/** Only follow owned checkouts, never guests. Reverse levels, not siblings, so a failed deletion leaves parents intact. */
export function cascade(state: WorktreeStateManager, root: string) {
  const owned = new Map(state.getWorktrees().map((wt) => [wt.ownerSessionId, wt]))
  const residents = new Map<string, string[]>()
  const children = new Map<string, Worktree[]>()
  for (const session of state.getSessions()) {
    if (!session.worktreeId) continue
    pushMap(residents, session.worktreeId, session.id)
    const child = ownedWorker(session, owned.get(session.id))
    if (child) pushMap(children, child.parentSessionId, child.worktree)
  }

  const sessions = new Set(residents.get(root))
  const levels: Worktree[][] = []
  let frontier = [...sessions]
  while (frontier.length) {
    const level: Worktree[] = []
    const next: string[] = []
    for (const child of frontier.flatMap((parent) => children.get(parent) ?? [])) {
      const owner = child.ownerSessionId
      if (!owner || sessions.has(owner)) continue
      level.push(child)
      // Visit the owner first, then other sessions that may have started grandchildren here.
      for (const id of [owner, ...(residents.get(child.id) ?? [])]) {
        if (sessions.has(id)) continue
        sessions.add(id)
        next.push(id)
      }
    }
    if (level.length) levels.push(level)
    frontier = next
  }
  return { sessions, descendants: levels.reverse().flat() }
}

function pushMap<T>(map: Map<string, T[]>, key: string, item: T): void {
  const list = map.get(key)
  if (list) list.push(item)
  else map.set(key, [item])
}
