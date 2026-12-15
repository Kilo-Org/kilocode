// The dock and the project sidebar share one view of the webview's dismissed agents.
import { createSignal } from "solid-js"
import { getVSCodeAPI } from "../context/vscode"

type Cleared = Record<string, readonly string[]>
const CLEARED_SESSIONS = 100
const [hidden, setHidden] = createSignal<Cleared>()

function cleared() {
  return hidden() ?? (getVSCodeAPI().getState() as { clearedAgents?: Cleared } | undefined)?.clearedAgents ?? {}
}

export function clearedAgents(sessionID: string) {
  return cleared()[sessionID] ?? []
}

export function dismissAgents(sessionID: string, keys: string[]) {
  const vscode = getVSCodeAPI()
  const current = cleared()
  const next = Object.fromEntries(
    [
      ...Object.entries(current).filter(([id]) => id !== sessionID),
      [sessionID, [...new Set([...(current[sessionID] ?? []), ...keys])]] as const,
    ].slice(-CLEARED_SESSIONS),
  )
  vscode.setState({ ...(vscode.getState() as Record<string, unknown> | undefined), clearedAgents: next })
  setHidden(next)
}
