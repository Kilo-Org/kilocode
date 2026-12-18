import { batch, createSignal, type Accessor, type Setter } from "solid-js"
import { mergeTransientTabs } from "../tab-order"
import { PENDING_PREFIX, REVIEW_TAB_ID } from "../tab-ids"
import { createClosedSessions } from "./closed-sessions"
import type {
  AgentManagerStateMessage,
  FreedChildState,
  LocalGitStats,
  ManagedSessionState,
  PRStatus,
  RunStatus,
  SectionState,
  WorktreeGitStats,
  WorktreeState,
} from "../../src/types/messages/agent-manager"

export interface WorktreeBusyState {
  reason: "setting-up" | "deleting"
  message?: string
  branch?: string
}

/** An in-flight worktree checkout reserving its sidebar row until state includes the real worktree. */
export interface PendingWorktree {
  id: string
  parentSessionId?: string
  worktreeId?: string
  groupId?: string
  label?: string
  branch?: string
}

/** Why a worktree cannot be polled, as classified by the extension's health reconcile. */
export type WorktreeHealthState = NonNullable<AgentManagerStateMessage["worktreeHealth"]>[string]

/** A directory under `.kilo/worktrees/` that no worktree claims, and whether it still holds a checkout. */
export type OrphanDirectory = NonNullable<AgentManagerStateMessage["orphanDirectories"]>[number]

/**
 * The incoming list with the previous object kept for each item whose fields did not change, and the previous list
 * when nothing changed. Every state push carries fresh objects; keyed lists would otherwise remount every row.
 */
export function keepUnchanged<T extends { id: string }>(prev: T[], next: T[]): T[] {
  const known = new Map(prev.map((item) => [item.id, item]))
  const items = next.map((item) => {
    const old = known.get(item.id)
    return old && sameFields(old, item) ? old : item
  })
  return sameItems(prev, items) ? prev : items
}

export function sameFields<T extends object>(a: T, b: T) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].every((key) => a[key as keyof T] === b[key as keyof T])
}

function sameItems<T>(a: readonly T[], b: readonly T[]) {
  return a.length === b.length && a.every((item, index) => item === b[index])
}

/** Local session tab ids owned by one project. */
export function createStoreTabs(initial: string[] = []) {
  const [ids, setIds] = createSignal<string[]>(initial)
  const set = (next: string[] | ((prev: string[]) => string[])) => {
    const cur = ids()
    const value = typeof next === "function" ? next(cur) : next
    if (value !== cur) setIds(value)
  }
  /** Ids safe to persist (ephemeral pending drafts removed). */
  const durable = (pending: (id: string) => boolean) => ids().filter((id) => !pending(id))
  return { ids, set, durable }
}

function field<T>(initial: T): [Accessor<T>, Setter<T>] {
  const [get, set] = createSignal<T>(initial)
  return [get, set]
}

/**
 * Per-project state that must never be shared with other projects: sidebar
 * inventory (worktrees, sessions, sections, orders), live data (stats, PR and
 * run statuses, apply/busy state), local session tabs, and per-context tab
 * memory. Worktree ids and the "local" context collide across projects, so
 * every keyed collection here is safe only because each project owns one.
 */
