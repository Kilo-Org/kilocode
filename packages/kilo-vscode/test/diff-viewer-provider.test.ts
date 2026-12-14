import { describe, expect, it } from "bun:test"
import * as vscode from "vscode"
import { DiffViewerProvider, hasReactionComment, restoredContext } from "../src/diff/DiffViewerProvider"
import type { DiffSourceCatalog } from "../src/diff/sources/catalog"
import type { PanelContext } from "../src/diff/context"
import type { PRReviewCommentData, ReviewCommentEntry } from "../src/shared/review-comments"
import type { Manager } from "../src/server"
import type { PRStatus } from "../src/agent-manager/types"

const catalog = {
  defaultSourceId: () => "workspace",
  listAvailable: () => [],
  build: () => {
    throw new Error("not used")
  },
  listWorkspaceBranches: async () => undefined,
  dispose: () => undefined,
} as unknown as DiffSourceCatalog

const context = {
  extensionUri: vscode.Uri.file("/ext"),
  extensionPath: "/ext",
  globalStorageUri: vscode.Uri.file("/storage"),
  extension: { packageJSON: { version: "test" } },
} as unknown as vscode.ExtensionContext

const server = { get: async () => ({ url: "http://127.0.0.1:1", authorization: "test" }) } as unknown as Manager

// The provider's own message entry point and outgoing post, reached without a real webview panel.
type Internals = { onMessage(msg: Record<string, unknown>): boolean; post?: (message: unknown) => void }

function harness(sources = catalog) {
  const contexts: PanelContext[] = []
  const sent: Array<[ReviewCommentEntry[], boolean]> = []
  const provider = new DiffViewerProvider(
    {
      context,
      server,
      directory: "/repo",
      catalog: sources,
      onComments: (comments, autoSend) => sent.push([comments, autoSend]),
    },
    {
      sessionIdProvider: () => "sidebar",
      sessionDirectoryProvider: () => "/sidebar/repo",
    },
  )
  provider.openPanel = (ctx) => {
    contexts.push(ctx)
  }
  return { provider, contexts, sent, internals: provider as unknown as Internals }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function fakePanel() {
  const disposers: Array<() => void> = []
  const posts: Record<string, unknown>[] = []
  const panel = {
    visible: true,
    disposed: false,
    title: "",
    posts,
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: async (message: Record<string, unknown>) => {
        posts.push(message)
        return true
      },
      asWebviewUri: (uri: unknown) => uri,
    },
    onDidChangeViewState: () => ({ dispose: () => undefined }),
    onDidDispose: (callback: () => void) => {
      disposers.push(callback)
      return { dispose: () => undefined }
    },
    reveal: () => undefined,
    dispose: () => {
      panel.disposed = true
      disposers.forEach((callback) => callback())
    },
  }
  return panel
}

describe("DiffViewerProvider restore", () => {
  it("attaches a reloaded panel to the session and turn it showed", () => {
    const h = harness()
    const panel = fakePanel()
    h.provider.deserializePanel(panel as unknown as vscode.WebviewPanel, {
      diffViewer: { sessionId: "session-1", dir: "/repo", initialSourceId: "turn:session-1:turn-1", hidePicker: true },
    })

    expect(panel.disposed).toBe(false)
    expect(panel.webview.html).toContain('data-view="diffViewer"')
    expect(panel.webview.html).toContain('data-directory="/repo"')
    expect(panel.posts.find((message) => message.type === "diffViewer.context")).toMatchObject({
      restore: { sessionId: "session-1", dir: "/repo", initialSourceId: "turn:session-1:turn-1", hidePicker: true },
    })
  })

  it("closes a panel that saved no context", () => {
    const h = harness()
    const panel = fakePanel()
    h.provider.deserializePanel(panel as unknown as vscode.WebviewPanel, { sidebarSide: "left" })
    expect(panel.disposed).toBe(true)
  })

  it("restores the selected source and base rather than the original default", async () => {
    const descriptor = { id: "staged", capabilities: {} }
    const h = harness({
      ...catalog,
      listAvailable: () => [descriptor],
      build: () => ({ descriptor, fetch: async () => ({ diffs: [], stopPolling: true }) }),
    } as unknown as DiffSourceCatalog)
    const panel = fakePanel()
    h.provider.deserializePanel(panel as unknown as vscode.WebviewPanel, {
      diffViewer: { initialSourceId: "workspace" },
    })
    h.internals.onMessage({ type: "selectSource", id: "staged" })
    h.internals.onMessage({ type: "diffViewer.setBaseBranch", branch: "release" })
    await tick()

    const pushed = panel.posts.filter((message) => message.type === "diffViewer.context")
    expect(restoredContext({ diffViewer: pushed.at(-1)?.restore })).toMatchObject({
      initialSourceId: "staged",
      baseBranchOverride: "release",
    })
    h.provider.dispose()
  })

  it("keeps the panel that is already open in this window", () => {
    const h = harness()
    const open = fakePanel()
    h.provider.deserializePanel(open as unknown as vscode.WebviewPanel, { diffViewer: { sessionId: "open" } })
    const restored = fakePanel()
    h.provider.deserializePanel(restored as unknown as vscode.WebviewPanel, { diffViewer: { sessionId: "restored" } })

    expect(open.disposed).toBe(false)
    expect(restored.disposed).toBe(true)
  })

  it("focuses the saved comment of a restored review panel", () => {
    const h = harness()
    const panel = fakePanel()
    h.provider.deserializePanel(panel as unknown as vscode.WebviewPanel, {
      diffViewer: {
        sessionId: "session-1",
        initialSourceId: "workspace",
        comment: { id: "thread", origin: "pr", author: "alice", body: "snapshot", file: "old.ts", line: 7 },
      },
    })

    expect((h.provider as unknown as { focusPending: boolean }).focusPending).toBe(true)
    const comments = panel.posts.find((message) => message.type === "diffViewer.prComments")
    expect(comments?.comments).toMatchObject([{ id: "thread", outdated: true }])
  })
})

