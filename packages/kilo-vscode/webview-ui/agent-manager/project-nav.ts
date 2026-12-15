import { createMemo, type Accessor } from "solid-js"
import type { AgentManagerSidebarTarget, AgentProjectSnapshot } from "../src/types/messages/agent-manager"
import { families, worktreePR } from "./coordination/children"
import type { createExpanded } from "./coordination/state"
import { LOCAL, resolveProjectNav, type NavEntry, type NavParent } from "./navigate"
import type { ProjectStore } from "./project/store"
import { buildShortcutMap, buildSidebarOrder } from "./section-helpers"

interface ProjectNavDeps {
  projects: Accessor<AgentProjectSnapshot[]>
  store: (projectId: string) => ProjectStore | undefined
  activeProjectId: Accessor<string | undefined>
  selection: Accessor<string | null>
  currentSessionID: Accessor<string | undefined>
  expanded: ReturnType<typeof createExpanded>
  bindings: Accessor<Record<string, string>>
}

/** Use the sidebar's project store, including optimistic reorders and pending checkout reservations. */
export function projectEntries(store: ProjectStore): NavParent[] {
  const projectId = store.id
  const trees = store.worktrees()
  const family = families(store.managedSessions(), trees, store.freed(), store.pending())
  const byId = new Map(trees.map((wt) => [wt.id, wt]))
  const group = (row: string | null) => ({
    hasGroup: family.rows.has(row) || family.starting.has(row) || family.freed.has(row),
    workers: (family.rows.get(row) ?? [])
      .map((id) => {
        const wt = byId.get(id)!
        return {
          id: `${projectId}:${id}`,
          target: { projectId, kind: "session" as const, sessionId: wt.ownerSessionId! },
          merged: worktreePR(wt, store.prStatuses()[id])?.state === "merged",
        }
      })
      // families already uses creation order. ChildRows puts merged PRs in a separate block at the end.
      .sort((a, b) => Number(a.merged) - Number(b.merged)),
  })
  const parents = buildSidebarOrder(
    trees.filter((wt) => !family.grouped.has(wt.id)),
    store.sections(),
    store.worktreeOrder(),
  )
  return [
    { id: `${projectId}:${LOCAL}`, target: { projectId, kind: "local" }, ...group(null) },
    ...parents.map((wt) => ({
      id: `${projectId}:${wt.id}`,
      target: { projectId, kind: "worktree" as const, worktreeId: wt.id },
      ...group(wt.id),
    })),
  ]
}

export function createProjectNav(
  deps: ProjectNavDeps,
  post: (target: AgentManagerSidebarTarget) => void,
  scroll: (el: HTMLElement) => void,
) {
  const order = createMemo(() =>
    deps.projects().flatMap((project) => {
      const store = project.expanded && deps.store(project.id)
      return store ? projectEntries(store) : []
    }),
  )
  // Opening a group changes arrow navigation, but keeps numbered parent shortcuts stable.
  const shortcuts = createMemo(() => buildShortcutMap(order()))
  const current = createMemo(() => {
    const project = deps.activeProjectId()
    const row = deps.selection() ?? (deps.currentSessionID() ? LOCAL : undefined)
    return project && row ? `${project}:${row}` : undefined
  })
  const moves = createMemo(() => resolveProjectNav(order(), current(), deps.expanded))
  const setExpanded = (open: boolean) => {
    const key = moves().group
    if (key && deps.expanded.has(key) !== open) deps.expanded.toggle(key)
  }
  const hint = (id: string) => {
    const targets = moves()
    const kb = deps.bindings()
    if (targets.up?.id === id) return kb.previousSession
    if (targets.down?.id === id) return kb.nextSession
  }
  const activate = (entry?: NavEntry) => {
    if (!entry) return
    post(entry.target)
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-sidebar-id="${entry.id}"]`)
      if (el instanceof HTMLElement) scroll(el)
    })
  }
  return {
    order,
    shortcuts,
    expanded: deps.expanded,
    group: () => moves().group,
    setExpanded,
    hint,
    step: (direction: "up" | "down") => activate(moves()[direction]),
    jump: (index: number) => activate(order()[index]),
  }
}

export type ProjectNav = ReturnType<typeof createProjectNav>
