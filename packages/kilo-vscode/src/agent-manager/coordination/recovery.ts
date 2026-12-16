import type { OpenCodeClient, SessionInfo } from "@opencode/client"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import { epicMessages } from "../../shared/epic-messages"
import type { AgentManagerConnection } from "../connection"
import type { ProjectContext } from "../project/context"
import { pathKey } from "../project/paths"
import { pruneManaged } from "../prune-subagents"
import { Semaphore } from "../semaphore"
import type { Worktree, WorktreeStateManager } from "../WorktreeStateManager"
import { isDeletingSession, isDeletingWorktree } from "./cascade"
import { ownedLink } from "./links"

interface Host {
  panel?: object
  updates?: object
  connection: AgentManagerConnection
  contexts: { isActive(id: string): boolean }
  removedSessions: ReadonlySet<string>
  log(...args: unknown[]): void
}

const checked = new WeakMap<
  ProjectContext,
  { client: OpenCodeClient; updates: object; panel: object; generation: number }
>()
const gate = new Semaphore(4)

/** Project hydration, enabling Swarm and reconnecting after the settings change can arrive in any order. */
export function recoverProject(host: Host, ctx: ProjectContext, push: () => void) {
  if (!host.panel || !host.updates || ctx.lifecycle !== "ready") return
  const client = host.connection.current()
  if (!client || host.connection.state() !== "connected") return
  const prior = checked.get(ctx)
  if (
    prior?.client === client &&
    prior.updates === host.updates &&
    prior.panel === host.panel &&
    prior.generation === ctx.generation
  )
    return
  const pass = { client, updates: host.updates, panel: host.panel, generation: ctx.generation }
  checked.set(ctx, pass)
  const current = () =>
    host.panel === pass.panel &&
    host.updates === pass.updates &&
    host.connection.current() === client &&
    ctx.isCurrent(pass.generation)
  // Active project initialization already prunes tabs. Collapsed projects can start supervision without ever opening.
  const pruned = host.contexts.isActive(ctx.id)
    ? Promise.resolve(false)
    : pruneManaged(ctx.stateManager(), client, (message) => host.log(message), true)
  return pruned
    .then(async (hidden) => current() && ((await recoverLinks(ctx, client, current, host.removedSessions)) || hidden))
    .then((changed) => {
      if (changed && current()) push()
    })
    .catch((error) => host.log("Failed to recover Swarm assignments:", error))
}

type Link = { owner: string; worktree: Worktree; parent: string; root: string; target: string | null }

/** Probe only known owners and their direct assigners. Never search the session catalog for possible parents. */
export async function recoverLinks(
  ctx: ProjectContext,
  client: OpenCodeClient,
  current: () => boolean,
  removed: ReadonlySet<string>,
) {
  const state = ctx.stateManager()
  const worktrees = state.getWorktrees()
  const owners = Map.groupBy(
    worktrees.filter((wt) => wt.ownerSessionId),
    (wt) => wt.ownerSessionId!,
  )
  const candidates = [...owners].filter(([id, rows]) => {
    if (rows.length !== 1 || state.isSessionClosed(id)) return false
    const child = state.getSession(id)
    if (child && child.worktreeId !== rows[0]!.id) return false
    return !child?.parentSessionId || !state.getSession(child.parentSessionId)
  })
  if (!candidates.length) return false
  const locate = locations(ctx, worktrees)
  const reads = new Map<string, Promise<SessionInfo | undefined>>()
  const get = (sessionID: string) => {
    const saved = reads.get(sessionID)
    if (saved) return saved
    const read = client.session.get({ sessionID }).catch(() => undefined)
    reads.set(sessionID, read)
    return read
  }
  const links = new Map<string, Link>()
  await Promise.all(
    candidates.map(([owner, rows]) =>
      gate.run(async () => {
        const worktree = rows[0]!
        if (!current() || !available(state, owner, removed)) return
        const child = await get(owner)
        if (!valid(child, owner) || child.fork || locate(child) !== worktree.id) return
        const root = child.metadata?.[KiloAgentManagerRpc.SWARM_METADATA_KEY]
        if (typeof root !== "string" || root === owner) return
        const parent =
          state.getSession(owner)?.parentSessionId ?? worktree.ownerParentSessionId ?? (await assignment(client, owner))
        if (!parent || parent === owner || !available(state, parent, removed)) return
        const lead = await get(parent)
        if (!valid(lead, parent) || lead.projectID !== child.projectID) return
        const target = locate(lead)
        if (target === undefined || target === worktree.id) return
        if (!sameSwarm(lead, root, owners)) return
        links.set(owner, { owner, worktree, parent, root, target })
      }),
    ),
  )
  if (!current()) return false
  const restored = new Set<string>()
  for (const link of links.values()) {
    const chain = verifiedChain(link, links, state, removed)
    if (!chain) continue
    for (const item of chain.reverse()) {
      if (restored.has(item.owner)) continue
      state.restoreLink(item.worktree, item.owner, item.parent, item.target)
      restored.add(item.owner)
    }
  }
  return restored.size > 0
}

