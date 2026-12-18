import assert from "node:assert/strict"
import { Window } from "happy-dom"
import type { AgentManagerStateMessage, PRStatus } from "../../webview-ui/src/types/messages/agent-manager"
import type { WorktreeDelete } from "../../webview-ui/agent-manager/worktree-delete"
import type { ProjectNav } from "../../webview-ui/agent-manager/project-nav"

const window = new Window({ url: "http://localhost" })
const posted: Array<Record<string, unknown>> = []
const errors: unknown[] = []
let saved = { childrenExpanded: ["p:deleted", "p:local", "cold:parent", "removed:local"], other: "keep" }
window.addEventListener("error", (event) => errors.push(event.error))
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  Node: window.Node,
  NodeFilter: window.NodeFilter,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLHeadElement: window.HTMLHeadElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLButtonElement: window.HTMLButtonElement,
  SVGElement: window.SVGElement,
  MutationObserver: window.MutationObserver,
  ResizeObserver: window.ResizeObserver,
  IntersectionObserver: window.IntersectionObserver,
  CustomEvent: window.CustomEvent,
  MouseEvent: window.MouseEvent,
  PointerEvent: window.PointerEvent,
  getComputedStyle: window.getComputedStyle.bind(window),
  matchMedia: window.matchMedia.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  acquireVsCodeApi: () => ({
    postMessage: (msg: Record<string, unknown>) => posted.push(msg),
    getState: () => saved,
    setState: (value: typeof saved) => (saved = value),
  }),
})

const { render } = await import("solid-js/web")
const { createMemo, createSignal } = await import("solid-js")
const { OpenCode } = await import("@opencode/client")
const { createData } = await import("@opencode/client/solid")
const { events } = await import("../../webview-ui/src/v2/events")
const { sumCost, usageTree } = await import("../../webview-ui/src/v2/session-usage")
const { dismissAgents } = await import("../../webview-ui/src/v2/cleared-agents")
const { VSCodeProvider } = await import("../../webview-ui/src/context/vscode")
const { LanguageProvider, useLanguage } = await import("../../webview-ui/src/context/language")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { ProjectList } = await import("../../webview-ui/agent-manager/ProjectList")
const { AgentStack, useAgentStack } = await import("../../webview-ui/src/components/chat/AgentStack")
const { dockWorkers, provideLinkedAgents } = await import("../../webview-ui/src/components/chat/linked-agents")
const { linkChildren } = await import("../../webview-ui/agent-manager/coordination/ChildDock")
const { createModeRouter } = await import("../../webview-ui/agent-manager/mode-router")
const { createProjectStore } = await import("../../webview-ui/agent-manager/project/store")
const { createProjectLive } = await import("../../webview-ui/agent-manager/project/live")
const { createShortcutHints } = await import("../../webview-ui/agent-manager/ShortcutHints")
const { createProjectNav } = await import("../../webview-ui/agent-manager/project-nav")
const { createExpanded } = await import("../../webview-ui/agent-manager/coordination/state")
const { useBridge } = await import("../../webview-ui/agent-manager/v2/vscode")
const { worktreePR } = await import("../../webview-ui/agent-manager/coordination/children")

