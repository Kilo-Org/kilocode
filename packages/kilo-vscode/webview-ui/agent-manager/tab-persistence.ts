import { createMemo, type Accessor, type Setter } from "solid-js"
import { ownedChildren } from "./coordination/children"
import { togglePinnedTab } from "./tab-order"
import { PENDING_PREFIX } from "./tab-ids"
import type { ProjectStore } from "./project/store"

type TabPersistenceMessage =
  | { type: "agentManager.setTabOrder"; key: string; order: string[]; projectId?: string }
  | { type: "agentManager.setPinnedTabs"; key: string; ids: string[] }

/**
 * Tab-order and pin persistence for the selected Agent Manager context.
 *
 * The store and host transport are injected so this module stays free of the
 * vscode API and the project registry. Callers spread `drag` into `createTabDrag`
 * and `tab` into the tab-rendering deps.
 */
export function createTabPersistence(
  store: Accessor<ProjectStore>,
  key: Accessor<string | null>,
  reviewId: string,
  post: (message: TabPersistenceMessage) => void,
) {
  const persistOrder = (target: string, order: string[], projectId?: string) => {
    const durable = order.filter((id) => id !== reviewId && !id.startsWith(PENDING_PREFIX))
    post({ type: "agentManager.setTabOrder", key: target, order: durable, ...(projectId ? { projectId } : {}) })
  }
  const pinned = () => store().pinnedTabs()
  // The assigned tab belongs to the Swarm, not the user's saved pins.
  const worker = createMemo(() => {
    const target = key()
    if (!target) return
    const sessions = store().managedSessions()
    const child = ownedChildren(sessions, store().worktrees()).find((item) => item.worktree.id === target)
    if (child && sessions.some((item) => item.id === child.parentSessionId && item.worktreeId !== target))
      return child.session.id
  })
  const setPinned: Setter<Record<string, string[]>> = (value) => store().setPinnedTabs(value)
  const persistPinned = (target: string, ids: string[]) => {
    post({ type: "agentManager.setPinnedTabs", key: target, ids })
  }
  const isPinned = (id: string) => {
    const target = key()
    return id === worker() || (target !== null && (pinned()[target] ?? []).includes(id))
  }
  const togglePinned = (id: string) => {
    const target = key()
    if (target === null || id === worker()) return
    const next = togglePinnedTab(pinned()[target], id)
    setPinned((prev) => ({ ...prev, [target]: next }))
    persistPinned(target, next)
  }
  return {
    persistOrder,
    drag: { worker, pinned, setPinned, persistPinned },
    tab: { worker, isPinned, togglePinned },
  }
}
