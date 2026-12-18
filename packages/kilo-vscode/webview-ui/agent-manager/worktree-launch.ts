import { createSignal } from "solid-js"
import {
  isWorktreeLaunch,
  type SetWorktreeLaunchMessage,
  type WorktreeLaunch,
  type WorktreeLaunchMessage,
} from "../../src/shared/worktree-launch"

interface LaunchBridge {
  getState: <T>() => T | undefined
  setState: <T>(state: T) => void
  postMessage: (message: SetWorktreeLaunchMessage) => void
}

/**
 * Keeps the New Worktree "Start in" toggle synced with extension globalState.
 *
 * Updates optimistically on click and ignores stale `agentManager.state` pushes
 * until the host acknowledges the latest toggle sequence number, so neither
 * state refreshes nor background worktree completions can flip the toggle back.
 */
export function createWorktreeLaunchPreference(bridge: LaunchBridge) {
  const initial = bridge.getState<Record<string, unknown>>()?.worktreeLaunch
  const [value, setValue] = createSignal<WorktreeLaunch>(isWorktreeLaunch(initial) ? initial : "agent")
  let hydrated = false
  let seq = 0
  let pending: number | undefined

  const writeLocal = (launch: WorktreeLaunch) => {
    const state = bridge.getState<Record<string, unknown>>() ?? {}
    bridge.setState({ ...state, worktreeLaunch: launch })
  }

  const set = (launch: WorktreeLaunch) => {
    if (hydrated && value() === launch && pending === undefined) return
    const next = ++seq
    pending = next
    setValue(launch)
    writeLocal(launch)
    bridge.postMessage({ type: "agentManager.setWorktreeLaunch", launch, seq: next })
  }

  const hydrate = (launch: WorktreeLaunch | undefined) => {
    if (!isWorktreeLaunch(launch)) return
    hydrated = true
    if (pending !== undefined) return
    setValue(launch)
    writeLocal(launch)
  }

  const ack = (message: WorktreeLaunchMessage) => {
    if (message.seq !== undefined) {
      if (pending !== undefined && message.seq < pending) return
      if (message.seq === pending) pending = undefined
    }
    hydrated = true
    if (pending !== undefined || !isWorktreeLaunch(message.launch)) return
    setValue(message.launch)
    writeLocal(message.launch)
  }

  const handle = (message: WorktreeLaunchMessage | { type: "agentManager.state"; worktreeLaunch?: WorktreeLaunch } | { type: string }) => {
    if (message.type === "agentManager.worktreeLaunch" && "launch" in message) {
      ack(message)
      return
    }
    if (message.type === "agentManager.state" && "worktreeLaunch" in message) hydrate(message.worktreeLaunch)
  }

  return { value, set, hydrate, ack, handle }
}
