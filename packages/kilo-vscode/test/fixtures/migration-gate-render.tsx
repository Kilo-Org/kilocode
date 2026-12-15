// The sidebar while the machine still has to move to Kilo v2 (webview-ui/src/v2/migration.tsx).
import assert from "node:assert/strict"
import { Window } from "happy-dom"

const window = new Window({ url: "http://localhost" })
Object.defineProperty(window, "origin", { configurable: true, value: "http://localhost" })
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLButtonElement: window.HTMLButtonElement,
  SVGElement: window.SVGElement,
  MutationObserver: window.MutationObserver,
  ResizeObserver: window.ResizeObserver,
  IntersectionObserver: window.IntersectionObserver,
  Event: window.Event,
  MouseEvent: window.MouseEvent,
  MessageEvent: window.MessageEvent,
  customElements: window.customElements,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
})

const posted: unknown[] = []
Object.assign(globalThis, {
  acquireVsCodeApi: () => ({
    postMessage: (msg: unknown) => posted.push(msg),
    getState: () => undefined,
    setState: () => undefined,
  }),
})

const { render } = await import("solid-js/web")
const { VSCodeProvider } = await import("../../webview-ui/src/context/vscode")
const { LanguageProvider } = await import("../../webview-ui/src/context/language")
const { MigrationGate } = await import("../../webview-ui/src/v2/migration")
const { post } = await import("../../webview-ui/src/utils/webview-message")

// The sidebar's app stands for the data layer, the session list, the work style picker and the banners: it must not
// mount while the server serves only the move.
function mount(seen: boolean | undefined) {
  Object.assign(window, { KILO_MIGRATION_OPEN: seen })
  posted.length = 0
  const mounted = { count: 0 }
  const App = () => {
    mounted.count++
    return <div class="app">app</div>
  }
  const root = document.createElement("div")
  document.body.append(root)
  const dispose = render(
    () => (
      <VSCodeProvider>
        <LanguageProvider>
          <MigrationGate>
            <App />
          </MigrationGate>
        </LanguageProvider>
      </VSCodeProvider>
    ),
    root,
  )
  return { root, mounted, dispose }
}

const settle = () => window.happyDOM.waitUntilComplete()

// 1. A machine never seen moved: checking, then each state of a move, then the app once it is done.
{
  const view = mount(false)
  assert.ok(posted.some((message) => (message as { type?: string }).type === "requestMigrationState"))
  assert.equal(view.mounted.count, 0)
  assert.ok(view.root.textContent?.includes("Welcome to Kilo v2"))
  assert.ok(view.root.textContent?.includes("Checking where the move stands"))

  post({ type: "migrationState", snapshot: { phase: "gated", status: { state: "pending" } } })
  await settle()
  assert.ok(view.root.textContent?.includes("Kilo v2 found Kilo v1 data on this machine"))
  assert.ok(view.root.textContent?.includes("Run kilo migrate when you're ready"))
  assert.ok(view.root.textContent?.includes("Don't start Kilo v1 or any other Kilo app"))

  post({ type: "migrationState", snapshot: { phase: "gated", status: { state: "converting" } } })
  await settle()
  assert.ok(view.root.textContent?.includes("Moving this machine to Kilo v2"))

  post({
    type: "migrationState",
    snapshot: {
      phase: "gated",
      status: { state: "failed", error: { code: "x", message: "disk full", during: "converting", resumable: true } },
    },
  })
  await settle()
  assert.ok(view.root.textContent?.includes("disk full"))
  assert.equal(view.mounted.count, 0)

  post({ type: "migrationState", snapshot: { phase: "open", status: { state: "done" } } })
  await settle()
  assert.equal(view.mounted.count, 1)
  assert.equal(view.root.querySelector(".kilo-migration"), null)
  view.dispose()
}

// 2. A view the host knows is open (an editor panel, or a sidebar opened after the move): the app mounts at once.
{
  const view = mount(true)
  assert.equal(view.mounted.count, 1)
  post({ type: "migrationState", snapshot: { phase: "open", status: { state: "no_v1_data" } } })
  await settle()
  assert.equal(view.mounted.count, 1)
  view.dispose()
}

// 3. Open, but the host then says the machine has to move (Kilo v1 was restored while it ran): the app unmounts.
{
  const view = mount(true)
  post({ type: "migrationState", snapshot: { phase: "gated", status: { state: "pending" } } })
  await settle()
  assert.equal(view.root.querySelector(".app"), null)
  assert.ok(view.root.textContent?.includes("Welcome to Kilo v2"))
  view.dispose()
}

window.happyDOM.abort()
