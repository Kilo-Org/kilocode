import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client"
import { Window } from "happy-dom"

const CLIENT_SOLID = "solid-js/dist/solid.js"
await mock.module("solid-js", () => import(CLIENT_SOLID))
const CLIENT_STORE = "solid-js/store/dist/store.js"
await mock.module("solid-js/store", () => import(CLIENT_STORE))

const { createRoot, createSignal } = await import("solid-js")
const { useToolMotion } = await import("@kilocode/kilo-ui/tool-motion")
const { events } = await import("../webview-ui/src/v2/events")
const { createV2Scope } = await import("../webview-ui/src/v2/scope")

let dom: Window | undefined
const previousRaf = globalThis.requestAnimationFrame

beforeEach(() => {
  dom = new Window()
  globalThis.requestAnimationFrame = dom.requestAnimationFrame.bind(dom) as unknown as typeof requestAnimationFrame
})

afterEach(() => {
  globalThis.requestAnimationFrame = previousRaf
  dom?.close()
  dom = undefined
})

const stepStarted = (sessionID: string, assistantMessageID: string) =>
  ({
    id: "evt_step",
    created: 1,
    type: "session.step.started",
    durable: { aggregateID: sessionID, seq: 1, version: 1 },
    data: {
      sessionID,
      assistantMessageID,
      agent: "code",
      model: { providerID: "kilo", id: "claude" },
      started: 1,
    },
  }) as unknown as OpenCodeEvent

const toolStarted = (sessionID: string, assistantMessageID: string, id: string) =>
  ({
    id: `evt_start_${id}`,
    created: 2,
    type: "session.tool.input.started",
    durable: { aggregateID: sessionID, seq: 2, version: 1 },
    data: { sessionID, assistantMessageID, id, name: "write" },
  }) as unknown as OpenCodeEvent

const toolDelta = (sessionID: string, assistantMessageID: string, id: string, delta: string) =>
  ({
    id: `evt_delta_${id}_${delta.length}`,
    created: 3,
    type: "session.tool.input.delta",
    data: { sessionID, assistantMessageID, id, delta },
  }) as unknown as OpenCodeEvent

function makeScope() {
  const event = events()
  const api = {
    session: { list: async () => ({ data: [] }) },
    plugin: { list: async () => ({ data: [{ id: "kilocode.handshake" }] }) },
    rpc: () => ({
      get: async () => ({ version: "1.2.3" }),
      "catalog.status": async () => ({}),
      models: async () => [],
      authStatus: async () => undefined,
    }),
  } as unknown as OpenCodeClient
  const [status] = createSignal<"disconnected">("disconnected")
  return createRoot((dispose) => ({
    scope: createV2Scope({
      api,
      connection: { status } as unknown as Parameters<typeof createV2Scope>[0]["connection"],
      event,
      directory: "/workspace",
      bindings: () => ({}),
      selection: () => false,
      chat: true,
      scheduled: () => false,
      onCommand: () => {},
      open: () => {},
    }),
    event,
    dispose,
  }))
}

describe("scope live tool streaming", () => {
  test("touches live tool calls for tool-motion and accumulates streamed write input deltas", () => {
    const setup = makeScope()
    try {
      const sessionID = "ses_write_live"
      const messageID = "msg_write_live"
      const toolID = "call_write_live"

      setup.event.emit(stepStarted(sessionID, messageID))
      setup.event.emit(toolStarted(sessionID, messageID, toolID))

      const motion = createRoot((dispose) => {
        const result = useToolMotion({ id: toolID, status: () => "streaming" })
        const snapshot = { entering: result.entering(), live: result.live() }
        dispose()
        return snapshot
      })
      expect(motion).toEqual({ entering: true, live: true })

      setup.event.emit(toolDelta(sessionID, messageID, toolID, '{"path":"notes.md","content":"one'))
      setup.event.emit(toolDelta(sessionID, messageID, toolID, '\\ntwo\\nthree'))

      const messages = setup.scope.data.session.message.list(sessionID)
      const assistant = messages.find((item) => item.type === "assistant" && item.id === messageID)
      expect(assistant?.type).toBe("assistant")
      const part = assistant?.type === "assistant" ? assistant.content[0] : undefined
      expect(part).toMatchObject({
        type: "tool",
        id: toolID,
        name: "write",
        state: {
          status: "streaming",
          input: '{"path":"notes.md","content":"one\\ntwo\\nthree',
        },
      })
    } finally {
      setup.dispose()
    }
  })

  test("does not mark history tool calls as entering", () => {
    const motion = createRoot((dispose) => {
      const result = useToolMotion({ id: "call_history_only", status: () => "completed" })
      const snapshot = { entering: result.entering(), live: result.live() }
      dispose()
      return snapshot
    })
    expect(motion).toEqual({ entering: false, live: false })
  })
})
