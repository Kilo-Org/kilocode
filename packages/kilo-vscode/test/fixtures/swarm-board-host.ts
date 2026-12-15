import { mock } from "bun:test"
import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"
import { createComponent, createRoot, createSignal } from "solid-js"
import { events } from "../../webview-ui/src/v2/events"

const [active, setActive] = createSignal(true)
const [session, setSession] = createSignal<string | undefined>("ses_root")
const event = events()
const rpc = {
  events: { on: () => () => {} },
  status: async () => ({ enabled: true }),
  get: async () => ({ ownerSessionID: "ses_root", revision: 1, messages: [], hasMore: false }),
}
const v2 = {
  directory: "/worktree",
  connection: { status: () => "connected" },
  api: { rpc: () => rpc },
  data: { on: event.on, session: { get: () => ({}), family: () => [], message: { list: () => [] } } },
}
let dialogShows = 0
const dialog = {
  active: undefined as { id: string } | undefined,
  show: () => {
    dialogShows += 1
    return Promise.resolve()
  },
  close: () => {},
}
mock.module("../../webview-ui/src/v2/client", () => ({ useV2: () => v2 }))
mock.module("../../webview-ui/src/v2/view-active", () => ({ useViewActive: () => active }))
mock.module("../../webview-ui/src/context/language", () => ({ useLanguage: () => ({ t: (key: string) => key }) }))
mock.module("@kilocode/kilo-ui/context/dialog", () => ({ useDialog: () => dialog }))
mock.module("@kilocode/kilo-ui/board-message", () => ({ BoardMessage: () => null }))

const component = "../../webview-ui/src/components/chat/SwarmBoard"
const hostModule = "../../webview-ui/src/components/chat/swarm-board-host"
const { SwarmBoardHostContext } = await import(hostModule)
const { useSwarmBoard } = await import(component)

let board: ReturnType<typeof useSwarmBoard> | undefined
function Probe() {
  board = useSwarmBoard({ session, hasWorkers: () => true })
  return null
}

function makeHost() {
  const [state, setState] = createSignal<ReturnType<typeof useSwarmBoard> | undefined>()
  const [visible, setVisible] = createSignal(false)
  const ops: string[] = []
  return {
    state,
    visible,
    ops,
    publish: (value: ReturnType<typeof useSwarmBoard> | undefined) => setState(() => value),
    open: () => {
      ops.push("open")
      setVisible(true)
    },
    close: () => {
      ops.push("close")
      setVisible(false)
    },
  }
}

function mount(host?: ReturnType<typeof makeHost>) {
  return createRoot((dispose) => {
    if (!host) {
      createComponent(Probe, {})
      return dispose
    }
    createComponent(SwarmBoardHostContext.Provider, {
      value: host,
      get children() {
        return createComponent(Probe, {})
      },
    })
    return dispose
  })
}

const host = makeHost()
const dispose = mount(host)
await setImmediate()
assert.ok(board)
assert.equal(board.shown(), true)
assert.equal(host.state(), board)
assert.equal(dialogShows, 0)

board.view()
assert.deepEqual(host.ops, ["open"])
assert.equal(dialogShows, 0)
assert.equal(host.visible(), true)

setActive(false)
await setImmediate()
assert.deepEqual(host.ops, ["open", "close"])
assert.equal(host.state(), undefined)

setActive(true)
await setImmediate()
assert.equal(host.state(), board)

board.view()
assert.deepEqual(host.ops, ["open", "close", "open"])
assert.equal(host.visible(), true)

setSession("ses_other")
await setImmediate()
assert.deepEqual(host.ops, ["open", "close", "open", "close"])
assert.equal(host.state(), undefined)

board.view()
assert.deepEqual(host.ops, ["open", "close", "open", "close", "open"])
dispose()
assert.deepEqual(host.ops, ["open", "close", "open", "close", "open", "close"])
assert.equal(host.state(), undefined)

dialogShows = 0
setActive(true)
setSession("ses_root")
const fallback = mount()
await setImmediate()
assert.ok(board)
board.view()
assert.equal(dialogShows, 1)
assert.equal(host.state(), undefined)
fallback()
