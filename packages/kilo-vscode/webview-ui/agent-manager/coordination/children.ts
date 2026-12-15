// Agent coordination in the webview: a session's children are the managed sessions it started with the agent_manager
// tool. The sidebar groups the children that run in their own worktree under their parent's row, and the parent's dock
// shows them. A child whose worktree was freed stays with them. Everything here is derived from the Agent Manager state
// the webview already has.
import type { FreedChildState, ManagedSessionState, PRStatus, WorktreeState } from "../../src/types/messages/agent-manager"
import type { PendingWorktree } from "../project/store"
import { running, type Activity } from "../v2/activity"

export interface Families {
  /** Child worktrees by the row their parent runs in: its worktree ID, or null for the project's Local item. */
  rows: Map<string | null, string[]>
  /** Every child worktree that renders under a parent instead of in the normal list. */
  grouped: Set<string>
  /** Reservations still waiting for the host to attach their worker session. */
  starting: Map<string | null, PendingWorktree[]>
  /** Children whose worktrees were freed, by the row their parent runs in. */
  freed: Map<string | null, FreedChildState[]>
}

/** Child sessions paired with the worktree Agent Manager created for them, in session order. */
export function ownedChildren<T extends { id: string; ownerSessionId?: string }>(
  sessions: ManagedSessionState[],
  worktrees: T[],
) {
  const byId = new Map(worktrees.map((wt) => [wt.id, wt]))
  return sessions.flatMap((session) => {
    const parentSessionId = session.parentSessionId
    const worktree = session.worktreeId ? byId.get(session.worktreeId) : undefined
    if (!parentSessionId || !worktree || worktree.ownerSessionId !== session.id) return []
    return [{ session, parentSessionId, worktree }]
  })
}

/**
 * The children of a project's parents. A worktree Agent Manager created for a child belongs to that child's parent; a
 * child started in an existing worktree leaves it where it is. A child that starts children of its own keeps them under
 * its own top-level parent, so nothing hides under a row that is not shown.
 */
export function families(
  sessions: ManagedSessionState[],
  worktrees: Array<{ id: string; ownerSessionId?: string }>,
  freed: FreedChildState[] = [],
  pending: PendingWorktree[] = [],
): Families {
  const byId = new Map(sessions.map((session) => [session.id, session]))
  const rows = new Map<string | null, string[]>()
  const owner = new Map<string, string | null>()
  const top = (id: string | null) => (id !== null && owner.has(id) ? owner.get(id)! : id)
  const ordered = [...sessions].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  for (const child of ownedChildren(ordered, worktrees)) {
    const parent = byId.get(child.parentSessionId)
    if (!parent || owner.has(child.worktree.id)) continue
    const row = top(parent.worktreeId)
    if (row === child.worktree.id) continue
    owner.set(child.worktree.id, row)
    rows.set(row, [...(rows.get(row) ?? []), child.worktree.id])
  }
  const grouped = new Set(owner.keys())
  const starting = new Map<string | null, PendingWorktree[]>()
  for (const item of pending) {
    if (!item.parentSessionId) continue
    const parent = byId.get(item.parentSessionId)
    if (!parent) continue
    if (item.worktreeId) grouped.add(item.worktreeId)
    const row = top(parent.worktreeId)
    starting.set(row, [...(starting.get(row) ?? []), item])
  }
  const kept = new Map<string | null, FreedChildState[]>()
  for (const child of [...freed].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const parent = byId.get(child.parentSessionId)
    if (!parent) continue
    const row = top(parent.worktreeId)
    kept.set(row, [...(kept.get(row) ?? []), child])
  }
  return { rows, grouped, starting, freed: kept }
}

export interface ChildRow {
  /** The child's worktree; a freed child has none. */
  worktreeId?: string
  sessionId?: string
  /** The parent owns dismissal and hosts the conversation after release. */
  parentSessionId?: string
  /** Only finished, host-released workers have a key. Reopening the same session starts fresh. */
  clearKey?: string
  title: string
  activity: Activity
  pr?: PRStatus
}

