import { describe, expect, it } from "bun:test"
import { createSignal } from "solid-js"
import { syncScratchpad } from "../webview-ui/agent-manager/documents/scratchpad"
import {
  createDocumentInspector,
  documentPath,
  type DocumentMessage,
  type DocumentTransport,
} from "../webview-ui/documents/state"

function setup(epicSession?: () => string | undefined, target?: () => string | undefined) {
  const [project, setProject] = createSignal<string | undefined>("project-a")
  const [selection, setSelection] = createSignal<string | null>("wt-a")
  const [open, setOpen] = createSignal(false)
  const sent: Array<{ sessionId: string; file: string; contextKey: string }> = []
  const opened: Array<{ file: string; sessionId?: string; line?: number; column?: number }> = []
  const copied: Array<{ file: string; sessionId?: string }> = []
  const watched = new Set<(message: DocumentMessage) => void>()
  const transport: DocumentTransport = {
    send: (sessionId, file, contextKey) => sent.push({ sessionId, file, contextKey }),
    openFile: (file, sessionId, line, column) => {
      opened.push({ file, sessionId, line, column })
      return true
    },
    copyPath: (file, sessionId) => {
      copied.push({ file, sessionId })
      return true
    },
    onMessage: (handler) => {
      watched.add(handler)
      return () => {
        watched.delete(handler)
      }
    },
  }
  const inspector = createDocumentInspector(
    transport,
    selection,
    project,
    open,
    () => setOpen(true),
    () => setOpen(false),
    epicSession,
    target,
  )
  return { inspector, project, setProject, selection, setSelection, open, setOpen, sent, opened, copied, watched }
}

