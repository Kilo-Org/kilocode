import { expect, mock, test } from "bun:test"
import type { ScratchpadRequest } from "../src/shared/agent-documents"
import type { ExtensionMessage } from "../webview-ui/src/types/messages/agent-manager"

// Solid's server build skips the effect which starts and stops the host watcher.
const CLIENT_SOLID = "solid-js/dist/solid.js"
await mock.module("solid-js", () => import(CLIENT_SOLID))
const { createRoot, createSignal, onCleanup } = await import("solid-js")
const { createAgentDocuments } = await import("../webview-ui/agent-manager/documents/inspector")
const { createProjectStore } = await import("../webview-ui/agent-manager/project/store")

function setup() {
  return createRoot((dispose) => {
    const page = Object.assign(new EventTarget(), { hidden: false })
    const browser: { document?: Document } = globalThis
    const previous = browser.document
    Object.assign(browser, { document: page })
    onCleanup(() => {
      if (previous) browser.document = previous
      else delete browser.document
    })
    const [store, setStore] = createSignal(createProjectStore("one"))
    const [session, setSession] = createSignal("planning")
    const [busy, setBusy] = createSignal(false)
    const [visible, setVisible] = createSignal(false)
    const requests: Extract<ScratchpadRequest, { type: "agentManager.scratchpad.list" }>[] = []
    const handlers = new Set<(message: ExtensionMessage) => void>()
    const inspector = createAgentDocuments({
      selection: () => "release",
      session,
      target: session,
      owner: () => "release",
      sessions: { get: () => undefined, activityFor: (id) => (id === "planning" && busy() ? "busy" : "idle") },
      store,
      project: () => store().id,
      visible,
      open: () => setVisible(true),
      close: () => setVisible(false),
      send: (message) => {
        if (message.type === "agentManager.scratchpad.list") requests.push(message)
      },
      subscribe: (handler) => {
        handlers.add(handler)
        return () => handlers.delete(handler)
      },
    })
    const list = (sessionId: string, files: string[], projectId = "one", changed?: string[]) => {
      for (const send of handlers)
        send({ type: "agentManager.scratchpad", projectId, sessionId, directory: `/${sessionId}`, files, changed })
    }
    return {
      inspector,
      list,
      page,
      store,
      setStore,
      setSession,
      setBusy,
      request: () => requests.at(-1),
      [Symbol.dispose]: dispose,
    }
  })
}

test("the closed panel watches a busy candidate, stops at idle and lists again on return", () => {
  using state = setup()
  expect(state.request()).toMatchObject({ sessionId: "planning", watch: false })
  expect(state.inspector.available()).toBe(false)
  state.setBusy(true)
  expect(state.request()).toMatchObject({ sessionId: "planning", watch: true })
  state.list("planning", ["brief.md"])
  expect(state.inspector.available()).toBe(true)
  expect(state.inspector.documents.tabs()).toEqual([])
  state.setBusy(false)
  expect(state.request()?.watch).toBe(false)
  state.inspector.open()
  expect(state.request()?.watch).toBe(true)
  state.page.hidden = true
  state.page.dispatchEvent(new Event("visibilitychange"))
  expect(state.request()).toMatchObject({ sessionId: null, watch: false })
  state.page.hidden = false
  state.page.dispatchEvent(new Event("visibilitychange"))
  expect(state.request()).toMatchObject({ sessionId: "planning", watch: true })
  state.inspector.toggle()
  expect(state.request()?.watch).toBe(false)
})

test("a project switch isolates the same session ID, its preview and late replies", () => {
  using state = setup()
  const inspector = state.inspector
  inspector.open("README.md")
  const scope = inspector.commentScope()
  state.list("planning", ["private.md"])
  expect(inspector.commentScope()).toBe(scope)
  expect(inspector.documents.tabs().map((tab) => tab.file)).toEqual(["README.md"])
  state.setStore(createProjectStore("two"))
  expect(state.request()?.projectId).toBe("two")
  state.list("planning", ["late.md"], "one")
  expect(inspector.scratchpad.session()).toBeUndefined()
  expect(inspector.scratchpad.files()).toEqual([])
  expect(inspector.documents.tabs()).toEqual([])
  state.list("planning", ["second.md"], "two")
  expect(inspector.scratchpad.active()).toBe("second.md")
  state.setSession("sibling")
  state.list("planning", ["late.md"], "two")
  expect(inspector.scratchpad.session()).toBeUndefined()
  expect(inspector.documents.tabs()).toEqual([])
})

test("a private note supersedes a borrowed preview and deleting it restores the original source", () => {
  using state = setup()
  const inspector = state.inspector
  const createdAt = "2026-01-01"
  state.store().setManagedSessions([
    { id: "parent", worktreeId: "release", createdAt },
    { id: "worker", worktreeId: "other", parentSessionId: "parent", createdAt },
  ])
  state.setBusy(true)
  expect(state.request()).toMatchObject({ sessionId: "parent", candidate: "planning", watch: true })
  inspector.open()
  state.list("parent", ["shared.md"])
  const preview = inspector.documents.active()
  state.list("planning", [])
  expect(inspector.scratchpad.active()).toBe("shared.md")
  state.list("planning", ["private.md"])
  state.list("parent", ["late.md"])
  expect(inspector.scratchpad.active()).toBe("private.md")
  expect(inspector.owners()).toEqual([])
  expect(state.request()?.sessionId).toBe("planning")
  state.list("planning", [])
  expect(state.request()).toMatchObject({ sessionId: "parent", candidate: "planning" })
  expect(inspector.documents.active()).toBe(preview)
  state.list("parent", ["shared.md"])
  expect(inspector.scratchpad.active()).toBe("shared.md")
})

test.each([true, false])("a new first write opens after the last private note is removed (open: %s)", (open) => {
  using state = setup()
  const inspector = state.inspector
  inspector.open()
  state.list("planning", ["first.md"])
  expect(inspector.scratchpad.active()).toBe("first.md")
  if (!open) inspector.toggle()
  state.list("planning", [], "one", ["first.md"])
  expect(inspector.documents.tabs()).toEqual([])
  if (!open) inspector.open()
  state.list("planning", ["next.md"], "one", ["next.md"])
  expect(inspector.scratchpad.active()).toBe("next.md")
})