const createdAt = new Date(0).toISOString()
const tree = (id: string) => ({
  id,
  createdAt,
  path: `/repo/${id}`,
  branch: `branch-${id}`,
  label: `Label ${id}`,
  parentBranch: "base",
  remote: "origin",
})
const project = {
  id: "p",
  label: "App",
  root: "/repo",
  pinned: true,
  active: true,
  expanded: true,
  initialized: true,
  missing: false,
}
const [projects, setProjects] = createSignal([
  project, { ...project, id: "cold", active: false, expanded: false, initialized: false, pinned: false },
])
const url = "https://github.com/acme/app/pull/42"
const parent = { id: "lead", createdAt, worktreeId: "parent" }
const state: AgentManagerStateMessage = {
  type: "agentManager.state",
  sessions: [
    parent,
    { id: "worker", worktreeId: "child", createdAt, parentSessionId: "lead" },
    { id: "other", worktreeId: "solo", createdAt },
    { id: "guest", worktreeId: "solo", createdAt, parentSessionId: "lead" },
  ],
  worktrees: [
    { ...tree("parent"), prNumber: 40, prState: "open", prUrl: "https://github.com/acme/app/pull/40" },
    tree("solo"),
    { ...tree("child"), ownerSessionId: "worker", diffBase: "origin/custom" },
  ],
  worktreeHealth: { child: "unavailable", back: "unavailable" },
  freed: [
    {
      id: "released",
      parentSessionId: "lead",
      createdAt,
      freedAt: createdAt,
      branch: "old-branch",
      prNumber: 42,
      prUrl: url,
      prState: "merged",
    },
  ],
}
const store = createProjectStore(project.id)
store.applyState(state)
store.setPending([{ id: "checkout", parentSessionId: "lead", label: "Starting" }])
const pr = worktreePR({ prNumber: 1, prUrl: "https://github.com/acme/app/pull/1", prState: "open" })!
const child: PRStatus = {
  ...pr,
  number: 2,
  review: "changes_requested",
  unresolvedThreads: 3,
  checks: { ...pr.checks, status: "pending", pending: 1, total: 2, passed: 1 },
}
store.setPrStatuses({ child })
const [current, setCurrent] = createSignal("other")
const [activity, setActivity] = createSignal<"idle" | "waiting" | "busy" | "retry">("idle")
const [selection, select] = createSignal("solo")
const actions: string[] = []
const conversations: unknown[] = []
window.addEventListener("agentManager.openSubagent", (event) => conversations.push(event.detail))
let deletion: WorktreeDelete | undefined
const noop = () => undefined
function Dock() {
  const api = OpenCode.make({ baseUrl: "http://kilo.invalid" })
  const event = events()
  const lead = createData({ api: () => api, directory: "/repo/parent", event: events() }).session
  const worker = createData({ api: () => api, directory: "/repo/child", event }).session
  const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  const info = { projectID: "p", time: { created: 1, updated: 1 }, tokens, location: { directory: "/repo/parent" } }
  lead.remember({ ...info, id: "lead", cost: 1 })
  lead.remember({ ...info, id: "released", cost: 2 })
  lead.remember({ ...info, id: "guest", cost: 100 })
  const child = { ...info, location: { directory: "/repo/child" } }
  worker.remember({ ...child, id: "worker", cost: 3 })
  worker.remember({ ...child, id: "nested", parentID: "worker", cost: 4 })
  const linked = linkChildren({
    registry: { active: () => store },
    activity: () => "idle",
    sessionActivity: activity,
    sessions: () => ({}),
    store: (id) => (id === "worker" ? worker : lead),
    openPR: (target) => actions.push(`pr:${target.projectId}:${target.worktreeId}`),
  })
  const usage = createMemo(() => usageTree("lead", lead, linked))
  const total = createMemo(() => sumCost(usage().members))
  assert.equal(usage().labels.get("worker"), "Label child")
  assert.equal(total(), 10)
  event.emit({ type: "session.usage.updated", id: "evt_1", created: 2, data: { sessionID: "worker", cost: 5, tokens } })
  assert.equal(total(), 12)
  assert.equal(sumCost(usageTree("worker", worker, linked).members), 9)
  const job = { id: "job", description: "Local job", status: "running" as const, startedAt: 1, waiting: false }
  provideLinkedAgents(linked)
  const workers = dockWorkers(current)
  const stack = useAgentStack({
    session: current,
    agents: () => [job, ...workers],
    open: (id) => actions.push(`open:${id}`),
    stop: noop,
    dismiss: (keys) => dismissAgents(current(), keys),
  })
  return (
    <div data-cost={total()}>
      <AgentStack state={stack} />
    </div>
  )
}