function sameSwarm(lead: SessionInfo, root: string, owners: Map<string, Worktree[]>) {
  const board = lead.metadata?.[KiloAgentManagerRpc.SWARM_METADATA_KEY]
  if (lead.id === root) return board === undefined && !owners.has(lead.id)
  return board === root && owners.get(lead.id)?.length === 1
}

/** A missing intermediate worker is never flattened onto the board root. */
function verifiedChain(
  first: Link,
  links: Map<string, Link>,
  state: WorktreeStateManager,
  removed: ReadonlySet<string>,
) {
  const chain: Link[] = []
  const seen = new Set<string>()
  let id = first.owner
  while (id !== first.root) {
    if (seen.has(id) || !available(state, id, removed)) return
    seen.add(id)
    const link = links.get(id)
    if (!link) {
      const session = state.getSession(id)
      const existing = session && ownedLink(state, session)
      if (!existing) return
      id = existing.parent.id
      continue
    }
    if (link.root !== first.root || !unchanged(link, state)) return
    chain.push(link)
    id = link.parent
  }
  if (available(state, id, removed)) return chain
}

function unchanged(link: Link, state: WorktreeStateManager) {
  const wt = state.getWorktree(link.worktree.id)
  if (wt !== link.worktree || wt.ownerSessionId !== link.owner || isDeletingWorktree(wt.id)) return false
  if (wt.ownerParentSessionId && wt.ownerParentSessionId !== link.parent) return false
  if (link.target && (!state.getWorktree(link.target) || isDeletingWorktree(link.target))) return false
  const child = state.getSession(link.owner)
  const parent = state.getSession(link.parent)
  if (child && (child.worktreeId !== wt.id || (child.parentSessionId && child.parentSessionId !== link.parent)))
    return false
  return !parent || parent.worktreeId === link.target
}

function valid(info: SessionInfo | undefined, id: string): info is SessionInfo {
  return info?.id === id && !info.parentID && info.time.archived === undefined
}

function available(state: WorktreeStateManager, id: string, removed: ReadonlySet<string>) {
  return !removed.has(id) && !isDeletingSession(id) && !state.isSessionClosed(id) && !state.getFreedChild(id)
}

function locations(ctx: ProjectContext, worktrees: Worktree[]) {
  const healthy = new Set(ctx.report?.entries.filter((row) => row.health === "ok").map((row) => row.id))
  const byPath = Map.groupBy(worktrees, (wt) => pathKey(wt.path))
  const root = pathKey(ctx.root)
  return (info: SessionInfo) => {
    const path = pathKey(info.location.directory)
    const rows = byPath.get(path)
    if (path === root) return rows ? undefined : null
    if (rows?.length === 1 && healthy.has(rows[0]!.id)) return rows[0]!.id
  }
}

/** Older checkouts only saved the owner. The first synthetic assignment names its direct sender. */
async function assignment(client: OpenCodeClient, sessionID: string) {
  const page = await client.message
    .list({ sessionID, type: "synthetic", order: "asc", limit: 1 })
    .catch(() => undefined)
  const message = page?.data[0]
  if (message?.type !== "synthetic" || message.metadata?.source !== "agent-manager") return
  const batch = epicMessages(message.metadata)
  if (batch?.length !== 1) return
  const row = batch[0]
  if (row.event || row.independent || row.to !== sessionID) return
  if (message.text.startsWith(`[Agent Manager assignment from ${row.from}]\n`)) return row.from
}
