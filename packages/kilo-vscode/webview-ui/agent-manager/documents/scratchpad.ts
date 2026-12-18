import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import type { ScratchpadMessage, ScratchpadRequest } from "../../../src/shared/agent-documents"
import type { createDocumentInspector } from "../../documents/state"
import type { ExtensionMessage } from "../../src/types/messages/agent-manager"

type Inspector = ReturnType<typeof createDocumentInspector>

function absolute(directory: string, file: string) {
  return directory.includes("\\") ? `${directory}\\${file.replaceAll("/", "\\")}` : `${directory}/${file}`
}

/** Refresh tabs without selecting them. Closing the last tab should not immediately reopen it. */
export function syncScratchpad(inspector: Inspector, message: ScratchpadMessage, selectFirst: boolean) {
  const directory = message.directory
  // An empty scratchpad can lose its reader before the panel reopens. Drop its tabs now.
  if (!directory || (!inspector.isOpen() && message.files.length)) return
  const docs = inspector.documents
  const files = new Set(message.files.map((file) => absolute(directory, file)))
  const changed = new Set(message.changed?.map((file) => absolute(directory, file)))
  for (const tab of docs.tabs()) {
    if (!tab.file.startsWith(absolute(directory, ""))) continue
    if (!files.has(tab.file)) docs.close(tab.id)
    else if (!changed.size || changed.has(tab.file)) docs.request(tab.file, message.sessionId)
  }
  const first = message.files.find((file) => file === "plan.md") ?? message.files[0]
  if (selectFirst && first && !docs.tabs().length) docs.preview(absolute(directory, first), message.sessionId)
}

export function createScratchpad(input: {
  inspector: Inspector
  session: Accessor<string | undefined>
  candidate: Accessor<string | undefined>
  populated: (id: string | undefined) => void
  project: Accessor<string | undefined>
  activity: (id: string) => string
  send: (message: ScratchpadRequest) => void
  subscribe: (handler: (message: ExtensionMessage) => void) => () => void
}) {
  const [result, setResult] = createSignal<ScratchpadMessage>()
  const current = createMemo(() =>
    result()?.projectId === input.project() && result()?.sessionId === input.session() ? result() : undefined,
  )
  const docs = input.inspector.documents
  const path = (file: string) => absolute(current()?.directory ?? "", file)
  const active = createMemo(() => {
    const selected = docs.tabs().find((tab) => tab.id === docs.active())
    if (selected) return current()?.files.find((file) => path(file) === selected.file)
  })
  const available = createMemo(() => !!input.session() && (!docs.active() || !!current()?.files.length))
  const [visible, setVisible] = createSignal(!document.hidden)
  const visibility = () => setVisible(!document.hidden)
  document.addEventListener("visibilitychange", visibility)
  onCleanup(() => document.removeEventListener("visibilitychange", visibility))

  onCleanup(
    input.subscribe((message) => {
      if (message.type !== "agentManager.scratchpad" || message.projectId !== input.project()) return
      if (message.sessionId === input.candidate()) {
        if (!message.files.length) {
          if (message.sessionId === input.session()) {
            syncScratchpad(input.inspector, message, false)
            setResult(undefined)
          }
          input.populated(undefined)
          return
        }
        if (message.sessionId !== input.session()) input.populated(message.sessionId)
      }
      if (message.sessionId !== input.session()) return
      const first = !message.changed || !current()?.files.length
      setResult(message)
      syncScratchpad(input.inspector, message, first)
    }),
  )

  // Watch the first write during a running request too, so Documents is
  // available before the agent finishes. Idle, closed panels need only a list.
  const planning = createMemo(() => {
    const id = input.candidate()
    return !!id && input.activity(id) === "busy"
  })
  const activity = createMemo(() => {
    const id = input.session()
    return id ? input.activity(id) : undefined
  })
  createEffect((previous: string | undefined) => {
    const candidate = visible() ? input.candidate() : undefined
    const sessionId = visible() ? (input.session() ?? candidate) : undefined
    if (!sessionId && !previous) return
    const watch = !!sessionId && (input.inspector.isOpen() || planning())
    if (sessionId && !watch) activity()
    input.send({
      type: "agentManager.scratchpad.list",
      sessionId: sessionId ?? null,
      candidate: candidate !== sessionId ? candidate : undefined,
      projectId: input.project(),
      watch,
    })
    return sessionId
  })

  return {
    session: input.session,
    active,
    available,
    path,
    files: () => current()?.files ?? [],
    directory: () => current()?.directory,
    reveal: () => {
      const sessionId = input.session()
      if (sessionId) input.send({ type: "agentManager.scratchpad.reveal", projectId: input.project(), sessionId })
    },
  }
}