let nav!: ProjectNav
let live!: ReturnType<typeof createProjectLive>
const secondary = createProjectStore("secondary")
let active = store
const bindings = { expandWorkers: "⌘⌥⇧→", collapseWorkers: "⌘⌥⇧←", previousSession: "⌘⇧↑", nextSession: "⌘⇧↓" }
function Sidebar() {
  const { t } = useLanguage()
  live = createProjectLive({ ensure: (id) => (id === "p" ? store : active) })
  nav = createProjectNav(
    {
      projects,
      store: () => store,
      activeProjectId: () => "p",
      selection,
      currentSessionID: current,
      expanded: createExpanded(useBridge()),
      bindings: () => bindings,
    },
    (target) => {
      if (target.kind === "session") {
        setCurrent(target.sessionId)
        select(store.managedSessions().find((s) => s.id === target.sessionId)?.worktreeId ?? "local")
        return
      }
      select(target.kind === "local" ? "local" : target.worktreeId)
    },
    noop,
  )
  const hints = createShortcutHints({
    kb: () => bindings,
    selection,
    registry: { active: () => store },
    activePR: () => store.prStatuses()[selection()],
    sidePanel: () => undefined,
    nav: nav.order,
    activeProjectId: () => "p",
    activity: { project: activity },
  })
  return (
    <>
      {hints.list()}
      <ProjectList
        nav={nav}
        projects={projects()}
        store={() => store}
        states={{ p: state }}
        stats={{
          p: {
            parent: { worktreeId: "parent", files: 1, additions: 10, deletions: 0, behind: 0, ahead: 1 },
            child: { worktreeId: "child", files: 5, additions: 52, deletions: 8, behind: 4, ahead: 3 },
          },
        }}
        local={{ p: { branch: "local-branch", files: 1, additions: 7, deletions: 0, ahead: 0, behind: 0 } }}
        sessions={{ p: [] }}
        selectedProject="p"
        selection={selection()}
        currentSessionID={current}
        mode={createModeRouter()}
        onSelect={(target) => {
          if (target.kind === "worktree") actions.push(`select:${target.worktreeId}`)
          if (target.kind === "session") actions.push(`session:${target.sessionId}`)
        }}
        onOpenPR={(project, id) => actions.push(`pr:${project}:${id}`)}
        onOpenComments={(project, id) => actions.push(`threads:${project}:${id}`)}
        onDeleteRef={(value) => {
          deletion = value
        }}
        resetReview={noop}
        busy={() => false}
        blocked={(_, id) => id === "child"}
        activityFor={(_, id) => (id === "child" ? "busy" : "idle")}
        sessionActivity={activity}
        bindings={bindings}
        t={t}
        onSearchRef={noop}
        onShortcuts={noop}
        onHistory={noop}
      />
    </>
  )
}
const unmount = render(
  () => (
    <VSCodeProvider>
      <LanguageProvider>
        <DialogProvider>
          <Sidebar />
          <Dock />
        </DialogProvider>
      </LanguageProvider>
    </VSCodeProvider>
  ),
  document.body,
)

const find = (selector: string, root: ParentNode = document) => {
  const el = root.querySelector<HTMLElement>(selector)
  assert.ok(el, `Missing ${selector}`)
  return el
}
const card = (id: string) => find(`[data-sidebar-id="p:${id}"]`)
const context = async (item: HTMLElement) => {
  item.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }))
  await window.happyDOM.waitUntilComplete()
  return document.querySelector<HTMLElement>(".am-ctx-menu[data-expanded]")
}
const choose = (menu: HTMLElement, label: string) => {
  const action = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent.includes(label),
  )
  assert.ok(action, `Missing ${label}`)
  action.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", button: 0 }))
}
const hover = async (item: HTMLElement) => {
  const trigger = item.closest<HTMLElement>('[data-slot="hover-card-trigger"]')!
  trigger.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }))
  await window.happyDOM.waitUntilComplete()
  const details = find(".am-worktree-hover-card[data-expanded] .am-hover-card")
  trigger.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }))
  document.body.dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse", bubbles: true, clientX: 1 }))
  await window.happyDOM.waitUntilComplete()
  return details
}
assert.equal(find(".am-worktree-subtitle", card("solo")).textContent, "branch-solo")
assert.equal(find(".am-worktree-stats", card("parent")).textContent, "↑1+10")
assert.equal(find(".am-pr-badge-number", card("parent")).textContent, "#40")
store.setPrStatuses({ child, parent: null })
assert.equal(card("parent").querySelector(".am-pr-badge"), null)
assert.equal(find(".am-hover-card-branch", await hover(card("parent"))).textContent, "branch-parent")
const summary = find(".am-coord-summary", card("parent"))
assert.equal(summary.textContent, "2")
assert.equal(summary.getAttribute("aria-label"), "Show its agents (2)")
assert.equal(summary.title, "Show its agents (2) · 2 working · 1 merged")
assert.equal(document.querySelector(".am-coord-child"), null)
summary.click()
assert.equal(find(".am-coord-compact > button:disabled").textContent, "Starting")
assert.equal(await context(find(".am-coord-compact")), null)

