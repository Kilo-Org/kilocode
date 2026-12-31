// The editor panels while the machine still has to move to Kilo v2 (src/migration-panels.ts): their commands focus the
// sidebar, and a restored panel points to it and loads only once the move is done.
import { afterEach, expect, spyOn, test } from "bun:test"
import { commands } from "vscode"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { holdRestoredPanel, useMigrationWatch, whenMoved } from "../src/migration-panels"
import { createMigrationWatch } from "../src/migration-watch"

const spies: { mockRestore: () => void }[] = []
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()))

function watch(states: KiloMigrationRpc.State[]) {
  const calls = { count: 0 }
  const value = createMigrationWatch({
    status: async () => ({ state: states[Math.min(calls.count++, states.length - 1)]! }),
    log: () => {},
    interval: 5,
  })
  useMigrationWatch(value)
  return value
}

function focus() {
  const spy = spyOn(commands, "executeCommand").mockResolvedValue(undefined)
  spies.push(spy)
  return spy
}

test("a panel command focuses the sidebar while the move is pending, and runs once it is done", async () => {
  const executed = focus()
  const runs: string[] = []
  const open = whenMoved((name: string) => runs.push(name))
  const pending = watch(["pending"])
  await open("settings")
  expect(runs).toEqual([])
  expect(executed).toHaveBeenCalledWith("kilo-code.v2.chat.focus")
  pending.dispose()

  watch(["no_v1_data"])
  await open("settings")
  expect(runs).toEqual(["settings"])
})

test("closing a held panel detaches its listeners before the move ends", async () => {
  const moving = watch(["pending", "done"])
  await moving.settled()
  let close = () => {}
  const calls: string[] = []
  const panel = {
    webview: { onDidReceiveMessage: () => ({ dispose: () => calls.push("message") }) },
    onDidDispose: (listener: () => void) => {
      close = listener
      return { dispose: () => calls.push("panel") }
    },
  }
  holdRestoredPanel(panel as never, () => calls.push("restore"))
  close()
  expect(calls).toEqual(["message", "panel"])
  await moving.ready()
  expect(calls).toEqual(["message", "panel"])
})

test("a restored panel points to the sidebar until the move is done, then loads", async () => {
  const executed = focus()
  const moving = watch(["pending", "converting", "done"])
  await moving.settled()
  const received: ((message: unknown) => void)[] = []
  const panel = {
    webview: {
      options: {},
      html: "",
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        received.push(listener)
        return { dispose: () => {} }
      },
    },
    onDidDispose: () => ({ dispose: () => {} }),
  }
  const restored: string[] = []
  holdRestoredPanel(panel as never, () => restored.push(panel.webview.html))
  expect(restored).toEqual([])
  expect(panel.webview.html).toContain("Finish the move to Kilo v2 in the Kilo sidebar.")
  received[0]?.({ type: "focusSidebar" })
  expect(executed).toHaveBeenCalledWith("kilo-code.v2.chat.focus")
  await moving.ready()
  await Bun.sleep(0)
  expect(restored).toHaveLength(1)
})
