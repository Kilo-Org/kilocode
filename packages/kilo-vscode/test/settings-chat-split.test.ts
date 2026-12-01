// A Settings or Profile scope must not load the sidebar data: the session list and the Kilo Gateway catalog status.
// The chat scope still loads both, so the sidebar and the Agent Manager keep their behavior.
import { describe, expect, mock, test } from "bun:test"
import type { OpenCodeClient, SessionInfo } from "@opencode/client"

// One Solid instance for the module and the test, so effects run and `createRoot` owns them.
const CLIENT_SOLID = "solid-js/dist/solid.js"
await mock.module("solid-js", () => import(CLIENT_SOLID))
const CLIENT_STORE = "solid-js/store/dist/store.js"
await mock.module("solid-js/store", () => import(CLIENT_STORE))

const { createRoot, createSignal } = await import("solid-js")
const { createV2Scope } = await import("../webview-ui/src/v2/scope")
const { events } = await import("../webview-ui/src/v2/events")

type Status = "connecting" | "connected"

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function makeScope(input: { chat: boolean }) {
  const calls: string[] = []
  const sessions: SessionInfo[] = []
  const api = {
    session: {
      list: async () => {
        calls.push("session.list")
        return { data: [...sessions] }
      },
    },
    // The Location's plugins are registered, so the handshake is read at once.
    plugin: { list: async () => ({ data: [{ id: "kilocode.handshake" }] }) },
    rpc: () => ({
      get: async () => {
        calls.push("handshake")
        return { version: "1.2.3" }
      },
      "catalog.status": async () => {
        calls.push("catalog.status")
        return {}
      },
      models: async () => {
        calls.push("models")
        return []
      },
      authStatus: async () => undefined,
      events: { on: () => () => {} },
      pending: async () => ({ sessions: [] }),
    }),
  } as unknown as OpenCodeClient
  const [status] = createSignal<Status>("connected")
  const connection = { status } as unknown as Parameters<typeof createV2Scope>[0]["connection"]
  return createRoot((dispose) => ({
    calls,
    sessions,
    dispose,
    scope: createV2Scope({
      api,
      connection,
      event: events(),
      directory: "/workspace",
      bindings: () => ({}),
      selection: () => false,
      chat: input.chat,
      onCommand: () => {},
      open: () => {},
    }),
  }))
}

describe("createV2Scope", () => {
  test("a Settings scope skips the session list and the catalog status", async () => {
    const scope = makeScope({ chat: false })
    try {
      await tick()
      await scope.scope.refreshSessions()
      expect(scope.calls).toContain("handshake")
      expect(scope.calls).not.toContain("session.list")
      expect(scope.calls).not.toContain("catalog.status")
    } finally {
      scope.dispose()
    }
  })

  test("a chat scope still loads both", async () => {
    const scope = makeScope({ chat: true })
    try {
      await tick()
      expect(scope.calls).toContain("session.list")
      expect(scope.calls).toContain("catalog.status")
    } finally {
      scope.dispose()
    }
  })

  test("refresh finds sessions created without a session event and shares an in-flight read", async () => {
    const setup = makeScope({ chat: true })
    try {
      await tick()
      const session: SessionInfo = {
        id: "ses_tui",
        title: "Autumn leaves haiku",
        projectID: "project",
        location: { directory: "/workspace" },
        time: { created: 1, updated: 1 },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      }
      setup.sessions.push(session)
      expect(setup.scope.data.session.list()).toEqual([])

      await Promise.all([setup.scope.refreshSessions(), setup.scope.refreshSessions()])

      expect(setup.scope.data.session.list()).toEqual([session])
      expect(setup.calls.filter((call) => call === "session.list")).toHaveLength(2)
    } finally {
      setup.dispose()
    }
  })
})
