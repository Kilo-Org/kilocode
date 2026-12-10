import { expect, it } from "bun:test"
import { createTerminalState } from "../webview-ui/agent-manager/terminal/state"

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
