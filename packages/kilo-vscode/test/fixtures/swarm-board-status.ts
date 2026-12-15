import { mock } from "bun:test"
import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"
import { createRoot, createSignal } from "solid-js"
import { events } from "../../webview-ui/src/v2/events"

const [active, activate] = createSignal(true)
const event = events()
const calls: string[] = []
const rpc = {
  events: { on: () => () => {} },
  status: async () => {
    calls.push("status")
    if (calls.length === 1) throw { type: "rpc.unavailable" }
    return { enabled: true }
  },
  get: async () => {
    calls.push("get")
    return { ownerSessionID: "ses_root", revision: 0, messages: [], hasMore: false }
  },
}
const v2 = {
  directory: "/worktree",
  connection: { status: () => "connected" },
  api: { rpc: () => rpc },
  data: { on: event.on, session: { get: () => ({}), family: () => [], message: { list: () => [] } } },
}
mock.module("../../webview-ui/src/v2/client", () => ({ useV2: () => v2 }))
mock.module("../../webview-ui/src/v2/view-active", () => ({ useViewActive: () => active }))
mock.module("../../webview-ui/src/context/language", () => ({ useLanguage: () => ({}) }))
mock.module("@kilocode/kilo-ui/context/dialog", () => ({ useDialog: () => ({}) }))
mock.module("@kilocode/kilo-ui/board-message", () => ({ BoardMessage: () => null }))

const component = "../../webview-ui/src/components/chat/SwarmBoard"
const { useSwarmBoard } = await import(component)
const view = createRoot((dispose) => ({
  board: useSwarmBoard({ session: () => "ses_root", hasWorkers: () => true }),
  dispose,
}))
await setImmediate()
assert.equal(view.board.shown(), false)
activate(false)
event.emit({ type: "plugin.updated", id: "evt_plugin", created: 1, data: {} })
assert.deepEqual(calls, ["status"])
activate(true)
await setImmediate()
assert.deepEqual(calls, ["status", "status", "get"])
assert.equal(view.board.shown(), true)
view.dispose()
