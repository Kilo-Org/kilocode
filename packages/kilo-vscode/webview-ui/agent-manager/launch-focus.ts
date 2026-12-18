import { createEffect, on, onCleanup } from "solid-js"

/**
 * Decides whether a newly ready worktree should take focus in Agent Manager.
 *
 * Each foreground launch started in this panel is keyed by its `requestId` and
 * captures the view snapshot when it began. If the user stayed put and no
 * second launch overlapped, the new worktree opens as soon as it is ready (for
 * multi-version runs, only the first ready version is foreground). If the user
 * moved on — opened a dialog, switched worktrees/tabs/projects, typed in the
 * composer, or fired another launch while the first is still running — every
 * ready worktree in that wave lands quietly in the sidebar.
 *
 * Launches triggered outside this panel (sidebar quick-create, Continue in
 * Worktree, imports) carry no matching armed `requestId`, so they never consume
 * or collide with a panel launch's slot and still focus unless a modal dialog
 * is currently open.
 */
export interface LaunchSnapshot {
  project: string | undefined
  selection: string | null
  tab: string | undefined
  dialogOpen: boolean
  history: boolean
  review: boolean
}

export interface LaunchGuard {
  /** Record that the user started a foreground worktree creation in this panel. */
  arm: (requestId: string) => void
  /** Suppress focus for all currently in-flight launches (user typed, opened a dialog, etc.). */
  disturb: () => void
  /**
   * Consume the armed entry matching `requestId` when a foreground ready event arrives.
   * Returns true only when no dialog is open and, if armed by this panel, the launch was
   * neither disturbed nor navigated away from.
   */
  take: (requestId?: string) => boolean
  /** Drop the armed entry matching `requestId` when its launch fails or finishes with 0 results. */
  clear: (requestId?: string) => void
  /** Number of armed launches currently tracked (for diagnostics/tests). */
  size: () => number
}

interface ArmedLaunch {
  armedAt: number
  project: string | undefined
  selection: string | null
  tab: string | undefined
  history: boolean
  review: boolean
  eligible: boolean
}

// Panel IDs distinguish expired launches from quick creates in the extension sidebar.
export const panelLaunchId = () => `am:${crypto.randomUUID()}`
export const isPanelLaunch = (id?: string) => id?.startsWith("am:") === true
const OVERLAP_WINDOW = 60_000

export function createLaunchGuard(read: () => LaunchSnapshot, clock = Date.now): LaunchGuard {
  const inflight = new Map<string, ArmedLaunch>()

  const unchanged = (entry: ArmedLaunch, now: LaunchSnapshot) =>
    entry.eligible &&
    !now.dialogOpen &&
    entry.project === now.project &&
    entry.selection === now.selection &&
    entry.tab === now.tab &&
    entry.history === now.history &&
    entry.review === now.review

  const arm = (requestId: string) => {
    const armedAt = clock()
    for (const [id, entry] of inflight) {
      if (armedAt - entry.armedAt >= OVERLAP_WINDOW) inflight.delete(id)
    }
    const overlapping = inflight.size > 0
    if (overlapping) {
      // Rapid-fire: another launch started before the previous one settled, so keep the whole wave quiet.
      for (const item of inflight.values()) item.eligible = false
    }
    const snap = read()
    inflight.set(requestId, {
      armedAt,
      project: snap.project,
      selection: snap.selection,
      tab: snap.tab,
      history: snap.history,
      review: snap.review,
      eligible: !overlapping,
    })
  }

  const disturb = () => {
    for (const item of inflight.values()) item.eligible = false
  }

  const take = (requestId?: string) => {
    const now = read()
    const entry = requestId ? inflight.get(requestId) : undefined
    if (requestId && entry) inflight.delete(requestId)
    if (now.dialogOpen) return false
    // Ready events without a matching armed entry (sidebar quick-create, Continue in Worktree,
    // branch/PR import) still focus as long as no modal dialog is open.
    if (!entry) return !isPanelLaunch(requestId)
    return unchanged(entry, now)
  }

  const clear = (requestId?: string) => {
    if (requestId) inflight.delete(requestId)
  }

  return { arm, disturb, take, clear, size: () => inflight.size }
}

/** Reactive wrapper that disturbs the launch guard when a dialog opens or the user types in the chat composer. */
export function useLaunchGuard(read: () => LaunchSnapshot, dialogOpen: () => boolean): LaunchGuard {
  const guard = createLaunchGuard(read)
  createEffect(
    on(
      dialogOpen,
      (open) => {
        if (open) guard.disturb()
      },
      { defer: true },
    ),
  )
  const onInput = (event: Event) => {
    if (event.target instanceof Element && event.target.closest(".am-chat-region textarea.prompt-input")) {
      guard.disturb()
    }
  }
  window.addEventListener("input", onInput, true)
  onCleanup(() => window.removeEventListener("input", onInput, true))
  return guard
}
