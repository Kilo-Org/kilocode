// The sidebar while the machine still has to move to Kilo v2 (webview-ui/src/v2/migration.tsx): the welcome card the
// host runs, then the app.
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
const show = async (view: unknown) => {
  post({ type: "migrationState", view })
  await settle()
}
const text = (view: { root: HTMLElement }) => view.root.textContent ?? ""
/** Clicks the button labelled `label` and returns the action the card posted. */
const click = (view: { root: HTMLElement }, label: string) => {
  const button = [...view.root.querySelectorAll("button")].find((item) => item.textContent?.trim() === label)
  assert.ok(button, `no button "${label}" in: ${text(view)}`)
  posted.length = 0
  button.click()
  return (posted.find((message) => (message as { type?: string }).type === "migrationAction") as { action?: unknown })
    ?.action
}

const inventory = {
  state: "pending",
  sessions: { count: 10, oldest: "2026-01-02T00:00:00.000Z", newest: "2026-12-14T00:00:00.000Z", bytes: 4096 },
  // Items are named by their id, whatever it is: the card names none itself.
  items: [
    { id: "alpha-items", handling: "convert", optional: false },
    { id: "beta-items", handling: "carry", optional: false },
    { id: "gamma-items", handling: "drop", optional: false },
  ],
  backup: { path: "/home/me/kilo-backup", bytes: 2 * 1024 * 1024 },
  freeBytes: 50 * 1024 * 1024 * 1024,
  agentManager: { worktrees: 3 },
}
function ask(step: string, answers: unknown, extra: Record<string, unknown> = {}) {
  return {
    phase: "card",
    card: {
      kind: "ask",
      step,
      inventory,
      counts: { twoWeeks: 2, month: 5 },
      left: {
        all: { sessions: 0, worktrees: 0 },
        twoWeeks: { sessions: 8, worktrees: 1 },
        month: { sessions: 5, worktrees: 2 },
        none: { sessions: 10, worktrees: 3 },
      },
      answers,
      ...extra,
    },
  }
}

