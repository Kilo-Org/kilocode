import "@kilocode/kilo-ui/styles"
import { OpenCode } from "@opencode/client"
import { render } from "solid-js/web"
import { TaskHeader } from "../../webview-ui/src/components/chat/TaskHeader"
import { V2Scope } from "../../webview-ui/src/v2/client"
import { events } from "../../webview-ui/src/v2/events"
import { createV2Scope } from "../../webview-ui/src/v2/scope"
import { ShellBase } from "../../webview-ui/src/v2/shell-base"
import { TranscriptSearchProvider } from "../../webview-ui/src/v2/transcript-search"
import "../../webview-ui/src/styles/task-header.css"

function Fixture() {
  const directory = "/fixture"
  const scope = createV2Scope({
    api: OpenCode.make({ baseUrl: location.origin }),
    connection: {
      status: () => "connected",
      attempt: () => 0,
      error: () => undefined,
      internal: { history: () => [], resync: () => {} },
    },
    chat: false,
    event: events(),
    directory,
    bindings: () => ({}),
    selection: () => false,
    onCommand: () => {},
    open: () => {},
  })
  const source = {
    id: "ses_setup",
    title: "Schedule maintenance",
    projectID: "fixture",
    location: { directory },
    cost: 0.5,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 1 },
  }
  scope.data.session.remember(source)
  scope.data.session.remember({ ...source, id: "ses_task", parentID: source.id, cost: 0.25 })
  void scope.data.session.message.sync(source.id)
  return (
    <V2Scope value={scope}>
      <TranscriptSearchProvider>
        <TaskHeader sessionID={source.id} onCompact={() => {}} onOpenSession={(id) => (location.hash = id)} />
      </TranscriptSearchProvider>
    </V2Scope>
  )
}

Object.assign(window, {
  acquireVsCodeApi: () => ({ postMessage: () => {}, getState: () => undefined, setState: () => {} }),
})
render(
  () => (
    <ShellBase>
      <Fixture />
    </ShellBase>
  ),
  document.body,
)
