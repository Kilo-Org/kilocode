// The Sessions webview of the Kilo container in the Activity Bar: a searchable, grouped session list with live
// status and a dock indicator for the chat in the Secondary Side Bar. Opening it while the chat is hidden also opens
// the chat; if the chat is already open, focus stays on the list.
import { commands, window, workspace, type ExtensionContext, type WebviewView, type WebviewViewProvider } from "vscode"
import { wire } from "./chat"
import type { ToHost, ToWebview } from "./protocol"
import type { Manager } from "./server"

// A view restored with the window reports visible right after activation. That is not the user opening it.
const STARTUP = 3_000

/** Which physical side the Secondary Side Bar sits on: opposite `workbench.sideBar.location`. */
export function chatSide(): "left" | "right" {
  return workspace.getConfiguration("workbench").get<string>("sideBar.location") === "right" ? "left" : "right"
}

type Input = {
  context: ExtensionContext
  server: Manager
  directory: string
  /** Opens a session in the sidebar chat. */
  open: (sessionID: string) => unknown
  /** Opens the chat in an editor tab, optionally on one session. */
  openInTab: (sessionID?: string) => unknown
  /** Shows the sidebar chat and focuses its composer. */
  focusChat: () => unknown
  /** True while the sidebar chat view is currently visible. */
  chatVisible: () => boolean
  /** The session the sidebar chat currently shows. */
  current: () => string | undefined
  /** Calls the listener when the sidebar chat shows another session. Returns the function that stops it. */
  onCurrent: (listener: () => void) => () => void
  /** Time after activation during which a view that becomes visible counts as restored with the window. */
  startup?: number
}

export function sessionsView(input: Input) {
  const started = Date.now()
  const state: { view?: WebviewView; loaded: boolean } = { loaded: false }

  const postState = () => {
    if (!state.view || !state.loaded) return
    const message: ToWebview = { type: "sessions.state", activeSessionId: input.current(), chatSide: chatSide() }
    void state.view.webview.postMessage(message)
  }

  const revealChatIfHidden = () => {
    if (Date.now() - started < (input.startup ?? STARTUP)) return
    if (input.chatVisible()) return
    void input.focusChat()
  }

  const handle = (message: ToHost): boolean => {
    if (message.type === "sessions.ready") {
      state.loaded = true
      postState()
      return true
    }
    if (message.type === "sessions.open") {
      void input.open(message.sessionID)
      return true
    }
    if (message.type === "sessions.openInTab") {
      void input.openInTab(message.sessionID)
      return true
    }
    if (message.type === "sessions.new") {
      void commands.executeCommand("kilo-code.v2.newSession")
      return true
    }
    if (message.type === "sessions.focusChat") {
      void input.focusChat()
      return true
    }
    if (message.type === "sessions.moveChatHere") {
      void commands.executeCommand("kilo-code.v2.moveChatToPrimarySideBar")
      return true
    }
    return false
  }

  const provider: WebviewViewProvider = {
    resolveWebviewView(view) {
      state.view = view
      state.loaded = false
      const surface = wire({
        context: input.context,
        server: input.server,
        directory: input.directory,
        webview: view.webview,
        view: "sessions",
        handle,
      })
      if (view.visible) revealChatIfHidden()
      const visibility = view.onDidChangeVisibility(() => {
        if (!view.visible) return
        postState()
        revealChatIfHidden()
      })
      view.onDidDispose(() => {
        surface.dispose()
        visibility.dispose()
        if (state.view !== view) return
        state.view = undefined
        state.loaded = false
      })
    },
  }

  const stopCurrent = input.onCurrent(postState)
  const configWatch = workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("workbench.sideBar.location")) postState()
  })

  return [
    window.registerWebviewViewProvider("kilo-code.v2.sessions", provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    configWatch,
    { dispose: stopCurrent },
  ]
}
