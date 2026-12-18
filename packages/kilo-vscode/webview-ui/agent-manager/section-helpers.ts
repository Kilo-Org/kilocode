/**
 * Section computation helpers for the agent manager sidebar.
 * Pure functions — no solid-dnd dependency so they remain testable.
 */
import type { WorktreeState, SectionState } from "../src/types/messages/agent-manager"
import { applyTabOrder } from "./tab-order"

export type PendingRowItem<P extends { id: string; worktreeId?: string; groupId?: string }> =
  | { kind: "worktree"; wt: WorktreeState }
  | { kind: "pending"; item: P }

/** Apply persisted order while keeping multi-version worktrees adjacent. */
export function sortWorktrees<T extends { id: string; groupId?: string }>(all: T[], order: string[]): T[] {
  const ordered = applyTabOrder(all, order)
  if (ordered.length === 0) return []

  const groups = new Map<string, T[]>()
  for (const wt of ordered) {
    if (!wt.groupId) continue
    const group = groups.get(wt.groupId) ?? []
    group.push(wt)
    groups.set(wt.groupId, group)
  }

  const result: T[] = []
  const placed = new Set<string>()
  for (const wt of ordered) {
    if (placed.has(wt.id)) continue
    if (!wt.groupId) {
      result.push(wt)
      placed.add(wt.id)
      continue
    }
    if (placed.has(wt.groupId)) continue
    placed.add(wt.groupId)
    for (const item of groups.get(wt.groupId) ?? []) {
      result.push(item)
      placed.add(item.id)
    }
  }
  return result
}

/** Check if this worktree is part of a multi-version group. */
export const isGrouped = (wt: { groupId?: string }) => !!wt.groupId

/** Check if this is the first item in its group within a given list. */
export const isGroupStart = (wt: { groupId?: string }, idx: number, list: { groupId?: string }[]) => {
  if (!wt.groupId) return false
  if (idx === 0) return true
  return list[idx - 1]?.groupId !== wt.groupId
}

/** Check if this is the last item in its group within a given list. */
export const isGroupEnd = (wt: { groupId?: string }, idx: number, list: { groupId?: string }[]) => {
  if (!wt.groupId) return false
  if (idx === list.length - 1) return true
  return list[idx + 1]?.groupId !== wt.groupId
}

/**
 * Interleave in-place pending checkouts into the sorted worktree list before partitioning it.
 * Pending members of an existing group sit right after that group's real worktrees;
 * new single or grouped checkouts append after ungrouped worktrees, before sections.
 */
export function mergePending<P extends { id: string; worktreeId?: string; groupId?: string }>(
  trees: WorktreeState[],
  pending: P[],
  existingIds: Set<string>,
): PendingRowItem<P>[] {
  const active = pending.filter((item) => !item.worktreeId || !existingIds.has(item.worktreeId))
  if (active.length === 0) return trees.map((wt) => ({ kind: "worktree" as const, wt }))

  const existingGroups = new Set(trees.map((wt) => wt.groupId).filter((id): id is string => !!id))
  const attached = new Map<string, P[]>()
  const trailing: P[] = []
  for (const item of active) {
    if (item.groupId && existingGroups.has(item.groupId)) {
      const list = attached.get(item.groupId) ?? []
      list.push(item)
      attached.set(item.groupId, list)
      continue
    }
    trailing.push(item)
  }

  const result: PendingRowItem<P>[] = []
  for (let i = 0; i < trees.length; i++) {
    const wt = trees[i]!
    result.push({ kind: "worktree", wt })
    if (wt.groupId && trees[i + 1]?.groupId !== wt.groupId) {
      const group = attached.get(wt.groupId)
      if (!group) continue
      attached.delete(wt.groupId)
      for (const item of group) result.push({ kind: "pending", item })
    }
  }
  for (const item of sortWorktrees(trailing, [])) result.push({ kind: "pending", item })
  return result
}

/** A pending row follows its last landed sibling, including pin and section changes mid-checkout. */
export function sidebarRows<P extends { id: string; worktreeId?: string; groupId?: string }>(
  trees: WorktreeState[], pending: P[], existingIds: Set<string>,
) {
  type Row = WorktreeState | P
  const pinned: Row[] = []
  const top: Row[] = []
  const sections = new Map<string, Row[]>()
  let last: WorktreeState | undefined
  for (const entry of mergePending(trees, pending, existingIds)) {
    if (entry.kind === "worktree") last = entry.wt
    const row = entry.kind === "worktree" ? entry.wt : entry.item
    const owner = entry.kind === "worktree" || (row.groupId && row.groupId === last?.groupId) ? last : undefined
    if (owner?.pinned) pinned.push(row)
    else if (owner?.sectionId) {
      const members = sections.get(owner.sectionId) ?? []
      members.push(row)
      sections.set(owner.sectionId, members)
    } else top.push(row)
  }
  return { pinned, top, sections }
}

export function sortSections(sections: SectionState[], order: string[]) {
  const rank = new Map(order.map((id, idx) => [id, idx] as const))
  return [...sections].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
}

/** Flatten the same blocks the sidebar renders. Never re-sort a multi-version group by individual rank. */
export function buildSidebarOrder(trees: WorktreeState[], sections: SectionState[], order: string[], anchor?: string) {
  const rows = sidebarRows<never>(sortWorktrees(trees, order), [], new Set())
  return [
    ...rows.pinned,
    ...rows.top,
    ...sortSections(sections, order).flatMap((section) => {
      const members = rows.sections.get(section.id) ?? []
      return section.collapsed ? members.filter((wt) => wt.id === anchor) : members
    }),
  ]
}

/** Build a map from sidebar item id → 1-based shortcut number (1 for LOCAL, 2+ for worktrees). */
export function buildShortcutMap(order: { id: string }[]): Map<string, number> {
  const map = new Map<string, number>()
  for (let i = 0; i < order.length && i < 9; i++) {
    map.set(order[i]!.id, i + 1)
  }
  return map
}
