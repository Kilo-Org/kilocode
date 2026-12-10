import { batch, createSignal, onCleanup, onMount } from "solid-js"
import type { ExtensionMessage } from "../../src/types/messages/agent-manager"
import type { Activity } from "../v2/activity"
import type { TerminalStateControls } from "./state"
import type { TerminalActivityRequest } from "../../../src/agent-manager/terminal-layout"

export type ActivityFeed = {
  subscribe: (callback: (message: ExtensionMessage) => void) => () => void
  send: (msg: TerminalActivityRequest) => void
}

export function connectTerminalActivity(terms: TerminalStateControls, feed: ActivityFeed) {
  onMount(() => {
    const unsubscribe = feed.subscribe((message) => {
      if (message.type === "agentManager.terminal.activity") terms.syncActivity(message.states)
      if (message.type === "agentManager.terminal.restarted") terms.setActivity(message.terminalId, "idle")
    })
    const timer = setInterval(() => {
      const ids = [...terms.all(), ...terms.sides()].flatMap((term) => (term.kind ? [] : [term.id]))
      if (ids.length > 0) feed.send({ type: "agentManager.terminal.activity.request", ids })
    }, 1_000)
    onCleanup(() => {
      clearInterval(timer)
      unsubscribe()
    })
  })
}

export function createTerminalActivity(tracked: (id: string) => boolean) {
  const [activities, setActivities] = createSignal<Record<string, Activity>>({})
  const activity = (id: string): Activity => activities()[id] ?? "idle"
  const setActivity = (id: string, state: Activity) => {
    if (!tracked(id)) return
    setActivities((prev) => {
      if ((prev[id] ?? "idle") === state) return prev
      const next = { ...prev }
      if (state === "idle") delete next[id]
      else next[id] = state
      return next
    })
  }
  const syncActivity = (states: Record<string, Activity>) =>
    batch(() => {
      for (const id of new Set([...Object.keys(activities()), ...Object.keys(states)]))
        setActivity(id, states[id] ?? "idle")
    })
  return { activity, setActivity, syncActivity }
}
