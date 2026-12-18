import { createEffect } from "solid-js"
import type { AgentManagerStateMessage } from "../../src/types/messages/agent-manager"
import { terminalContext, type TerminalLayout, type TerminalLayoutRequest } from "../../../src/agent-manager/terminal-layout"
import { LOCAL } from "../navigate"
import { SidePanel } from "../side-panel-layout"
import type { createSidePanel } from "../side-panel-state"
import type { ProjectStore } from "../project/store"
import { createEmbeddedTerminalReader } from "./output"
import type { TerminalFont, TerminalStateControls } from "./state"

export function createTerminalLayout(opts: {
  terms: TerminalStateControls
  project: () => string | undefined
  activeProject: () => string | undefined
  selection: () => string | null
  font: () => TerminalFont
  store: (project: string) => ProjectStore
  panels: ReturnType<typeof createSidePanel>
  activate: (id: string) => void
  post: (msg: TerminalLayoutRequest) => void
}) {
  const hydrated = new Set<string>()
  const saved = new Map<string, TerminalLayout>()
  const restore = (message: AgentManagerStateMessage) => {
    const snapshot = message.terminals
    const project = message.projectId ?? "single"
    if (!snapshot || hydrated.has(project)) return
    hydrated.add(project)
    for (const tab of snapshot.tabs) {
      const key = terminalContext(project, tab.worktreeId ?? LOCAL)
      opts.terms.add(key, {
        id: tab.terminalId,
        font: message.terminalFont ?? opts.font(),
        title: tab.title,
        placement: tab.placement,
        restored: true,
      })
      if (tab.placement === "side" && !opts.terms.sideActiveFor(key)) opts.terms.setSideActive(key, tab.terminalId)
    }
    for (const [key, layout] of Object.entries(snapshot.layouts)) {
      saved.set(key, layout)
      const context = key.slice(project.length + 1)
      if (layout.main && opts.terms.hasRemembered(key, layout.main)) opts.store(project).tabMemory.set(context, layout.main)
      opts.terms.orderSide(key, layout.order)
      const sides = opts.terms.sidesForContext(key)
      if (layout.side && sides.some((tab) => tab.id === layout.side)) opts.terms.setSideActive(key, layout.side)
      if (layout.visible && sides.length > 0) opts.panels.restoreTerminal(message.projectId, context)
    }
  }

  createEffect(() => {
    const project = opts.project()
    const context = opts.selection()
    if (!context || project !== opts.activeProject() || !hydrated.has(project ?? "single")) return
    const key = terminalContext(project, context)
    const order = opts.terms.sidesForContext(key).filter((tab) => !tab.kind).map((tab) => tab.id)
    const currentSide = opts.terms.sideActiveFor(key)
    const main = opts.terms.activeId()
    const layout: TerminalLayout = {
      main: opts.terms.hasRemembered(key, main) ? main : undefined,
      side: currentSide && order.includes(currentSide) ? currentSide : undefined,
      order,
      visible: order.length > 0 && opts.panels.selected() === SidePanel.Terminal,
    }
    const previous = saved.get(key)
    if (!previous && !layout.main && order.length === 0) return
    if (JSON.stringify(previous) === JSON.stringify(layout)) return
    saved.set(key, layout)
    opts.post({ type: "agentManager.terminal.layout", projectId: project, context, layout })
  })
  const resolveTerminal = createEmbeddedTerminalReader({
    key: (context) => terminalContext(opts.project(), context ?? LOCAL),
    local: LOCAL,
    side: opts.terms.sidesForContext,
    tabs: opts.terms.forSelection,
    focused: opts.terms.focusedId,
    sideActive: opts.terms.sideActiveFor,
    active: opts.terms.activeId,
  })
  const restoreActive = (state: AgentManagerStateMessage) => {
    const context = opts.selection()
    if (!context || state.activeTarget?.kind === "session") return
    const key = terminalContext(state.projectId, context)
    const main = saved.get(key)?.main
    if (main && opts.terms.hasRemembered(key, main)) opts.activate(main)
  }
  return { restore, restoreActive, resolveTerminal }
}
