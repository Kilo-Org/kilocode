import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import * as vscode from "vscode"
import { CHAT_PANEL_TYPE, chatPanels } from "../src/chat-panel"
import type { Manager } from "../src/server"
import type { ToolDiff } from "../src/tool-diff"

const window = vscode.window as unknown as Record<string, unknown>
const original = { create: window.createWebviewPanel, serializer: window.registerWebviewPanelSerializer }

function fakePanel() {
  const disposers: Array<() => void> = []
  const receivers: Array<(message: unknown) => void> = []
  const stateListeners: Array<() => void> = []
  const posted: unknown[] = []
  const panel = {
    active: true,
    visible: true,
    iconPath: undefined as unknown,
    posted,
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        receivers.push(listener)
        return { dispose: () => undefined }
      },
      postMessage: async (message: unknown) => {
        posted.push(message)
        return true
      },
      asWebviewUri: (uri: unknown) => uri,
    },
    onDidChangeViewState: (listener: () => void) => {
      stateListeners.push(listener)
      return { dispose: () => undefined }
    },
    onDidDispose: (callback: () => void) => {
      disposers.push(callback)
      return { dispose: () => undefined }
    },
    receive: (message: unknown) => receivers.forEach((listener) => listener(message)),
    setActive: (active: boolean) => {
      panel.active = active
      stateListeners.forEach((listener) => listener())
    },
    dispose: () => disposers.forEach((callback) => callback()),
  }
  return panel
}

const context = {
  extensionUri: vscode.Uri.file("/ext"),
  extensionPath: "/ext",
  globalStorageUri: vscode.Uri.file("/storage"),
  globalState: { get: (_key: string, fallback?: unknown) => fallback, update: async () => undefined },
  workspaceState: { get: () => undefined, update: async () => undefined },
  extension: { packageJSON: { version: "test" } },
} as unknown as vscode.ExtensionContext

describe("chat panels", () => {
  const state: {
    created: ReturnType<typeof fakePanel>[]
    restore?: (panel: unknown) => Promise<void>
    type?: string
    unregistered: number
  } = { created: [], unregistered: 0 }

  beforeEach(() => {
    state.created = []
    state.restore = undefined
    state.type = undefined
    state.unregistered = 0
    window.createWebviewPanel = (type: string) => {
      state.type = type
      const panel = fakePanel()
      state.created.push(panel)
      return panel
    }
    window.registerWebviewPanelSerializer = (
      type: string,
      serializer: { deserializeWebviewPanel: (panel: unknown) => Promise<void> },
    ) => {
      state.type = type
      state.restore = serializer.deserializeWebviewPanel
      return { dispose: () => state.unregistered++ }
    }
  })

  afterEach(() => {
    window.createWebviewPanel = original.create
    window.registerWebviewPanelSerializer = original.serializer
  })

  const create = () =>
    chatPanels({
      context,
      server: {} as Manager,
      directory: "/tmp/project",
      trackCostSession: () => {},
      diff: { open: () => {}, openMany: () => {} } as unknown as ToolDiff,
    })

  it("opens multiple chat tabs, seeds an initial session, and flushes queued focus after load", () => {
    const panels = create()
    panels.open("ses_a")
    panels.open()
    expect(state.type).toBe(CHAT_PANEL_TYPE)
    expect(state.created).toHaveLength(2)
    expect(state.created[0].webview.html).toContain('data-view="chatTab"')
    expect(state.created[0].webview.html).toContain('window.KILO_INITIAL_SESSION_ID = "ses_a"')
    expect(state.created[1].webview.html).not.toContain("KILO_INITIAL_SESSION_ID")
    expect(state.created[0].posted).toEqual([])

    state.created[0].receive({ type: "requestAutoApproveState" })
    expect(state.created[0].posted).toContainEqual({ type: "command", name: "focusPrompt" })
  })

  it("routes tab commands to whichever chat tab is active", () => {
    const panels = create()
    panels.open()
    panels.open()
    const [first, second] = state.created
    first.receive({ type: "requestAutoApproveState" })
    second.receive({ type: "requestAutoApproveState" })
    first.posted.length = 0
    second.posted.length = 0

    panels.postActive({ type: "command", name: "newSession" })
    expect(second.posted).toEqual([{ type: "command", name: "newSession" }])
    expect(first.posted).toEqual([])

    second.setActive(false)
    first.setActive(true)
    first.posted.length = 0
    panels.postActive({ type: "command", name: "history" })
    expect(first.posted).toEqual([{ type: "command", name: "history" }])
  })

  it("restores persisted chat tabs and disposes everything on shutdown", async () => {
    const panels = create()
    const restored = fakePanel()
    await state.restore?.(restored)
    expect(restored.webview.html).toContain('data-view="chatTab"')

    panels.dispose()
    expect(state.unregistered).toBe(1)
  })
})
