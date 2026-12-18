import "@kilocode/kilo-ui/styles"
import { OpenCode, type SessionMessageInfo } from "@opencode/client"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import { onMount } from "solid-js"
import { render } from "solid-js/web"
import { AgentManagerBoardHost, BoardPanel } from "../../webview-ui/agent-manager/BoardPanel"
import { SidePanel } from "../../webview-ui/agent-manager/side-panel-layout"
import { createSidePanel } from "../../webview-ui/agent-manager/side-panel-state"
import { SpeechToTextStatusProvider } from "../../webview-ui/src/components/speech-to-text/status"
import { V2Scope } from "../../webview-ui/src/v2/client"
import { events } from "../../webview-ui/src/v2/events"
import { createV2Scope } from "../../webview-ui/src/v2/scope"
import { SessionView } from "../../webview-ui/src/v2/session-view"
import { WebviewShell } from "../../webview-ui/src/v2/shell"
import "../../webview-ui/src/styles/chat.css"
import "../../webview-ui/agent-manager/agent-manager.css"

const parent = "ses_parent"
const worker = "ses_worker"
const session = location.search === "?worker" ? worker : parent
const directory = "/fixture"
const board = {
  ownerSessionID: parent,
  revision: 1,
  hasMore: false,
  messages: Array.from({ length: 12 }, (_, index) => ({
    id: `post_${index}`,
    timestamp: index + 1,
    from: index === 11 ? worker : "main",
    to: index === 11 ? "main" : "ALL",
    type: "INFO",
    body: index === 0 ? "Board post from main" : `Board update ${index + 1}`,
  })),
}
const messages: SessionMessageInfo[] = [
  {
    id: "msg_independent",
    type: "synthetic",
    time: { created: 3 },
    text: "Agent Manager request",
    description: "Independent request",
    metadata: { source: "agent-manager", sourceSessionID: "ses_other", targetSessionID: session },
  },
  {
    id: "msg_epic",
    type: "synthetic",
    time: { created: 2 },
    text: "Agent Manager update",
    metadata: {
      source: "agent-manager",
      "kilo.epicMessages":
        session === parent
          ? [{ from: worker, to: parent, body: "PR ready", event: true }]
          : [
              { from: parent, to: worker, body: "Review PR", event: false },
              { from: "ses_peer", to: worker, body: "Peer update", event: false },
            ],
    },
  },
  {
    id: "msg_assistant",
    type: "assistant",
    agent: "code",
    model: { providerID: "fixture", id: "model" },
    time: { created: 1 },
    content: [
      {
        type: "tool",
        id: "call_board",
        name: "board_read",
        time: { created: 1 },
        state: {
          status: "completed",
          input: {},
          metadata: {},
          content: [{ type: "text", text: JSON.stringify(board) }],
        },
      },
      {
        type: "tool",
        id: "call_post",
        name: "board_post",
        time: { created: 1 },
        state: { status: "running", input: { to: session === worker ? parent : "ALL" }, metadata: {} },
      },
    ],
  },
  { id: "msg_user", type: "user", text: "Open the board", time: { created: 0 } },
]

const calls = { gets: 0, opened: [] as string[] }
Object.assign(window, { boardCalls: calls })

function Fixture() {
  const event = events()
  const api = OpenCode.make({
    baseUrl: location.origin,
    fetch: async (input) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname
      if (path === `/api/session/${session}/message`) return Response.json({ data: messages, cursor: {} })
      if (path === "/api/rpc/kilocode.board/status") return Response.json({ output: { enabled: true } })
      if (path === "/api/rpc/kilocode.board/get") {
        calls.gets += 1
        return Response.json({ output: board })
      }
      if (path === "/api/rpc/kilocode.sandbox/support")
        return Response.json({ output: { available: true, enabled: false, network: false } })
      if (path === "/api/rpc/kilocode.sandbox/status")
        return Response.json({ output: { directory, enabled: false, available: true, network: false, version: 1 } })
      return new Response(null, { status: 404 })
    },
  })
  const scope = createV2Scope({
    api,
    connection: {
      status: () => "connecting",
      attempt: () => 0,
      error: () => undefined,
      internal: { history: () => [], resync: () => {} },
    },
    event,
    directory,
    bindings: () => ({}),
    selection: () => false,
    onCommand: () => {},
    open: () => {},
  })
  const panels = createSidePanel({ project: () => "fixture", selection: () => "wt", current: () => session })
  const sidePanel = panels.panel
  const openPanel = (panel: SidePanel) => panels.open(panel)
  onMount(() => {
    event.emit({
      id: "event_parent",
      type: "session.execution.started",
      created: 1,
      durable: { aggregateID: session, seq: 1, version: 1 },
      data: { sessionID: session },
    })
    scope.data.session.remember({
      id: session,
      metadata: session === worker ? { [KiloAgentManagerRpc.SWARM_METADATA_KEY]: parent } : {},
      projectID: "fixture",
      location: { directory },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 0, updated: 1 },
    })
    void scope.data.session.message.sync(session)
    event.emit({ id: "event_config", type: "config.updated", created: 1, data: {} })
  })

  return (
    <V2Scope value={scope}>
      <SpeechToTextStatusProvider>
        <AgentManagerBoardHost panels={panels} sidePanel={sidePanel} openPanel={openPanel} hydrated>
          <div class="am-detail-content am-detail-split" style={{ flex: 1, "min-height": 0, "min-width": 0 }}>
            <div class="am-main-pane" style={{ flex: 1, "min-height": 0, "min-width": 0 }}>
              <div class="am-chat-region" style={{ flex: 1, "min-height": 0, "min-width": 0 }}>
                <div class="am-chat-host" style={{ flex: 1, "min-height": 0, "min-width": 0 }}>
                  <div
                    class="am-chat-wrapper am-chat-slot am-chat-slot-active"
                    style={{ display: "flex", "flex-direction": "column", flex: 1, "min-height": 0 }}
                  >
                    <SessionView
                      session={session}
                      onSession={() => {}}
                      actions={{ openSession: (id) => calls.opened.push(id) }}
                      onShowHistory={() => {}}
                    />
                  </div>
                </div>
              </div>
            </div>
            <div
              class="am-diff-resize"
              style={{ width: "420px", "flex-shrink": 0, position: "relative", display: "flex" }}
            >
              <div
                class="am-diff-panel-wrapper"
                style={{
                  position: "relative",
                  flex: 1,
                  "min-width": 0,
                  display: "flex",
                  "flex-direction": "column",
                  overflow: "hidden",
                }}
              >
                <BoardPanel onClose={() => panels.close(SidePanel.Board)} />
              </div>
            </div>
          </div>
        </AgentManagerBoardHost>
      </SpeechToTextStatusProvider>
    </V2Scope>
  )
}

Object.assign(window, {
  acquireVsCodeApi: () => ({ postMessage: () => {}, getState: () => undefined, setState: () => {} }),
})
render(
  () => (
    <WebviewShell>
      <Fixture />
    </WebviewShell>
  ),
  document.body,
)