const worker = card("child")
const menu = await context(find(".am-wt-name", worker))
assert.ok(menu)
assert.doesNotMatch(menu.textContent, /Delete worktree|Pin|New Section/)
choose(menu, "Open in VS Code")
await window.happyDOM.waitUntilComplete()
assert.deepEqual(posted.at(-1), { type: "agentManager.openWorktree", worktreeId: "child", projectId: "p" })
assert.equal(selection(), "solo")
assert.equal(find(".am-wt-name", worker).textContent, "Label child")
assert.equal(find(".am-worktree-stats", worker).textContent, "↓4↑3+52−8")
assert.equal(find(".am-worktree-subtitle", worker).textContent, "branch-child")
assert.equal(find(".am-pr-badge-number", worker).textContent, "#2")
const details = await hover(worker)
assert.match(details.textContent, /Status unavailable/)
assert.match(details.textContent, /origin\/custom/)
assert.match(details.textContent, /Changes requested/)
assert.ok(deletion)
deletion.arm("p", "child")
assert.equal(deletion.pending(), undefined)
deletion.arm("p", "parent")
assert.equal(deletion.pending()?.worktreeId, "parent")
deletion.cancel()
assert.equal(find(".am-pr-badge-comments", worker).textContent, "3")
find(".am-pr-badge-comments", worker).click()
find(".am-pr-badge-main", worker).click()
find(".am-worktree-subtitle", worker).click()
find(".am-worktree-branch", worker).click()
assert.deepEqual(actions, ["threads:p:child", "pr:p:child", "session:worker", "session:worker"])

