import { Show, type Accessor, type Component, type ParentComponent } from "solid-js"
import { SwarmBoardView } from "../src/components/chat/SwarmBoard"
import { SwarmBoardHostContext, useSwarmBoardHost } from "../src/components/chat/swarm-board-host"
import { useLanguage } from "../src/context/language"
import { SidePanel } from "./side-panel-layout"
import { createBoardHost } from "./board-host"
import type { createSidePanel } from "./side-panel-state"

interface HostProps {
  panels: ReturnType<typeof createSidePanel>
  sidePanel: Accessor<SidePanel | null>
  openPanel: (panel: SidePanel) => void
  hydrated: boolean
}

/** Hands the active session dock's board state to the Agent Manager inspector panel through the optional host context. */
export const AgentManagerBoardHost: ParentComponent<HostProps> = (props) => {
  const { host } = createBoardHost(props)
  return (
    <SwarmBoardHostContext.Provider value={host}>
      <div
        class="am-layout"
        classList={{ "am-layout-hydrated": props.hydrated }}
        onContextMenu={(event) => event.preventDefault()}
      >
        {props.children}
      </div>
    </SwarmBoardHostContext.Provider>
  )
}

/** The Swarm board in the Agent Manager inspector, rendered over the dock's one state. */
export const BoardPanel: Component<{ onClose: () => void }> = (props) => {
  const language = useLanguage()
  const host = useSwarmBoardHost()
  const visible = () => host?.visible() === true

  return (
    <section
      class="am-board-panel task-board"
      classList={{ "am-board-panel-visible": visible() }}
      aria-label={language.t("task.swarm.title")}
      aria-hidden={!visible()}
      inert={!visible()}
    >
      <Show when={host?.state()} keyed>
        {(state) => <SwarmBoardView state={state} active={visible} onClose={props.onClose} />}
      </Show>
    </section>
  )
}
