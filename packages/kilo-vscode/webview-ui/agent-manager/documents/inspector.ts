import { createMemo, type Accessor } from "solid-js"
import { createDocumentInspector } from "../../documents/state"
import type { ExtensionMessage, WebviewMessage } from "../../src/types/messages/agent-manager"
import type { createProjectStore } from "../project/store"
import type { createSessions } from "../v2/sessions"
import { createScratchpad } from "./scratchpad"

export function createAgentDocuments(input: {
  selection: Accessor<string | null>
  session: Accessor<string | undefined>
  sessions: ReturnType<typeof createSessions>
  store: Accessor<ReturnType<typeof createProjectStore>>
  project: Accessor<string | undefined>
  send: (message: WebviewMessage) => void
  subscribe: (callback: (message: ExtensionMessage) => void) => () => void
  visible: Accessor<boolean>
  open: () => void
  close: () => void
}) {
  const session = createMemo(() => {
    const id = input.session()
    if (!id) return
    if (input.sessions.get(id)?.agent === "multi-pr") return id
    const state = input.store()
    if (state.managedSessions().some((s) => s.parentSessionId === id || (s.id === id && s.parentSessionId))) return id
    if (state.freed().some((s) => s.parentSessionId === id)) return id
  })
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
  )
  const scratchpad = createScratchpad({ ...input, inspector, session, activity: input.sessions.activityFor })
  return { ...inspector, scratchpad }
}
