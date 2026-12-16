import { createEffect, createSignal, on, onCleanup } from "solid-js"
import type { AgentManagerSidebarTarget } from "../src/types/messages/agent-manager"
import type { ProjectStore } from "./project/store"
import { LOCAL, nextSelectionAfterDelete } from "./navigate"
import { buildSidebarOrder } from "./section-helpers"
import { families } from "./coordination/children"
import { deletionScope, type WorktreeDeletion } from "../../src/shared/worktree-ownership"

const CONFIRM_MS = 2500

export function createWorktreeDelete(opts: {
  store: (projectId: string) => ProjectStore | undefined
  project: () => string | undefined
  selection: () => string | undefined
  busy: (projectId: string, id: string) => boolean
  blocked: (projectId: string, id: string) => boolean
  select: (target: AgentManagerSidebarTarget) => void
  remove: (target: WorktreeDeletion & { projectId: string }) => void
  reveal: (projectId: string, worktreeId: string, parent?: string | null) => void
}) {
  const [pending, setPending] = createSignal<WorktreeDeletion & { projectId: string }>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => {
    clearTimeout(timer)
    setPending(undefined)
  }
  // Catalog refreshes can recompute accessors without changing the selected target.
  createEffect(
    on(
      [opts.project, opts.selection],
      (value, previous) => {
        if (value.at(0) === previous?.at(0) && value.at(1) === previous?.at(1)) return
        cancel()
      },
      { defer: true },
    ),
  )
  onCleanup(cancel)

  const select = (projectId: string, id: string) => {
    const store = opts.store(projectId)
    if (!store) return
    const family = families(store.managedSessions(), store.worktrees(), [], store.pending())
    const owned = new Set(family.rows.get(id) ?? [])
    const selected = opts.selection()
    if (opts.project() !== projectId || (selected !== id && (!selected || !owned.has(selected)))) return
    const parent = family.owner.get(id)
    if (parent) return opts.select({ projectId, kind: "worktree", worktreeId: parent })
    const order = buildSidebarOrder(
      store.worktrees().filter((wt) => !family.grouped.has(wt.id)),
      store.sections(),
      store.worktreeOrder(),
      id,
    ).map((wt) => wt.id)
    const ids = new Set(store.managedSessions().map((item) => item.worktreeId))
    const next = nextSelectionAfterDelete(
      id,
      order,
      (id) => ids.has(id) && !opts.busy(projectId, id) && !store.staleWorktreeIds().has(id),
    )
    opts.select(next === LOCAL ? { projectId, kind: "local" } : { projectId, kind: "worktree", worktreeId: next })
  }

  const request = (projectId: string, worktreeId: string, intent: "arm" | "confirm") => {
    const store = opts.store(projectId)
    const worktree = store?.worktrees().find((wt) => wt.id === worktreeId)
    const run = store?.runStatuses()[worktreeId]?.state
    if (
      !store ||
      !worktree ||
      opts.busy(projectId, worktreeId) ||
      opts.blocked(projectId, worktreeId) ||
      (run && run !== "idle")
    ) {
      cancel()
      return
    }
    const target = pending()
    if (target?.projectId === projectId && target.worktreeId === worktreeId) {
      if (intent === "arm") {
        clearTimeout(timer)
        timer = setTimeout(cancel, CONFIRM_MS)
        return
      }
      cancel()
      store.setBusy((prev) => new Map([...prev, [worktreeId, { reason: "deleting" as const }]]))
      opts.remove(target)
      select(projectId, worktreeId)
      return
    }
    cancel()
    const family = families(store.managedSessions(), store.worktrees(), [], store.pending())
    opts.reveal(projectId, worktreeId, family.owner.get(worktreeId))
    setPending({ projectId, worktreeId, scope: deletionScope(worktree) })
    timer = setTimeout(cancel, CONFIRM_MS)
  }

  return {
    pending,
    isPending: (projectId: string, id: string) => pending()?.projectId === projectId && pending()?.worktreeId === id,
    cancel,
    arm: (projectId: string, worktreeId: string) => request(projectId, worktreeId, "arm"),
    confirm: (projectId: string, worktreeId: string) => request(projectId, worktreeId, "confirm"),
    select,
  }
}

export type WorktreeDelete = ReturnType<typeof createWorktreeDelete>
