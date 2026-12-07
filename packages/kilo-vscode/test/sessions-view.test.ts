import { afterEach, describe, expect, it } from "bun:test"
import { commands, Uri, window, workspace, type ExtensionContext, type WebviewViewProvider } from "vscode"
import type { Manager } from "../src/server"
import { chatSide, sessionsView } from "../src/sessions-view"

const win = window as unknown as Record<string, unknown>
const ws = workspace as unknown as Record<string, unknown>
const cmds = commands as unknown as Record<string, unknown>
const original = {
  registerProvider: win.registerWebviewViewProvider,
  getConfig: ws.getConfiguration,
  onConfig: ws.onDidChangeConfiguration,
  execute: cmds.executeCommand,
}

const context = {
  extensionUri: Uri.file("/ext"),
  extensionPath: "/ext",
  globalStorageUri: Uri.file("/storage"),
  globalState: { get: (_key: string, fallback?: unknown) => fallback, update: async () => undefined },
  workspaceState: { get: () => undefined, update: async () => undefined },
  extension: { packageJSON: { version: "test" } },
} as unknown as ExtensionContext

function mount(input: { startup?: number; chatVisible?: boolean; sideBarLocation?: string } = {}) {
  let provider: WebviewViewProvider | undefined
  let sideBarLocation = input.sideBarLocation ?? "left"
  const configListeners: Array<(event: { affectsConfiguration: (section: string) => boolean }) => void> = []
  const executed: unknown[][] = []
  const opened: string[] = []
  const openedInTab: (string | undefined)[] = []
  const state: { current?: string; chatVisible: boolean; focused: number; onCurrent?: () => void } = {
    chatVisible: input.chatVisible ?? false,
    focused: 0,
  }

  win.registerWebviewViewProvider = (_id: string, value: WebviewViewProvider) => {
    provider = value
    return { dispose: () => {} }
  }
  ws.getConfiguration = () => ({ get: () => sideBarLocation })
  ws.onDidChangeConfiguration = (listener: (event: { affectsConfiguration: (section: string) => boolean }) => void) => {
    configListeners.push(listener)
    return { dispose: () => {} }
  }
  cmds.executeCommand = async (...args: unknown[]) => void executed.push(args)

  sessionsView({
    context,
    server: {} as Manager,
    directory: "/repo",
    open: (id) => void opened.push(id),
    openInTab: (id) => void openedInTab.push(id),
    focusChat: () => void state.focused++,
    chatVisible: () => state.chatVisible,
    current: () => state.current,
    onCurrent: (listener) => {
      state.onCurrent = listener
      return () => {}
    },
    startup: input.startup,
  })

  const posted: unknown[] = []
  const messageListeners: Array<(message: unknown) => void> = []
  const visibilityListeners: Array<() => void> = []
  const disposeListeners: Array<() => void> = []
  const view = {
    visible: true,
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        messageListeners.push(listener)
        return { dispose: () => {} }
      },
      postMessage: async (message: unknown) => {
        posted.push(message)
        return true
      },
      asWebviewUri: (uri: unknown) => uri,
    },
    onDidChangeVisibility: (listener: () => void) => {
      visibilityListeners.push(listener)
      return { dispose: () => {} }
    },
    onDidDispose: (listener: () => void) => {
      disposeListeners.push(listener)
      return { dispose: () => {} }
    },
  }

  provider?.resolveWebviewView(view as never, {} as never, {} as never)

  return {
    state,
    posted,
    executed,
    opened,
    openedInTab,
    send: (message: unknown) => messageListeners.forEach((listener) => listener(message)),
    setVisible: (visible: boolean) => {
      view.visible = visible
      visibilityListeners.forEach((listener) => listener())
    },
    setSideBarLocation: (location: string) => {
      sideBarLocation = location
      configListeners.forEach((listener) =>
        listener({ affectsConfiguration: (section) => section === "workbench.sideBar.location" }),
      )
    },
    dispose: () => disposeListeners.forEach((listener) => listener()),
  }
}

afterEach(() => {
  win.registerWebviewViewProvider = original.registerProvider
  ws.getConfiguration = original.getConfig
  ws.onDidChangeConfiguration = original.onConfig
  cmds.executeCommand = original.execute
})

describe("sessions view", () => {
  it("pushes active session and chat side once the webview is ready and keeps them in sync", () => {
    const run = mount({ startup: 10_000 })
    run.state.current = "ses_a"
    run.send({ type: "sessions.ready" })

    expect(run.posted).toContainEqual({ type: "sessions.state", activeSessionId: "ses_a", chatSide: "right" })

    run.posted.length = 0
    run.state.current = "ses_b"
    run.state.onCurrent?.()
    expect(run.posted).toEqual([{ type: "sessions.state", activeSessionId: "ses_b", chatSide: "right" }])

    run.posted.length = 0
    run.setSideBarLocation("right")
    expect(run.posted).toEqual([{ type: "sessions.state", activeSessionId: "ses_b", chatSide: "left" }])
    expect(chatSide()).toBe("left")
  })

  it("handles open, openInTab, new session, focus chat and move chat messages", () => {
    const run = mount({ startup: 10_000 })
    run.send({ type: "sessions.open", sessionID: "ses_a" })
    run.send({ type: "sessions.openInTab", sessionID: "ses_b" })
    run.send({ type: "sessions.openInTab" })
    run.send({ type: "sessions.focusChat" })
    run.send({ type: "sessions.new" })
    run.send({ type: "sessions.moveChatHere" })

    expect(run.opened).toEqual(["ses_a"])
    expect(run.openedInTab).toEqual(["ses_b", undefined])
    expect(run.state.focused).toBe(1)
    expect(run.executed).toEqual([["kilo-code.v2.newSession"], ["kilo-code.v2.moveChatToPrimarySideBar"]])
  })

  it("opens the chat when shown while chat is hidden, and keeps focus on the list when chat is already visible", () => {
    const run = mount({ startup: 0, chatVisible: false })
    expect(run.state.focused).toBe(1)

    run.state.chatVisible = true
    run.setVisible(true)
    expect(run.state.focused).toBe(1)

    run.state.chatVisible = false
    run.setVisible(true)
    expect(run.state.focused).toBe(2)

    run.setVisible(false)
    expect(run.state.focused).toBe(2)
  })

  // VS Code reports a view it restored with the window right after activation. The user did not open it, so the
  // Secondary Side Bar stays as they left it and the editor keeps the focus.
  it("leaves the chat alone for a view restored with the window", () => {
    const run = mount({ chatVisible: false })
    expect(run.state.focused).toBe(0)
  })
})
