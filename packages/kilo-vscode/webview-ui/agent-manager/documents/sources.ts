import type { FreedChildState, ManagedSessionState } from "../../src/types/messages/agent-manager"
import { LOCAL } from "../navigate"

/** A reader for the human inspector only. Workers still read through their own session, even in a guest checkout. */
export function documentSources(input: {
  selection: string | null
  session: string | undefined
  choice?: string
  managed: Pick<ManagedSessionState, "id" | "worktreeId" | "parentSessionId">[]
  freed: Pick<FreedChildState, "parentSessionId">[]
  owner: (id: string) => string | null | undefined
  multi: (id: string) => boolean
}) {
  const active = input.session
  const parents = new Set(input.freed.map((child) => child.parentSessionId))
  for (const session of input.managed) {
    if (!session.parentSessionId) continue
    if (session.id === active) return { reader: active, owners: [] }
    parents.add(session.parentSessionId)
  }
  const own = active && (parents.has(active) || input.multi(active)) ? active : undefined
  const worktree = input.selection
  if (!worktree || worktree === LOCAL) return { reader: own, owners: [] }
  if (own) return { reader: own, owners: [own] }

  // Only roots filed in this worktree can lend a preview. A moved session can still have a stale filing.
  const owners = input.managed
    .filter((session) => session.worktreeId === worktree && !session.parentSessionId)
    .filter((session) => parents.has(session.id) || input.multi(session.id))
    .filter((session) => input.owner(session.id) === worktree)
    .map((session) => session.id)
  const reader = owners.length === 1 ? owners[0] : owners.find((id) => id === input.choice)
  return { reader, owners }
}
