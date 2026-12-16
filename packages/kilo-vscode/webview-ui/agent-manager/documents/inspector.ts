import { createMemo, createSignal, type Accessor } from "solid-js"
import { createDocumentInspector } from "../../documents/state"
import type { ExtensionMessage, WebviewMessage } from "../../src/types/messages/agent-manager"
import type { createProjectStore } from "../project/store"
import type { createSessions } from "../v2/sessions"
import { createScratchpad } from "./scratchpad"
import { documentSources } from "./sources"

export function createAgentDocuments(input: {
  selection: Accessor<string | null>
  session: Accessor<string | undefined>
  target: Accessor<string | undefined>
  owner: (id: string) => string | null | undefined
  sessions: ReturnType<typeof createSessions>
  store: Accessor<ReturnType<typeof createProjectStore>>
  project: Accessor<string | undefined>
  send: (message: WebviewMessage) => void
  subscribe: (callback: (message: ExtensionMessage) => void) => () => void
  visible: Accessor<boolean>
  open: () => void
  close: () => void
}) {
  const [choice, setChoice] = createSignal<{ project?: string; worktree: string | null; id: string }>()
  const sources = createMemo(() => {
    const state = input.store()
    const selected = choice()
    return documentSources({
      session: input.session(),
      selection: input.selection(),
      managed: state.managedSessions(),
      freed: state.freed(),
      owner: input.owner,
      multi: (id) => input.sessions.get(id)?.agent === "multi-pr",
      choice:
        selected?.worktree === input.selection() && selected.project === input.project() ? selected.id : undefined,
    })
  })
  const session = createMemo(() => sources().reader)
  const inspector = createDocumentInspector(
    {
      send: (sessionId, file, contextKey) =>
        input.send({ type: "agentManager.requestDocument", sessionId, file, contextKey }),
      openFile: (filePath, sessionId, line, column) => {
        if (!sessionId) return false
        input.send({ type: "agentManager.openFile", sessionId, filePath, line, column })
        return true
      },
      copyPath: (filePath, sessionId) => {
        if (!sessionId) return false
        input.send({ type: "agentManager.copyFilePath", sessionId, filePath })
        return true
      },
      onMessage: (handler) =>
        input.subscribe((message) => {
          if (message.type === "agentManager.document") handler(message)
        }),
    },
    input.selection,
    input.project,
    input.visible,
    input.open,
    input.close,
    session,
    input.target,
  )
  const scratchpad = createScratchpad({ ...input, inspector, session, activity: input.sessions.activityFor })
  return {
    ...inspector,
    scratchpad,
    available: () => inspector.available() || sources().owners.length > 1,
    owners: () => sources().owners,
    title: (id: string) => input.sessions.get(id)?.title,
    choose: (id: string) => setChoice({ project: input.project(), worktree: input.selection(), id }),
  }
}
