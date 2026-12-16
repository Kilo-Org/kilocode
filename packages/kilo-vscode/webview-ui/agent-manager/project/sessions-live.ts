import { createMemo } from "solid-js"
import type { ManagedSessionState } from "../../src/types/messages/agent-manager"
import type { ProjectSessionInfo, SessionInfo } from "../../src/types/messages/agent-manager"
import { isKnownRootSession } from "../navigate"

export function groupProjectSessions(sessions: ProjectSessionInfo[]) {
  const local: ProjectSessionInfo[] = []
  const worktrees = new Map<string, ProjectSessionInfo[]>()
  for (const session of sessions) {
    if (session.worktreeId === null) {
      local.push(session)
      continue
    }
    const list = worktrees.get(session.worktreeId) ?? []
    list.push(session)
    worktrees.set(session.worktreeId, list)
  }
  return { local, worktrees }
}

/** History also covers worktrees whose live store hasn't loaded the session list yet. */
export function createProjectHistory(opts: {
  history: () => string | undefined
  current: () => string | undefined
  catalog: () => Record<string, ProjectSessionInfo[]>
  sessions: () => SessionInfo[]
  managed: () => ManagedSessionState[]
}) {
  const historySessionIds = createMemo(() => {
    const pid = opts.history()
    if (!pid || pid === opts.current()) return undefined
    return new Set((opts.catalog()[pid] ?? []).filter(isKnownRootSession).map((item) => item.id))
  })
  const historyList = createMemo(() => {
    const known = new Map(opts.sessions().map((session) => [session.id, session]))
    for (const project of new Set([opts.current(), opts.history()])) {
      if (!project) continue
      for (const session of opts.catalog()[project] ?? [])
        if (!known.has(session.id)) known.set(session.id, session)
    }
    return [...known.values()]
      .filter((session) => isKnownRootSession(session) || opts.managed().some((item) => item.id === session.id && item.worktreeId))
      .toSorted((a, b) => b.time.updated - a.time.updated)
  })
  return { historySessionIds, historyList }
}

/**
 * Sidebar session lists per project. Background projects use the pushed
 * snapshot; the active project is overlaid with the live session store so a
 * freshly created session shows up without waiting for a backend re-list.
 * Extras are restricted to sessions the project itself tracks (managed or
 * open in its local tabs) so stale entries from another project's store
 * can never bleed in after a switch.
 */
export function createProjectSessionsLive(opts: {
  base: () => Record<string, ProjectSessionInfo[]>
  pid: () => string | undefined
  store: () => SessionInfo[]
  managed: () => ManagedSessionState[]
  locals: () => Set<string>
}) {
  const sessions = createMemo(() => {
    const base = opts.base()
    const pid = opts.pid()
    if (!pid) return base
    const pushed = base[pid] ?? []
    const store = opts.store()
    if (store.length === 0) return base
    const managed = new Map(opts.managed().map((ms) => [ms.id, ms.worktreeId]))
    const live = new Map(store.filter(isKnownRootSession).map((item) => [item.id, item]))
    const merged = pushed.map((item) => {
      const fresh = live.get(item.id)
      const worktreeId = managed.has(item.id) ? managed.get(item.id)! : item.worktreeId
      return fresh ? { ...fresh, worktreeId } : worktreeId === item.worktreeId ? item : { ...item, worktreeId }
    })
    const known = new Set(pushed.map((item) => item.id))
    const owned = (id: string) => managed.has(id) || opts.locals().has(id)
    const extra = store
      .filter((item) => isKnownRootSession(item) && !known.has(item.id) && owned(item.id))
      .map((item) => ({ ...item, worktreeId: managed.get(item.id) ?? null }))
    if (extra.length === 0 && merged.every((item, index) => item === pushed[index])) return base
    return { ...base, [pid]: [...merged, ...extra] }
  })
  return Object.assign(sessions, {
    current: () => sessions()[opts.pid() ?? ""] ?? [],
  })
}