// 1. A machine never seen moved: checking, the questions, the progress, a failure, the report, then the app.
{
  const view = mount(false)
  assert.ok(posted.some((message) => (message as { type?: string }).type === "requestMigrationState"))
  assert.equal(view.mounted.count, 0)
  assert.ok(text(view).includes("Welcome to Kilo v2"))
  assert.ok(text(view).includes("Checking where the move stands"))

  await show({ phase: "card", card: { kind: "waiting" } })
  assert.ok(text(view).includes("Another Kilo window is setting up the move"))
  assert.ok(text(view).includes("Don't start Kilo v1 or any other Kilo app"))

  await show(ask("sessions", {}))
  assert.ok(text(view).includes("Kilo v2 found Kilo v1 data on this machine"))
  assert.ok(text(view).includes("Sessions: 10, from 2026-01-02 to 2026-12-14 (4 KB)"))
  assert.ok(text(view).includes("To convert: alpha-items"))
  assert.ok(text(view).includes("Carried over as they are: beta-items"))
  assert.ok(text(view).includes("Not brought over, left where they are: gamma-items"))
  assert.ok(text(view).includes("Which sessions should Kilo v2 bring over?"))
  assert.deepEqual(click(view, "Sessions used in the last 2 weeks (2)"), { kind: "sessions", value: "twoWeeks" })
  assert.deepEqual(click(view, "All sessions (10)"), { kind: "sessions", value: "all" })
  assert.deepEqual(click(view, "Sessions used in the last 30 days (5)"), { kind: "sessions", value: "month" })
  assert.deepEqual(click(view, "No sessions"), { kind: "sessions", value: "none" })
  assert.equal(view.root.querySelector(".kilo-migration-warnings"), null)

  await show(ask("backup", { sessions: "month", left: { sessions: 5, worktrees: 2 } }))
  assert.ok(text(view).includes("Back up your Kilo v1 data first? It needs 2 MB, and 50 GB is free."))
  assert.deepEqual(click(view, "Make a backup first"), { kind: "backup", value: true })
  assert.deepEqual(click(view, "Don't make a backup"), { kind: "backup", value: false })
  assert.deepEqual(click(view, "Back"), { kind: "back" })

  // Leaving sessions behind without a backup: every warning, with the Agent Manager count.
  await show(ask("ready", { sessions: "none", left: { sessions: 10, worktrees: 3 }, backup: false }))
  const warnings = [...view.root.querySelectorAll(".kilo-migration-warnings li")].map((item) => item.textContent)
  assert.deepEqual(warnings, [
    "Without a backup, the sessions you leave behind may not be recoverable.",
    "Agent Manager worktrees that lose the conversation of a session you leave behind: 3. Their files stay.",
    "Without a backup, you can't go back to Kilo v1.",
    "Update your other Kilo apps: once the move starts, Kilo v1 apps stop working on this machine.",
    "Don't start Kilo v1 or any other Kilo app (VS Code, Kilo Desktop, JetBrains, another terminal) until the move is done.",
  ])
  assert.ok(text(view).includes("Ready to move this machine to Kilo v2?"))
  assert.deepEqual(click(view, "Not ready"), { kind: "notReady" })
  assert.deepEqual(click(view, "Start the move"), { kind: "start" })

  // All sessions, with a backup: only the update and the other-apps warnings.
  await show(ask("ready", { sessions: "all", left: { sessions: 0, worktrees: 0 }, backup: true }))
  assert.equal(view.root.querySelectorAll(".kilo-migration-warnings li").length, 2)

  // A window, with a backup: the sessions left behind live in the backup.
  await show(ask("ready", { sessions: "twoWeeks", left: { sessions: 8, worktrees: 1 }, backup: true }))
  assert.ok(text(view).includes("Sessions you leave behind will live only in the backup."))
  assert.ok(text(view).includes("worktrees that lose the conversation of a session you leave behind: 1."))

  // Start under way: the choices wait, and a refusal says why.
  await show({ ...ask("ready", { sessions: "all", left: { sessions: 0, worktrees: 0 }, backup: true }), busy: true })
  assert.ok(
    [...view.root.querySelectorAll(".kilo-migration-choices button")].every((item) => item.hasAttribute("disabled")),
  )
  await show({
    ...ask("ready", { sessions: "all", left: { sessions: 0, worktrees: 0 }, backup: true }),
    error: { kind: "running", programs: ["kilo (1234)"] },
  })
  assert.ok(text(view).includes("Quit these programs, which have the Kilo v1 session store open, then try again:"))
  assert.ok(text(view).includes("kilo (1234)"))

  // Not ready: nothing changed, and the card stays on the questions.
  await show(ask("sessions", {}, { notReady: true }))
  assert.ok(text(view).includes("Nothing changed. Start the move here when you're ready."))
  assert.equal(view.mounted.count, 0)

  await show({
    phase: "card",
    card: { kind: "running", status: { state: "backing_up", progress: { unit: "bytes", done: 1024, total: 4096 } } },
  })
  assert.ok(text(view).includes("Moving this machine to Kilo v2"))
  assert.ok(text(view).includes("Backing up: 25% (1 KB of 4 KB)"))
  assert.equal(view.root.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow"), "25")
  await show({ phase: "card", card: { kind: "running", status: { state: "restarting" } } })
  assert.ok(text(view).includes("Restarting the Kilo server…"))
  assert.ok(view.root.querySelector("[role=progressbar]")?.hasAttribute("data-indeterminate"))
  await show({
    phase: "card",
    card: { kind: "running", status: { state: "converting", progress: { unit: "sessions", done: 3, total: 4 } } },
  })
  assert.ok(text(view).includes("Converting sessions: 3 / 4"))

  await show({
    phase: "card",
    card: {
      kind: "failed",
      status: {
        state: "failed",
        error: { code: "x", message: "disk full", during: "converting", resumable: true },
        backup: { path: "/home/me/kilo-backup", state: "passed" },
      },
    },
  })
  assert.ok(text(view).includes('The move to Kilo v2 stopped at the step "Converting sessions": disk full'))
  assert.ok(text(view).includes("/home/me/kilo-backup/README.txt"))
  assert.ok(text(view).includes("https://kilo.ai/docs/getting-started/restore-v1"))
  assert.deepEqual(click(view, "Resume the move"), { kind: "resume" })
  await show({
    phase: "card",
    card: {
      kind: "failed",
      status: { state: "failed", error: { code: "x", message: "broken", during: "cleaning", resumable: false } },
    },
  })
  assert.ok(text(view).includes("This failure can't be resumed."))
  assert.ok(
    text(view).includes("To go back to Kilo v1, follow the steps at https://kilo.ai/docs/getting-started/restore-v1."),
  )
  assert.equal(view.root.querySelector(".kilo-migration-actions button"), null)

  await show({
    phase: "card",
    card: {
      kind: "done",
      report: {
        state: "done",
        completedAt: "2026-12-15T12:01:00.000Z",
        sessions: { moved: 4, left: 6, skipped: [{ sessionID: "ses_1", title: "Broken", reason: "bad part" }] },
        items: [
          { id: "alpha-items", handling: "convert", result: "converted" },
          { id: "gamma-items", handling: "drop", result: "dropped" },
          { id: "delta-items", handling: "convert", result: "failed", detail: "unreadable" },
        ],
        worktrees: [{ project: "/work", path: "/work/.kilo/worktrees/feature", branch: "feature", sessions: 2 }],
        backup: { path: "/home/me/kilo-backup", state: "passed", bytes: 2 * 1024 * 1024 },
        removed: [],
      },
    },
  })
  assert.ok(text(view).includes("This machine has moved to Kilo v2."))
  assert.ok(text(view).includes("Sessions moved: 4 · left behind: 6 · skipped: 1"))
  assert.ok(text(view).includes("Skipped Broken: bad part"))
  assert.ok(text(view).includes("Converted: alpha-items"))
  assert.ok(text(view).includes("Not brought over, left where they are: gamma-items"))
  assert.ok(text(view).includes("Failed: delta-items (unreadable)"))
  assert.ok(text(view).includes("feature (/work/.kilo/worktrees/feature), sessions not moved: 2"))
  assert.ok(text(view).includes("Backup: /home/me/kilo-backup (2 MB)"))
  assert.ok(text(view).includes("/home/me/kilo-backup/README.txt"))
  assert.deepEqual(click(view, "Continue to Kilo"), { kind: "continue" })
  assert.equal(view.mounted.count, 0)

  await show({ phase: "open" })
  assert.equal(view.mounted.count, 1)
  assert.equal(view.root.querySelector(".kilo-migration"), null)
  view.dispose()
}

// 2. A view the host knows is open (an editor panel, or a sidebar opened after the move): the app mounts at once.
{
  const view = mount(true)
  assert.equal(view.mounted.count, 1)
  await show({ phase: "open" })
  assert.equal(view.mounted.count, 1)
  view.dispose()
}

// 3. Open, but the host then says the machine has to move (Kilo v1 was restored while it ran): the app unmounts.
{
  const view = mount(true)
  await show(ask("sessions", {}))
  assert.equal(view.root.querySelector(".app"), null)
  assert.ok(text(view).includes("Welcome to Kilo v2"))
  view.dispose()
}

window.happyDOM.abort()
