/**
 * Per-project live stats store for the multi-project accordion.
 *
 * Each expanded project's own pollers push worktree/local/PR stats tagged with
 * their projectId. This store keeps those payloads per project so every
 * expanded accordion summary renders live data; payloads for the active
 * project additionally flow into the shared signals the interactive body reads.
 */

import { batch, createSignal, onCleanup } from "solid-js"
import type {
  AgentManagerLocalStatsMessage,
  AgentManagerPRStatusMessage,
  AgentManagerWorktreeStatsMessage,
  ExtensionMessage,
  LocalGitStats,
  PRStatus,
  ProjectSessionInfo,
  WorktreeGitStats,
} from "../../src/types/messages/agent-manager"

export interface ProjectLiveDeps {
  /** Store of the message's owning project (active store when undefined). */
  ensure: (pid: string | undefined) => {
    setWorktreeStats: (map: Record<string, WorktreeGitStats>) => void
    setLocalStats: (stats: LocalGitStats) => void
    setPrStatuses: (update: (prev: Record<string, PRStatus | null>) => Record<string, PRStatus | null>) => void
  }
  /** The catalog of a project arrived, so a restore waiting for a session directory can finish. */
  onSessions?: (projectId: string) => void
}

export function createProjectLive(deps: ProjectLiveDeps) {
  const [stats, setStats] = createSignal<Record<string, Record<string, WorktreeGitStats>>>({})
  const [local, setLocal] = createSignal<Record<string, LocalGitStats>>({})
  const [sessions, setSessions] = createSignal<Record<string, ProjectSessionInfo[]>>({})

  // A poll sends one message per checkout. Publish a single snapshot per project before the next paint.
  // Bind untagged messages to the store at receipt, even if the user switches projects before the flush.
  const pending = new Map<ReturnType<ProjectLiveDeps["ensure"]>, Record<string, PRStatus | null>>()
  let frame: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    clearTimeout(timer)
    frame = undefined
  }
  onCleanup(cancel)
  const flush = () => {
    cancel()
    batch(() => {
      pending.forEach((changes, store) => store.setPrStatuses((prev) => ({ ...prev, ...changes })))
      pending.clear()
    })
  }

  /** Route one stats/PR message; returns true when the message was consumed. */
  const apply = (msg: ExtensionMessage): boolean => {
    if (msg.type === "agentManager.worktreeStats") {
      const ev = msg as AgentManagerWorktreeStatsMessage
      const map: Record<string, WorktreeGitStats> = {}
      for (const s of ev.stats) map[s.worktreeId] = s
      deps.ensure(ev.projectId).setWorktreeStats(map)
      if (ev.projectId) setStats((prev) => ({ ...prev, [ev.projectId!]: map }))
      return true
    }
    if (msg.type === "agentManager.localStats") {
      const ev = msg as AgentManagerLocalStatsMessage
      deps.ensure(ev.projectId).setLocalStats(ev.stats)
      if (ev.projectId) setLocal((prev) => ({ ...prev, [ev.projectId!]: ev.stats }))
      return true
    }
    if (msg.type === "agentManager.prStatus") {
      const ev = msg as AgentManagerPRStatusMessage
      const store = deps.ensure(ev.projectId)
      const changes = pending.get(store) ?? {}
      changes[ev.worktreeId] = ev.pr
      pending.set(store, changes)
      if (frame === undefined) {
        frame = requestAnimationFrame(flush)
        // A hidden webview can stop receiving animation frames.
        timer = setTimeout(flush, 16)
      }
      return true
    }
    if (msg.type === "agentManager.projectSessions") {
      setSessions((prev) => ({ ...prev, [msg.projectId]: msg.sessions }))
      deps.onSessions?.(msg.projectId)
      return true
    }
    return false
  }

  /** Drop stores of projects that left the catalog. */
  const prune = (ids: Set<string>) => {
    const keep = <T>(prev: Record<string, T>) => Object.fromEntries(Object.entries(prev).filter(([id]) => ids.has(id)))
    setStats((prev) => keep(prev))
    setLocal((prev) => keep(prev))
    setSessions((prev) => keep(prev))
  }

  return { stats, local, sessions, apply, prune }
}
