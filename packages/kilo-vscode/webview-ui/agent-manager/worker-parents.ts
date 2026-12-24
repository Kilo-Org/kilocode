import type { ManagedSessionState, ProjectSessionInfo } from "../src/types/messages/agent-manager"
import type { ProjectStore } from "./project/store"
import { groupProjectSessions } from "./project/sessions-live"
import { firstOrderedTitle } from "./tab-order"

export type WorkerTarget = { parent?: string; worktreeId?: string }

export function eligibleParent(session: ManagedSessionState, target?: WorkerTarget) {
  if (session.parentSessionId || session.sharedSessionId) return false
  if (target?.parent) return session.id === target.parent
  return !target?.worktreeId || session.worktreeId === target.worktreeId
}

/** The session owns the Swarm. A branch alone cannot distinguish two tabs in the same checkout. */
export function workerParents(
  store: Pick<ProjectStore, "managedSessions" | "worktrees" | "tabOrder">,
  sessions: ProjectSessionInfo[],
  labels: { local: string; untitled: string },
  tabs: string[],
  target?: WorkerTarget,
) {
  const titles = new Map(sessions.map((s) => [s.id, s.title]))
  const grouped = groupProjectSessions(sessions)
  const order = store.tabOrder()
  const worktrees = new Map(store.worktrees().map((wt) => {
    const name = wt.label || firstOrderedTitle(grouped.worktrees.get(wt.id) ?? [], order[wt.id], wt.branch)
    return [wt.id, { name, branch: wt.branch }]
  }))
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  const parents = store.managedSessions().flatMap((session) => {
    if (!eligibleParent(session, { worktreeId: target?.worktreeId })) return []
    const wt = session.worktreeId ? worktrees.get(session.worktreeId) : undefined
    if (session.worktreeId && !wt) return []
    const title = titles.get(session.id) || labels.untitled
    const worktree = wt?.name ?? labels.local
    const key = `${session.worktreeId}:${title}`
    if (seen.has(key)) duplicates.add(key)
    seen.add(key)
    return [{ id: session.id, key, title, worktree, branch: wt?.branch, worktreeId: session.worktreeId }]
  })
  return parents.filter((item) => !target?.parent || target.parent === item.id).map((item) => {
    if (!duplicates.has(item.key)) return item
    const index = (tabs.includes(item.id) ? tabs : order[item.worktreeId ?? "local"] ?? []).indexOf(item.id)
    const suffix = index < 0 ? item.id.slice(-6) : `#${index + 1}`
    return { ...item, title: `${item.title} · ${suffix}` }
  })
}

export type WorkerParent = ReturnType<typeof workerParents>[number]

export function defaultParent(options: WorkerParent[], active?: string, target?: WorkerTarget) {
  if (target?.parent) return target.parent
  if (options.some((item) => item.id === active)) return active
  if (target?.worktreeId && options.length > 1) return
  return options[0]?.id
}