/** The assignment label used by the parent takes precedence over auto-generated session titles. */
export function childTitle(session: string | undefined, worktree: { branch: string; label?: string }): string {
  return worktree.label?.trim() || session?.trim() || worktree.branch
}

/** Cards and the review panel use the same saved PR until a live poll replaces or clears it. */
export function worktreePR(
  saved: Pick<FreedChildState, "prNumber" | "prUrl" | "prState"> | undefined,
  live?: PRStatus | null,
): PRStatus | undefined {
  if (live !== undefined) return live ?? undefined
  const state = saved?.prState
  const known = state === "open" || state === "draft" || state === "merged" || state === "closed"
  if (!saved?.prNumber || !saved.prUrl || !known) return
  return {
    number: saved.prNumber,
    url: saved.prUrl,
    title: "",
    state,
    review: null,
    checks: { status: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] },
    reviewers: [],
    additions: 0,
    deletions: 0,
    files: 0,
  }
}

/** A freed child keeps the last pull request the PR poller saw before the worktree went. */
export function freedRow(child: FreedChildState, title: string | undefined, activity: Activity) {
  // A released conversation can run again in Local.
  const finished = activity === "idle" || activity === "done" || activity === "error"
  return {
    sessionId: child.id,
    parentSessionId: child.parentSessionId,
    clearKey: finished ? `${child.id}:${child.freedAt}` : undefined,
    title: childTitle(title, child),
    freedBranch: child.branch,
    activity,
    pr: worktreePR(child),
  }
}

/** Lookups shared by the sidebar and dock when they map project state to child rows. */
export interface ChildRowContext {
  /** Project session title by session ID; the worktree label or branch wins when set. */
  title?: (sessionId: string) => string | undefined
  /** Activity of a child's live worktree. */
  activity: (worktreeId: string) => Activity
  /** Activity of a freed child's session. */
  sessionActivity: (sessionId: string) => Activity
  /** Live PR statuses by worktree ID, replacing the cached PR once polled. */
  prs?: Record<string, PRStatus | null>
}

/** The base row both views show for a child with a live worktree. */
export function childRow(
  child: { session: ManagedSessionState; worktree: WorktreeState },
  context: ChildRowContext,
): ChildRow {
  return {
    worktreeId: child.worktree.id,
    sessionId: child.session.id,
    parentSessionId: child.session.parentSessionId,
    title: childTitle(context.title?.(child.session.id), child.worktree),
    activity: context.activity(child.worktree.id),
    pr: worktreePR(child.worktree, context.prs?.[child.worktree.id]),
  }
}

/** The base row both views show for a freed child conversation. */
export function freedChildRow(child: FreedChildState, context: Pick<ChildRowContext, "title" | "sessionActivity">) {
  return freedRow(child, context.title?.(child.id), context.sessionActivity(child.id))
}

export type PRCell = "none" | "merged" | "closed" | "draft" | "failing" | "changes" | "running" | "approved" | "open"

/** One state per child PR for the card's PR rail, in the same priority as the PR badge indicator. */
export function prCell(pr: PRStatus | undefined): PRCell {
  if (!pr) return "none"
  if (pr.state === "merged" || pr.state === "closed" || pr.state === "draft") return pr.state
  if (pr.checks.status === "failure") return "failing"
  if (pr.review === "changes_requested") return "changes"
  if (pr.checks.status === "pending") return "running"
  if (pr.review === "approved") return "approved"
  return "open"
}

/** The visible count covers every agent; activity and merged PR counts belong in the tooltip. */
export function summary(rows: Pick<ChildRow, "activity" | "pr">[]) {
  return {
    working: rows.filter((row) => running(row.activity)).length,
    attention: rows.filter((row) => row.activity === "waiting").length,
    merged: rows.filter((row) => row.pr?.state === "merged").length,
    total: rows.length,
  }
}
