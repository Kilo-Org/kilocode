import { createContext, useContext, type Accessor } from "solid-js"
import type { SwarmBoard } from "./swarm-board"

export interface SwarmBoardState {
  shown: Accessor<boolean>
  present: Accessor<boolean>
  unread: Accessor<boolean>
  messages: Accessor<SwarmBoard["messages"]>
  canReset: Accessor<boolean>
  busy: Accessor<boolean>
  error: Accessor<string | undefined>
  loadingEarlier: Accessor<boolean>
  cursor: Accessor<string | undefined>
  load: (before?: string) => void
  panel: (value: boolean) => void
  mark: () => void
  view: () => void
  reset: () => void
  openAgent: (id: string, title?: string) => void
  navigate: (id: string, title?: string) => void
}

/**
 * Optional host handoff for the full board. Agent Manager provides it and renders the board in the inspector panel;
 * the sidebar leaves it undefined and keeps the dialog. The dock owns the one board state and publishes it here, so
 * the panel only renders that state instead of mounting another hook.
 */
export interface SwarmBoardHost {
  /** The dock's board state while the active view can show the board. */
  state: Accessor<SwarmBoardState | undefined>
  /** Whether the host inspector currently shows the board panel. */
  visible: Accessor<boolean>
  /** Hands the dock's state to the host panel, or clears it when undefined. */
  publish: (state: SwarmBoardState | undefined) => void
  /** Opens and closes the host board panel. */
  open: () => void
  close: () => void
}

export const SwarmBoardHostContext = createContext<SwarmBoardHost>()

export function useSwarmBoardHost() {
  return useContext(SwarmBoardHostContext)
}
