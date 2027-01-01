import assert from "node:assert/strict"
import { Window } from "happy-dom"
import type { ExtensionMessage, Message, SessionModelUsage, WebviewMessage } from "../../webview-ui/src/types/messages"

const window = new Window()
Object.assign(globalThis, {
  window,
  document: window.document,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  Event: window.Event,
  MutationObserver: window.MutationObserver,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => undefined,
})

const { batch, createSignal, Show } = await import("solid-js")
const { render } = await import("solid-js/web")
const { createSessionDollars, dollarBreakdown } = await import("../../webview-ui/src/context/session-dollars")
const { createCostAlertHandler } = await import("../../webview-ui/src/context/cost-alert")
const { SessionContext } = await import("../../webview-ui/src/context/session")
const { LanguageContext } = await import("../../webview-ui/src/context/language")
const { ProviderContext } = await import("../../webview-ui/src/context/provider")
const { VSCodeProvider } = await import("../../webview-ui/src/context/vscode")
const { TranscriptSearchProvider } = await import("../../webview-ui/src/context/transcript-search")
const { TaskHeader } = await import("../../webview-ui/src/components/chat/TaskHeader")
const { TaskUsage } = await import("../../webview-ui/src/components/chat/TaskUsage")
const { QuestionDock } = await import("../../webview-ui/src/components/chat/QuestionDock")
const { createQuestionDraft } = await import("../../webview-ui/src/context/question-drafts")

const [session, select] = createSignal<string | undefined>("ses-a")
const [cloud, setCloud] = createSignal<string | null>(null)
const [connected, connect] = createSignal(true)
const [project, setProject] = createSignal<string | undefined>("project-a")
const [directory] = createSignal("/worktree")
const posted: WebviewMessage[] = []
const send = (message: WebviewMessage) => posted.push(message)
const tokens = { input: 21, output: 8, reasoning: 3, cache: { read: 4, write: 2 } }
const usage: SessionModelUsage = {
  sessionIDs: ["ses-a"],
  sessionCost: 41.37,
  totals: { steps: 2, cost: 41.37, tokens },
  models: [{ providerID: "kilo", modelID: "model", steps: 2, cost: 41.37, tokens }],
}
const msg: Message = {
  id: "m1",
  sessionID: "ses-a",
  role: "assistant",
  cost: 41.37,
  costRoute: "/worktree",
  createdAt: "",
  tokens,
}
const remote: Message = { ...msg, id: "m2", sessionID: "cloud:ses-a", cost: 58.21, costRoute: undefined }
const rows = (id: string) => (id === "ses-a" ? [msg] : id === "cloud:ses-a" ? [remote] : [])
const t = (key: string, params?: Record<string, string | number | boolean>) => {
  if (key === "session.costAlert.question") return `${params?.limit} and ${params?.cost}`
  if (key === "session.costAlert.question.hidden") return "Generic alert"
  return key
}
let receive!: (message: ExtensionMessage) => void
let alerts!: ReturnType<typeof createCostAlertHandler>
const root = document.createElement("div")
document.body.append(root)

function Fixture() {
  const dollars = createSessionDollars({
    session,
    cloud,
    connected,
    project,
    directory,
    active: () => true,
    refreshUsage: () => undefined,
    post: send,
    listen: (handle) => {
      receive = (message) => {
        handle(message)
        alerts.handleMessage(message)
        if (message.type === "cloudSessionDataLoaded") return dollars.acceptPreview(message)
      }
      return () => undefined
    },
  })
  alerts = createCostAlertHandler(send, t, (alert) => dollars.current()?.route === alert.route)
  const state = {
    currentSession: () => ({ id: session(), title: "History" }),
    currentSessionID: session,
    status: () => "idle",
    selected: () => null,
    messages: () => rows(session() ?? ""),
    visibleMessages: () => rows(session() ?? ""),
    getParts: () => [],
    contextUsage: () => undefined,
    modelUsage: () => (session() === "ses-a" ? usage : undefined),
    showsUsageCosts: () => dollars.current()?.scope === "local-scope",
    costBreakdown: dollarBreakdown({
      grant: dollars.current,
      session,
      family: (id) => new Set([id]),
      members: () => usage.sessionIDs,
      messages: rows,
      tools: () => [],
      sessions: {},
      label: () => "This session",
    }),
    questionDraft: createQuestionDraft,
    questionErrors: () => new Set<string>(),
    selectedAgent: () => "code",
  }
  return (
    <SessionContext.Provider value={state as never}>
      <ProviderContext.Provider value={{ providers: () => ({}) } as never}>
        <LanguageContext.Provider value={{ locale: () => "en", t } as never}>
          <TranscriptSearchProvider>
            <TaskHeader readonly />
            <Show when={state.modelUsage()}>
              {(data) => (
                <TaskUsage
                  usage={data()}
                  tokens={{ input: 21, output: 8, cached: 4 }}
                  showCosts={state.showsUsageCosts()}
                  defaultOpen
                />
              )}
            </Show>
            <Show when={alerts.questions().at(0)}>{(item) => <QuestionDock request={item()} />}</Show>
          </TranscriptSearchProvider>
        </LanguageContext.Provider>
      </ProviderContext.Provider>
    </SessionContext.Provider>
  )
}

