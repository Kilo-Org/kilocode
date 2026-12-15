/** Session ownership and sidebar navigation for Agent Manager. */

import type { AgentManagerSidebarTarget } from "../src/types/messages/agent-manager"

/** Sentinel value for the local repo selection. */
export const LOCAL = "local" as const

type SessionLike = { id: string; parentID?: string }

export function isKnownRootSession(session: Pick<SessionLike, "parentID">): boolean {
  return session.parentID === undefined
}

export function canOpenRootSession(id: string, sessions: Pick<SessionLike, "id" | "parentID">[]): boolean {
  const session = sessions.find((item) => item.id === id)
  return !!session && isKnownRootSession(session)
}

/**
 * The sessions the panel can open: the loaded stores first, then the host catalog. History lists the sessions of
 * worktrees whose store has not loaded a session list, and only the catalog knows those.
 */
export function knownSessions<T extends SessionLike>(loaded: T[], catalog: T[] | undefined): T[] {
  return catalog?.length ? [...loaded, ...catalog] : loaded
}

/**
 * The worktree that owns a session, from the directory the server runs it in. `null` means the session runs in the
 * project root, `undefined` that the session is not loaded yet or runs in a directory this comparison cannot place
 * (for example a path alias), so callers keep the host's filing. A session belongs to the worktree of its directory,
 * so opening it never moves it into another worktree.
 */
export function sessionOwner(
  id: string,
  sessions: { id: string; location: { directory: string } }[],
  worktrees: { id: string; path: string }[],
  root: string | undefined,
): string | null | undefined {
  const session = sessions.find((item) => item.id === id)
  if (!session) return undefined
  return directoryOwner(session.location.directory, worktrees, root)
}

/** The worktree that owns `directory`, `null` for the project root, or undefined for a directory it cannot place. */
export function directoryOwner(
  directory: string,
  worktrees: { id: string; path: string }[],
  root: string | undefined,
): string | null | undefined {
  const worktree = directoryWorktree(directory, worktrees)
  if (worktree) return worktree
  return root !== undefined && trimPath(root) === trimPath(directory) ? null : undefined
}

/** The worktree whose path is `directory`, or `null` when no worktree has it (the project root). */
export function directoryWorktree(directory: string, worktrees: { id: string; path: string }[]): string | null {
  const target = trimPath(directory)
  return worktrees.find((worktree) => trimPath(worktree.path) === target)?.id ?? null
}

/**
 * Whether the selected context may show a session with this owner. A worktree reads from the store of its own
 * directory, so it never shows a session that runs elsewhere; Local reads from the session's own store. An unloaded
 * session (`undefined` owner) is shown until its directory is known.
 */
export function showsSession(selection: string | null, owner: string | null | undefined): boolean {
  if (!selection || selection === LOCAL || owner === undefined) return true
  return owner === selection
}

/**
 * Where a send files its session: a worktree id, or `null` for Local. Every send reports its session. One already
 * filed in the selected context stays there, so a Local filing of a worktree session is kept. Any other session is
 * filed under the worktree it runs in (`owner`), since the selection can change during the send.
 */
export function sendFiling(input: {
  selection: string | null
  filed: string | null | undefined
  local: boolean
  owner: string | null
}): string | null {
  if (input.selection === LOCAL && (input.filed === null || input.local)) return null
  if (input.selection && input.selection !== LOCAL && input.filed === input.selection) return input.selection
  return input.owner
}

function trimPath(directory: string) {
  return directory.length > 1 ? directory.replace(/[\\/]+$/, "") : directory
}

/**
 * Return the keybinding hint for an item adjacent to the active item.
 * Only returns a hint when the item is exactly one step away in the flat list.
 * Returns empty string for non-adjacent items or the active item itself.
 *
 * @param itemId  - The item being hovered
 * @param activeId - The currently selected/active item (or undefined for LOCAL)
 * @param flatIds - The full ordered sidebar list (LOCAL first, then worktrees, then sessions)
 * @param prev    - Display string for "go up" (e.g. "⌘↑" or keybinding)
 * @param next    - Display string for "go down" (e.g. "⌘↓" or keybinding)
 */
export function adjacentHint(
  itemId: string,
  activeId: string | undefined,
  flatIds: string[],
  prev: string,
  next: string,
): string {
  if (!activeId || itemId === activeId) return ""
  const activeIdx = flatIds.indexOf(activeId)
  const itemIdx = flatIds.indexOf(itemId)
  if (activeIdx === -1 || itemIdx === -1) return ""
  const diff = itemIdx - activeIdx
  if (diff === -1) return prev
  if (diff === 1) return next
  return ""
}

export function remoteSessions(
  local: string[],
  managed: { id: string; worktreeId: string | null }[],
  pending: (id: string) => boolean,
): string[] {
  return [
    ...new Set([
      ...local.filter((id) => !pending(id)),
      ...managed.filter((session) => session.worktreeId).map((session) => session.id),
    ]),
  ]
}

/**
 * After removing a worktree, pick the nearest remaining sidebar neighbor.
 * Order: the worktree just below → the one above → LOCAL.
 */
export function nextSelectionAfterDelete(
  deletedId: string,
  worktreeIds: string[],
  available: (id: string) => boolean = () => true,
): typeof LOCAL | string {
  const idx = worktreeIds.indexOf(deletedId)
  if (idx === -1) return LOCAL
  for (let distance = 1; distance < worktreeIds.length; distance++) {
    const below = worktreeIds.at(idx + distance)
    if (below && available(below)) return below
    const above = idx >= distance ? worktreeIds.at(idx - distance) : undefined
    if (above && available(above)) return above
  }
  return LOCAL
}

/**
 * A "focus chat search" request only reaches TaskHeader while ChatView is
 * the visible main surface — history, an active terminal tab, and the
 * full-screen review each replace it. Reset to chat first, then dispatch.
 */
export function focusChatSearch(reset: { history(v: boolean): void; review(v: boolean): void; terminal(): void }) {
  reset.history(false)
  reset.review(false)
  reset.terminal()
  window.dispatchEvent(new CustomEvent("focusTranscriptSearch"))
}

export interface NavEntry {
  /** The project-qualified data-sidebar-id, even when opening a specific conversation. */
  id: string
  target: AgentManagerSidebarTarget
}

export interface NavParent extends NavEntry {
  workers: (NavEntry & { merged: boolean })[]
  hasGroup: boolean
}

/** Follow the rendered tree in both directions. Keep a hidden selection as an anchor, never a destination. */
export function resolveProjectNav(
  order: NavParent[],
  currentId: string | undefined,
  expanded: { has: (id: string) => boolean; merged: (id: string) => boolean },
) {
  const rows: NavEntry[] = []
  let group: string | undefined
  for (const parent of order) {
    rows.push(parent)
    if (!parent.hasGroup) continue
    if (parent.id === currentId) group = parent.id
    const open = expanded.has(parent.id)
    for (const worker of parent.workers) {
      if (worker.id === currentId) group = parent.id
      if (worker.id === currentId || (open && (!worker.merged || expanded.merged(parent.id)))) rows.push(worker)
    }
  }
  const index = rows.findIndex((row) => row.id === currentId)
  return { up: rows[index - 1], down: rows[index + 1], group }
}
