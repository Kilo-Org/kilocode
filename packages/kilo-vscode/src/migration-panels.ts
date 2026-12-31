// The editor panels while the machine still has to move to Kilo v2. The server serves only the move then, and the
// sidebar shows it, so the Agent Manager, Settings, Profile, Marketplace, Changes and Subagent panels point there: their
// commands focus the sidebar, and a panel VS Code restores at startup shows one line pointing to the sidebar and loads
// only once the move is done.
import { commands, type WebviewPanel } from "vscode"
import type { MigrationWatch } from "./migration-watch"
import { t } from "./services/i18n"

const SIDEBAR = "kilo-code.v2.chat.focus"

const state: { watch?: MigrationWatch } = {}

/** Set at activation: the watch every panel waits on. */
export function useMigrationWatch(watch: MigrationWatch) {
  state.watch = watch
}

/** Runs a panel command once the machine serves everything; while it has to move, focuses the sidebar instead. */
export function whenMoved<A extends unknown[]>(run: (...args: A) => unknown) {
  return async (...args: A) => {
    const watch = state.watch
    const current = watch ? await watch.settled() : undefined
    if (!current || current.phase === "open") return run(...args)
    await commands.executeCommand(SIDEBAR)
  }
}

/** Restores a panel once the machine serves everything; until then it points to the sidebar. */
export function holdRestoredPanel(panel: WebviewPanel, restore: () => unknown) {
  const watch = state.watch
  if (!watch || watch.snapshot().phase === "open") return void restore()
  watch.start()
  panel.webview.options = { enableScripts: true }
  panel.webview.html = placeholder()
  const message = panel.webview.onDidReceiveMessage(() => void commands.executeCommand(SIDEBAR))
  const stop = watch.onChange((next) => {
    if (next.phase !== "open") return
    cleanup()
    restore()
  })
  const dispose = panel.onDidDispose(cleanup)
  function cleanup() {
    stop()
    message.dispose()
    dispose.dispose()
  }
}

function placeholder() {
  const nonce = crypto.randomUUID().replaceAll("-", "")
  const text = escape(t("vscode.migration.panel"))
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">body{display:flex;align-items:center;justify-content:center;height:100vh;margin:0;font-family:var(--vscode-font-family);color:var(--vscode-foreground)}button{font:inherit;color:var(--vscode-textLink-foreground);background:none;border:0;cursor:pointer;text-decoration:underline}</style>
</head><body><button id="sidebar">${text}</button>
<script nonce="${nonce}">const api=acquireVsCodeApi();document.getElementById("sidebar").addEventListener("click",()=>api.postMessage({type:"focusSidebar"}))</script>
</body></html>`
}

function escape(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
}