// The parent's card shows every agent's PR in creation order, so the group never needs expanding to check them.
const rail = find(".am-coord-prs", card("parent"))
assert.deepEqual(
  [...rail.querySelectorAll(".am-coord-rail button")].map((cell) => cell.dataset.status),
  ["changes", "none", "merged"],
)
assert.equal(summary.querySelectorAll('[data-component="agent-avatar"]').length, 1)
find('[data-status="changes"]', rail).click()
assert.equal(actions.at(-1), "pr:p:child")
find('[data-status="merged"]', rail).click()
assert.deepEqual(posted.at(-1), { type: "agentManager.openExternal", url, projectId: "p" })
const agents = [...(await hover(card("parent"))).querySelectorAll(".am-coord-pr-line")]
assert.deepEqual(
  agents.map((line) => line.querySelector("[data-status]")?.getAttribute("data-status")),
  ["changes", "none", "merged"],
)
assert.match(agents[0]!.textContent, /Label child#2 · Changes requested · Running/)

find(".am-coord-merged").click()
for (const status of ["busy", "retry", "waiting"] as const) {
  setActivity(status)
  assert.equal(await context(find(".am-coord-child-freed")), null)
}
setActivity("idle")
const releasedMenu = await context(find(".am-coord-child-freed"))
assert.ok(releasedMenu)
assert.equal(releasedMenu.querySelectorAll('[role="menuitem"]').length, 1)
choose(releasedMenu, "Continue session in a new worktree")
await window.happyDOM.waitUntilComplete()
assert.deepEqual(posted.at(-1), { type: "agentManager.restartWorker", sessionId: "released", projectId: "p" })
find(".am-coord-child-freed .am-pr-badge-main").click()
assert.deepEqual(posted.at(-1), { type: "agentManager.openExternal", url })
find(".am-coord-child-freed > button").click()
assert.equal(actions.at(-1), "session:lead")
assert.deepEqual(conversations, [])
setCurrent("lead")
assert.deepEqual(conversations, [{ sessionID: "released", parentSessionID: "lead", title: "old-branch" }])

// The dock uses the same project data, but counts only workers with a PR.
assert.equal(find('[data-slot="agent-stack-progress"]').textContent, "1/2")
const trigger = find('[data-component="agent-stack"]')
trigger.click()
await window.happyDOM.waitUntilComplete()
const main = find('[data-slot="agent-panel-main"]:has([title="Label child"])')
main.focus()
const hint = find(".am-hint-list kbd")
// A replay can straddle a project switch and include clears for an identically named checkout.
const status = { type: "agentManager.prStatus", worktreeId: "child" } as const
live.apply({ ...status, pr: null })
active = secondary
live.apply({ ...status, projectId: "p", pr: { ...child, review: "approved" } })
live.apply({ ...status, pr: child })
live.apply({ ...status, pr: null })
await new Promise(requestAnimationFrame)
active = store
assert.equal(secondary.prStatuses().child, null)
assert.ok(find(".am-hint-list kbd") === hint, "An unrelated PR refresh replaced the shortcut hints")
assert.ok(document.activeElement === main, "A PR refresh moved focus off the linked worker")
find('.am-coord-pr:has([data-status="approved"])')
store.setPrStatuses({ child })
find('.am-coord-pr:has([data-status="changes"])').click()
assert.equal(actions.at(-1), "pr:p:child")
trigger.click()
await window.happyDOM.waitUntilComplete()
assert.equal(document.querySelector('[aria-label="Open all background agents"]'), null)
find('[data-slot="agent-panel-main"]:has([title="old-branch"])').click()
assert.equal(actions.at(-1), "open:released")
store.setPrStatuses({ child: { ...child, state: "merged" } })
assert.equal(summary.textContent, "1")
store.setPending([])
assert.equal(summary.textContent, "0")
assert.equal(summary.getAttribute("aria-label"), "Hide its agents (0)")
assert.equal(summary.title, "Hide its agents (0) · 1 working · 2 merged")
summary.click()
assert.equal(summary.getAttribute("aria-expanded"), "false")
summary.click()
const merged = find(".am-coord-children-merged")
assert.equal(merged.querySelectorAll(".am-coord-child").length, 2)
assert.equal(merged.querySelectorAll(".am-coord-compact.am-coord-child-freed").length, 1)
assert.ok(merged.contains(card("child")))
find(".am-worktree-branch", card("child")).click()
assert.equal(actions.at(-1), "session:worker")
assert.equal(conversations.length, 1)

// Both PRs are merged, but only one checkout has actually been released.
trigger.click()
await window.happyDOM.waitUntilComplete()
find('[data-slot="agent-panel-header"] [aria-label="Clear finished"]').click()
assert.equal(find(".am-coord-merged").textContent, "1 merged")
assert.equal(find('[data-slot="agent-stack-progress"]').textContent, "1/1")
assert.equal(find("[data-cost]").dataset.cost, "12")
assert.equal(document.querySelector('[data-slot="agent-panel-clear"]'), null)
setActivity("waiting")
assert.equal(find(".am-coord-merged").textContent, "2 merged")
assert.equal(summary.textContent, "0")
assert.equal(find('[data-slot="agent-stack-progress"]').textContent, "2/2")
assert.equal(document.querySelector('[data-slot="agent-panel-clear"]'), null)
setActivity("idle")
find('[data-slot="agent-panel-main"]:has([title="Label child"])').click()
assert.equal(actions.at(-1), "open:worker")

// A reopened worker and its next release must not inherit the previous dismissal.
const released = { ...state.freed![0]!, freedAt: new Date(1).toISOString() }
const reopened = { id: released.id, parentSessionId: "lead", worktreeId: "back", createdAt }
store.applyState({
  ...state,
  freed: [released],
  sessions: [...state.sessions, reopened],
  worktrees: [...state.worktrees, { ...tree("back"), ownerSessionId: released.id }],
})
assert.equal(summary.textContent, "1")
find(".am-worktree-branch", card("back")).click()
assert.equal(actions.at(-1), "session:released")
const unmergedMenu = await context(card("back"))
assert.ok(unmergedMenu)
assert.doesNotMatch(unmergedMenu.textContent, /Continue session in a new worktree/)
store.setPrStatuses({ child: { ...child, state: "merged" }, back: { ...child, number: 43, state: "merged" } })
assert.equal(unmergedMenu.isConnected, false)
assert.ok(find(".am-coord-children-merged").contains(card("back")))
const restartMenu = await context(card("back"))
assert.ok(restartMenu)
choose(restartMenu, "Continue session in a new worktree")
await window.happyDOM.waitUntilComplete()
assert.deepEqual(posted.at(-1), { type: "agentManager.restartWorker", sessionId: "released", projectId: "p" })
store.setPrStatuses({ child: { ...child, state: "merged" }, back: { ...child, number: 44, state: "open" } })
const reopenedMenu = await context(card("back"))
assert.ok(reopenedMenu)
assert.doesNotMatch(reopenedMenu.textContent, /Continue session in a new worktree/)
choose(reopenedMenu, "Delete worktree")
assert.deepEqual(deletion.pending(), { projectId: "p", worktreeId: "back", scope: "worker" })
find(".am-worktree-delete-hint", card("back"))
deletion.cancel()
await window.happyDOM.waitUntilComplete()
// A PR refresh moves the other worker into this slot. Its menu must not inherit the previous target.
const previous = await context(card("back"))
assert.ok(previous)
store.setPrStatuses({ child })
assert.equal(previous.isConnected, false)
store.setPrStatuses({ child: { ...child, state: "merged" } })
assert.equal(document.querySelector('[data-slot="agent-panel-clear"]'), null)
store.applyState({ ...state, freed: [released] })
assert.equal(find('[data-slot="agent-stack-progress"]').textContent, "2/2")
find('.am-coord-children [data-slot="agent-panel-clear"]').click()
assert.equal(find('[data-slot="agent-stack-progress"]').textContent, "1/1")
store.setPrStatuses({ child: null })
assert.equal(document.querySelector('[data-slot="agent-stack-progress"]'), null)

summary.click()
assert.equal(document.querySelector(".am-coord-child"), null)
select("child")
assert.ok(card("child").classList.contains("am-worktree-item-active"))
summary.click()
store.setPrStatuses({ child })
assert.equal(document.querySelector(".am-coord-child"), null)
deletion.select("p", "parent")
assert.equal(actions.at(-1), "select:solo")
// Expansion is independent of selection. Steps follow the visible rows in both directions.
nav.jump(1)
assert.equal(selection(), "parent")
assert.equal(find(".am-coord-key", summary).textContent, bindings.expandWorkers)
assert.ok(!summary.title.includes(bindings.expandWorkers))
assert.equal(find(".am-hover-card-keybind", await hover(card("solo"))).textContent, bindings.nextSession)
nav.step("down")
assert.equal(selection(), "solo")
nav.step("up")
nav.setExpanded(true)
nav.setExpanded(true)
assert.equal(selection(), "parent")
assert.equal(summary.getAttribute("aria-expanded"), "true")
assert.equal(find(".am-coord-key", summary).textContent, bindings.collapseWorkers)
assert.equal(card("child").querySelector("kbd"), null)
assert.equal(find(".am-hover-card-keybind", await hover(card("child"))).textContent, bindings.nextSession)
nav.step("down")
assert.equal(current(), "worker")
assert.ok(card("child").classList.contains("am-worktree-item-active"))
nav.step("down")
assert.equal(selection(), "solo")
nav.step("up")
assert.equal(selection(), "child")
nav.step("up")
assert.equal(selection(), "parent")
nav.jump(2)
assert.equal(selection(), "solo")
nav.step("up")
nav.setExpanded(false)
nav.setExpanded(false)
assert.equal(selection(), "child")
assert.equal(current(), "worker")
assert.equal(summary.getAttribute("aria-expanded"), "false")
nav.step("down")
assert.equal(selection(), "solo")
assert.equal(summary.getAttribute("aria-expanded"), "false")

// A merged worker keeps its slot when the host releases the checkout. The next click must still navigate.
select("child")
setCurrent("worker")
store.setPrStatuses({ child: { ...child, state: "merged" } })
find(".am-pr-badge-main", card("child")).click()
find(".am-pr-badge-main", card("child")).click()
assert.deepEqual(actions.slice(-2), ["pr:p:child", "pr:p:child"])
store.applyState({
  ...state,
  sessions: state.sessions.filter((session) => session.id !== "worker"),
  worktrees: state.worktrees.filter((wt) => wt.id !== "child"),
  freed: [{ ...released, id: "worker", branch: "branch-child", prNumber: child.number, prUrl: child.url }],
})
assert.equal(summary.textContent, "0")
const compact = find(".am-coord-child-freed")
find(".am-pr-badge-main", compact).click()
assert.deepEqual(posted.at(-1), { type: "agentManager.openExternal", url: child.url })
find(".am-coord-conversation", compact).click()
assert.equal(actions.at(-1), "session:lead")
setCurrent("lead")
assert.deepEqual(conversations.at(-1), { sessionID: "worker", parentSessionID: "lead", title: "branch-child" })
select("solo")
assert.ok(card("solo").classList.contains("am-worktree-item-active"))
summary.click()
setProjects([])
assert.deepEqual(saved.childrenExpanded, ["p:local", "cold:parent"])
assert.equal(saved.other, "keep")
assert.deepEqual(errors, [])
unmount()
await window.happyDOM.close()