describe("restoredContext", () => {
  it("reads only a saved panel context", () => {
    expect(
      restoredContext({ diffViewer: { sessionId: "s", dir: "/repo", hidePicker: true, beside: true } }),
    ).toMatchObject({ sessionId: "s", dir: "/repo", hidePicker: true, beside: true, workspaceRoot: "/repo" })
    expect(restoredContext(undefined)).toBeUndefined()
    expect(restoredContext({ sidebarSide: "left" })).toBeUndefined()
    expect(restoredContext({ diffViewer: 3 })).toBeUndefined()
  })
})

describe("DiffViewerProvider.openFromCommand", () => {
  it("resolves the opening session directory, then the sidebar fallback", () => {
    const h = harness()
    h.provider.openFromCommand({ sessionId: "agent-manager", directory: "/agent/repo" })
    h.provider.openFromCommand({ sessionId: "editor-tab", directory: undefined })
    h.provider.openFromCommand()

    expect(h.contexts.map((ctx) => ctx.dir)).toEqual(["/agent/repo", undefined, "/sidebar/repo"])
    expect(h.contexts.map((ctx) => ctx.sessionId)).toEqual(["agent-manager", "editor-tab", "sidebar"])
    expect(h.contexts.at(1)?.workspaceRoot).toBe("/repo")
  })

  it("hides the scope picker only for a turn review", () => {
    const h = harness()
    h.provider.openFromCommand({ sessionId: "origin", initialSourceId: "workspace" })
    h.provider.openFromCommand({ sessionId: "origin", turnId: "turn-one" })

    expect(h.contexts.at(0)).toMatchObject({ initialSourceId: "workspace", hidePicker: false })
    expect(h.contexts.at(1)).toMatchObject({ initialSourceId: "turn:origin:turn-one", hidePicker: true })
  })

  it("carries PR comment state into the panel context", () => {
    const h = harness()
    const comment: PRReviewCommentData = {
      id: "thread",
      origin: "pr",
      author: "alice",
      body: "snapshot",
      file: "old.ts",
      line: 7,
    }
    h.provider.openFromCommand({
      sessionId: "origin",
      directory: "/origin/repo",
      file: comment.file,
      comment,
      beside: true,
    })

    expect(h.contexts.at(0)).toMatchObject({
      sessionId: "origin",
      dir: "/origin/repo",
      initialFile: "old.ts",
      beside: true,
      initialMarkdown: false,
      initialSourceId: "workspace",
      hidePicker: false,
    })
  })
})

describe("DiffViewerProvider ChangesTab contract", () => {
  it("opens a turn in its own scope", () => {
    const h = harness()
    h.provider.open({ sessionId: "session-1", turnId: "turn-1" })

    expect(h.contexts.at(0)).toMatchObject({
      sessionId: "session-1",
      initialSourceId: "turn:session-1:turn-1",
      hidePicker: true,
    })
  })

  it("sends comments to its sink when the command opened the panel", () => {
    const h = harness()
    const comment: ReviewCommentEntry = {
      id: "c1",
      file: "a.ts",
      side: "additions",
      line: 1,
      comment: "fix",
      selectedText: "",
    }
    h.provider.openFromCommand()
    h.internals.onMessage({ type: "diffViewer.sendComments", comments: [comment], autoSend: true })

    expect(h.sent).toEqual([[[comment], true]])
  })
})

describe("DiffViewerProvider reactions", () => {
  it("echoes the request project so the webview accepts the result", async () => {
    const h = harness()
    const posted: Record<string, unknown>[] = []
    h.internals.post = (message) => posted.push(message as Record<string, unknown>)

    h.internals.onMessage({
      type: "agentManager.commentReaction",
      projectId: "pr-token",
      commentId: "missing",
      reaction: "THUMBS_UP",
      add: true,
    })
    await tick()

    expect(posted.at(0)).toMatchObject({
      type: "agentManager.commentReactionResult",
      projectId: "pr-token",
      commentId: "missing",
      success: false,
    })
  })

  it("finds a reply as a reaction target", () => {
    const pr = {
      comments: { comments: [{ id: "root", replies: [{ id: "reply" }] }] },
    } as unknown as PRStatus

    expect(hasReactionComment(pr, "reply")).toBe(true)
    expect(hasReactionComment(pr, "root")).toBe(true)
    expect(hasReactionComment(pr, "other")).toBe(false)
  })
})
