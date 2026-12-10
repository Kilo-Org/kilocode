/**
 * Sidebar selection actions with per-project tab memory.
 *
 * Extracted from AgentManagerApp (file-size cap): selecting Local or a
 * worktree restores the last active tab of that context (session, pending
 * draft, terminal, or review) and falls back to the first available session.
 */

import { batch } from "solid-js"
import { LOCAL } from "./navigate"

interface TermState {
  forSelection: (sel: string) => { id: string }[]
  hasRemembered: (sel: string, remembered: string | undefined) => boolean
  setActiveId: (id: string | undefined) => void
}

interface SessionLike {
  id: string
}

export function rememberSelectionTab(
  set: (selection: string, tab: string) => void,
  selection: string | null,
  tab: string,
) {
  if (selection !== null) set(selection === LOCAL ? LOCAL : selection, tab)
}

/**
 * A draft tab that becomes a real session replaces its id in the tab list. If it was the remembered tab of its
 * context, memory must follow it, or returning to the context cannot resolve the remembered tab and falls back to
 * the first one.
 */
export function replaceRememberedTab(
  store: {
    tabMemory: { get: (key: string) => string | undefined; set: (key: string, tab: string) => void }
    sessionRestore: { get: (key: string) => string | undefined; set: (key: string, tab: string) => void }
  },
  selection: string,
  from: string,
  to: string,
) {
  if (store.tabMemory.get(selection) === from) store.tabMemory.set(selection, to)
  if (store.sessionRestore.get(selection) === from) store.sessionRestore.set(selection, to)
}

export function createTabMemory(opts: {
  selection: () => string | null
  tab: () => string | undefined
  applied: () => string | undefined
  active: () => string | undefined
  owns: (selection: string) => boolean
  locals: () => string[]
  localTab?: (id: string) => boolean
  session?: () => string | undefined
  rememberSession?: (selection: string, id: string) => void
  set: (selection: string, tab: string) => void
}) {
  return (switching = false) => {
    const sel = opts.selection()
    const tab = opts.tab()
    if (sel === null || !tab) return
    if (!switching && opts.applied() !== opts.active()) return
    if (!(sel === LOCAL ? opts.localTab?.(tab) || opts.locals().includes(tab) : opts.owns(sel))) return
    rememberSelectionTab(opts.set, sel, tab)
    const session = opts.session?.()
    if (session) opts.rememberSession?.(sel, session)
  }
}

export interface SelectionActionDeps<T extends SessionLike> {
  saveTabMemory: () => void
  setReviewActive: (open: boolean) => void
  setSelection: (id: string) => void
  post: (msg: unknown) => void
  tabMemory: () => Record<string, string>
  sessionMemory?: (selection: string) => string | undefined
  terms: TermState
  /** Terminal state is keyed by project-namespaced context; map a plain
   *  selection ("local" or a worktree id) to its terminal-state key. */
  nsKey: (sel: string) => string
  activateTerminal: (id: string) => void
  setActivePendingId: (id: string | undefined) => void
  focusLocal: (id: string) => void
  selectSession: (id: string) => void
  clearSession: () => void
  resetSession: () => void
  isPending: (id: string) => boolean
  isReviewTab: (remembered: string | undefined, sel: string) => boolean
}

export function restoreSessionAfterTerminal<T extends SessionLike>(input: {
  terminal: string | undefined
  remembered: string | undefined
  sessions: T[]
  isPending: (id: string) => boolean
  select: (id: string, pending: boolean) => void
  create: () => "ready" | "pending"
}): "none" | "ready" | "pending" {
  if (!input.terminal) return "none"
  const target = input.sessions.find((item) => item.id === input.remembered) ?? input.sessions[0]
  if (target) input.select(target.id, input.isPending(target.id))
  else return input.create()
  return "ready"
}

export function createSessionRestore<T extends SessionLike>(deps: {
  terminal: () => string | undefined
  selection: () => string | null
  remembered: (selection: string) => string | undefined
  sessions: () => T[]
  current: () => string | undefined
  pending: () => string | undefined
  isPending: (id: string) => boolean
  select: (id: string, pending: boolean) => void
  create: () => "ready" | "pending"
  remember: (selection: string, id: string) => void
}) {
  return {
    remember: () => {
      const selection = deps.selection()
      const id = deps.current() ?? deps.pending()
      if (selection !== null && id && deps.sessions().some((item) => item.id === id)) deps.remember(selection, id)
    },
    restore: () => {
      const selection = deps.selection()
      return restoreSessionAfterTerminal({
        terminal: deps.terminal(),
        remembered: selection === null ? undefined : deps.remembered(selection),
        sessions: deps.sessions(),
        isPending: deps.isPending,
        select: deps.select,
        create: deps.create,
      })
    },
  }
}

