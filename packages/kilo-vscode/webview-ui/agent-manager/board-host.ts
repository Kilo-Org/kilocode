import { createSignal, type Accessor } from "solid-js"
import type { SwarmBoardHost, SwarmBoardState } from "../src/components/chat/swarm-board-host"
import { SidePanel } from "./side-panel-layout"
import type { createSidePanel } from "./side-panel-state"

export interface BoardHostOptions {
  panels: ReturnType<typeof createSidePanel>
  sidePanel: Accessor<SidePanel | null>
  openPanel: (panel: SidePanel) => void
}

/** Creates the optional Agent Manager host that receives the active dock's one board state. */
export function createBoardHost(opts: BoardHostOptions) {
  const [state, setState] = createSignal<SwarmBoardState>()
  const host: SwarmBoardHost = {
    state,
    visible: () => opts.sidePanel() === SidePanel.Board,
    publish: (next) => setState(() => next),
    open: () => opts.openPanel(SidePanel.Board),
    close: () => {
      opts.panels.close(SidePanel.Board)
      opts.panels.discard(SidePanel.Board)
    },
  }
  return { state, host }
}
