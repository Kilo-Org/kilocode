import type { OpenCodeClient, SessionInfo } from "@opencode/client"
import { Semaphore } from "./semaphore"
import type { WorktreeStateManager } from "./WorktreeStateManager"

interface PruneSessionSource {
  /** Resolves null when the server reports that the session does not exist, and undefined when it cannot tell. */
  getSessionInfo?(id: string): Promise<SessionInfo | null | undefined>
  clearSessionDirectory(id: string): void
}

const gate = new Semaphore(4)

export async function pruneManaged(
  state: WorktreeStateManager,
  client: OpenCodeClient,
  log: (message: string) => void,
  linkedOnly = false,
) {
  const before = state.getSessions().length
  await pruneSubagents(
    state,
    {
      getSessionInfo: (sessionID) =>
        gate.run(() =>
          client.session.get({ sessionID }).catch((error: unknown) => (sessionMissing(error) ? null : undefined)),
        ),
      clearSessionDirectory: () => undefined,
    },
    log,
    linkedOnly,
  )
  return state.getSessions().length !== before
}

export async function pruneSubagents(
  state: WorktreeStateManager,
  sessions: PruneSessionSource | undefined,
  log: (message: string) => void,
  linkedOnly = false,
): Promise<void> {
  const get = sessions?.getSessionInfo
  if (!sessions || !get) return
  const linked = new Set(state.getWorktrees().flatMap((wt) => [wt.ownerSessionId, wt.ownerParentSessionId]))
  for (const session of [...state.getSessions(), ...state.getFreed()]) {
    if (!session.parentSessionId) continue
    linked.add(session.id)
    linked.add(session.parentSessionId)
  }
  const managed = state.getSessions().filter((item) => !linkedOnly || linked.has(item.id))
  const infos = await Promise.all(managed.map(async (item) => ({ item, info: await get(item.id) })))
  for (const result of infos) {
    if (state.getSession(result.item.id) !== result.item) continue
    // A session from another profile or a reset database cannot open, so its tab would only show the server error.
    if (result.info === null) {
      if (linked.has(result.item.id)) state.hideSession(result.item.id)
      else state.removeSession(result.item.id)
      sessions.clearSessionDirectory(result.item.id)
      log(`Hid session ${result.item.id}: the server does not have it`)
      continue
    }
    const parent = result.info?.parentID
    if (parent === undefined || parent === null) continue
    state.removeSession(result.item.id)
    sessions.clearSessionDirectory(result.item.id)
    log(`Removed subagent session ${result.item.id} from managed state`)
  }
}

/** True when the server reports that the session does not exist. */
export function sessionMissing(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const value = error as Record<string, unknown>
  return value._tag === "SessionNotFoundError" || value.name === "SessionNotFoundError"
}