function terminal(
  deps: SelectionActionDeps<SessionLike>,
  selection: string,
  remembered: string | undefined,
  empty: boolean,
): string | undefined {
  const key = deps.nsKey(selection)
  const known = deps.terms.hasRemembered(key, remembered)
  if (!known && (!empty || deps.isReviewTab(remembered, selection))) return
  return known ? remembered : deps.terms.forSelection(key).at(0)?.id
}

/** Select the Local context: restore its remembered tab or fall back to the first session/draft. */
export function selectLocalAction<T extends SessionLike>(
  deps: SelectionActionDeps<T>,
  locals: T[],
  ids: string[] = [],
): void {
  deps.saveTabMemory()
  deps.post({ type: "agentManager.requestRepoInfo" })
  const remembered = deps.tabMemory()[LOCAL]
  const backing = deps.isReviewTab(remembered, LOCAL) ? deps.sessionMemory?.(LOCAL) : remembered
  batch(() => {
    deps.setReviewActive(false)
    deps.setSelection(LOCAL)
    const id = terminal(deps, LOCAL, remembered, locals.length === 0 && ids.length === 0)
    if (id) {
      deps.activateTerminal(id)
      return
    }
    deps.terms.setActiveId(undefined)
    const real = locals.filter((item) => !deps.isPending(item.id))
    const target = backing ? real.find((s) => s.id === backing) : undefined
    const draft = locals.find((item) => item.id === backing && deps.isPending(item.id))?.id
    const fallback =
      target?.id ??
      draft ??
      (backing && ids.includes(backing) ? backing : undefined) ??
      real[0]?.id ??
      ids[0] ??
      locals.find((item) => deps.isPending(item.id))?.id
    if (fallback && !deps.isPending(fallback)) {
      deps.setActivePendingId(undefined)
      deps.focusLocal(fallback)
    } else {
      deps.setActivePendingId(fallback && deps.isPending(fallback) ? fallback : undefined)
      deps.clearSession()
    }
    deps.setReviewActive(deps.isReviewTab(remembered, LOCAL))
  })
}

/**
 * The session tab to show when a worktree is selected but shows nothing: no session, draft, terminal or review is
 * active while the worktree has tabs. That happens when the session a restore or a remembered tab pointed at no longer
 * exists on the server and closes before the worktree's session list loaded. Returns the remembered tab when the
 * worktree still has it, else its first tab.
 */
export function vacantWorktreeTab(input: {
  selection: string | null
  current: string | undefined
  pending: string | undefined
  terminal: string | undefined
  review: boolean
  history: boolean
  tabs: readonly string[]
  remembered: string | undefined
}): string | undefined {
  if (!input.selection || input.selection === LOCAL) return
  if (input.current || input.pending || input.terminal || input.review || input.history) return
  if (input.remembered && input.tabs.includes(input.remembered)) return input.remembered
  return input.tabs[0]
}

/** Select a worktree: restore its remembered tab or fall back to its first session. */
export function selectWorktreeAction<T extends SessionLike>(
  deps: SelectionActionDeps<T>,
  worktreeId: string,
  sessions: T[],
  ids: string[] = [],
): void {
  deps.saveTabMemory()
  const remembered = deps.tabMemory()[worktreeId]
  batch(() => {
    deps.setSelection(worktreeId)
    const id = terminal(deps, worktreeId, remembered, sessions.length === 0 && ids.length === 0)
    if (id) {
      deps.activateTerminal(id)
      return
    }
    deps.terms.setActiveId(undefined)
    const backing = deps.isReviewTab(remembered, worktreeId) ? deps.sessionMemory?.(worktreeId) : remembered
    const target = backing ? sessions.find((s) => s.id === backing) : undefined
    const fallback = target?.id ?? (backing && ids.includes(backing) ? backing : undefined) ?? sessions[0]?.id ?? ids[0]
    if (fallback) deps.selectSession(fallback)
    else deps.resetSession()
    deps.setReviewActive(deps.isReviewTab(remembered, worktreeId))
  })
}

export function contextHasNoTabs(input: {
  selection: string | null
  terminals: number
  locals: () => readonly string[]
  worktreeSessions: () => readonly SessionLike[]
  managed: () => readonly { id: string; worktreeId: string | null }[]
  closed: () => ReadonlySet<string>
}): boolean {
  if (input.terminals) return false
  if (input.selection === LOCAL) return input.locals().length === 0
  if (!input.selection || input.worktreeSessions().length > 0) return false
  const closed = input.closed()
  return input.managed().every((session) => session.worktreeId !== input.selection || closed.has(session.id))
}