const dispose = render(
  () => (
    <VSCodeProvider>
      <Fixture />
    </VSCodeProvider>
  ),
  root,
)
const last = () => posted.findLast((message) => message.type === "requestSessionDollars")!
const show = (
  request = last(),
  data: Extract<ExtensionMessage, { type: "sessionDollarsLoaded" }>["data"] = { status: "visible" },
  scope = request.source === "local" ? "local-scope" : "cloud-scope",
) =>
  receive({
    ...request,
    type: "sessionDollarsLoaded",
    route: request.source === "local" ? "/worktree" : undefined,
    scope,
    data,
  })
const includes = (amount: string) => document.body.textContent?.includes(amount)
const temp = last()
assert.ok(!includes("$"), "initial unknown displayed dollars")

receive({
  type: "sessionCostAlert",
  sessionID: "ses-a",
  alertID: "alert",
  route: "/worktree",
  limit: 30,
  cost: "$41.37",
})
assert.ok(includes("Generic alert"))
show(temp, { status: "visible", expiresAt: Date.now() - 1 })
assert.ok(!includes("$"), "an expired decision displayed dollars")
receive({ type: "sessionDollarsInvalidated", local: true })
show()
assert.ok(includes("$41.37"), "a visible local session did not show its total")
assert.ok(includes("$30.00"), "a visible alert did not show its threshold")
const details = () => root.querySelector(".task-header-usage-detail")?.textContent
assert.ok(details()?.includes("$41.37"), "the visible model cost was missing")
assert.ok(details()?.includes("In 21"), "model token counts were missing")

receive({ type: "sessionDollarsInvalidated", blocked: true })
assert.ok(!includes("$"), "a dollar value stayed in an open alert or model-usage row")
assert.ok(includes("Generic alert") && includes("In 21"), "nonmonetary details were lost")
assert.ok(
  !Array.from(document.body.querySelectorAll("[aria-label], [title], [role=tooltip]")).some((node) =>
    /\$41\.37|\$30\.00/.test(node.outerHTML),
  ),
  "dollars remained in a label or tooltip",
)
show(temp)
assert.ok(!includes("$"), "an old account decision was accepted")
assert.equal(alerts.reply("alert", "continue"), true)
assert.deepEqual(posted.at(-1), {
  type: "sessionCostAlertResponse",
  sessionID: "ses-a",
  alertID: "alert",
  response: "continue",
})

receive({ type: "sessionCostAlertResolved", sessionID: "ses-a", alertID: "alert" })
receive({ type: "sessionDollarsInvalidated", blocked: false })
const fresh = last()
setProject("project-b")
show(fresh)
assert.ok(!includes("$"), "a stale Agent Manager project result leaked")
const before = last()
connect(false)
connect(true)
assert.notEqual(before.requestID, last().requestID)
show(before)
assert.ok(!includes("$"), "a pre-reconnect result leaked")
show(last(), { status: "restricted" })
assert.ok(!includes("$"), "restricted history displayed dollars")

const local = last()
batch(() => {
  select("cloud:ses-a")
  setCloud("ses-a")
})
const preview = () => posted.findLast((message) => message.type === "requestCloudSessionData")!
const stale = preview()
show(local)
show()
assert.ok(!includes("$"), "Cloud preview accepted a local or unpaired decision")
receive({
  type: "cloudSessionDataLoaded",
  cloudSessionId: "ses-a",
  requestID: stale.requestID,
  scope: "different",
  title: "Cloud",
  messages: [remote],
})
assert.ok(!includes("$"), "Cloud preview used a different account's decision")
receive({ type: "sessionDollarsInvalidated", blocked: false })
show()
receive({
  type: "cloudSessionDataLoaded",
  cloudSessionId: "ses-a",
  requestID: stale.requestID,
  scope: "cloud-scope",
  title: "Cloud",
  messages: [remote],
})
assert.ok(!includes("$"), "Cloud preview accepted an older request for the same id")
receive({
  type: "cloudSessionDataLoaded",
  cloudSessionId: "ses-a",
  requestID: preview().requestID,
  scope: "cloud-scope",
  title: "Cloud",
  messages: [remote],
})
assert.ok(includes("$58.21"), "an authenticated visible Cloud preview did not show its cost")
select("ses-a")
assert.ok(!includes("$"), "Cloud visibility survived a switch to local history")
show()
assert.ok(includes("$41.37") && !includes("$58.21"), "Cloud and local history reused one another's cost")

const now = Date.now
const timeout = globalThis.setTimeout
let clock = now()
let expire: (() => void) | undefined
Date.now = () => clock
globalThis.setTimeout = ((run: () => void, delay?: number) => {
  if (delay !== 1234) return timeout(run, delay)
  expire = run
  return timeout(() => undefined, 0)
}) as typeof setTimeout
try {
  receive({ type: "sessionDollarsInvalidated", local: true })
  show(last(), { status: "visible", expiresAt: clock + 1234 })
  assert.ok(includes("$41.37"), "a fresh leased decision did not display dollars")
  assert.ok(expire, "the UI did not schedule the expiration")
  clock += 1234
  expire()
  assert.ok(!includes("$") && includes("In 21"), "expiration left dollar values or removed tokens")
} finally {
  Date.now = now
  globalThis.setTimeout = timeout
}
dispose()
