import { batch } from "solid-js"
import type { PendingWorktree, ProjectStore } from "./store"
import type {
  AgentManagerWorktreeSetupMessage,
  PendingCheckoutReservation,
  WorktreeState,
} from "../../src/types/messages/agent-manager"

function samePending(a: PendingWorktree, b: PendingWorktree): boolean {
  return (
    a.id === b.id &&
    a.worktreeId === b.worktreeId &&
    a.groupId === b.groupId &&
    a.label === b.label &&
    a.branch === b.branch
  )
}

function updatePending(
  prev: PendingWorktree[],
  msg: AgentManagerWorktreeSetupMessage,
  worktrees: WorktreeState[],
): PendingWorktree[] {
  const done = msg.status === "ready" || msg.status === "error"
  const id = msg.checkoutId
  if (!id) return prev
  const index = prev.findIndex((item) => item.id === id)
  const existing = prev[index]
  const present = !existing?.parentSessionId && !!msg.worktreeId && worktrees.some((wt) => wt.id === msg.worktreeId)
  if (done || present) {
    const next = prev.filter((item) => item.id !== id)
    return next.length === prev.length ? prev : next
  }
  const entry: PendingWorktree = {
    id,
    parentSessionId: existing?.parentSessionId,
    worktreeId: msg.worktreeId ?? existing?.worktreeId,
    groupId: msg.groupId ?? existing?.groupId,
    label: msg.label ?? existing?.label,
    branch: msg.branch ?? existing?.branch,
  }
  if (!existing) return [...prev, entry]
  if (samePending(existing, entry)) return prev
  return prev.map((item, i) => (i === index ? entry : item))
}

/** Reserve a batch of in-place pending rows in one reactive update so multi-version launches never skip. */
export function reservePending(
  store: ProjectStore,
  items: PendingCheckoutReservation[],
  groupId?: string,
): void {
  if (items.length === 0) return
  store.setPending((prev) => {
    const existing = new Set(prev.map((item) => item.id))
    const added: PendingWorktree[] = []
    for (const item of items) {
      if (existing.has(item.checkoutId)) continue
      existing.add(item.checkoutId)
      added.push({
        id: item.checkoutId,
        parentSessionId: item.parentSessionId,
        groupId,
        branch: item.branch,
        label: item.label,
      })
    }
    return added.length > 0 ? [...prev, ...added] : prev
  })
}

export function updateSetup(store: ProjectStore, msg: AgentManagerWorktreeSetupMessage) {
  const { checkoutId, worktreeId } = msg
  batch(() => {
    if (worktreeId) {
      store.setBusy((prev) => {
        if (prev.get(worktreeId)?.reason === "deleting") return prev
        const next = new Map(prev)
        if (msg.status === "ready" || msg.status === "error") next.delete(worktreeId)
        else next.set(worktreeId, { reason: "setting-up", message: msg.message, branch: msg.branch })
        return next
      })
    }
    if (!checkoutId) return
    store.setPending((prev) => updatePending(prev, msg, store.worktrees()))
  })
}

/** Clear setup indicators for every worktree in one multi-version group. */
export function clearMultiVersionBusy(store: ProjectStore, groupId: string): void {
  batch(() => {
    store.setPending((prev) => {
      const next = prev.filter((item) => item.groupId !== groupId)
      return next.length === prev.length ? prev : next
    })
    const ids = new Set(
      store
        .worktrees()
        .filter((wt) => wt.groupId === groupId)
        .map((wt) => wt.id),
    )
    if (ids.size === 0) return
    store.setBusy((prev) => new Map([...prev].filter(([id, busy]) => !ids.has(id) || busy.reason === "deleting")))
  })
}

/** Keep a newly created grouped worktree showing progress until its prompt starts. */
export function markMultiVersionBusy(store: ProjectStore, sessionId: string): void {
  const session = store.managedSessions().find((item) => item.id === sessionId)
  const id = session?.worktreeId
  if (!id) return
  const worktree = store.worktrees().find((item) => item.id === id)
  if (!worktree?.groupId) return
  store.setBusy((prev) => {
    if (prev.get(id)?.reason === "deleting") return prev
    return new Map([...prev, [id, { reason: "setting-up" as const }]])
  })
}
