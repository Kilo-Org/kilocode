import { afterEach, expect, it, jest, mock } from "bun:test"
import type { TerminalActivityRequest } from "../src/agent-manager/terminal-layout"
import type { ExtensionMessage } from "../webview-ui/src/types/messages/agent-manager"

// Solid's server build skips onMount; exercise the lifecycle used in the webview.
const CLIENT_SOLID = "solid-js/dist/solid.js"
await mock.module("solid-js", () => import(CLIENT_SOLID))
const { createRoot } = await import("solid-js")
const { createTerminalState } = await import("../webview-ui/agent-manager/terminal/state")

afterEach(() => jest.useRealTimers())

it("aggregates main and side terminals without remounting or crossing projects", () => {
  const state = createTerminalState(() => "one:wt")
  const add = (id: string, context: string, placement: "tab" | "side") =>
    state.add(context, { id, title: id, placement, font: { fontFamily: "monospace", fontSize: 12 } })
  add("first", "one:wt", "tab")
  add("second", "one:wt", "side")
  add("other", "two:wt", "tab")
  const record = state.all().at(0)
  state.syncActivity({ first: "busy", second: "waiting", other: "error" })
  expect(state.activityFor("one:wt")).toBe("waiting")
  expect(state.activityFor("two:wt")).toBe("error")
  state.syncActivity({ first: "busy", other: "error" })
  expect(state.activityFor("one:wt")).toBe("busy")
  expect(state.all().at(0)).toBe(record)
  state.remove("first")
  expect(state.activityFor("one:wt")).toBe("idle")
  expect(state.activity("first")).toBe("idle")
  state.setActivity("first", "busy")
  expect(state.activity("first")).toBe("idle")
})

it("polls live user terminals, applies feed messages, and disconnects on unmount", () => {
  jest.useFakeTimers()
  const requests: TerminalActivityRequest[] = []
  const listeners = new Set<(message: ExtensionMessage) => void>()
  const publish = (message: ExtensionMessage) => listeners.forEach((listener) => listener(message))
  const { state, dispose } = createRoot((dispose) => ({
    state: createTerminalState(() => "one:wt", {
      send: (msg) => requests.push(msg),
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }),
    dispose,
  }))
  const font = { fontFamily: "monospace", fontSize: 12 }
  state.add("one:wt", { id: "setup", title: "Setup", placement: "tab", kind: "setup", font })
  state.add("one:wt", { id: "run", title: "Run", placement: "side", kind: "run", font })
  jest.advanceTimersByTime(1_000)
  expect(requests).toEqual([])

  state.add("one:wt", { id: "tab", title: "Tab", placement: "tab", font })
  state.add("two:wt", { id: "side", title: "Side", placement: "side", font })
  jest.advanceTimersByTime(999)
  expect(requests).toEqual([])
  jest.advanceTimersByTime(1)
  expect(requests).toEqual([{ type: "agentManager.terminal.activity.request", ids: ["tab", "side"] }])

  publish({ type: "agentManager.terminal.activity", states: { tab: "waiting", side: "busy" } })
  expect(state.activity("tab")).toBe("waiting")
  expect(state.activity("side")).toBe("busy")
  publish({ type: "agentManager.terminal.restarted", terminalId: "tab" })
  expect(state.activity("tab")).toBe("idle")
  expect(state.activity("side")).toBe("busy")

  state.remove("tab")
  jest.advanceTimersByTime(1_000)
  expect(requests.at(1)).toEqual({ type: "agentManager.terminal.activity.request", ids: ["side"] })
  dispose()
  publish({ type: "agentManager.terminal.restarted", terminalId: "side" })
  jest.advanceTimersByTime(2_000)
  expect(state.activity("side")).toBe("busy")
  expect(requests).toHaveLength(2)
})
