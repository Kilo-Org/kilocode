import { batch, createSignal, type Accessor } from "solid-js"
import { SidePanel } from "./side-panel-layout"

const ownership: Record<SidePanel, "worktree" | "session"> = {
  [SidePanel.Diff]: "worktree",
  [SidePanel.PR]: "worktree",
  [SidePanel.Terminal]: "worktree",
  [SidePanel.Subagents]: "session",
  [SidePanel.EditPreview]: "session",
  [SidePanel.Preview]: "session",
  [SidePanel.Browser]: "session",
  [SidePanel.Documents]: "worktree",
  [SidePanel.Board]: "session",
}

/** True when the side host must stay mounted. */
export function sideHostNeeded(
  panel: SidePanel | null,
  diff: boolean,
  sides: number,
  subagents: number,
  browsers = 0,
): boolean {
  return panel !== null || diff || sides > 0 || subagents > 0 || browsers > 0
}

export function createSidePanel(opts: {
  project: Accessor<string | undefined>
  selection: Accessor<string | null>
  current: Accessor<string | undefined>
  visible?: (panel: SidePanel) => boolean
}) {
  const [worktrees, setWorktrees] = createSignal<Record<string, SidePanel | null>>({})
  const [sessions, setSessions] = createSignal<Record<string, SidePanel | null | undefined>>({})
  const worktree = () => JSON.stringify([opts.project() ?? "single", opts.selection()])
  const session = () => {
    const id = opts.current()
    return id ? JSON.stringify([opts.project() ?? "single", id]) : undefined
  }
  const owner = () => session() ?? JSON.stringify([opts.project() ?? "single", opts.selection(), null])
  const selected = () => {
    const override = sessions()[owner()]
    return override !== undefined ? override : (worktrees()[worktree()] ?? null)
  }
  const panel = () => {
    const value = selected()
    return value && opts.visible?.(value) === false ? null : value
  }
  const open = (value: SidePanel) => {
    const id = session()
    if (ownership[value] === "session") {
      // The browser opens on a draft too, so it can tell the user to start a session instead of doing nothing.
      if (id || value === SidePanel.Browser) setSessions((prev) => ({ ...prev, [owner()]: value }))
      return
    }
    const key = worktree()
    batch(() => {
      setWorktrees((prev) => ({ ...prev, [key]: value }))
      setSessions((prev) => ({ ...prev, [owner()]: undefined }))
    })
  }
  const close = (expected?: SidePanel) => {
    const value = selected()
    if (!value || (expected && value !== expected)) return
    if (ownership[value] === "session") {
      // A draft has no worktree panel to mask, so drop its entry instead of
      // storing an authoritative null that would hide later worktree panels.
      setSessions((prev) => ({ ...prev, [owner()]: session() ? null : undefined }))
      return
    }
    setWorktrees((prev) => ({ ...prev, [worktree()]: null }))
  }
  const toggle = (value: SidePanel) => (panel() === value ? close(value) : open(value))
  // Drop session-owned entries for a panel whose view is gone, so switching back to that context does not reopen it.
  const discard = (value: SidePanel) => {
    if (ownership[value] !== "session") return
    setSessions((prev) => {
      let changed = false
      const next = { ...prev }
      for (const [key, entry] of Object.entries(prev)) {
        if (entry !== value) continue
        next[key] = undefined
        changed = true
      }
      return changed ? next : prev
    })
  }
  const restoreTerminal = (project: string | undefined, target: string) => {
    const key = JSON.stringify([project ?? "single", target])
    setWorktrees((prev) => ({ ...prev, [key]: SidePanel.Terminal }))
  }

  return { panel, selected, session, open, close, toggle, discard, restoreTerminal }
}