describe("document inspector", () => {
  it("keeps a shared preview but isolates review comments by destination and source", () => {
    const [source, setSource] = createSignal("parent")
    const [target, setTarget] = createSignal("parent")
    const { inspector } = setup(source, target)
    const file = "/scratch/parent/review.md"
    inspector.documents.preview(file)
    const preview = inspector.documents.active()
    inspector.comments.setComments([{ id: "1", file, side: "additions", line: 1, comment: "Edit", selectedText: "" }])

    for (const id of ["pending-1", "pending-2", "follow-up"]) {
      setTarget(id)
      expect(inspector.documents.active()).toBe(preview)
      expect(inspector.comments.comments()).toEqual([])
      inspector.comments.setComments([{ id, file, side: "additions", line: 1, comment: id, selectedText: "" }])
    }
    setSource("other")
    expect(inspector.documents.tabs()).toEqual([])
    expect(inspector.comments.comments()).toEqual([])
    setSource("parent")
    expect(inspector.comments.comments()[0]?.comment).toBe("follow-up")
    setTarget("parent")
    expect(inspector.comments.comments()[0]?.comment).toBe("Edit")
  })

  it("reuses the scratchpad preview until pinned, retaining regular tabs and ignoring stale reads", () => {
    const state = setup(() => "ses_parent")
    const docs = state.inspector.documents
    state.inspector.toggle()
    syncScratchpad(
      state.inspector,
      {
        type: "agentManager.scratchpad",
        sessionId: "ses_parent",
        directory: "/pad",
        files: ["AGENTS.md", "plan.md", "notes.json", "image.png"],
      },
      true,
    )
    expect(docs.tabs()).toMatchObject([{ file: "/pad/plan.md", preview: true }])
    state.inspector.open("README.md", "ses_parent", 42)
    docs.preview("/pad/notes.json")
    docs.onMessage({ ...state.sent[0]!, content: "late plan" })
    expect(docs.document("/pad/plan.md")).toBeUndefined()
    expect(docs.tabs().map((tab) => tab.file)).toEqual(["/pad/notes.json", "README.md"])

    docs.pin(docs.active()!)
    docs.preview("/pad/image.png")
    const requests = state.sent.length
    docs.preview("/pad/notes.json")
    expect(state.sent).toHaveLength(requests)
    expect(docs.active()).toBe(docs.tabs()[0]!.id)
    docs.preview("/pad/plan.md")
    expect(docs.tabs()).toMatchObject([
      { file: "/pad/notes.json", preview: false },
      { file: "README.md", line: 42 },
      { file: "/pad/plan.md", preview: true },
    ])
    expect(docs.document("/pad/image.png")).toBeUndefined()
  })

  it("keeps a preview opened explicitly from chat and isolates previews across epic sessions", () => {
    const [session, setSession] = createSignal("ses_parent")
    const state = setup(session)
    const docs = state.inspector.documents
    docs.preview("/pad/shared.md")
    state.inspector.open("/pad/shared.md", session(), 8)
    docs.preview("/pad/second.md")
    const parent = docs.active()
    setSession("ses_worker")
    docs.preview("/pad/shared.md")
    expect(docs.tabs()).toMatchObject([{ file: "/pad/shared.md", preview: true }])
    setSession("ses_parent")
    expect(docs.active()).toBe(parent)
    expect(docs.tabs()).toMatchObject([
      { file: "/pad/shared.md", line: 8, preview: false },
      { file: "/pad/second.md", preview: true },
    ])
  })

  it("opens the first scratchpad file once, refreshes edits and isolates sessions sharing a worktree", () => {
    const [session, setSession] = createSignal<string | undefined>("ses_parent")
    const state = setup(session)
    const inspector = state.inspector
    const docs = inspector.documents
    const list = {
      type: "agentManager.scratchpad" as const,
      sessionId: "ses_parent",
      directory: "/scratch/parent",
      files: ["AGENTS.md", "notes.md"],
    }
    expect(inspector.available()).toBe(true)
    syncScratchpad(inspector, list, true)
    expect(state.sent).toHaveLength(0)
    inspector.toggle()
    syncScratchpad(inspector, list, true)
    expect(state.sent[0]).toMatchObject({ sessionId: "ses_parent", file: "/scratch/parent/AGENTS.md" })
    inspector.open("README.md")
    const tab = docs.active()
    syncScratchpad(inspector, { ...list, changed: ["AGENTS.md"] }, false)
    expect(state.sent.at(-1)).toEqual(state.sent[0])
    expect(docs.active()).toBe(tab)
    setSession(undefined)
    expect(docs.tabs()).toEqual([])
    setSession("ses_parent")
    syncScratchpad(inspector, { ...list, files: ["notes.md"] }, false)
    expect(docs.tabs().map((item) => item.file)).toEqual(["README.md"])
    docs.close(tab!)
    syncScratchpad(inspector, list, false)
    expect(docs.tabs()).toHaveLength(0)
  })

  it("opens a document tab and requests the file for its worktree", () => {
    const state = setup()
    expect(state.inspector.available()).toBe(false)

    expect(state.inspector.open("README.md", "ses-1", 4)).toBe(true)

    expect(state.inspector.available()).toBe(true)
    expect(state.inspector.isOpen()).toBe(true)
    expect(state.inspector.documents.tabs().map((tab) => tab.file)).toEqual(["README.md"])
    expect(state.sent).toEqual([{ sessionId: "ses-1", file: "README.md", contextKey: "project-a:wt-a" }])
  })

  it("keeps tabs per worktree and hides the button on a worktree without documents", () => {
    const state = setup()
    state.inspector.open("README.md", "ses-1")

    state.setOpen(false)
    state.setSelection("wt-b")
    expect(state.inspector.documents.tabs()).toEqual([])
    expect(state.inspector.available()).toBe(false)

    state.setSelection("wt-a")
    expect(state.inspector.documents.tabs().map((tab) => tab.file)).toEqual(["README.md"])
    expect(state.inspector.available()).toBe(true)
  })

  it("keeps tabs per project for the same worktree id", () => {
    const state = setup()
    state.inspector.open("README.md", "ses-1")

    state.setProject("project-b")
    expect(state.inspector.documents.tabs()).toEqual([])

    state.setProject("project-a")
    expect(state.inspector.documents.tabs().map((tab) => tab.file)).toEqual(["README.md"])
  })

  it("stores the canonical path from the host without losing the requested tab", () => {
    const state = setup()
    state.inspector.subscribe((message) => state.inspector.documents.onMessage(message))
    state.inspector.open("/abs/README.md", "ses-1")
    const handler = [...state.watched][0]
    handler?.({
      type: "agentManager.document",
      sessionId: "ses-1",
      contextKey: "project-a:wt-a",
      file: "README.md",
      requestedFile: "/abs/README.md",
      kind: "text",
      content: "# Read me",
    })

    expect(state.inspector.documents.document("/abs/README.md")).toEqual({
      file: "README.md",
      content: "# Read me",
      kind: "text",
      mime: undefined,
      data: undefined,
      error: undefined,
      loading: false,
    })
  })

  it("toggles the panel and opens a document from a file reference", () => {
    const state = setup()
    state.inspector.open(undefined)
    expect(state.open()).toBe(true)
    state.inspector.toggle()
    expect(state.open()).toBe(false)
    expect(state.inspector.available()).toBe(false)
  })

  it("posts copyFilePath and openFile requests scoped to the active session", () => {
    const state = setup()
    state.inspector.open("README.md", "ses-1")

    expect(state.inspector.copyPath("src/index.ts")).toBe(true)
    expect(state.copied).toEqual([{ file: "src/index.ts", sessionId: "wt-a" }])

    expect(state.inspector.openFile("src/index.ts", 4, 2)).toBe(true)
    expect(state.opened).toEqual([{ file: "src/index.ts", sessionId: "wt-a", line: 4, column: 2 }])
  })

  it("ignores a late response for a tab that was closed", () => {
    const state = setup()
    state.inspector.subscribe((message) => state.inspector.documents.onMessage(message))
    state.inspector.open("README.md", "ses-1")
    state.inspector.open("plans/plan.md", "ses-1")
    const handler = [...state.watched][0]
    const closed = state.inspector.documents.tabs()[1]!
    state.inspector.documents.close(closed.id)

    handler?.({
      type: "agentManager.document",
      sessionId: "ses-1",
      contextKey: "project-a:wt-a",
      requestedFile: "plans/plan.md",
      file: "plans/plan.md",
      kind: "text",
      content: "# Closed",
    })

    expect(state.inspector.documents.tabs()).toHaveLength(1)
    expect(state.inspector.documents.document("plans/plan.md")).toBeUndefined()
  })

  it("keeps other projects when pruning removed worktrees, and clears a removed project", () => {
    const state = setup()
    state.inspector.open("README.md", "ses-a")

    state.setProject("project-b")
    state.inspector.open("README.md", "ses-b")

    state.inspector.prune("project-b", new Set(["local"]))
    expect(state.inspector.documents.tabs()).toEqual([])

    state.setProject("project-a")
    expect(state.inspector.documents.tabs()).toHaveLength(1)

    state.inspector.clearProject("project-a")
    expect(state.inspector.documents.tabs()).toEqual([])
  })

  it("does not post copyFilePath or openFile requests without an active session", () => {
    const state = setup()
    state.setSelection(null)

    expect(state.inspector.copyPath("src/index.ts")).toBe(false)
    expect(state.inspector.openFile("src/index.ts")).toBe(false)
    expect(state.copied).toEqual([])
    expect(state.opened).toEqual([])
  })

  it("keeps content and comments scoped when switching worktrees and projects", () => {
    const state = setup()
    state.inspector.subscribe((message) => state.inspector.documents.onMessage(message))
    state.inspector.open("plans/plan.md", "ses-a")
    const handler = [...state.watched][0]
    handler?.({
      type: "agentManager.document",
      sessionId: "ses-a",
      contextKey: "project-a:wt-a",
      requestedFile: "plans/plan.md",
      file: "plans/plan.md",
      kind: "text",
      content: "# Worktree A",
    })
    state.inspector.comments.setComments([
      { id: "a", file: "plans/plan.md", side: "additions", line: 1, comment: "A", selectedText: "" },
    ])

    state.setOpen(false)
    state.setSelection("wt-b")
    expect(state.inspector.documents.tabs()).toEqual([])
    expect(state.inspector.documents.document("plans/plan.md")).toBeUndefined()
    expect(state.inspector.comments.comments()).toEqual([])

    state.setSelection("wt-a")
    expect(state.inspector.documents.tabs()).toHaveLength(1)
    expect(state.inspector.documents.document("plans/plan.md")?.content).toBe("# Worktree A")
    expect(state.inspector.comments.comments().map((item) => item.comment)).toEqual(["A"])

    state.setProject("project-b")
    expect(state.inspector.documents.tabs()).toEqual([])
    expect(state.inspector.comments.comments()).toEqual([])
  })

  it("releases document data when a tab closes", () => {
    const state = setup()
    state.inspector.subscribe((message) => state.inspector.documents.onMessage(message))
    state.inspector.open("README.md", "ses-1")
    state.inspector.open("plans/plan.md", "ses-1")
    const handler = [...state.watched][0]
    for (const file of ["README.md", "plans/plan.md"]) {
      handler?.({
        type: "agentManager.document",
        sessionId: "ses-1",
        contextKey: "project-a:wt-a",
        requestedFile: file,
        file,
        kind: "text",
        content: "# Doc",
      })
    }
    expect(state.inspector.documents.document("README.md")?.content).toBe("# Doc")

    state.inspector.documents.close(state.inspector.documents.tabs()[1]!.id)

    expect(state.inspector.documents.document("plans/plan.md")).toBeUndefined()
    expect(state.inspector.documents.document("README.md")?.content).toBe("# Doc")

    state.inspector.documents.closeOthers(state.inspector.documents.tabs()[0]!.id)
    expect(state.inspector.documents.tabs()).toHaveLength(1)
  })

  it("drops documents and comments for worktrees this project no longer has", () => {
    const state = setup()
    state.inspector.subscribe((message) => state.inspector.documents.onMessage(message))
    state.inspector.open("plans/plan.md", "ses-a")
    state.inspector.comments.setComments([
      { id: "a", file: "plans/plan.md", side: "additions", line: 1, comment: "A", selectedText: "" },
    ])
    const handler = [...state.watched][0]
    handler?.({
      type: "agentManager.document",
      sessionId: "ses-a",
      contextKey: "project-a:wt-a",
      requestedFile: "plans/plan.md",
      file: "plans/plan.md",
      kind: "text",
      content: "# Worktree A",
    })

    state.inspector.prune("project-a", new Set(["local"]))

    expect(state.inspector.documents.tabs()).toEqual([])
    expect(state.inspector.documents.document("plans/plan.md")).toBeUndefined()
    expect(state.inspector.comments.comments()).toEqual([])
  })

  it("uses the canonical relative path for tabs opened with an absolute path", () => {
    const tab = { id: "wt:C:/repo/docs/file.md", file: "C:/repo/docs/file.md" }
    const data = { file: "docs/file.md", content: "# Hi", loading: false }
    expect(documentPath(tab, () => data)).toBe("docs/file.md")
    expect(documentPath(tab, () => undefined)).toBe(tab.file)
  })

  it("opens the selected document in the editor for its session", () => {
    const state = setup()
    state.inspector.open("README.md", "ses-1")

    expect(state.inspector.openFile("README.md", 3, 2)).toBe(true)
    expect(state.opened).toEqual([{ file: "README.md", sessionId: "wt-a", line: 3, column: 2 }])

    state.setSelection(null)
    expect(state.inspector.openFile("README.md")).toBe(false)
  })
})
