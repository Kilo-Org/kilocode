import type { OpenCodeClient, SessionInfo } from "@opencode/client"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import { Option, Schema } from "effect"
import type { ManagedSession, Worktree, WorktreeStateManager } from "../WorktreeStateManager"
import { ownedWorker, tabSwarm } from "../../shared/worktree-ownership"
import { pathKey } from "../project/paths"
import { isDeletingSession, isDeletingWorktree } from "./cascade"
import { rootSession } from "./root-session"

const decode = Schema.decodeUnknownOption(KiloAgentManagerRpc.SwarmTab)

export function restoredTab(info: SessionInfo | undefined, tree: Worktree) {
  if (!info || info.fork || info.parentID || pathKey(info.location.directory) !== pathKey(tree.path)) return
  const tab = Option.getOrUndefined(decode(info.metadata?.[KiloAgentManagerRpc.SWARM_TAB_METADATA_KEY]))
  if (tab && pathKey(tab.directory) === pathKey(tree.path)) return tab.sessionID
}

/** Recheck the requested coordinator against this project and its live server session, never the focused tab. */
export async function sharedTab(
  client: OpenCodeClient,
  state: WorktreeStateManager,
  tree: Worktree,
  root: string,
  id?: string,
) {
  if (!id || pathKey(tree.path) === pathKey(root)) return
  const owner = await client.session.get({ sessionID: id }).catch(() => undefined)
  if (!owner || owner.parentID || owner.time.archived || pathKey(owner.location.directory) !== pathKey(tree.path)) return
  const metadata = owner.metadata
  if (metadata?.[KiloAgentManagerRpc.SCRATCHPAD_METADATA_KEY] || metadata?.[KiloAgentManagerRpc.SWARM_TAB_METADATA_KEY])
    return
  if (isDeletingSession(id) || isDeletingWorktree(tree.id)) return
  if (tabSwarm(tree.id, state.getWorktrees(), state.getSessions(), state.getFreed()) === id)
    return { sessionID: id, directory: owner.location.directory }
}

export function childMetadata(state: WorktreeStateManager | undefined, sessionId?: string, owner?: string) {
  const epic = rootSession(state, sessionId)
  if (!epic) return {}
  // Only owned worktrees join the board. Local and guest sessions can still share the scratchpad.
  const swarm = state && owner && coordinationRoot(state, owner)
  return {
    [KiloAgentManagerRpc.SCRATCHPAD_METADATA_KEY]: epic,
    ...(swarm && { [KiloAgentManagerRpc.SWARM_METADATA_KEY]: swarm }),
  }
}

/** A Local session can coordinate worktrees, but a Local or guest worker does not own one. */
export function ownedLink(state: WorktreeStateManager, session: ManagedSession) {
  if (!session.worktreeId) return
  const child = ownedWorker(session, state.getWorktree(session.worktreeId))
  if (!child) return
  const parent = state.getSession(child.parentSessionId)
  if (!parent || parent.worktreeId === child.worktree.id) return
  return { parent, worktree: child.worktree }
}

/** Follow only owned worktree links. Sharing a checkout or a scratchpad is not a coordination link. */
export function coordinationRoot(state: WorktreeStateManager, id: string) {
  const seen = new Set<string>()
  let session = state.getSession(id)
  while (session && !seen.has(session.id)) {
    seen.add(session.id)
    const link = ownedLink(state, session)
    if (!link) return session.id
    session = link.parent
  }
}
