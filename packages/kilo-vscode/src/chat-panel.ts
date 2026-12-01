// Chat editor tabs: full Kilo chat webviews opened in the editor area via "Open in Tab" and restored after a
// window reload. Multiple tabs can stay open at once alongside the sidebar chat.
import { Uri, ViewColumn, window, type ExtensionContext, type WebviewPanel } from "vscode"
import type { DocumentViewerProvider } from "./DocumentViewerProvider"
import { composerState, wire, type ChangesTab, type ChatWorktree } from "./chat"
import type { GitChanges } from "./git-changes"
import { promptKeybindings, promptSelection, watchPromptContext } from "./prompt-keybindings"
import type { GitChangesStats, ToWebview } from "./protocol"
import type { Manager } from "./server"
import type { SpeechAuthSubscribe } from "./speech-to-text/host"
import type { ToolDiff } from "./tool-diff"

export const CHAT_PANEL_TYPE = "kilo-code.v2.chatPanel"

type Tab = {
  panel: WebviewPanel
  post: (message: ToWebview) => void
}

export function chatPanels(input: {
  context: ExtensionContext
  server: Manager
  directory: string
  trackCostSession: (sessionID: string) => void
  diff: ToolDiff
  changes?: ChangesTab
  gitStats?: (onStats: (stats?: GitChangesStats) => void) => GitChanges
  worktree?: ChatWorktree
  openBrowser?: (sessionId: string, url: string) => boolean
  documents?: () => DocumentViewerProvider | undefined
  onSpeechAuthChange?: SpeechAuthSubscribe
}) {
  const tabs = new Map<WebviewPanel, Tab>()
  let active: Tab | undefined

  const serializer = window.registerWebviewPanelSerializer(CHAT_PANEL_TYPE, {
    deserializeWebviewPanel: async (panel) => {
      attach(panel)
    },
  })

  const open = (sessionID?: string) => {
    const panel = window.createWebviewPanel(CHAT_PANEL_TYPE, "Kilo Code (v2)", ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
    })
    const tab = attach(panel, sessionID)
    tab.post({ type: "command", name: "focusPrompt" })
    return panel
  }

  const postActive = (message: ToWebview) => {
    active?.post(message)
  }

  const syncState = () => {
    const messages = composerState(input.context)
    for (const tab of tabs.values()) messages.forEach((message) => tab.post(message))
  }

  return {
    open,
    postActive,
    syncState,
    dispose: () => {
      serializer.dispose()
      for (const panel of [...tabs.keys()]) panel.dispose()
    },
  }

  function attach(panel: WebviewPanel, sessionID?: string): Tab {
    const root = input.context.extensionUri
    panel.iconPath = {
      light: Uri.joinPath(root, "assets", "icons", "kilo-light.svg"),
      dark: Uri.joinPath(root, "assets", "icons", "kilo-dark.svg"),
    }
    const state: { loaded: boolean; queued: ToWebview[] } = { loaded: false, queued: [] }
    const post = (message: ToWebview) => {
      if (!state.loaded) {
        state.queued.push(message)
        return
      }
      void panel.webview.postMessage(message)
    }
    const flush = () => {
      if (state.loaded) return
      state.loaded = true
      for (const message of state.queued.splice(0)) void panel.webview.postMessage(message)
    }
    const stats = input.gitStats?.((value) => post({ type: "gitChangesStats", stats: value }))
    const surface = wire({
      ...input,
      webview: panel.webview,
      view: "chatTab",
      onMessage: flush,
      gitStats: () => stats?.read() ?? Promise.resolve(undefined),
      globals: sessionID ? { KILO_INITIAL_SESSION_ID: sessionID } : undefined,
    })
    stats?.setVisible(panel.visible)
    const tab: Tab = { panel, post }
    tabs.set(panel, tab)
    if (panel.active) active = tab

    const viewState = panel.onDidChangeViewState(() => {
      if (panel.active) active = tab
      if (!panel.active && active === tab) active = undefined
      stats?.setVisible(panel.visible)
      surface.post({ type: "webviewActiveChanged", active: panel.visible })
      if (panel.visible) composerState(input.context).forEach(post)
    })
    const sendBindings = () =>
      post({ type: "keybindings", bindings: promptKeybindings(input.context), selection: promptSelection() })
    const keybindings = watchPromptContext(input.context, sendBindings)
    sendBindings()
    panel.onDidDispose(() => {
      surface.dispose()
      stats?.dispose()
      viewState.dispose()
      keybindings.dispose()
      tabs.delete(panel)
      if (active === tab) active = undefined
    })
    return tab
  }
}
