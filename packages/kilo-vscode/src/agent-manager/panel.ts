// The Agent Manager editor panel: the webview loads the agent-manager bundle and talks to the server through the
// same relay as the sidebar. Agent Manager messages go to the provider; the standard webview messages (clipboard,
// tool files, display settings, cost alerts) are handled by the shared webview wiring.
import { Uri, ViewColumn, commands, window, workspace, type ExtensionContext, type WebviewPanel } from "vscode"
import { composerState, wire } from "../chat"
import { promptKeybindings, promptSelection, watchPromptContext } from "../prompt-keybindings"
import type { ToHost, ToWebview } from "../protocol"
import type { Manager } from "../server"
import type { Disposable, PanelContext } from "./host"
import type { SpeechAuthSubscribe } from "../speech-to-text/host"
import { chatFocus } from "../services/code-actions/target"

export const PANEL_TYPE = "kilo-code.v2.agentManagerPanel"
const INTRO = "kilo.agentManager.introDismissed"
// The terminal shortcuts open a side terminal instead of a tab while focus is in the side terminal.
const SIDE_TERMINAL_FOCUSED = "kilo-code.v2.agentManager.sideTerminalFocused"

/** A message from the Agent Manager webview that the shared wiring does not handle. */
export type PanelMessage = { type: string } & Record<string, unknown>