export function createProjectStore(id: string, opts: { tabs?: string[] } = {}) {
  const tabs = createStoreTabs(opts.tabs)
  const closed = createClosedSessions()

  /** Last visible tab per sidebar context ("local" or a worktree id). */
  const [memory, setMemory] = createSignal<Record<string, string>>({})
  const tabMemory = {
    all: memory,
    get: (sel: string) => memory()[sel],
    set: (sel: string, tab: string) => setMemory((prev) => (prev[sel] === tab ? prev : { ...prev, [sel]: tab })),
  }
  /** Last session tab to restore after leaving a central terminal. */
  const [sessionMemory, setSessionMemory] = createSignal<Record<string, string>>({})
  const sessionRestore = {
    all: sessionMemory,
    get: (sel: string) => sessionMemory()[sel],
    set: (sel: string, tab: string) => setSessionMemory((prev) => (prev[sel] === tab ? prev : { ...prev, [sel]: tab })),
  }

  const [worktrees, setWorktrees] = field<WorktreeState[]>([])
  const [managedSessions, setManagedSessions] = field<ManagedSessionState[]>([])
  const [freed, setFreed] = field<FreedChildState[]>([])
  const [sections, setSections] = field<SectionState[]>([])
  const [staleWorktreeIds, setStaleWorktreeIds] = field<Set<string>>(new Set())
  const [worktreeHealth, setWorktreeHealth] = field<Record<string, WorktreeHealthState>>({})
  const [orphanDirectories, setOrphanDirectories] = field<OrphanDirectory[]>([])
  const [tabOrder, setTabOrder] = field<Record<string, string[]>>({})
  const [pinnedTabs, setPinnedTabs] = field<Record<string, string[]>>({})
  const [worktreeOrder, setWorktreeOrder] = field<string[]>([])
  const [sessionsCollapsed, setSessionsCollapsed] = field<boolean | undefined>(undefined)
  const [defaultBaseBranch, setDefaultBaseBranch] = field<string | undefined>(undefined)
  const [runScriptConfigured, setRunScriptConfigured] = field(false)
  const [prStatuses, setPrStatuses] = field<Record<string, PRStatus | null>>({})
  const [runStatuses, setRunStatuses] = field<Record<string, RunStatus>>({})
  const [worktreeStats, setWorktreeStats] = field<Record<string, WorktreeGitStats>>({})
  const [localStats, setLocalStats] = field<LocalGitStats | undefined>(undefined)
  const [busy, setBusy] = field<Map<string, WorktreeBusyState>>(new Map())
  const [pending, setPending] = field<PendingWorktree[]>([])

  /** Write a project state payload into this store (data fields only). */
  const applyState = (state: AgentManagerStateMessage): void => {
    batch(() => {
      // Read the suppressed ids before the prune below, so a confirming push can still clear a stale tab order entry.
      const dismissed = closed.ids()
      setWorktrees((prev) => keepUnchanged(prev, state.worktrees))
      setManagedSessions((prev) => keepUnchanged(prev, state.sessions))
      // A live filing or owner always wins over a stale release, even if the checkout is unavailable.
      const owners = new Map(state.worktrees.map((wt) => [wt.id, wt.ownerSessionId]))
      const attached = new Set(owners.values())
      for (const session of state.sessions) if (session.worktreeId) attached.add(session.id)
      setFreed((prev) => keepUnchanged(prev, (state.freed ?? []).filter((child) => !attached.has(child.id))))
      setStaleWorktreeIds(new Set(state.staleWorktreeIds ?? []))
      setWorktreeHealth(state.worktreeHealth ?? {})
      setOrphanDirectories(state.orphanDirectories ?? [])
      setSections((prev) => keepUnchanged(prev, state.sections ?? []))
      if (state.tabOrder) {
        const incoming = state.tabOrder
        const transient = (id: string) => id === REVIEW_TAB_ID || id.startsWith(PENDING_PREFIX)
        setTabOrder((previous) => {
          const next: Record<string, string[]> = { ...previous }
          for (const [key, order] of Object.entries(incoming)) {
            next[key] = mergeTransientTabs(previous[key] ?? [], order, transient)
          }
          // A close is optimistic: an in-flight push can still name the session, so its tab order must not come back.
          for (const [key, order] of Object.entries(next)) {
            const kept = order.filter((id) => !dismissed.has(id))
            if (kept.length === 0) delete next[key]
            else if (kept.length !== order.length) next[key] = kept
          }
          return next
        })
      }
      if (state.pinnedTabs) setPinnedTabs(state.pinnedTabs)
      if (state.worktreeOrder) {
        const incoming = state.worktreeOrder
        setWorktreeOrder((prev) => (sameItems(prev, incoming) ? prev : incoming))
      }
      if ("defaultBaseBranch" in state) setDefaultBaseBranch(state.defaultBaseBranch || undefined)
      setRunScriptConfigured(state.runScriptConfigured === true)
      if (state.sessionsCollapsed !== undefined) setSessionsCollapsed(state.sessionsCollapsed)
      if (state.runStatuses) {
        const runs: Record<string, RunStatus> = {}
        for (const item of state.runStatuses) runs[item.worktreeId] = item
        setRunStatuses(runs)
      }
      // Reconcile busy flags and bound pending checkouts atomically with the incoming worktrees.
      const incoming = new Set(
        pending()
          .map((item) => item.worktreeId)
          .filter((id): id is string => !!id && !owners.has(id)),
      )
      setBusy((prev) => {
        const next = new Map([...prev].filter(([key]) => owners.has(key) || incoming.has(key)))
        return next.size === prev.size ? prev : next
      })
      setPending((prev) => {
        // A delegated checkout still belongs in the parent's progress until its session owns the worktree.
        const next = prev.filter((item) => {
          if (!item.worktreeId || !owners.has(item.worktreeId)) return true
          return item.parentSessionId && !owners.get(item.worktreeId)
        })
        return next.length === prev.length ? prev : next
      })
      // A payload without a tab order is not a complete host state, so the retained order cannot confirm a close.
      if (state.tabOrder !== undefined) {
        // The host dropped a closed session from its filing and tab order: the optimistic close is confirmed.
        const tracked = [
          ...state.sessions,
          ...Object.values(state.tabOrder).flatMap((ids) => ids.map((id) => ({ id }))),
        ]
        closed.prune(tracked)
      }
    })
  }

  return {
    id,
    tabs,
    closed: closed.ids,
    dismissSession: closed.dismiss,
    resumeSession: closed.resume,
    applyState,
    tabMemory,
    sessionRestore,
    worktrees,
    setWorktrees,
    managedSessions,
    setManagedSessions,
    freed,
    sections,
    setSections,
    staleWorktreeIds,
    setStaleWorktreeIds,
    worktreeHealth,
    setWorktreeHealth,
    orphanDirectories,
    setOrphanDirectories,
    tabOrder,
    setTabOrder,
    pinnedTabs,
    setPinnedTabs,
    worktreeOrder,
    setWorktreeOrder,
    sessionsCollapsed,
    setSessionsCollapsed,
    defaultBaseBranch,
    setDefaultBaseBranch,
    runScriptConfigured,
    setRunScriptConfigured,
    prStatuses,
    setPrStatuses,
    runStatuses,
    setRunStatuses,
    worktreeStats,
    setWorktreeStats,
    localStats,
    setLocalStats,
    busy,
    setBusy,
    pending,
    setPending,
  }
}

export type ProjectStore = ReturnType<typeof createProjectStore>
