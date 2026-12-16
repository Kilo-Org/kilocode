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
  sessions: Pick<ReturnType<typeof createSessions>, "activityFor" | "get">
  store: Accessor<ReturnType<typeof createProjectStore>>
  project: Accessor<string | undefined>
  send: (message: WebviewMessage) => void
  subscribe: (callback: (message: ExtensionMessage) => void) => () => void
  visible: Accessor<boolean>
  open: () => void
  close: () => void
}) {
  const [choice, setChoice] = createSignal<{ project?: string; worktree: string | null; id: string }>()
  const [notes, setNotes] = createSignal<{ project?: string; id: string }>()
  const sources = createMemo(() => {
    const state = input.store()
    const selected = choice()
    return documentSources({
      session: input.session(),
      selection: input.selection(),
      managed: state.managedSessions(),
      freed: state.freed(),
      owner: input.owner,
      populated: notes()?.project === input.project() ? notes()?.id : undefined,
      choice:
        selected?.worktree === input.selection() && selected.project === input.project() ? selected.id : undefined,
    })
  })
  const candidate = createMemo(() => sources().candidate)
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
    // Keep an open document and its review comments in the same scope when the first note arrives.
    () => session() ?? candidate(),
    input.target,
  )
  const scratchpad = createScratchpad({
    ...input,
    inspector,
    session,
    candidate,
    activity: input.sessions.activityFor,
    populated: (id) => setNotes(id ? { project: input.project(), id } : undefined),
  })
  return {
    ...inspector,
    scratchpad,
    available: () =>
      !!session() || sources().owners.length > 1 || inspector.isOpen() || inspector.documents.tabs().length > 0,
    owners: () => sources().owners,
    title: (id: string) => input.sessions.get(id)?.title,
    choose: (id: string) => setChoice({ project: input.project(), worktree: input.selection(), id }),
  }
}