export function createPanel(input: {
  context: ExtensionContext
  server: Manager
  directory: string
  trackCostSession?: (sessionID: string) => void
  saveImageDirectory?: (sessionID?: string) => string | undefined | Promise<string | undefined>
  onSpeechAuthChange?: SpeechAuthSubscribe
}) {
  return {
    /** A new panel in the active editor column. */
    open(onMessage: (message: PanelMessage) => void) {
      const panel = window.createWebviewPanel(PANEL_TYPE, "Agent Manager", ViewColumn.Active, {
        enableScripts: true,
        enableForms: true,
        retainContextWhenHidden: true,
      })
      return wirePanel(panel, onMessage)
    },
    /** A panel that VS Code restored after a window reload. */
    restore: (panel: WebviewPanel, onMessage: (message: PanelMessage) => void) => wirePanel(panel, onMessage),
  }

  function wirePanel(panel: WebviewPanel, onMessage: (message: PanelMessage) => void): PanelContext {
    const root = input.context.extensionUri
    panel.iconPath = {
      light: Uri.joinPath(root, "assets", "icons", "kilo-light.svg"),
      dark: Uri.joinPath(root, "assets", "icons", "kilo-dark.svg"),
    }
    // Messages posted before the webview bundle listens are lost, so they wait for its first message.
    const state: { ready: boolean; queued: unknown[]; waiting: (() => void)[] } = {
      ready: false,
      queued: [],
      waiting: [],
    }
    const ready = () => {
      if (state.ready) return
      state.ready = true
      state.queued.splice(0).forEach((message) => void panel.webview.postMessage(message))
      state.waiting.splice(0).forEach((resolve) => resolve())
    }
    const sideTerminal = (focused: boolean) =>
      void commands.executeCommand("setContext", SIDE_TERMINAL_FOCUSED, focused)
    const surface = wire({
      context: input.context,
      server: input.server,
      directory: input.directory,
      webview: panel.webview,
      view: "agentManager",
      trackCostSession: input.trackCostSession,
      saveImageDirectory: input.saveImageDirectory,
      onSpeechAuthChange: input.onSpeechAuthChange,
      onMessage: ready,
      globals: {
        KILO_AGENT_MANAGER_WORKSPACE:
          (workspace.workspaceFile ?? workspace.workspaceFolders?.[0]?.uri)?.toString() ?? input.directory,
        KILO_AGENT_MANAGER_INTRO_DISMISSED: input.context.globalState.get<boolean>(INTRO) === true,
        KILO_GHOSTTY_WASM_URI: panel.webview.asWebviewUri(Uri.joinPath(root, "dist", "ghostty-vt.wasm")).toString(),
      },
      handle: (message: ToHost) => {
        const item = message as unknown as PanelMessage
        if (item.type === "webviewReady") return true
        if (item.type === "agentManager.setIntroDismissed") {
          if (typeof item.dismissed === "boolean") void input.context.globalState.update(INTRO, item.dismissed)
          return true
        }
        // Project settings opens the shared Settings panel; the Agent Manager provider owns the routing.
        if (item.type === "openSettingsPanel") {
          onMessage(item)
          return true
        }
        // Chat links arrive as the shared client's `open`; the provider decides between the panel and the browser.
        if (item.type === "open" && typeof item.url === "string") {
          onMessage({ type: "agentManager.openWebLink", url: item.url, external: item.external === true } as PanelMessage)
          return true
        }
        if (item.type === "agentManagerFocusChanged") {
          sideTerminal(item.target === "sideTerminal")
          return true
        }
        // `@terminal` reads the panel's own terminal tabs in the webview. It asks here only when the selection has
        // none, and the panel has no VS Code terminal to fall back to.
        if (message.type === "requestTerminalContext") {
          void panel.webview.postMessage({
            type: "terminalContextError",
            requestId: message.requestId,
            error: "No terminal is associated with this session",
          } satisfies ToWebview)
          return true
        }
        // Focus can return straight to the side terminal, so the panel reports its current focus target again.
        if (item.type === "webviewFocusChanged") {
          if (item.focused === true) chatFocus.gained("agentManager")
          if (item.focused === true) void panel.webview.postMessage({ type: "agentManager.focusContextRequested" })
          else sideTerminal(false)
          return false
        }
        if (!item.type.startsWith("agentManager.")) return false
        onMessage(item)
        return true
      },
    })
    // The composer gets the same pushed state as the sidebar composer: the cycle keybind, whether the panel shows,
    // and the shared auto-approve and model picker state, which the sidebar may change while the panel is hidden.
    const queue = (message: ToWebview) => {
      if (!state.ready) return void state.queued.push(message)
      void panel.webview.postMessage(message)
    }
    const keybindings = () =>
      queue({ type: "keybindings", bindings: promptKeybindings(input.context), selection: promptSelection() })
    keybindings()
    queue({ type: "webviewActiveChanged", active: panel.visible })
    queue({ type: "windowFocusChanged", focused: window.state.focused })
    const watcher = watchPromptContext(input.context, keybindings)
    const visibility = panel.onDidChangeViewState((event) => {
      queue({ type: "webviewActiveChanged", active: event.webviewPanel.visible })
      if (event.webviewPanel.visible) composerState(input.context).forEach(queue)
    })
    const disposed: (() => void)[] = []
    panel.onDidDispose(() => {
      chatFocus.closed("agentManager")
      sideTerminal(false)
      surface.dispose()
      watcher.dispose()
      visibility.dispose()
      disposed.forEach((callback) => callback())
    })
    return {
      get active() {
        return panel.active
      },
      get visible() {
        return panel.visible
      },
      postMessage: (message: unknown) => queue(message as ToWebview),
      waitForReady() {
        if (state.ready) return Promise.resolve()
        return new Promise<void>((resolve) => state.waiting.push(resolve))
      },
      waitForActive() {
        if (panel.active) return Promise.resolve()
        return new Promise<void>((resolve) => {
          const subscription = panel.onDidChangeViewState((event) => {
            if (!event.webviewPanel.active) return
            subscription.dispose()
            resolve()
          })
        })
      },
      // Keep the column the user moved the panel to, including an auxiliary window.
      reveal(preserveFocus?: boolean) {
        panel.reveal(panel.viewColumn, preserveFocus ?? false)
      },
      onDidChangeVisibility(callback: (visible: boolean) => void): Disposable {
        return panel.onDidChangeViewState((event) => callback(event.webviewPanel.visible))
      },
      onDidDispose(callback: () => void): Disposable {
        disposed.push(callback)
        return { dispose: () => void disposed.splice(disposed.indexOf(callback) >>> 0, 1) }
      },
      dispose() {
        panel.dispose()
      },
    }
  }
}
