import type { FreedChildState, ManagedSessionState } from "../../src/types/messages/agent-manager"
import { LOCAL } from "../navigate"

/** A reader for the human inspector only. Workers still read through their own session, even in a guest checkout. */
export function documentSources(input: {
  selection: string | null
  session: string | undefined
  choice?: string
  populated?: string
  managed: Pick<ManagedSessionState, "id" | "worktreeId" | "parentSessionId" | "sharedSessionId">[]
  freed: Pick<FreedChildState, "parentSessionId">[]
  owner: (id: string) => string | null | undefined
}) {
  const active = input.session
  const parents = new Set(input.freed.map((child) => child.parentSessionId))
  for (const session of input.managed) {
    if (session.id === active && session.sharedSessionId && session.worktreeId && session.worktreeId === input.selection)
      return { reader: active, owners: [] }
    if (!session.parentSessionId) continue
    if (session.id === active) return { reader: active, owners: [] }
    parents.add(session.parentSessionId)
  }
  const worktree = input.selection
  if (active && parents.has(active)) return { reader: active, owners: worktree && worktree !== LOCAL ? [active] : [] }
  if (!worktree) return { reader: undefined, owners: [] }

  // Only an established parent can lend its files. Probe the selected root's
  // own notes separately, including when another Swarm already lends a preview.
  const filing = worktree === LOCAL ? null : worktree
  // Local persists a new session without pushing the filing back to the
  // webview. The host still checks the project registration before listing.
  const candidate = active && input.owner(active) === filing ? active : undefined
  if (candidate && candidate === input.populated) return { reader: candidate, owners: [], candidate }
  if (worktree === LOCAL) return { reader: undefined, owners: [], candidate }

  // Only roots filed in this worktree can lend a preview. A moved session can still have a stale filing.
  const owners = input.managed
    .filter((session) => session.worktreeId === worktree && !session.parentSessionId)
    .filter((session) => parents.has(session.id))
    .filter((session) => input.owner(session.id) === worktree)
    .map((session) => session.id)
  const reader = owners.length === 1 ? owners[0] : owners.find((id) => id === input.choice)
  return { reader, owners, candidate }
}
