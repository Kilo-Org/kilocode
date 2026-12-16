// Auto-approve for permission requests, ported from v1's composer toggle
// (packages/kilo-vscode/src/commands/toggle-auto-approve.ts on main). The host owns the sweep of every permission
// event, so it covers sessions in directories this webview does not show, including while no panel is open. This
// webview only renders the toggle and persists the on/off state.
import { createSignal, onCleanup } from "solid-js"
import { useVSCode } from "../context/vscode"
import { readKiloInitialState } from "./initial-state"

// The last state the host sent. A composer remounted for another worktree shows the toggle as the user left it
// instead of dropping its on state until the next reply.
let lastEnabled: boolean | undefined
let initialConsumed = false

export function createAutoApprove() {
  const vscode = useVSCode()
  const initial = initialConsumed ? undefined : readKiloInitialState()?.autoApprove
  if (initial !== undefined) {
    initialConsumed = true
    if (lastEnabled === undefined) lastEnabled = initial
  }
  const [enabled, setEnabled] = createSignal(lastEnabled ?? false)
  // The host can report a failure before this view receives permission.asked.
  const [failed, setFailed] = createSignal<readonly string[]>([])

  onCleanup(
    vscode.onMessage((message) => {
      if (message.type === "autoApproveFailed") {
        setFailed((ids) => [message.requestID, ...ids.slice(0, 99)])
        return
      }
      if (message.type !== "autoApproveStateLoaded") return
      lastEnabled = message.value
      setEnabled(message.value)
    }),
  )
  // Skip the initial IPC round-trip only when consuming fresh frame-0 HTML state; subsequent mounts
  // refresh from the host so broadcasts missed while no SessionView was mounted cannot leave stale state.
  if (initial === undefined) vscode.postMessage({ type: "requestAutoApproveState" })

  return {
    enabled,
    failed,
    toggle() {
      const value = !enabled()
      lastEnabled = value
      setEnabled(value)
      vscode.postMessage({ type: "persistAutoApproveState", value })
    },
  }
}
