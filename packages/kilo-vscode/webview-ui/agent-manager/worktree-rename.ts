import { createSignal } from "solid-js"

export function createWorktreeRename(save: (worktreeId: string, label: string) => void) {
  type Draft = { worktreeId: string; label: string }
  const [active, setActive] = createSignal<Draft>()
  return {
    start: (worktreeId: string, label: string) => setActive({ worktreeId, label }),
    draft: (worktreeId: string) => {
      const current = active()
      return current?.worktreeId === worktreeId ? current : undefined
    },
    finish: (draft: Draft, value?: string) => {
      // Removing the focused input on Enter or Escape can synchronously fire blur.
      if (active() !== draft) return
      setActive(undefined)
      const label = value?.trim()
      if (label) save(draft.worktreeId, label)
    },
  }
}

export type WorktreeRename = ReturnType<typeof createWorktreeRename>
