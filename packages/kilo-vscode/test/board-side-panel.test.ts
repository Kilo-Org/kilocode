import { describe, expect, it } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import type { SwarmBoardState } from "../webview-ui/src/components/chat/swarm-board-host"
import { createBoardHost } from "../webview-ui/agent-manager/board-host"
import { SidePanel } from "../webview-ui/agent-manager/side-panel-layout"
import { createSidePanel, sideHostNeeded } from "../webview-ui/agent-manager/side-panel-state"

describe("board side panel", () => {
  it("opens per session and keeps the side host mounted", () => {
    createRoot((dispose) => {
      const [current, setCurrent] = createSignal<string | undefined>("ses-a")
      const panels = createSidePanel({ project: () => "project-a", selection: () => "wt-a", current })

      panels.open(SidePanel.Board)
      expect(panels.panel()).toBe(SidePanel.Board)
      expect(sideHostNeeded(SidePanel.Board, false, 0, 0)).toBe(true)

      setCurrent("ses-b")
      expect(panels.panel()).toBeNull()

      setCurrent("ses-a")
      expect(panels.panel()).toBe(SidePanel.Board)

      panels.close(SidePanel.Board)
      expect(panels.panel()).toBeNull()
      expect(sideHostNeeded(null, false, 0, 0)).toBe(false)
      dispose()
    })
  })

  it("discards session entries when the originating view is gone", () => {
    createRoot((dispose) => {
      const [current, setCurrent] = createSignal<string | undefined>("ses-a")
      const panels = createSidePanel({ project: () => "project-a", selection: () => "wt-a", current })

      panels.open(SidePanel.Board)
      setCurrent("ses-b")
      panels.discard(SidePanel.Board)
      setCurrent("ses-a")
      expect(panels.panel()).toBeNull()
      dispose()
    })
  })

  it("opens the panel over history and review when the dock hands off its board", () => {
    createRoot((dispose) => {
      const [current] = createSignal<string | undefined>("ses-a")
      const panels = createSidePanel({ project: () => "project-a", selection: () => "wt-a", current })
      const calls: string[] = []
      const openPanel = (panel: SidePanel) => {
        calls.push("history", "review:false")
        panels.open(panel)
      }
      const host = createBoardHost({ panels, sidePanel: panels.panel, openPanel })

      host.host.open()
      expect(panels.panel()).toBe(SidePanel.Board)
      expect(calls).toEqual(["history", "review:false"])
      expect(host.host.visible()).toBe(true)

      const state = {} as SwarmBoardState
      host.host.publish(state)
      expect(host.host.state()).toBe(state)

      host.host.close()
      expect(panels.panel()).toBeNull()
      expect(host.host.visible()).toBe(false)
      dispose()
    })
  })
})
