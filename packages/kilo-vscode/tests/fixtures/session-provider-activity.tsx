import assert from "node:assert/strict"
import type { UiI18nParams } from "@kilocode/kilo-ui/context"
import { Window } from "happy-dom"
import { handleImportAndSend, type CloudSessionContext } from "../../src/kilo-provider/handlers/cloud-session"
import { parseMessageFiles } from "../../src/kilo-provider/message-files"
import type { ModelSelection, WebviewMessage } from "../../webview-ui/src/types/messages"

const window = new Window({ url: "http://localhost" })
Object.defineProperty(window, "origin", { value: window.location.origin })
const focused = { value: true }
Object.defineProperty(window.document, "hasFocus", { value: () => focused.value })
const sent: WebviewMessage[] = []
const api = {
  postMessage: (message: WebviewMessage) => {
    sent.push(message.type === "agentManager.updateFromBase" ? structuredClone(message) : message)
    if (message.type === "acknowledgeSession") {
      queueMicrotask(() => post({ ...message, type: "sessionAcknowledged" }))
    }
  },
  getState: () => undefined,
  setState: () => {},
}

Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  localStorage: window.localStorage,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLHeadElement: window.HTMLHeadElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  SVGElement: window.SVGElement,
  MutationObserver: window.MutationObserver,
  IntersectionObserver: window.IntersectionObserver,
  ResizeObserver: window.ResizeObserver,
  CustomEvent: window.CustomEvent,
  customElements: window.customElements,
  Event: window.Event,
  MessageEvent: window.MessageEvent,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  getComputedStyle: window.getComputedStyle.bind(window),
  acquireVsCodeApi: () => api,
})

const { render } = await import("solid-js/web")
const { For, Show, createEffect, createRoot, createSignal } = await import("solid-js")
const { unwrap } = await import("solid-js/store")
const { WorktreeItem } = await import("../../webview-ui/agent-manager/WorktreeItem")
const { SubagentPanel } = await import("../../webview-ui/agent-manager/SubagentPanel")
const { createSubagentController } = await import("../../webview-ui/agent-manager/subagent-tabs")
const { DragDropProvider, SortableProvider } = await import("@thisbeyond/solid-dnd")
const { renderTab } = await import("../../webview-ui/agent-manager/tab-rendering")
const { VSCodeProvider } = await import("../../webview-ui/src/context/vscode")
const { ServerProvider } = await import("../../webview-ui/src/context/server")
const { ConfigContext } = await import("../../webview-ui/src/context/config")
const { LanguageContext } = await import("../../webview-ui/src/context/language")
const { NotificationsProvider } = await import("../../webview-ui/src/context/notifications")
const { ProviderProvider } = await import("../../webview-ui/src/context/provider")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { SessionProvider, useSession, useSessionVisibility } = await import("../../webview-ui/src/context/session")
const { LocalTabsProvider, useLocalTabs } = await import("../../webview-ui/src/context/local-tabs")
const { createProjectRegistry } = await import("../../webview-ui/agent-manager/project/registry")
const { initialMessage } = await import("../../webview-ui/agent-manager/initial-message")
const { useBaseUpdate } = await import("../../webview-ui/agent-manager/update-from-base")
const { post } = await import("../../webview-ui/src/utils/webview-message")
const { terminal } = await import("../../webview-ui/src/context/session-outcome")
const { active: elapsed } = await import("../../webview-ui/src/context/session-timing")
const { PromptInput } = await import("../../webview-ui/src/components/chat/PromptInput")
const { QuestionDock } = await import("../../webview-ui/src/components/chat/QuestionDock")
const { IndexingProvider } = await import("../../webview-ui/src/context/indexing")
const { MemoryProvider } = await import("../../webview-ui/src/context/memory")
const { SpeechToTextModelsProvider } = await import("../../webview-ui/src/context/speech-to-text-models")
const { drafts, imageDrafts, reviewDrafts, browserDrafts, contextDrafts, savePromptDraft } = await import(
  "../../webview-ui/src/utils/draft-store"
)

const [settings, setSettings] = createSignal<{
  model?: string
  agent?: Record<string, { model?: string; variant?: string }>
}>({})
const config = {
  config: settings,
  globalConfig: () => ({}),
  globalDraft: () => ({}),
  projectConfig: () => ({}),
  collections: () => ({}),
  settings: () => ({}),
  shortcuts: () => ({ bindings: {}, selection: false }),
  features: () => ({ indexing: false, sandboxControls: false, backgroundSubagents: false }),
  loading: () => false,
  isDirty: () => false,
  saving: () => false,
  saveError: () => null,
  updateConfig: () => {},
  updateGlobalConfig: () => {},
  updateProjectConfig: () => {},
  updateSetting: () => {},
  applySetting: () => {},
  saveConfig: () => {},
  discardConfig: () => {},
}
const warnings: (UiI18nParams | undefined)[] = []
const language = {
  locale: () => "en",
  setLocale: () => {},
  userOverride: () => "",
  t: (key: string, params?: UiI18nParams) => {
    if (key === "dialog.model.selectedUnavailable") warnings.push(params)
    return key
  },
}

const ref = { value: undefined as ReturnType<typeof useSession> | undefined }
const update = { value: undefined as ReturnType<typeof useBaseUpdate> | undefined }
const menu = { value: undefined as ReturnType<typeof useBaseUpdate> | undefined }
const observed: (ModelSelection | null)[] = []
const [operation, setOperation] = createSignal(false)
const [run, setRun] = createSignal(false)
const [inspected, setInspected] = createSignal(["task-child", "task-grand"])
const [inspector, setInspector] = createSignal(false)
const [composer, setComposer] = createSignal(false)
const [questionVisible, setQuestionVisible] = createSignal(false)
const [active, setActive] = createSignal("task-child")
const [review, setReview] = createSignal(false)
const [sharing, setSharing] = createSignal(false)
const peer = { value: undefined as ReturnType<typeof useSession> | undefined }
const [tabbed, setTabbed] = createSignal(false)
const tabs = { value: undefined as ReturnType<typeof useLocalTabs> | undefined }
const Tabs = () => {
  tabs.value = useLocalTabs()
  return null
}
const Peer = () => {
  peer.value = useSession()
  return null
}
const Probe = () => {
  const session = useSession()
  useSessionVisibility(() => (review() ? undefined : session.currentSessionID()))
  ref.value = session
  update.value = useBaseUpdate(session)
  menu.value = useBaseUpdate()
  createEffect(() => observed.push(session.selected()))
  const ids = ["root", "background"]
  const deps = {
    terms: { activeId: () => undefined },
    REVIEW_TAB_ID: "review",
    tabIds: () => ids,
    kb: () => ({}),
    reviewActive: () => false,
    currentSessionID: session.currentSessionID,
    visibleTabId: session.currentSessionID,
    activePendingId: () => undefined,
    isPending: () => false,
    isPinned: () => false,
    togglePinned: () => {},
    activityFor: session.activityFor,
    stateLabel: (state: string) => state,
    tabLookup: () => new Map(ids.map((id) => [id, { id, title: id }])),
    adjacentHint: () => "",
  } as Parameters<typeof renderTab>[1]
  return (
    <DragDropProvider>
      <Show when={tabbed()}>
        <LocalTabsProvider>
          <Tabs />
        </LocalTabsProvider>
      </Show>
      <Show when={sharing()}>
        <SessionProvider>
          <Peer />
        </SessionProvider>
      </Show>
      <SortableProvider ids={ids}>
        <For each={ids}>{(id) => renderTab(id, deps)}</For>
      </SortableProvider>
      <WorktreeItem
        worktree={{
          id: "worktree",
          path: "/test/worktree",
          branch: "test",
          parentBranch: "main",
          createdAt: "2026-01-01T00:00:00.000Z",
        }}
        label="Recovery test"
        active
        pendingDelete={false}
        busy={operation()}
        activity={session.activityFor("root")}
        runStatus={run() ? { worktreeId: "worktree", state: "running" } : undefined}
        stale={false}
        sessions={1}
        grouped={false}
        groupStart={false}
        groupEnd={false}
        groupSize={0}
        renaming={false}
        renameValue=""
        closeKeybind=""
        openKeybind=""
        onClick={() => {}}
        onDelete={() => {}}
        onStartRename={() => {}}
        onRenameInput={() => {}}
        onCommitRename={() => {}}
        onCancelRename={() => {}}
        onRemoveStale={() => {}}
        onCopyPath={() => {}}
        onOpen={() => {}}
      />
      <Show when={inspector()}>
        <SubagentPanel
          tabs={() => inspected().map((id) => ({ id, title: id }))}
          active={active}
          visible={() => inspector() && inspected().length > 0}
          nextKeybind=""
          closeKeybind=""
          onSelect={setActive}
          onClose={() => {}}
          onCloseOthers={() => {}}
          onReorder={() => {}}
          onClosePanel={() => setInspector(false)}
        />
      </Show>
      <Show when={composer()}>
        <IndexingProvider>
          <MemoryProvider>
            <SpeechToTextModelsProvider>
              <PromptInput boxId="acceptance" />
            </SpeechToTextModelsProvider>
          </MemoryProvider>
        </IndexingProvider>
      </Show>
      <Show when={questionVisible() && session.questions().find((q) => q.id === "draft-retention")}>
        {(request) => <QuestionDock request={request()} />}
      </Show>
    </DragDropProvider>
  )
}
const host = document.createElement("div")
document.body.append(host)
const step = { value: 0 }
const failures: string[] = []

const dispose = render(
  () => (
    <VSCodeProvider>
      <DialogProvider>
        <ServerProvider>
          <ProviderProvider>
            <ConfigContext.Provider value={config as never}>
              <LanguageContext.Provider value={language as never}>
                <NotificationsProvider>
                  <SessionProvider>
                    <Probe />
                  </SessionProvider>
                </NotificationsProvider>
              </LanguageContext.Provider>
            </ConfigContext.Provider>
          </ProviderProvider>
        </ServerProvider>
      </DialogProvider>
    </VSCodeProvider>
  ),
  host,
)

const settle = async () => {
  await Promise.resolve()
  await window.happyDOM.waitUntilComplete()
}
const focus = async (value: boolean) => {
  focused.value = value
  window.dispatchEvent(new window.Event(value ? "focus" : "blur"))
  await settle()
  assert.deepEqual(
    sent.findLast((message) => message.type === "webviewFocusChanged"),
    {
      type: "webviewFocusChanged",
      focused: value,
    },
  )
}
const emit = async (data: { type: string; [key: string]: unknown }) => {
  post(structuredClone(data.type === "sessionTurnClosed" ? { eventID: crypto.randomUUID(), ...data } : data))
  await settle()
}
const state = (id: string) => {
  const value = ref.value
  assert(value)
  return value.activityFor(id)
}
const card = (expected: string) => {
  const icon = host.querySelector('[data-sidebar-id="worktree"] .am-wt-icon')
  assert(icon)
  assert.equal(icon.getAttribute("data-activity"), expected)
  assert.equal(!!icon.querySelector('[data-component="spinner"]'), expected === "busy" || expected === "retry")
}
const check = async (id: string, expected: string) => {
  await settle()
  step.value += 1
  const value = ref.value
  assert(value)
  const actual = state(id)
  if (id === "root") card(expected)
  const tab = host.querySelector(`[data-tab-id="${id}"] [data-activity]`)
  if (id === "root" || id === "background") {
    assert(tab, `Missing rendered tab for ${id}`)
    assert.equal(!!tab.querySelector('[data-component="spinner"]'), expected === "busy" || expected === "retry")
  }
  if (inspector() && (id === "task-child" || id === "task-grand")) {
    assert(tab, `Missing rendered subagent tab for ${id}`)
    assert.equal(
      !!tab.querySelector('[data-component="agent-avatar"]')?.getAttribute("data-status"),
      expected === "busy" || expected === "retry",
    )
  }
  if (tab && (id === "task-child" || id === "task-grand")) {
    assert.equal(tab.querySelector(".am-tab-icon")?.getAttribute("data-activity"), expected)
    assert.equal(!!tab.querySelector(".am-tab-icon")?.getAttribute("aria-label"), expected !== "idle")
    assert.equal(
      tab.querySelector('[role="tab"]')?.getAttribute("aria-label"),
      expected === "idle" ? id : `${id}: session.activity.${expected}`,
    )
  }
  if (tab && tab.getAttribute("data-activity") !== expected) {
    failures.push(
      `step ${step.value} ${id}: rendered tab expected ${expected}, got ${tab.getAttribute("data-activity")}`,
    )
  }
  if (actual !== expected) {
    failures.push(
      `step ${step.value} ${id}: expected ${expected}, got ${actual}, status=${value.status()}, close=${value.closeReason() ?? "none"}`,
    )
  }
}
const info = (id: string, parentID?: string) => ({
  id,
  ...(parentID ? { parentID } : {}),
  title: id,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
})
const task = (id: string, parentID: string, childID: string, nested: boolean) => ({
  type: "partUpdated",
  sessionID: parentID,
  messageID: `${parentID}-part-message`,
  part: {
    type: "tool",
    id,
    sessionID: parentID,
    messageID: `${parentID}-part-message`,
    tool: "task",
    state: { status: "running", input: {}, ...(nested ? { metadata: { sessionId: childID } } : {}) },
    ...(!nested ? { metadata: { sessionId: childID } } : {}),
  },
})

try {
  await settle()
  await emit({ type: "ready", serverInfo: { port: 1 } })
  await emit({
    type: "sessionsLoaded",
    sessions: [info("root"), info("background"), info("durable-child", "root"), info("durable-grand", "durable-child")],
  })

  const value = ref.value
  assert(value)
  {
    const request = {
      id: "draft-retention",
      sessionID: "root",
      tool: { messageID: "draft-message", callID: "draft-tool" },
      questions: [
        {
          question: "Choose checks",
          header: "Checks",
          options: [{ label: "Tests", description: "Run tests" }],
          multiple: true,
        },
      ],
    }
    const dock = () => host.querySelector<HTMLElement>('[data-component="question-dock"]')
    const input = () => dock()?.querySelector<HTMLInputElement>('[data-slot="custom-input"]')
    await emit({ type: "questionRequest", question: request })
    setQuestionVisible(true)
    await settle()
    dock()?.querySelector<HTMLButtonElement>('[data-slot="question-option"]')?.click()
    dock()?.querySelector<HTMLButtonElement>('[data-custom="true"]')?.click()
    const field = input()
    assert(field)
    field.value = "Inspect the integration logs"
    field.dispatchEvent(new window.Event("input", { bubbles: true }))
    assert.equal(dock()?.querySelector('[data-slot="question-option"]')?.getAttribute("data-picked"), "true")
    await focus(false)
    setQuestionVisible(false)
    await settle()
    assert.equal(dock(), null)
    await emit({ type: "questionRequest", question: request })
    await focus(true)
    setQuestionVisible(true)
    await settle()
    assert.equal(
      dock()?.querySelector('[data-slot="question-option"]')?.getAttribute("data-picked"),
      "true",
      "remount must retain selected options",
    )
    assert.equal(input()?.value, "Inspect the integration logs", "remount must retain unfinished custom text")
    const form = dock()?.querySelector<HTMLFormElement>('[data-slot="custom-input-form"]')
    assert(form)
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))
    dock()?.querySelector<HTMLButtonElement>('[data-slot="question-footer-actions"] button')?.click()
    const submit = dock()?.querySelector<HTMLButtonElement>('[data-slot="question-footer-actions"] button:last-child')
    assert(submit)
    submit.click()
    assert.deepEqual(
      sent.findLast((message) => message.type === "questionReply"),
      {
        type: "questionReply",
        requestID: request.id,
        sessionID: request.sessionID,
        answers: [["Tests", "Inspect the integration logs"]],
      },
    )
    await emit({ type: "questionResolved", requestID: request.id })
    assert.equal(dock(), null)
    await emit({ type: "questionRequest", question: request })
    await settle()
    assert.equal(
      dock()?.querySelector('[data-slot="question-option"]')?.getAttribute("data-picked"),
      "false",
      "resolved question must not retain a draft",
    )
    assert.equal(input(), null)
    await emit({ type: "questionResolved", requestID: request.id })
    setQuestionVisible(false)
    await settle()
  }
  {
    const original = Date.now
    const time = { now: 10_000 }
    Date.now = () => time.now
    const sid = "goal-timing"
    const goal = { text: "Finish the task", active: true, status: "active" as const }
    const error = { name: "UnknownError", data: { message: 'Command not found: "gaol".' } }
    try {
      await emit({ type: "sessionCreated", session: { ...info(sid), goal } })
      value.setCurrentSessionID(sid)
      await emit({ type: "sessionStatus", sessionID: sid, status: "busy" })
      const clock = structuredClone(unwrap(value.busyTiming()))
      assert.deepEqual(clock, { active: 0, since: 10_000 })
      time.now = 20_000
      for (const status of ["idle", "busy"] as const) {
        await emit({ type: "sessionStatus", sessionID: sid, status })
        assert.deepEqual(unwrap(value.busyTiming()), clock, `${status} preserves the goal clock`)
        assert.equal(elapsed(value.busyTiming()!, time.now), 10_000)
        const reason = value.closeReason()
        await emit({ type: "sessionError", eventID: status, sessionID: sid, error, phase: "admission" })
        assert.deepEqual(unwrap(value.messages().find((message) => message.sessionErrorID === status)?.error), error)
        assert.deepEqual(unwrap(value.busyTiming()), clock, `${status} admission error preserves the goal clock`)
        assert.equal(value.closeReason(), reason)
        assert.equal(value.activityFor(sid), status)
      }
      await emit({ type: "sessionStatus", sessionID: sid, status: "offline" })
      assert.deepEqual(unwrap(value.busyTiming()), { active: 10_000 }, "Offline keeps banked goal time")
      await emit({ type: "sessionStatus", sessionID: sid, status: "busy" })
      assert.equal(value.busyTiming()?.since, 20_000, "Reconnect resumes without resetting")
      time.now = 30_000
      await emit({
        type: "permissionRequest",
        permission: { id: "goal-permission", sessionID: sid, toolName: "bash", patterns: [], always: [], args: {} },
      })
      assert.equal(value.busyTiming()?.since, undefined, "Permission clears the running stretch")
      assert.equal(value.busyTiming()?.active, 20_000)
      time.now = 40_000
      await emit({ type: "permissionResolved", permissionID: "goal-permission" })
      assert.deepEqual(unwrap(value.busyTiming()), { active: 20_000, since: 40_000 })
      await emit({ type: "sessionStatus", sessionID: sid, status: "idle" })
      await emit({ type: "sessionUpdated", session: { id: sid, goal: { ...goal, active: false, status: "complete" } } })
      assert.equal(value.busyTiming(), undefined, "Goal completion stops the clock without a status event")
      await emit({ type: "sessionUpdated", session: { id: sid, goal } })
      assert.deepEqual(unwrap(value.busyTiming()), { active: 0, since: 40_000 })
      await emit({ type: "sessionStatus", sessionID: sid, status: "busy" })
      await emit({ type: "sessionError", sessionID: sid, error, phase: "execution" })
      assert.equal(value.busyTiming(), undefined, "Execution errors stop the goal clock")
      assert.equal(value.closeReason(), "error")
      await emit({ type: "sessionStatus", sessionID: sid, status: "idle" })
      assert.equal(value.busyTiming(), undefined, "Idle does not restart an errored goal")
      await emit({ type: "sessionUpdated", session: { id: sid, goal: null } })
      await emit({ type: "sessionStatus", sessionID: sid, status: "busy" })
      assert.deepEqual(unwrap(value.busyTiming()), { active: 0, since: 40_000 })
      await emit({ type: "sessionStatus", sessionID: sid, status: "idle" })
      assert.equal(value.busyTiming(), undefined, "Ordinary idle still clears turn timing")
      await emit({ type: "sessionDeleted", sessionID: sid })
    } finally {
      Date.now = original
    }
  }
  const auto = { providerID: "kilo", modelID: "kilo-auto/free" }
  const personal = { providerID: "kilo", modelID: "personal" }
  const first = { providerID: "kilo", modelID: "z-first" }
  const recommended = { providerID: "kilo", modelID: "a-recommended" }
  const external = { providerID: "openai", modelID: "external" }
  const choice = (actual: ModelSelection | null, expected: ModelSelection) => {
    assert.equal(actual?.providerID, expected.providerID)
    assert.equal(actual?.modelID, expected.modelID)
  }
  const writes = () => sent.filter((item) => item.type === "persistRecents")
  const requests = () =>
    sent.filter((item) => ["sendMessage", "sendCommand", "importAndSend", "compact"].includes(item.type))
  const catalog = async (
    organizationId: string | null,
    ids: string[],
    model?: string,
    ready = true,
    variants = ["low", "high"],
    policy?: { status: "active" } | { status: "unavailable"; reason: "update-required" },
  ) => {
    await emit({
      type: "providersLoaded",
      organizationId,
      ready,
      ...(policy ? { policy } : {}),
      providers: {
        kilo: {
          id: "kilo",
          name: "Kilo",
          models: Object.fromEntries(
            ids.map((id) => [
              id,
              { id, name: id, variants: Object.fromEntries(variants.map((variant) => [variant, {}])) },
            ]),
          ),
        },
        openai: { id: "openai", name: "OpenAI", models: { external: { id: "external", name: "External" } } },
      },
      connected: ["kilo", "openai"],
      defaults: model ? { kilo: model } : {},
      defaultSelection: auto,
      authMethods: {},
      authStates: {},
    })
  }

  assert.equal(value.selected(), null)
  value.sendMessage("initial pending")
  assert.equal(requests().length, 0)

  for (const variant of ["high", "", undefined]) {
    const id = `initial-${variant ?? "default"}`
    const request = initialMessage({
      type: "agentManager.sendInitialMessage",
      projectId: "background-project",
      sessionId: id,
      text: "Initial worktree prompt",
      providerID: "unloaded",
      modelID: "unloaded",
      agent: variant === undefined ? undefined : "ask",
      variant,
      files: [{ mime: "image/png", url: "data:image/png;base64,cHJvbXB0", filename: "prompt.png" }],
      browserFeedback: { version: 1, references: [{ id: "element", sessionId: id, selector: "button" }] },
    })
    assert(request)
    value.setCurrentSessionID("root")
    value.submit(request)
    const sent = requests().at(-1)
    assert(sent?.type === "sendMessage" && sent.messageID)
    assert.deepEqual(sent, { ...request, messageID: sent.messageID })
    assert.equal(value.currentSessionID(), "root")
    assert.equal(value.isSubmitting(id), true)
    const optimistic = unwrap(value.allMessages()[id]?.at(0))
    assert.equal(optimistic?.id, sent.messageID)
    const parts = structuredClone(unwrap(value.getParts(sent.messageID)))
    assert.equal(parts.length, 2)
    assert.equal(parts.find((part) => part.type === "text")?.text, request.text)
    assert.equal(parts.at(1)?.type, "file")

    await emit({ type: "messagesLoaded", sessionID: id, messages: [], mode: "replace" })
    assert.equal(value.allMessages()[id]?.at(0)?.id, sent.messageID)
    assert.deepEqual(structuredClone(unwrap(value.getParts(sent.messageID))), parts)
    if (variant === undefined) {
      await emit({ ...sent, type: "sendMessageFailed", error: "Test send failed" })
      assert.equal(value.allMessages()[id]?.length, 0)
      assert.equal(value.getParts(sent.messageID).length, 0)
      assert.equal(value.isSubmitting(id), false)
    } else {
      await emit({ type: "messageCreated", message: optimistic })
      assert.equal(value.allMessages()[id]?.length, 1)
      assert.deepEqual(structuredClone(unwrap(value.getParts(sent.messageID))), parts)
      for (const [index, part] of parts.entries()) {
        await emit({
          type: "partUpdated",
          sessionID: id,
          messageID: sent.messageID,
          part: { ...part, id: `${id}-part-${index}` },
        })
      }
      assert.deepEqual(
        value.getParts(sent.messageID).map((part) => part.id),
        [`${id}-part-0`, `${id}-part-1`],
      )
      const response = {
        id: `${id}-response`,
        sessionID: id,
        role: "assistant",
        parentID: sent.messageID,
        createdAt: info(id).createdAt,
        time: { created: 1, completed: 2 },
        finish: "tool-calls",
      }
      await emit({ type: "messagesLoaded", sessionID: id, messages: [optimistic, response] })
      assert.equal(value.isSubmitting(id), true)
      const completed =
        variant === "high"
          ? { ...response, finish: "stop" }
          : { ...response, finish: undefined, time: undefined, error: { name: "UnknownError" } }
      const history = { type: "messagesLoaded", sessionID: id, messages: [optimistic, completed], mode: "reconcile" }
      await emit(history)
      assert.equal(value.isSubmitting(id), false)
      value.submit({ ...request, text: "Queued follow-up" })
      const queued = requests().at(-1)
      assert(queued?.type === "sendMessage")
      await emit(history)
      assert.equal(value.isSubmitting(id), true)
      await emit({ ...queued, type: "sendMessageFailed", error: "Test send failed" })
      assert.equal(value.isSubmitting(id), false)
    }
    value.releaseSession(id)
  }
  value.setCurrentSessionID(undefined)
  await emit({ type: "agentsLoaded", agents: [{ name: "code" }, { name: "ask" }], defaultAgent: "code" })
  await emit({ type: "recentsLoaded", recents: [auto, first, external] })
  await catalog("org-a", [first.modelID, recommended.modelID, auto.modelID], recommended.modelID)
  choice(value.selected(), recommended)
  choice(value.selected("selection"), recommended)
  choice(value.modelForAgent("ask"), recommended)
  assert.deepEqual(writes(), [])

  observed.length = 0
  await catalog("org-b", [first.modelID, recommended.modelID, auto.modelID], first.modelID)
  choice(value.selected(), first)
  assert(observed.length > 0)
  assert(observed.every((selection) => selection?.modelID === first.modelID))
  for (const model of [undefined, "disallowed"]) {
    await catalog("org-a", [first.modelID, recommended.modelID], model)
    choice(value.selected(), first)
  }
  assert.deepEqual(writes(), [])

  await catalog(null, [auto.modelID, personal.modelID])
  choice(value.selected(), auto)
  value.selectModel(personal.providerID, personal.modelID)
  await settle()
  assert.equal(writes().length, 1)
  choice(value.selected(), personal)
  value.setSessionModel("selection", personal.providerID, personal.modelID)
  value.setCurrentSessionID("selection")
  const remembered = writes().slice()
  await catalog("org-a", [personal.modelID, first.modelID, recommended.modelID], recommended.modelID)
  choice(value.selected(), personal)
  choice(value.selected("selection"), personal)
  choice(value.modelForAgent("code"), recommended)
  await catalog(null, [auto.modelID, personal.modelID])
  choice(value.selected(), personal)
  choice(value.modelForAgent("code"), personal)
  assert.deepEqual(writes(), remembered)

  await emit({ type: "recentsLoaded", recents: [auto] })
  setSettings({ agent: { code: { model: "kilo/personal" } } })
  await settle()
  choice(value.modelForAgent("code"), personal)
  choice(value.selected("fresh"), personal)
  choice(value.selected(), personal)
  setSettings({})
  await settle()
  choice(value.modelForAgent("code"), auto)
  choice(value.selected(), personal)
  assert.deepEqual(writes(), remembered)

  await catalog("org-a", [personal.modelID, first.modelID, recommended.modelID], recommended.modelID)
  await emit({
    type: "messagesLoaded",
    sessionID: "history",
    messages: [
      {
        id: "history-message",
        sessionID: "history",
        role: "user",
        model: personal,
        createdAt: info("history").createdAt,
      },
    ],
  })
  choice(value.selected("history"), personal)
  await catalog(null, [auto.modelID, personal.modelID])
  choice(value.selected("history"), personal)
  assert.deepEqual(writes(), remembered)

  for (const pending of ["retained", "loading", "empty"]) {
    if (pending === "retained")
      await catalog("org-a", [personal.modelID, recommended.modelID], recommended.modelID, false)
    if (pending === "loading") await emit({ type: "providersLoading" })
    if (pending === "empty") await catalog("org-a", [], recommended.modelID)
    assert.equal(value.selected(), null)
    assert.equal(value.selected("selection"), null)
    assert.equal(value.modelForAgent("code"), null)
    const before = requests().length
    assert.equal(value.sendMessage("blocked"), false)
    assert.equal(value.sendMessage("blocked explicit", personal.providerID, personal.modelID), false)
    assert.equal(value.sendCommand("blocked", ""), false)
    value.compact()
    assert.equal(requests().length, before)
    assert.deepEqual(writes(), remembered)
  }

  value.setSessionModel("external", external.providerID, external.modelID)
  await emit({ type: "providersLoading" })
  choice(value.selected("external"), external)
  await catalog("org-a", [first.modelID, recommended.modelID], recommended.modelID)
  const before = requests().length
  value.sendMessage("invalid explicit", personal.providerID, personal.modelID)
  value.sendCommand("invalid", "", undefined, undefined, undefined, undefined, undefined, undefined, {
    model: "kilo/personal",
  })
  assert.equal(requests().length, before)
  assert.deepEqual(writes(), remembered)
  value.selectVariant(undefined, "selection")
  const captured = value.submission("selection")
  assert(captured)
  assert.deepEqual(captured.model, recommended)
  assert.equal(captured.variant, "")
  assert(update.value)
  update.value("worktree", "project", "selection")
  const updated = sent.at(-1)
  assert.deepEqual(updated, {
    type: "agentManager.updateFromBase",
    worktreeId: "worktree",
    projectId: "project",
    sessionId: "selection",
    ...captured,
  })
  assert.equal(value.sendMessage("effective model"), true)
  const message = requests().at(-1)
  assert(message?.type === "sendMessage")
  assert.equal(message.providerID, recommended.providerID)
  assert.equal(message.modelID, recommended.modelID)
  assert.equal(message.agent, captured.agent)
  assert.equal(message.variant, captured.variant)
  value.selectVariant("high", "selection")
  assert.equal(captured.variant, "")
  assert(updated?.type === "agentManager.updateFromBase")
  assert.equal(updated.variant, "")
  assert.equal(message.variant, "")
  update.value("worktree", "project", "selection")
  assert.deepEqual(sent.at(-1), { ...updated, variant: "high" })

  assert(menu.value)
  for (const send of [update.value, menu.value]) {
    for (const id of [undefined, "background"]) {
      send("other-worktree", "other-project", id)
      assert.deepEqual(sent.at(-1), {
        type: "agentManager.updateFromBase",
        worktreeId: "other-worktree",
        projectId: "other-project",
        sessionId: id,
      })
    }
  }
  menu.value("worktree", "project", "selection")
  assert.deepEqual(sent.at(-1), {
    type: "agentManager.updateFromBase",
    worktreeId: "worktree",
    projectId: "project",
    sessionId: "selection",
  })
  await emit({
    type: "messageCreated",
    message: {
      id: message.messageID,
      sessionID: "selection",
      role: "user",
      model: recommended,
      createdAt: info("selection").createdAt,
    },
  })
  await catalog(null, [auto.modelID, personal.modelID])
  choice(value.selected(), personal)
  update.value("worktree", "project", "selection")
  const live = sent.at(-1)
  assert(live?.type === "agentManager.updateFromBase" && live.model)
  choice(live.model, personal)
  await catalog("org-a", [first.modelID, recommended.modelID], recommended.modelID)
  await emit({ type: "sessionStatus", sessionID: "selection", status: "idle" })
  assert.equal(value.sendCommand("effective", ""), true)
  const command = requests().at(-1)
  assert(command?.type === "sendCommand")
  assert.equal(command.providerID, recommended.providerID)
  assert.equal(command.modelID, recommended.modelID)
  const settings = value.submission("selection")
  assert(settings)
  assert.equal(command.agent, settings.agent)
  assert.equal(command.variant, settings.variant)
  value.setCurrentSessionID("cloud:preview")
  assert.equal(value.sendMessage("cloud effective model"), true)
  const cloud = requests().at(-1)
  assert(cloud?.type === "importAndSend")
  assert.equal(cloud.providerID, recommended.providerID)
  assert.equal(cloud.modelID, recommended.modelID)
  assert.equal(value.sendCommand("cloud", ""), true)
  const imported = requests().at(-1)
  assert(imported?.type === "importAndSend")
  assert.equal(imported.providerID, recommended.providerID)
  assert.equal(imported.modelID, recommended.modelID)
  await catalog("org-a", [])
  const blocked = requests().length
  assert.equal(value.sendMessage("cloud unavailable"), false)
  assert.equal(value.sendCommand("cloud", "unavailable"), false)
  assert.equal(requests().length, blocked)
  await catalog("org-a", [first.modelID, recommended.modelID], recommended.modelID)
  assert.deepEqual(writes(), remembered)

  value.setCurrentSessionID(undefined)
  // The composer keeps its own pick; config edits apply to scopes without picks.
  await catalog(null, [auto.modelID, personal.modelID, first.modelID])
  choice(value.selected(), personal)
  setSettings({ agent: { code: { model: "kilo/z-first" } } })
  await settle()
  choice(value.selected(), personal)
  choice(value.selected("fresh"), first)
  setSettings({})
  await settle()
  choice(value.selected("fresh"), auto)
  assert.deepEqual(writes(), remembered)

  // Mode switches re-resolve per agent; each agent keeps its own pick in the scope.
  await catalog("org-a", [personal.modelID, first.modelID, recommended.modelID], recommended.modelID)
  setSettings({ agent: { ask: { model: "kilo/z-first", variant: "low" } } })
  for (const effort of ["high", ""]) {
    for (const scope of [`selection-${effort}`, `pending:${effort}`, `sidebar-pending:${effort}`]) {
      value.setSessionAgent(scope, "code")
      value.setSessionModel(scope, personal.providerID, personal.modelID)
      value.selectVariant(effort, scope)
      const before = writes().length
      value.selectAgent("ask", scope)
      await settle()
      assert.deepEqual(value.submission(scope), { model: first, variant: "low", agent: "ask" })
      value.selectAgent("code", scope)
      await settle()
      assert.deepEqual(value.submission(scope), { model: personal, variant: effort, agent: "code" })
      assert.equal(writes().length, before, "Switching mode must not push recents")
      await emit({ type: "providersLoading" })
      value.selectAgent("code", scope)
      await catalog("org-a", [personal.modelID, first.modelID, recommended.modelID], recommended.modelID)
      assert.deepEqual(value.submission(scope), { model: personal, variant: effort, agent: "code" })
    }
  }
  setSettings({
    agent: { code: { model: "kilo/personal", variant: "high" }, ask: { model: "kilo/z-first", variant: "low" } },
  })
  value.setSessionAgent("inherited-mode", "code")
  await emit({ type: "messagesLoaded", sessionID: "inherited-mode", messages: [] })
  assert.deepEqual(value.submission("inherited-mode"), { model: personal, variant: "high", agent: "code" })
  value.selectAgent("ask", "inherited-mode")
  assert.deepEqual(value.submission("inherited-mode"), { model: first, variant: "low", agent: "ask" })
  setSettings({})

  const snapshot = (scope?: string) =>
    JSON.stringify({
      session: value.currentSessionID(),
      draft: value.draftSessionID(),
      agent: value.selectedAgent(scope),
      model: value.selected(scope),
      variant: value.currentVariant(scope),
      foreground: [value.selectedAgent(), value.selected(), value.currentVariant()],
      modes: ["code", "ask"].map((name) => [
        value.modelForAgent(name),
        value.variantForAgent(name, value.modelForAgent(name)),
      ]),
      recents: value.recentModels(),
      usage: value.modelUsageHistory(),
      sessions: value.sessions(),
      messages: value.allMessages(),
      submitting: value.submitting(),
      cleared: value.userClearedSession(),
    })
  await catalog("org-a", [personal.modelID, first.modelID, recommended.modelID], recommended.modelID)
  value.selectAgent("ask")
  value.selectVariant("high")
  for (const scope of [undefined, "ses_command", "ses_background-command", "command-draft"]) {
    value.setCurrentSessionID(undefined)
    value.selectAgent("code")
    value.selectVariant("low")
    if (scope) {
      value.setSessionAgent(scope, "code")
      value.setSessionModel(scope, personal.providerID, personal.modelID)
      value.selectVariant("low", scope)
    }
    value.setCurrentSessionID(
      scope === "ses_background-command" ? "selection" : scope === "command-draft" ? undefined : scope,
    )
    value.setDraftSessionID(scope === "command-draft" ? scope : undefined)
    await settle()
    const initial = snapshot(scope)
    for (const reason of ["retained", "loading", "empty", "invalid", "malformed"]) {
      if (reason === "retained")
        await catalog("org-a", [personal.modelID, first.modelID, recommended.modelID], recommended.modelID, false)
      if (reason === "loading") await emit({ type: "providersLoading" })
      if (reason === "empty") await catalog("org-a", [])
      const before = snapshot(scope)
      const count = sent.length
      assert.equal(
        value.sendCommand(
          "review-test",
          "preserve selection",
          personal.providerID,
          personal.modelID,
          undefined,
          scope === "command-draft" ? scope : undefined,
          undefined,
          scope === "command-draft" ? null : scope,
          {
            agent: "ask",
            model: reason === "invalid" ? "kilo/unavailable" : reason === "malformed" ? "invalid" : undefined,
            variant: "high",
          },
        ),
        false,
        `${scope ?? "new"}: ${reason}`,
      )
      await settle()
      assert.equal(snapshot(scope), before, `${scope ?? "new"}: ${reason} mutated selection`)
      assert.deepEqual(sent.slice(count), [], "Rejected commands must not persist, seed, or send")
      await catalog("org-a", [personal.modelID, first.modelID, recommended.modelID], recommended.modelID)
      assert.equal(snapshot(scope), initial, "Restoring the catalog must restore the untouched model and variant")
    }
  }

  for (const configured of [false, true]) {
    const scope = `ses_command-${configured ? "configured" : "recommended"}`
    setSettings(configured ? { agent: { ask: { model: "kilo/z-first", variant: "low" } } } : {})
    value.setCurrentSessionID(scope)
    value.setSessionAgent(scope, "code")
    value.setSessionModel(scope, personal.providerID, personal.modelID)
    value.setSessionVariant(scope, personal.providerID, personal.modelID, "high")
    await settle()
    assert.deepEqual(value.submission(scope), { model: personal, variant: "high", agent: "code" })
    assert.equal(
      value.sendCommand(
        "review-test",
        "agent model",
        personal.providerID,
        personal.modelID,
        undefined,
        undefined,
        undefined,
        undefined,
        { agent: "ask" },
      ),
      true,
    )
    const request = requests().at(-1)
    assert(request?.type === "sendCommand")
    assert.equal(request.sessionID, scope)
    assert.equal(request.agent, "ask")
    assert.equal(request.modelID, configured ? first.modelID : recommended.modelID)
    assert.equal(request.variant, configured ? "low" : "high")
    assert.equal(value.selectedAgent(scope), "ask")
    choice(value.selected(scope), configured ? first : recommended)
  }
  setSettings({})
  await catalog(null, [auto.modelID, personal.modelID, first.modelID, recommended.modelID])
  value.setCurrentSessionID(undefined)
  value.selectAgent("ask")
  await settle()
  value.selectAgent("code")
  await settle()
  setSettings({
    agent: { code: { model: "kilo/z-first", variant: "high" }, ask: { model: "kilo/a-recommended", variant: "low" } },
  })
  await emit({ type: "variantsLoaded", variants: { "agent/code/kilo/z-first": "high" } })
  value.setCurrentSessionID("ses_command-cached")
  value.setSessionAgent("ses_command-cached", "code")
  await emit({ type: "messagesLoaded", sessionID: "ses_command-cached", messages: [] })
  await settle()
  assert.deepEqual(value.submission("ses_command-cached"), { model: first, variant: "high", agent: "code" })
  assert.equal(
    value.sendCommand(
      "review-test",
      "configured mode",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { agent: "ask" },
    ),
    true,
  )
  const configured = requests().at(-1)
  assert(configured?.type === "sendCommand")
  assert.equal(configured.modelID, recommended.modelID)
  assert.equal(configured.variant, "low")
  assert.deepEqual(value.submission("ses_command-cached"), { model: recommended, variant: "low", agent: "ask" })

  assert.equal(
    value.sendCommand(
      "review-test",
      "default effort",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { variant: "" },
    ),
    true,
  )
  const commandDefault = sent.findLast((item) => item.type === "sendCommand")
  assert(commandDefault)
  assert.equal(commandDefault.variant, "")
  assert.equal(value.currentVariant("ses_command-cached"), undefined)

  setSettings({})
  await catalog("org-a", [personal.modelID, first.modelID, recommended.modelID], recommended.modelID)
  await emit({ type: "variantsLoaded", variants: { "agent/ask/kilo/z-first": "high" } })
  value.setCurrentSessionID(undefined)
  value.selectAgent("ask")
  choice(value.selected(), recommended)
  assert.equal(value.variantForAgent("ask", first), "high")
  value.setCurrentSessionID("selection")
  assert.equal(
    value.sendCommand(
      "review-test",
      "pending agent",
      personal.providerID,
      personal.modelID,
      undefined,
      undefined,
      undefined,
      null,
      { variant: "high" },
    ),
    true,
  )
  const pending = requests().at(-1)
  assert(pending?.type === "sendCommand")
  assert(pending.draftID)
  assert.equal(pending.sessionID, undefined)
  assert.equal(pending.agent, "ask")
  assert.equal(pending.modelID, recommended.modelID)
  assert.equal(pending.variant, "high")
  assert.equal(value.selectedAgent(pending.draftID), "ask")
  choice(value.selected(pending.draftID), recommended)
  assert.equal(value.currentVariant(pending.draftID), "high")
  assert.equal(value.variantForAgent("ask", first), "high")
  const persisted = sent.length
  assert.equal(
    value.sendCommand(
      "review-test",
      "explicit model",
      first.providerID,
      first.modelID,
      undefined,
      undefined,
      undefined,
      null,
      { agent: "ask", model: "kilo/personal", variant: "high" },
    ),
    true,
  )
  const accepted = requests().at(-1)
  assert(accepted?.type === "sendCommand")
  assert.equal(accepted.sessionID, undefined)
  assert(accepted.draftID)
  assert.equal(accepted.agent, "ask")
  assert.equal(accepted.modelID, personal.modelID)
  assert.equal(accepted.variant, "high")
  assert.equal(value.currentSessionID(), "selection")
  assert.equal(value.draftSessionID(), accepted.draftID)
  choice(value.selected(accepted.draftID), personal)
  assert.equal(value.selectedAgent(accepted.draftID), "ask")
  assert.equal(value.currentVariant(accepted.draftID), "high")
  choice(value.modelForAgent("ask"), recommended)
  // Explicit picks push recents but never persist a shared per-agent model.
  assert.equal(
    sent.slice(persisted).some((message) => message.type === "persistRecents"),
    true,
  )
  await emit({ type: "sessionCreated", session: info("ses_command-promoted"), draftID: accepted.draftID })
  assert.equal(Object.hasOwn(value.allMessages(), accepted.draftID), false)
  assert(value.allMessages()["ses_command-promoted"]?.some((message) => message.id === accepted.messageID))
  choice(value.selected("ses_command-promoted"), personal)
  assert.equal(value.selectedAgent("ses_command-promoted"), "ask")
  assert.equal(value.currentVariant("ses_command-promoted"), "high")
  assert(
    sent
      .slice(persisted)
      .some(
        (message) =>
          message.type === "persistVariant" &&
          message.key === "session/ses_command-promoted/kilo/personal" &&
          message.value === "high",
      ),
  )
  assert.equal(
    value.sendCommand(
      "review-test",
      "scoped draft",
      first.providerID,
      first.modelID,
      undefined,
      "command-draft",
      undefined,
      null,
    ),
    true,
  )
  const scoped = requests().at(-1)
  assert(scoped?.type === "sendCommand")
  assert.equal(scoped.draftID, "command-draft")
  assert.equal(scoped.agent, "code")
  assert.equal(scoped.modelID, personal.modelID)
  assert.equal(scoped.variant, "low")
  assert.equal(value.currentSessionID(), "ses_command-promoted")
  value.setDraftSessionID(undefined)

  {
    value.clearCurrentSession()
    value.selectAgent("ask")
    assert.equal(value.selectedAgent(), "ask")
    choice(value.selected(), recommended)
    const usage = JSON.stringify(value.modelUsageHistory())
    const recent = JSON.stringify(value.recentModels())
    const start = sent.length
    assert.equal(value.sendCommand("goal", ""), true)
    const command = sent.at(-1)
    assert(command?.type === "sendCommand")
    assert(command.draftID)
    assert.equal(command.sessionID, undefined)
    assert.equal(command.providerID, undefined)
    assert.equal(command.modelID, undefined)
    assert.equal(command.agent, undefined)
    assert.equal(command.variant, undefined)
    assert.deepEqual(
      sent.slice(start).map((message) => message.type),
      ["sendCommand"],
    )
    assert.deepEqual(unwrap(value.allMessages()[command.draftID]), [])
    await emit({ type: "sessionCreated", session: info("ses_goal-draft"), draftID: command.draftID })
    assert.equal(
      Object.hasOwn(value.allMessages(), command.draftID),
      false,
      "Promotion must remove empty goal draft caches",
    )
    assert.equal(value.currentSessionID(), "ses_goal-draft")
    assert.equal(value.selectedAgent(), "ask")
    choice(value.selected(), recommended)
    await emit({ type: "sessionCommandCompleted", messageID: command.messageID })
    assert.equal(value.submitting(), false)
    assert.equal(JSON.stringify(value.modelUsageHistory()), usage)
    assert.equal(JSON.stringify(value.recentModels()), recent)
    assert.equal(
      sent.slice(start).some((message) => message.type === "recordModelUsage"),
      false,
    )
    value.setDraftSessionID(undefined)
  }

  const key = "acceptance:session:composer"
  const image = { id: "image", filename: "image.png", mime: "image/png", dataUrl: "data:image/png;base64,cGl4ZWw=" }
  const input = () => {
    const element = host.querySelector<HTMLTextAreaElement>("textarea.prompt-input")
    assert(element)
    return element
  }
  const seed = async (text: string, sid = "composer") => {
    setComposer(false)
    await settle()
    value.setCurrentSessionID(sid)
    await emit({ type: "sessionStatus", sessionID: sid, status: "idle" })
    savePromptDraft(`acceptance:session:${sid}`, text, [], [image])
    setComposer(true)
    await settle()
    await emit({
      type: "commandsLoaded",
      commands: [
        { name: "review-test", description: "Test command", hints: [] },
        { name: "unavailable-test", description: "Unavailable command", hints: [], model: "kilo/unavailable" },
      ],
    })
    assert.equal(input().value, text)
  }
  const submit = (enter: boolean) => {
    if (enter) {
      input().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      return
    }
    const button = host.querySelector<HTMLButtonElement>(
      '[aria-label="prompt.action.send"], [aria-label="prompt.goal.start"]',
    )
    assert(button)
    button.click()
  }
  const retained = (text: string, count: number) => {
    assert.equal(requests().length, count)
    assert.equal(input().value, text)
    assert.equal(drafts.get(key), text)
    assert.deepEqual(imageDrafts.get(key), [image])
    assert(host.querySelector('img[src="data:image/png;base64,cGl4ZWw="]'))
  }
  for (const text of ["preserve this draft", "/review-test preserve this draft"]) {
    for (const empty of [false, true]) {
      await seed(text)
      if (empty) await catalog("org-a", [])
      if (!empty) await emit({ type: "providersLoading" })
      const count = requests().length
      const notices = value.transientErrors("composer")
      const send = host.querySelector<HTMLButtonElement>('[aria-label="prompt.action.send"]')
      assert(send)
      assert.equal(send.disabled, !empty, "provider reload must block send before the catalog is ready")
      submit(empty)
      await settle()
      retained(text, count)
      if (!empty) assert.deepEqual(value.transientErrors("composer"), notices)
    }
    await catalog("org-a", [recommended.modelID], recommended.modelID)
    const count = requests().length
    submit(false)
    await settle()
    assert.equal(requests().length, count + 1)
    const request = requests().at(-1)
    assert(request?.type === (text.startsWith("/") ? "sendCommand" : "sendMessage"))
    assert.deepEqual(request.files, [{ mime: image.mime, url: image.dataUrl, filename: image.filename }])
    assert.equal(input().value, "")
    assert.equal(drafts.has(key), false)
    assert.equal(imageDrafts.has(key), false)
    assert.equal(host.querySelector('img[src="data:image/png;base64,cGl4ZWw="]'), null)
  }
  await catalog("org-a", [recommended.modelID], recommended.modelID)
  await seed("policy refusal probe", "policy-session")
  const policyStart = requests().length
  submit(false)
  await settle()
  assert.equal(requests().length, policyStart + 1)
  const policyRequest = requests().at(-1)
  assert(policyRequest?.type === "sendMessage")
  const updateMessage = "Update Kilo to use this organization's permission policy."
  const policyNotices = () => value.transientErrors("policy-session").filter((notice) => notice.kind === "policy")
  assert.equal(policyNotices().length, 0)
  await emit({
    type: "sendMessageFailed",
    sessionID: "policy-session",
    messageID: policyRequest.messageID,
    error: updateMessage,
    reason: "policy_update_required",
  })
  assert.equal(policyNotices().length, 1)
  assert.equal(policyNotices()[0]?.reason, "policy_update_required")
  assert.equal(policyNotices()[0]?.message, updateMessage)
  await catalog("org-a", [recommended.modelID], recommended.modelID, true, ["low", "high"], {
    status: "unavailable",
    reason: "update-required",
  })
  assert.equal(policyNotices().length, 1)
  await catalog("org-a", [recommended.modelID], recommended.modelID, true, ["low", "high"], { status: "active" })
  assert.equal(policyNotices().length, 0)

  await seed("provider loading trigger probe", "trigger-loading")
  value.setSessionModel("trigger-loading", external.providerID, external.modelID)
  await emit({ type: "providersLoading" })
  const triggerCount = requests().length
  const triggerNotices = value.transientErrors("trigger-loading")
  await emit({ type: "triggerTask", text: "Trigger while providers load" })
  assert.equal(requests().length, triggerCount)
  assert.deepEqual(value.transientErrors("trigger-loading"), triggerNotices)

  await seed("external provider ready probe", "external-ready")
  value.setSessionModel("external-ready", external.providerID, external.modelID)
  await catalog(null, [auto.modelID], undefined, false)
  const externalSend = host.querySelector<HTMLButtonElement>('[aria-label="prompt.action.send"]')
  assert(externalSend)
  assert.equal(
    externalSend.disabled,
    false,
    "external provider sends remain available when Kilo auth context is unavailable",
  )
  const externalCount = requests().length
  submit(true)
  await settle()
  assert.equal(requests().length, externalCount + 1)
  const externalRequest = requests().at(-1)
  assert(externalRequest?.type === "sendMessage")
  assert.equal(externalRequest.providerID, external.providerID)
  assert.equal(externalRequest.modelID, external.modelID)

  await seed("external trigger probe", "external-trigger")
  value.setSessionModel("external-trigger", external.providerID, external.modelID)
  const externalTriggerCount = requests().length
  await emit({ type: "triggerTask", text: "Trigger with external provider" })
  assert.equal(requests().length, externalTriggerCount + 1)
  const externalTrigger = requests().at(-1)
  assert(externalTrigger?.type === "sendMessage")
  assert.equal(externalTrigger.text, "Trigger with external provider")
  assert.equal(externalTrigger.providerID, external.providerID)
  assert.equal(externalTrigger.modelID, external.modelID)

  await seed("/unavailable-test preserve command")
  const rejected = requests().length
  submit(false)
  await settle()
  retained("/unavailable-test preserve command", rejected)

  for (const text of ["prepare @terminal", "/review-test prepare @terminal"]) {
    await catalog("org-a", [recommended.modelID], recommended.modelID)
    await seed(text)
    const count = requests().length
    const start = sent.length
    submit(true)
    const request = sent.slice(start).find((message) => message.type === "requestTerminalContext")
    assert(request?.type === "requestTerminalContext")
    await emit({ type: "providersLoading" })
    await emit({ type: "terminalContextResult", requestId: request.requestId, content: "terminal output" })
    retained(text, count)
  }
  await catalog("org-a", [recommended.modelID], recommended.modelID)
  for (const sid of ["composer", "cloud:preview"]) {
    await seed("/goal", sid)
    submit(false)
    await settle()
    assert(host.querySelector(".prompt-goal-header"))
    const text = "Fix the failing tests"
    input().value = text
    input().dispatchEvent(new window.Event("input", { bubbles: true }))
    await settle()
    const scope = `acceptance:session:${sid}`
    for (const success of [false, true]) {
      const button = host.querySelector<HTMLButtonElement>('[aria-label="prompt.goal.start"]')
      assert(button)
      assert.equal(button.getAttribute("aria-disabled"), "false")
      const count = requests().length
      const messages = value.messages().length
      button.click()
      await settle()
      assert.equal(requests().length, count + 1)
      const request = requests().at(-1)
      assert(request?.type === (sid.startsWith("cloud:") ? "importAndSend" : "sendCommand"))
      assert.equal(request.command, "goal")
      assert.equal(request.type === "sendCommand" ? request.arguments : request.commandArgs, `-- ${text}`)
      assert.equal(request.modelID, recommended.modelID)
      assert.deepEqual(request.files, [{ mime: image.mime, url: image.dataUrl, filename: image.filename }])
      assert.equal(value.messages().length, messages, "Goal sends must not add optimistic chat messages")
      assert.equal(input().value, text, "Keep the Goal draft until its acknowledgement")
      assert.equal(button.getAttribute("aria-disabled"), "true")
      assert.equal(input().readOnly, true)
      assert.equal(input().getAttribute("aria-disabled"), "true")
      input().value = "Rejected pending edit"
      input().dispatchEvent(new window.Event("input", { bubbles: true }))
      for (const key of ["ArrowUp", "ArrowDown", "Backspace", "Tab", "Enter"]) {
        input().setSelectionRange(0, 0)
        input().dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }))
      }
      const clipboard = new window.DataTransfer()
      clipboard.items.add(new window.File(["image"], "extra.png", { type: "image/png" }))
      const paste = new window.ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard })
      input().dispatchEvent(paste)
      assert.equal(paste.defaultPrevented, true)
      const transfer = new window.DataTransfer()
      transfer.setData("application/vnd.code.uri-list", "file:///test/extra.txt")
      const drop = new window.DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer })
      input().dispatchEvent(drop)
      assert.equal(drop.defaultPrevented, true)
      const remove = host.querySelector<HTMLButtonElement>(".image-attachment-remove")
      assert(remove?.disabled)
      remove.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
      await settle()
      assert.equal(input().value, text)
      assert.equal(requests().length, count + 1)
      assert.deepEqual(imageDrafts.get(scope), [image])
      assert(host.querySelector(`img[src="${image.dataUrl}"]`))
      await emit({ type: "sessionCommandCompleted", messageID: "unrelated-command" })
      assert.equal(button.getAttribute("aria-disabled"), "true")
      await emit(
        success
          ? { type: "sessionCommandCompleted", messageID: request.messageID }
          : { type: "sendMessageFailed", sessionID: sid, messageID: request.messageID, error: "Goal rejected" },
      )
      assert.equal(input().value, success ? "" : text)
      assert.equal(input().readOnly, false)
      assert.equal(!!host.querySelector(".prompt-goal-header"), !success)
      assert.equal(drafts.has(scope), !success)
      assert.equal(imageDrafts.has(scope), !success)
      assert.equal(value.submitting(), false)
    }
  }
  {
    await seed("Continue from the cloud preview", "cloud:preview")
    submit(false)
    await settle()
    const request = requests().at(-1)
    assert(request?.type === "importAndSend")
    assert.equal(input().value, "")
    let imports = 0
    const client = {
      kilo: {
        cloud: {
          session: {
            import: async () => {
              imports++
              return { error: { error: "unavailable" }, response: { status: 503 } }
            },
          },
        },
      },
    } as unknown as CloudSessionContext["client"]
    await handleImportAndSend(
      {
        client,
        current: () => true,
        currentSession: null,
        trackedSessionIds: new Set(),
        connectionService: { recordMessageSessionId: () => {} },
        postMessage: (message) => post(structuredClone(message)),
        getWorkspaceDirectory: () => "/test",
        gatherEditorContext: async () => ({}),
      },
      request.cloudSessionId,
      request.text,
      request.messageID,
      request.providerID,
      request.modelID,
      request.agent,
      request.variant,
      parseMessageFiles(request.files),
    )
    await settle()
    assert.equal(imports, 1)
    assert.equal(value.currentSessionID(), "cloud:preview")
    assert.equal(input().value, "Continue from the cloud preview")
    assert(host.querySelector(`img[src="${image.dataUrl}"]`))
  }
  {
    await seed("Continue after switching away", "cloud:preview")
    submit(false)
    await settle()
    const request = requests().at(-1)
    assert(request?.type === "importAndSend")
    savePromptDraft("acceptance:session:other-composer", "Other conversation draft", [], [])
    value.setCurrentSessionID("other-composer")
    await settle()
    assert.equal(input().value, "Other conversation draft")
    await emit({
      type: "sendMessageFailed",
      error: "The account or workspace changed. Your message was not sent.",
      text: request.text,
      sessionID: "cloud:preview",
      messageID: request.messageID,
      files: request.files,
    })
    assert.equal(input().value, "Other conversation draft")
    assert.equal(drafts.get("acceptance:session:cloud:preview"), "Continue after switching away")
    assert.deepEqual(
      imageDrafts.get("acceptance:session:cloud:preview")?.map((item) => item.dataUrl),
      [image.dataUrl],
    )
    value.setCurrentSessionID("cloud:preview")
    await settle()
    assert.equal(input().value, "Continue after switching away")
  }
  {
    await seed("Late failure must not win", "cloud:preview")
    submit(false)
    await settle()
    const request = requests().at(-1)
    assert(request?.type === "importAndSend")
    value.setCurrentSessionID("other-composer")
    await settle()
    const cloudKey = "acceptance:session:cloud:preview"
    const failure = {
      type: "sendMessageFailed",
      error: "The account or workspace changed. Your message was not sent.",
      text: request.text,
      sessionID: "cloud:preview",
      messageID: request.messageID,
      files: request.files,
    }
    savePromptDraft(cloudKey, "Newer cloud draft", [], [])
    await emit(failure)
    assert.equal(drafts.get(cloudKey), "Newer cloud draft")
    assert.equal(imageDrafts.get(cloudKey)?.length ?? 0, 0)

    const context = { id: "context", filePath: "/test/file.ts", startLine: 1, endLine: 2, text: "const kept = true" }
    savePromptDraft(cloudKey, "", [], [], 0, [], [context])
    assert.deepEqual(contextDrafts.get(cloudKey), [context])
    await emit(failure)
    assert.equal(drafts.get(cloudKey) ?? "", "")
    assert.deepEqual(contextDrafts.get(cloudKey), [context])
    assert.equal(imageDrafts.get(cloudKey)?.length ?? 0, 0)
  }
  for (const success of [false, true]) {
    for (const cancel of ["button", "escape"] as const) {
      await seed("/goal")
      submit(false)
      await settle()
      input().value = "Retain this objective"
      input().dispatchEvent(new window.Event("input", { bubbles: true }))
      submit(false)
      await settle()
      const request = requests().at(-1)
      assert(request?.type === "sendCommand")
      assert.equal(input().readOnly, true)
      if (cancel === "escape")
        input().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      if (cancel === "button") host.querySelector<HTMLButtonElement>(".prompt-goal-header button")!.click()
      await settle()
      assert.equal(host.querySelector(".prompt-goal-header"), null)
      assert.equal(input().readOnly, false)
      assert.equal(input().getAttribute("aria-disabled"), "false")
      assert.equal(input().value, "Retain this objective")
      // Cancel must preserve even an unchanged draft when the accepted command later succeeds.
      if (!success) {
        input().value += " with a new edit"
        input().dispatchEvent(new window.Event("input", { bubbles: true }))
      }
      const draft = input().value
      await emit(
        success
          ? { type: "sessionCommandCompleted", messageID: request.messageID }
          : { type: "sendMessageFailed", sessionID: "composer", messageID: request.messageID, error: "Rejected" },
      )
      assert.equal(input().value, draft)
      value.setCurrentSessionID("other-composer")
      await settle()
      assert.equal(drafts.get(key), draft)
      assert.deepEqual(imageDrafts.get(key), [image])
      value.setCurrentSessionID("composer")
      await settle()
      assert.equal(input().value, draft)
    }
  }
  for (const success of [false, true]) {
    await seed("/goal")
    submit(false)
    await settle()
    input().value = "Original session objective"
    input().dispatchEvent(new window.Event("input", { bubbles: true }))
    submit(false)
    await settle()
    const request = requests().at(-1)
    assert(request?.type === "sendCommand")
    await emit({ type: "appendChatBoxMessage", text: "New context from the editor" })
    assert.equal(input().value, "Original session objective", "Host mutations must wait for admission")
    savePromptDraft("acceptance:session:other-composer", "Other session draft", [], [{ ...image, id: "other" }])
    value.setCurrentSessionID("other-composer")
    await settle()
    assert.equal(input().readOnly, false)
    assert.equal(input().value, "Other session draft")
    input().value += " edited"
    input().dispatchEvent(new window.Event("input", { bubbles: true }))
    await emit(
      success
        ? { type: "sessionCommandCompleted", messageID: request.messageID }
        : { type: "sendMessageFailed", sessionID: "composer", messageID: request.messageID, error: "Rejected" },
    )
    assert.equal(input().value, "Other session draft edited")
    assert.deepEqual(imageDrafts.get("acceptance:session:other-composer"), [{ ...image, id: "other" }])
    value.setCurrentSessionID("composer")
    await settle()
    assert.equal(
      input().value,
      success ? "New context from the editor" : "Original session objective\n\nNew context from the editor",
    )
    assert.equal(input().readOnly, false)
    assert.equal(imageDrafts.has(key), !success)
  }
  {
    await seed("/goal")
    submit(false)
    await settle()
    const comment = { id: "goal-review", file: "test.ts", line: 1, side: "additions", comment: "Keep this review" }
    const browser = { id: "goal-browser", sessionId: "composer", selector: "button" }
    await emit({ type: "setChatBoxMessage", text: "Retain attachments", review: [comment], browser: [browser] })
    submit(false)
    await settle()
    assert.equal(input().readOnly, true)
    const buttons = host.querySelectorAll<HTMLButtonElement>(
      ".prompt-review-row-remove, .prompt-review-comments-header [data-component=button]",
    )
    assert.equal(buttons.length, 4)
    buttons.forEach((button) => button.click())
    assert.equal(host.querySelectorAll(".prompt-review-row").length, 2)
    await emit({ type: "appendReviewComments", sessionID: "composer", comments: [{ ...comment, id: "later-review" }] })
    await emit({
      type: "appendChatBoxMessage",
      text: "",
      browser: { ...browser, id: "later-browser", selector: "#later" },
    })
    await emit({ type: "appendChatBoxMessage", text: "Retain delayed editor text" })
    assert.equal(input().value, "Retain attachments")
    assert.equal(host.querySelectorAll(".prompt-review-row").length, 2)
    setComposer(false)
    await settle()
    assert.equal(drafts.get(key), "Retain attachments\n\nRetain delayed editor text")
    assert.equal(reviewDrafts.get(key)?.length, 2)
    assert.equal(browserDrafts.get(key)?.length, 2)
    assert.deepEqual(imageDrafts.get(key), [image])
    const request = requests().at(-1)
    assert(request?.type === "sendCommand")
    await emit({ type: "sessionCommandCompleted", messageID: request.messageID })
  }
  setComposer(false)
  await settle()
  await catalog("org-a", [recommended.modelID], recommended.modelID)

  setSharing(true)
  await settle()
  await emit({ type: "sessionsLoaded", sessions: unwrap(value.sessions()) })
  value.setCurrentSessionID("root")
  await emit({ type: "sessionTurnClosed", sessionID: "root", reason: "completed", eventID: "seeded" })
  await check("root", "done")
  await emit({ type: "webviewActiveChanged", active: true })
  await check("root", "idle")
  await check("background", "idle")

  const goal = { text: "Fix the failing tests", active: true }
  await emit({ type: "sessionUpdated", session: { ...info("root"), goal } })
  assert.equal(value.currentSession()?.goal?.text, goal.text)
  assert.equal(value.currentSession()?.goal?.active, true)
  value.setCurrentSessionID("background")
  assert.equal(value.currentSession()?.goal, undefined)
  value.setCurrentSessionID("root")
  value.abort()
  assert.deepEqual(sent.at(-1), { type: "abort", sessionID: "root", scope: "session" })
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
  for (const active of [true, false]) {
    await emit({ type: "sessionUpdated", session: { ...info("root"), goal: { ...goal, active } } })
    assert.equal(value.sendMessage("Delayed human prompt"), true)
    const start = sent.length
    const stopped = () => sent.slice(start).filter((message) => message.type === "abort")
    value.abort()
    assert.equal(stopped().length, active ? 1 : 0)
    if (active) {
      await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
      await emit({ type: "sessionUpdated", session: { ...info("root"), goal: { ...goal, active: false } } })
      await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
      assert.equal(stopped().length, 1)
    }
    value.setCurrentSessionID("background")
    await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
    assert.deepEqual(stopped().at(-1), { type: "abort", sessionID: "root", scope: "session" })
    assert.equal(stopped().length, active ? 2 : 1)
    await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
    await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
    await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
    assert.equal(stopped().length, active ? 2 : 1)
    await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
    value.setCurrentSessionID("root")
  }
  await emit({ type: "sessionUpdated", session: { ...info("root"), goal } })
  await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
  await emit({ type: "questionRequest", question: { id: "goal-question", sessionID: "root", questions: [] } })
  await emit({
    type: "suggestionRequest",
    suggestion: { id: "goal-suggestion", sessionID: "root", text: "Continue?", actions: [] },
  })
  const count = value.messages().length
  for (const phase of ["ready", "loading", "empty"]) {
    if (phase === "loading") await emit({ type: "providersLoading" })
    if (phase === "empty")
      await emit({
        type: "providersLoaded",
        ready: true,
        providers: {},
        connected: [],
        defaults: {},
        authMethods: {},
        authStates: {},
      })
    for (const [args, control] of [
      ["pause", true],
      ["", true],
      ["resume", false],
      ["clear", true],
      ["A new goal", false],
    ] as const) {
      const before = snapshot("root")
      const start = sent.length
      const accepted = value.sendCommand(
        "goal",
        args,
        "kilo",
        "unavailable",
        undefined,
        undefined,
        undefined,
        undefined,
        control ? { agent: "ask", model: "kilo/unavailable", variant: "high" } : undefined,
      )
      const posted = sent.slice(start)
      if (!control && phase !== "ready") {
        assert.equal(accepted, false)
        assert.deepEqual(posted, [])
        assert.equal(snapshot("root"), before)
        continue
      }
      assert.equal(accepted, true)
      const command = sent.at(-1)
      assert(command?.type === "sendCommand")
      assert.equal(posted.filter((message) => message.type === "sendCommand").length, 1)
      assert.equal(
        posted.some((message) =>
          ["questionReply", "questionReject", "suggestionDismiss", "permissionResponse"].includes(message.type),
        ),
        false,
      )
      assert.equal(command.sessionID, "root")
      assert.equal(command.arguments, args)
      if (control) {
        assert.deepEqual(
          posted.map((message) => message.type),
          ["sendCommand"],
        )
        assert.equal(command.providerID, undefined)
        assert.equal(command.modelID, undefined)
        assert.equal(command.agent, undefined)
        assert.equal(command.variant, undefined)
      }
      assert.equal(value.messages().length, count)
      assert.equal(value.submitting(), true)
      await emit({ type: "sessionCommandCompleted", messageID: command.messageID })
      assert.equal(value.submitting(), false)
      if (control) assert.equal(snapshot("root"), before)
      assert.equal(value.status(), "busy")
      assert.equal(value.questions().length, 1)
      assert.equal(value.suggestions().length, 1)
    }
    for (const args of ["", "pause", "clear", "resume", "A new goal"]) {
      const control = ["", "pause", "clear"].includes(args)
      const before = snapshot("cloud:preview")
      const start = sent.length
      const messageID = `goal-cloud-${phase}-${args}`
      const accepted = value.sendCommand(
        "goal",
        args,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "cloud:preview",
        { messageID },
      )
      if (!control && phase !== "ready") {
        assert.equal(accepted, false)
        assert.deepEqual(sent.slice(start), [])
        continue
      }
      assert.equal(accepted, true)
      const request = sent.at(-1)
      assert(request?.type === "importAndSend")
      assert.equal(request.cloudSessionId, "preview")
      assert.equal(request.command, "goal")
      assert.equal(request.commandArgs, args)
      assert.equal(request.messageID, messageID)
      if (control) {
        assert.deepEqual(
          sent.slice(start).map((message) => message.type),
          ["importAndSend"],
        )
        assert.equal(request.providerID, undefined)
        assert.equal(request.modelID, undefined)
        assert.equal(request.agent, undefined)
        assert.equal(request.variant, undefined)
        assert.equal(snapshot("cloud:preview"), before)
      }
    }
  }
  await catalog("org-a", [recommended.modelID], recommended.modelID)
  await emit({ type: "sessionUpdated", session: { ...info("root"), goal: { ...goal, active: false } } })
  assert.equal(value.currentSession()?.goal?.active, false)
  await emit({ type: "sessionUpdated", session: { ...info("root"), goal: null } })
  assert.equal(value.currentSession()?.goal, null)
  await emit({ type: "questionResolved", requestID: "goal-question" })
  await emit({ type: "suggestionResolved", requestID: "goal-suggestion" })
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
  const idle = sent.length
  value.abort()
  assert.equal(sent.length, idle)
  for (const update of [setOperation, setRun]) {
    update(true)
    await settle()
    card("busy")
    update(false)
    await settle()
    card("idle")
  }

  await emit({ type: "sessionStatus", sessionID: "background", status: "busy" })
  await check("background", "busy")
  await check("root", "idle")
  await emit({ type: "sessionStatus", sessionID: "background", status: "idle" })

  await emit(task("root-task", "root", "task-child", false))
  await emit(task("child-task", "task-child", "task-grand", true))
  await emit({ type: "sessionStatus", sessionID: "durable-grand", status: "busy" })
  await check("root", "busy")
  await check("durable-child", "busy")
  await check("durable-grand", "busy")
  await emit({ type: "sessionStatus", sessionID: "durable-grand", status: "idle" })

  await emit({ type: "sessionStatus", sessionID: "task-child", status: "busy" })
  setInspector(true)
  await check("root", "busy")
  await check("task-child", "busy")
  await check("task-grand", "idle")
  assert.equal(value.currentSessionID(), "root")
  host.querySelector<HTMLElement>('[data-tab-id="task-grand"] [role="tab"]')!.click()
  await settle()
  assert.equal(active(), "task-grand")
  assert.equal(value.currentSessionID(), "root")
  await emit({ type: "sessionStatus", sessionID: "task-child", status: "retry", attempt: 1, message: "retry", next: 1 })
  await check("root", "retry")
  await check("task-child", "retry")
  await emit({ type: "sessionStatus", sessionID: "task-child", status: "idle" })
  await emit({ type: "sessionStatus", sessionID: "task-grand", status: "busy" })
  await check("root", "busy")
  await check("task-child", "busy")
  await check("task-grand", "busy")
  await emit({ type: "sessionStatus", sessionID: "task-grand", status: "offline" })
  await check("root", "error")
  await check("task-child", "error")
  await check("task-grand", "error")
  assert.equal(value.inUseFor("root"), true)
  await emit({ type: "sessionStatus", sessionID: "task-grand", status: "idle" })
  await check("root", "idle")
  assert.equal(value.inUseFor("root"), false)

  await emit({
    type: "permissionRequest",
    permission: { id: "permission", sessionID: "task-grand", toolName: "bash", patterns: [], always: [], args: {} },
  })
  await check("root", "waiting")
  await check("task-child", "waiting")
  await check("task-grand", "waiting")
  for (const update of [setOperation, setRun]) {
    update(true)
    await settle()
    card("waiting")
    update(false)
  }
  await emit({ type: "permissionError", permissionID: "permission", stale: true })
  await check("root", "idle")
  assert.equal(value.permissions().length, 0)
  await emit({
    type: "permissionRequest",
    permission: { id: "permission", sessionID: "durable-grand", toolName: "bash", patterns: [], always: [], args: {} },
  })
  await check("root", "waiting")
  await emit({ type: "permissionResolved", permissionID: "permission", sessionID: "durable-grand", response: "once" })
  await check("root", "idle")
  assert.equal(value.permissions().length, 0)

  await emit({ type: "sessionStatus", sessionID: "task-child", status: "busy" })
  await emit({
    type: "questionRequest",
    question: { id: "notice", sessionID: "task-child", blocking: false, questions: [] },
  })
  await check("root", "busy")
  await check("task-child", "busy")
  await emit({ type: "sessionStatus", sessionID: "task-child", status: "idle" })
  await check("root", "idle")
  assert.equal(value.inUseFor("root"), true)
  assert.equal(value.inUseFor("background"), false)
  await emit({ type: "sessionStatus", sessionID: "task-child", status: "busy" })
  await emit({
    type: "questionRequest",
    question: { id: "notice", sessionID: "task-child", blocking: true, questions: [] },
  })
  await check("root", "waiting")
  await emit({ type: "questionResolved", requestID: "notice" })
  await check("root", "busy")
  await emit({ type: "sessionStatus", sessionID: "task-child", status: "idle" })

  await emit({
    type: "questionRequest",
    question: {
      id: "question",
      sessionID: "task-child",
      questions: [{ question: "Continue?", header: "Confirm", options: [] }],
    },
  })
  await check("root", "waiting")
  await emit({ type: "questionResolved", requestID: "question" })
  await check("root", "idle")
  assert.equal(value.questions().length, 0)

  await emit({
    type: "suggestionRequest",
    suggestion: { id: "suggestion", sessionID: "task-grand", text: "Try this", actions: [] },
  })
  await check("root", "idle")
  await check("task-grand", "done")
  assert.equal(value.scopedSuggestions("root").length, 1)
  await emit({ type: "suggestionResolved", requestID: "suggestion" })
  await check("root", "idle")
  await check("task-grand", "idle")
  assert.equal(value.suggestions().length, 0)

  await emit({ type: "webviewActiveChanged", active: true })
  await emit({ type: "sessionTurnClosed", sessionID: "task-child", reason: "completed", parentID: "root" })
  await check("task-child", "done")
  await check("root", "idle")
  setInspected(["task-grand", "task-child"])
  await check("task-child", "done")
  setInspected(["task-child"])
  await check("task-child", "done")
  setInspected(["task-child", "task-grand"])
  await check("task-child", "done")
  setActive("task-grand")
  await settle()
  const tab = host.querySelector<HTMLElement>('[data-tab-id="task-child"] [role="tab"]')
  assert(tab)
  tab.click()
  await check("task-child", "idle")
  assert.equal(peer.value?.activityFor("task-child"), "idle")
  await emit({ type: "sessionTurnClosed", sessionID: "task-child", reason: "completed", parentID: "root" })
  await check("task-child", "done")
  setInspector(false)
  await settle()
  setInspector(true)
  await check("task-child", "idle")
  assert.equal(value.currentSessionID(), "root")
  await emit({ type: "sessionTurnClosed", sessionID: "task-child", reason: "error", parentID: "root" })
  await check("task-child", "error")
  await check("root", "idle")
  await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
  await check("root", "busy")
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
  await check("root", "idle")

  setInspector(false)
  setInspected(["inspector-child", "inspector-sibling"])
  setActive("inspector-child")
  const start = sent.length
  const loads = () => sent.slice(start).filter((message) => message.type === "loadMessages")
  setInspector(true)
  await settle()
  assert.deepEqual(loads(), [
    { type: "loadMessages", sessionID: "inspector-child", mode: "replace", focus: false, limit: 80 },
  ])
  for (const id of inspected()) {
    await emit({ type: "messagesLoaded", sessionID: id, messages: [], mode: "replace" })
    assert.equal(loads().length, 1, `${id} snapshot reloaded the selected inspector`)
    for (const status of ["busy", "idle"] as const) {
      await emit({ type: "sessionStatus", sessionID: id, status })
      assert.equal(loads().length, 1, `${id} ${status} reloaded the selected inspector`)
      assert.equal(active(), "inspector-child")
      assert.equal(value.currentSessionID(), "root")
    }
  }
  for (const id of ["inspector-sibling", "inspector-child"]) {
    const tab = host.querySelector<HTMLElement>(`[data-tab-id="${id}"] [role="tab"]`)
    assert(tab)
    tab.click()
    await settle()
    assert.equal(active(), id)
    assert.deepEqual(loads().at(-1), {
      type: "loadMessages",
      sessionID: id,
      mode: "reconcile",
      focus: false,
      limit: 80,
    })
    assert.equal(value.currentSessionID(), "root")
  }
  assert.equal(loads().length, 3)
  const marks = () =>
    sent
      .slice(start)
      .filter(
        (message) => message.type === "streamSessionVisible" && String(message.sessionID).startsWith("inspector-"),
      )
      .map((message) => [message.sessionID, message.visible])
  assert.deepEqual(marks(), [
    ["inspector-child", true],
    ["inspector-child", false],
    ["inspector-sibling", true],
    ["inspector-sibling", false],
    ["inspector-child", true],
  ])
  setInspector(false)
  await settle()
  assert.deepEqual(marks().at(-1), ["inspector-child", false])

  const family = createRoot((dispose) => {
    const state = { reads: 0 }
    createEffect(() => {
      value.scopedPermissions("root")
      state.reads++
    })
    return { state, dispose }
  })
  try {
    await settle()
    assert.equal(family.state.reads, 1)
    for (const id of inspected()) {
      await emit({ type: "sessionStatus", sessionID: id, status: "busy" })
      await emit({ type: "sessionStatus", sessionID: id, status: "busy" })
    }
    assert.equal(family.state.reads, 1, "Busy updates rebuilt unchanged session ancestry")
  } finally {
    family.dispose()
  }

  const opened = createRoot((dispose) => {
    const [visible, setVisible] = createSignal(false)
    const selected: (string | undefined)[] = []
    const controller = createSubagentController({
      project: () => undefined,
      current: () => "root",
      selection: () => null,
      parts: () =>
        inspected().map((id) => ({
          id,
          type: "tool",
          tool: "task",
          state: { status: "running", input: {} },
          metadata: { sessionId: id },
        })),
      visible,
      show: () => setVisible(true),
      hide: () => setVisible(false),
      sync: () => {},
      unsync: () => {},
    })
    createEffect(() => selected.push(controller.tabs.active()))
    return { ...controller, selected, dispose }
  })
  try {
    await settle()
    assert.deepEqual(opened.selected, [undefined])
    opened.toolbar.toggle()
    await settle()
    assert.deepEqual(
      opened.tabs.tabs().map((tab) => tab.id),
      inspected(),
    )
    assert.deepEqual(opened.selected, [undefined, "inspector-sibling"])
  } finally {
    opened.dispose()
  }

  await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
  await emit({
    type: "suggestionRequest",
    suggestion: { id: "review", sessionID: "root", text: "Review the changes", actions: [] },
  })
  await check("root", "busy")
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
  await check("root", "done")
  assert.equal(value.closeReason(), undefined)
  assert.equal(value.suggestions().length, 1)
  await emit({ type: "sessionTurnClosed", sessionID: "root", reason: "completed", eventID: "review-finished" })
  await check("root", "done")
  value.acknowledge("root")
  await check("root", "idle")
  await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
  await check("root", "busy")
  await emit({ type: "suggestionResolved", requestID: "review" })
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
  await check("root", "idle")

  await emit({ type: "sessionTurnClosed", sessionID: "root", reason: "completed" })
  await check("root", "done")
  await emit({
    type: "sessionUpdated",
    session: { ...info("root"), revert: { messageID: "root-message" } },
  })
  await check("root", "idle")
  await emit({ type: "sessionUpdated", session: { ...info("root"), revert: null } })
  await check("root", "idle")

  await emit({ type: "sessionTurnClosed", sessionID: "root", reason: "completed" })
  await check("root", "done")
  value.sendMessage("next turn")
  await settle()
  await check("root", "busy")
  await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
  await check("root", "busy")
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
  await check("root", "idle")

  await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
  value.abort()
  assert.deepEqual(sent.at(-1), { type: "abort", sessionID: "root", scope: "session" })
  await emit({ type: "sessionTurnClosed", sessionID: "root", reason: "interrupted" })
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
  await check("root", "idle")
  await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
  await emit({ type: "sessionTurnClosed", sessionID: "root", reason: "completed" })
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
  await check("root", "done")
  await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })

  value.setCurrentSessionID("background")
  await emit({ type: "sessionStatus", sessionID: "background", status: "busy" })
  await check("background", "busy")
  await emit({ type: "connectionState", state: "connecting" })
  await check("background", "busy")
  await emit({ type: "connectionState", state: "connected" })
  await check("background", "busy")
  await emit({ type: "sessionError", eventID: "background-aborted", error: { name: "MessageAbortedError" } })
  await check("background", "busy")
  await emit({ type: "connectionState", state: "disconnected", error: "offline" })
  await check("background", "error")
  await emit({ type: "connectionState", state: "connecting" })
  await check("background", "error")
  await emit({ type: "connectionState", state: "connected" })
  await check("background", "busy")

  await emit({
    type: "questionRequest",
    question: {
      id: "connection-question",
      sessionID: "background",
      questions: [{ question: "Reconnect?", header: "Confirm", options: [] }],
    },
  })
  await check("background", "waiting")
  await emit({ type: "connectionState", state: "connecting" })
  await check("background", "waiting")
  await emit({ type: "connectionState", state: "connected" })
  await check("background", "waiting")
  await emit({ type: "connectionState", state: "error", error: "failed" })
  await check("background", "error")
  await emit({ type: "connectionState", state: "connecting" })
  await check("background", "error")
  await emit({ type: "connectionState", state: "connected" })
  await check("background", "waiting")
  await emit({ type: "questionResolved", requestID: "connection-question" })
  await check("background", "busy")
  await emit({ type: "sessionStatus", sessionID: "background", status: "idle" })
  await check("background", "idle")

  value.setCurrentSessionID("root")
  await emit({ type: "sessionError", eventID: "aborted", error: { name: "MessageAbortedError" } })
  await check("root", "idle")
  await emit({ type: "sessionError", eventID: "root-error", error: { name: "ProviderError" } })
  await check("root", "error")
  for (const update of [setOperation, setRun]) {
    update(true)
    await settle()
    card("error")
    update(false)
  }
  assert.equal(value.inUseFor("root"), false)
  await emit({ type: "sessionError", eventID: "later-overflow", error: { name: "ContextOverflowError" } })
  await emit({ type: "sessionTurnClosed", sessionID: "root", reason: "completed" })
  await check("root", "error")

  await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
  await check("root", "busy")
  for (const status of ["busy", "retry"] as const) {
    await emit({ type: "sessionStatus", sessionID: "root", status })
    await emit({
      type: "sessionError",
      sessionID: "root",
      eventID: `root-${status}-error`,
      error: { name: "ProviderError", message: "Request Entity Too Large" },
    })
    await check("root", "error")
    await emit({ type: "sessionStatus", sessionID: "root", status })
    await check("root", status)
    assert.equal(value.closeReason(), undefined)
    assert(value.messages().some((message) => message.sessionErrorID === `root-${status}-error`))
  }
  await emit({ type: "sessionTurnClosed", sessionID: "root", reason: "completed" })
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
  await check("root", "done")
  await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
  await emit({ type: "sessionError", sessionID: "root", eventID: "terminal-error", error: { name: "ProviderError" } })
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
  await check("root", "error")

  for (const order of ["before", "after"]) {
    await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
    await emit({
      type: "sessionError",
      sessionID: "root",
      eventID: `overflow-${order}`,
      error: { name: "ContextOverflowError", data: { message: "Request Entity Too Large" } },
    })
    await check("root", "busy")
    await emit({
      type: "sessionError",
      sessionID: "root",
      eventID: `retry-${order}`,
      error: { name: "ContextOverflowError", data: { message: "Request Entity Too Large" } },
    })
    await emit({
      type: "messageCreated",
      message: {
        id: `recovered-${order}`,
        sessionID: "root",
        role: "assistant",
        createdAt: new Date().toISOString(),
        finish: "stop",
      },
    })
    if (order === "before") await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
    await emit({ type: "sessionTurnClosed", sessionID: "root", reason: "completed" })
    if (order === "after") await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
    await check("root", "done")
    assert.equal(value.closeReason(), "completed")
    assert.equal(
      value.messages().some((message) => message.sessionErrorID === `overflow-${order}`),
      false,
    )
    assert.equal(
      value.messages().some((message) => message.sessionErrorID === `retry-${order}`),
      false,
    )
    assert.equal(terminal({ reason: value.closeReason(), messages: value.visibleMessages(), todos: [] }), undefined)
    assert.equal(
      value.messages().some((message) => message.sessionErrorID === "root-error"),
      true,
    )
    assert.equal(
      value.messages().some((message) => message.sessionErrorID === "later-overflow"),
      true,
    )
  }

  for (const reason of ["error", "completed"]) {
    await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
    await emit({
      type: "sessionError",
      sessionID: "root",
      eventID: `unrecovered-${reason}`,
      error: { name: "ContextOverflowError", data: { message: "Context limit reached" } },
    })
    if (reason === "completed") {
      await emit({ type: "sessionError", sessionID: "root", eventID: "terminal-error", error: { name: "APIError" } })
    }
    await emit({ type: "sessionTurnClosed", sessionID: "root", reason })
    await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
    await emit({ type: "sessionTurnClosed", sessionID: "root", reason: "completed" })
    await check("root", "error")
    assert.equal(value.closeReason(), "error")
    assert.equal(
      value.messages().some((message) => message.sessionErrorID === `unrecovered-${reason}`),
      true,
    )
  }

  // "done" clears when the user switches TO that tab (the focus transition);
  // an unresolved attention state ("waiting") never clears on focus.
  await emit({ type: "sessionStatus", sessionID: "background", status: "idle" })
  await emit({ type: "sessionTurnClosed", sessionID: "background", reason: "completed" })
  await check("background", "done")
  assert.equal(value.currentSessionID(), "root")
  value.selectSession("background")
  await check("background", "idle")
  assert.equal(value.closeReason(), "completed")
  assert.equal(peer.value?.activityFor("background"), "idle")

  setReview(true)
  await settle()
  await emit({
    type: "sessionTurnClosed",
    sessionID: "background",
    eventID: "review-completed",
    reason: "completed",
  })
  await check("background", "done")
  setReview(false)
  await check("background", "idle")
  assert.equal(value.currentSessionID(), "background")
  assert.equal(value.closeReason(), "completed")
  assert.equal(peer.value?.activityFor("background"), "idle")
  await emit({
    type: "sessionTurnClosed",
    sessionID: "background",
    eventID: "review-completed",
    reason: "completed",
  })
  await check("background", "idle")

  await emit({ type: "sessionTurnClosed", sessionID: "background", reason: "completed" })
  await check("background", "done")
  await focus(false)
  await check("background", "done")
  await focus(true)
  await check("background", "done")

  await emit({ type: "webviewActiveChanged", active: false })
  await emit({
    type: "sessionTurnClosed",
    sessionID: "background",
    eventID: "next-completed",
    reason: "completed",
  })
  await emit({ type: "sessionAcknowledged", sessionID: "background", eventID: "review-completed" })
  await check("background", "done")
  value.selectSession("root")
  value.selectSession("background")
  await focus(false)
  await focus(true)
  await check("background", "done")
  await emit({ type: "webviewActiveChanged", active: true })
  await check("background", "idle")
  assert.equal(peer.value?.activityFor("background"), "idle")

  await emit({
    type: "questionRequest",
    question: {
      id: "attention",
      sessionID: "background",
      questions: [{ question: "Continue?", header: "Confirm", options: [] }],
    },
  })
  await check("background", "waiting")
  value.setCurrentSessionID("root")
  await settle()
  value.setCurrentSessionID("background")
  await check("background", "waiting")
  await emit({ type: "questionResolved", requestID: "attention" })
  value.setCurrentSessionID("root")
  await settle()

  await emit({ type: "sessionStatus", sessionID: "root", status: "busy" })
  await emit({ type: "sessionStatus", sessionID: "root", status: "idle" })
  await emit({
    type: "questionRequest",
    question: {
      id: "deleted-question",
      sessionID: "root",
      questions: [{ question: "Delete?", header: "Confirm", options: [] }],
    },
  })
  await check("root", "waiting")
  await emit({ type: "sessionDeleted", sessionID: "root" })
  await check("root", "idle")
  assert.equal(value.currentSessionID(), undefined)
  assert.equal(
    value.sessions().some((item) => item.id === "root"),
    false,
  )
  assert.equal(
    value.questions().some((item) => item.sessionID === "root"),
    false,
  )
  assert.equal(
    sent.some((item) => (item as { type?: string }).type === "sendMessage"),
    true,
  )
  // A trimmed cold page must not reduce older-history page size or lose messages.
  await emit({ type: "sessionsLoaded", sessions: [...unwrap(value.sessions()), info("pagination")] })
  value.selectSession("pagination")
  assert.equal(value.loading(), true)
  assert.deepEqual(
    sent.findLast((item) => item.type === "loadMessages"),
    {
      type: "loadMessages",
      sessionID: "pagination",
      mode: "replace",
      limit: 80,
    },
  )
  const history = Array.from({ length: 100 }, (_, index) => {
    const id = `history-${String(index).padStart(3, "0")}`
    return {
      id,
      sessionID: "pagination",
      role: "user",
      createdAt: new Date(index).toISOString(),
      parts: [{ id: `${id}-text`, messageID: id, sessionID: "pagination", type: "text", text: id }],
    }
  })
  await emit({
    type: "messagesLoaded",
    sessionID: "pagination",
    mode: "replace",
    messages: history.slice(80),
    cursor: "older",
    hasMore: true,
  })
  assert.equal(value.loading(), false)
  assert.equal(value.messages().length, 20)
  assert.equal(value.loadOlderMessages(), true)
  assert.equal(value.loadOlderMessages(), false)
  assert.deepEqual(
    sent.findLast((item) => item.type === "loadMessages"),
    {
      type: "loadMessages",
      sessionID: "pagination",
      mode: "prepend",
      before: "older",
      limit: 80,
    },
  )
  await emit({
    type: "messagesLoaded",
    sessionID: "pagination",
    mode: "prepend",
    messages: history.slice(0, 80),
    hasMore: false,
  })
  assert.deepEqual(
    value.messages().map((item) => item.id),
    history.map((item) => item.id),
  )
  for (const item of history) assert.equal(value.getParts(item.id).at(0)?.id, `${item.id}-text`)
  assert.equal(value.loadOlderMessages(), false)
  value.selectSession("pagination")
  assert.equal(value.loading(), false)
  assert.deepEqual(
    sent.findLast((item) => item.type === "loadMessages"),
    {
      type: "loadMessages",
      sessionID: "pagination",
      mode: "focus",
    },
  )
  // Draft picks stay per scope and per agent; they never change other open scopes.
  await catalog("org-a", [personal.modelID, first.modelID, recommended.modelID], recommended.modelID)
  setSettings({
    agent: { code: { model: "kilo/z-first", variant: "low" }, ask: { model: "kilo/a-recommended", variant: "low" } },
  })
  value.setCurrentSessionID("preference-active")
  value.setSessionAgent("preference-active", "ask")
  await emit({ type: "messagesLoaded", sessionID: "preference-active", messages: [] })
  const combo = value.submission("preference-active")
  assert.deepEqual(combo, { model: recommended, variant: "low", agent: "ask" })
  for (const scope of ["pending:preferred", "sidebar-pending:preferred"]) {
    value.setSessionAgent(scope, "code")
    value.selectModel(personal.providerID, personal.modelID, scope)
    value.selectVariant("high", scope)
    assert.deepEqual(value.submission("preference-active"), combo)
    assert.deepEqual(value.submission(scope), { model: personal, variant: "high", agent: "code" })
    assert(
      sent.some(
        (message) =>
          message.type === "persistVariant" && message.key === "agent/code/kilo/personal" && message.value === "high",
      ),
    )
    choice(value.modelForAgent("code"), first)
    choice(value.modelForAgent("ask"), recommended)
    value.selectAgent("ask", scope)
    assert.deepEqual(value.submission(scope), { model: recommended, variant: "low", agent: "ask" })
    value.selectAgent("code", scope)
    assert.deepEqual(value.submission(scope), { model: personal, variant: "high", agent: "code" })
    value.selectVariant(undefined, scope)
    assert.equal(value.currentVariant(scope), undefined)
    assert.equal(value.variantForAgent("code", personal), undefined)
    await emit({ type: "providersLoading" })
    value.selectAgent("code", scope)
    await catalog("org-b", [first.modelID], first.modelID)
    choice(value.selected(scope), first)
    await catalog("org-a", [personal.modelID, first.modelID, recommended.modelID], recommended.modelID)
    assert.deepEqual(value.submission(scope), { model: personal, variant: "", agent: "code" })
    assert.deepEqual(value.submission("preference-active"), combo)
  }
  value.setSessionAgent("comparison-only", "code")
  value.setSessionModel("comparison-only", personal.providerID, personal.modelID)
  value.setSessionVariant("comparison-only", personal.providerID, personal.modelID, "low")
  assert.deepEqual(value.submission("comparison-only"), { model: personal, variant: "low", agent: "code" })

  // The no-session composer keeps its own per-agent pick. A model switch
  // carries the effort it displayed (Code's configured "low"), not the
  // remembered "high" that configuration shadows.
  value.setCurrentSessionID(undefined)
  value.selectAgent("code")
  choice(value.selected(), first)
  assert.equal(value.currentVariant(), "low")
  value.selectModel(personal.providerID, personal.modelID)
  choice(value.selected(), personal)
  assert.equal(value.currentVariant(), "low")
  assert.deepEqual(value.submission("preference-active"), combo)

  // Retention must not assign picks to unopened or still-loading historical sessions.
  await emit({
    type: "sessionsLoaded",
    sessions: [...unwrap(value.sessions()), info("unopened-preference"), info("loading-preference")],
  })
  value.setCurrentSessionID("loading-preference")
  value.setSessionAgent("pending:retained", "code")
  value.selectModel(personal.providerID, personal.modelID, "pending:retained")
  for (const id of ["unopened-preference", "loading-preference"]) {
    await emit({
      type: "messagesLoaded",
      sessionID: id,
      messages: [
        {
          id: `${id}-message`,
          sessionID: id,
          role: "user",
          agent: "ask",
          model: { ...personal, variant: "high" },
          createdAt: info(id).createdAt,
        },
      ],
    })
    assert.deepEqual(value.submission(id), { model: personal, variant: "high", agent: "ask" })
  }

  // Drafts resolve the remembered effort for their (agent, model) pair.
  {
    const id = "pending:effort"
    value.setSessionAgent(id, "code")
    value.selectVariant("high", id)
    assert.equal(value.currentVariant(id), "high")
    value.selectAgent("ask", id)
    assert.equal(value.currentVariant(id), "low")
    value.selectAgent("code", id)
    assert.equal(value.currentVariant(id), "high")
  }

  // Unset effort defers to the new model; only a real choice can override its preference.
  const outgoing = { providerID: "kilo", modelID: "unset-effort" }
  await catalog("org-a", [outgoing.modelID, first.modelID], first.modelID)
  for (const target of ["remembered", "configured"]) {
    for (const effort of [undefined, "", "low"]) {
      for (const scope of [undefined, "pending:carry", "session-carry"]) {
        setSharing(false)
        await settle()
        setSharing(true)
        await settle()
        const instance = peer.value
        assert(instance)
        instance.selectAgent("code")
        setSettings(target === "configured" ? { agent: { code: { model: "kilo/unset-effort", variant: "high" } } } : {})
        await emit({
          type: "variantsLoaded",
          variants: target === "remembered" ? { "agent/code/kilo/z-first": "high" } : {},
        })
        if (scope) {
          instance.setSessionAgent(scope, "code")
          instance.setSessionModel(scope, outgoing.providerID, outgoing.modelID)
        } else {
          instance.selectModel(outgoing.providerID, outgoing.modelID)
        }
        if (effort !== undefined) instance.selectVariant(effort, scope)
        choice(instance.selected(scope), outgoing)
        instance.selectModel(first.providerID, first.modelID, scope)
        const expected = effort ?? "high"
        assert.deepEqual(
          instance.submission(scope),
          { model: first, variant: expected, agent: "code" },
          `${target}/${effort}/${scope}`,
        )
      }
    }
  }

  // Freezing another open draft preserves its displayed Default, without coercing model-switch carry.
  {
    setSharing(false)
    await settle()
    setSharing(true)
    await settle()
    const instance = peer.value
    assert(instance)
    setSettings({})
    await emit({ type: "variantsLoaded", variants: {} })
    const untrack = instance.trackScopes(() => ["pending:default-one", "pending:default-two"])
    assert.equal(instance.currentVariant("pending:default-one"), undefined)
    instance.selectVariant("high", "pending:default-two")
    assert.equal(instance.currentVariant("pending:default-one"), undefined)
    assert.equal(instance.submission("pending:default-one")?.variant, "")
    assert.equal(instance.currentVariant("pending:default-two"), "high")
    untrack()
  }

  // Generated command drafts resolve the target agent's config before sending.
  {
    setSharing(false)
    await settle()
    setSharing(true)
    await settle()
    const instance = peer.value
    assert(instance)
    setSettings({
      agent: { code: { model: "kilo/z-first", variant: "high" }, ask: { model: "kilo/unset-effort", variant: "low" } },
    })
    await emit({ type: "variantsLoaded", variants: {} })
    instance.selectAgent("code")
    assert.equal(
      instance.sendCommand(
        "review-test",
        "configured draft",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        null,
        { agent: "ask" },
      ),
      true,
    )
    const request = sent.findLast((item) => item.type === "sendCommand")
    assert(request)
    assert.equal(request.modelID, outgoing.modelID)
    assert.equal(request.variant, "low")
    assert.equal(request.agent, "ask")
    choice(instance.selected(request.draftID), outgoing)
  }

  // Real sidebar tab inventories keep per-tab picks; closed tabs are reclaimed.
  setSharing(false)
  await catalog("org-a", [personal.modelID, first.modelID, outgoing.modelID], first.modelID)
  value.clearCurrentSession()
  setSettings({})
  await settle()
  setTabbed(true)
  await settle()
  const sidebar = tabs.value
  assert(sidebar)
  const untouched = sidebar.ids().at(0)
  assert(untouched)
  const edited = sidebar.add()
  value.selectModel(personal.providerID, personal.modelID, edited)
  value.selectVariant("low", edited)
  choice(value.selected(untouched), first)
  assert.equal(value.currentVariant(untouched), "high")
  assert.equal(value.currentVariant(edited), "low")
  sidebar.close(untouched)
  sidebar.close(edited)
  await settle()
  choice(value.selected(edited), first)
  const reopened = sidebar.add()
  value.selectModel(personal.providerID, personal.modelID, reopened)
  choice(value.selected(reopened), personal)
  assert.equal(value.currentVariant(reopened), "high")

  // Closing a sending draft retains its combo through promotion.
  {
    const id = sidebar.add()
    value.selectModel(first.providerID, first.modelID, id)
    value.selectVariant("high", id)
    assert.equal(value.sendMessage("in-flight preferences", first.providerID, first.modelID, undefined, id), true)
    const request = sent.findLast((item) => item.type === "sendMessage")
    assert(request)
    sidebar.close(id)
    await settle()
    assert.equal(value.isSubmitting(id), true)
    choice(value.selected(id), first)
    assert.equal(value.currentVariant(id), "high")
    await emit({ type: "sessionCreated", session: info("promoted-closed-draft"), draftID: id })
    choice(value.selected("promoted-closed-draft"), first)
    assert.equal(value.currentVariant("promoted-closed-draft"), "high")
    await emit({ type: "sessionCommandCompleted", messageID: request.messageID })
  }
  setTabbed(false)
  await settle()

  // Agent Manager retains all projects; tracked tabs keep their own picks and pruning forgets closed ones.
  {
    value.clearCurrentSession()
    const projects = createProjectRegistry({ persisted: {}, activeId: () => "one" })
    projects.ensure("one").tabs.set(["pending:project-one"])
    projects.ensure("two").tabs.set(["pending:project-two", "background-empty", "unknown-unloaded"])
    const untrack = value.trackScopes(projects.scopes)
    await emit({ type: "messagesLoaded", sessionID: "background-empty", messages: [] })
    await emit({ type: "messagesLoaded", sessionID: "closed-history-cache", messages: [] })
    value.selectModel(first.providerID, first.modelID, "pending:project-one")
    value.selectVariant("high", "pending:project-one")
    choice(value.selected("pending:project-one"), first)
    assert.equal(value.currentVariant("pending:project-one"), "high")
    // Retain pins the other open tabs so this pick cannot change what they display.
    choice(value.selected("pending:project-two"), first)
    assert.equal(value.currentVariant("pending:project-two"), "high")
    choice(value.selected("background-empty"), first)
    await emit({
      type: "messagesLoaded",
      sessionID: "unknown-unloaded",
      messages: [
        {
          id: "unknown-message",
          sessionID: "unknown-unloaded",
          role: "user",
          agent: "code",
          model: { ...outgoing, variant: "high" },
          createdAt: info("unknown-unloaded").createdAt,
        },
      ],
    })
    choice(value.selected("unknown-unloaded"), outgoing)
    assert.equal(value.currentVariant("unknown-unloaded"), "high")
    projects.prune(new Set(["one"]))
    await settle()
    choice(value.selected("pending:project-two"), first)
    untrack()
    await settle()
    choice(value.selected("pending:project-one"), first)
  }

  // One agent resolver for every scope. With a session open, no-scope reads and
  // writes both target it (QuestionDock, the worktree dialog). Drafts resolve the
  // model and effort of the agent they send. Server session info shows a
  // reopened session's agent and model before its history loads, without
  // overriding a local choice. The worktree dialog's effort matches chat's.
  {
    setSettings({
      agent: { code: { model: "kilo/z-first", variant: "high" }, ask: { model: "kilo/unset-effort", variant: "low" } },
    })
    await emit({ type: "variantsLoaded", variants: { "agent/code/kilo/z-first": "low" } })
    value.clearCurrentSession()
    value.selectAgent("ask")
    value.setCurrentSessionID("ses_resolver")
    value.setSessionAgent("ses_resolver", "code")
    assert.equal(value.selectedAgent(), "code")
    value.selectAgent("ask")
    assert.equal(value.selectedAgent("ses_resolver"), "ask")
    assert.deepEqual(value.submission("ses_resolver"), { model: outgoing, variant: "low", agent: "ask" })

    value.setCurrentSessionID(undefined)
    assert.equal(value.selectedAgent("pending:resolver"), "ask")
    assert.deepEqual(value.submission("pending:resolver"), { model: outgoing, variant: "low", agent: "ask" })

    await emit({
      type: "sessionsLoaded",
      sessions: [
        ...unwrap(value.sessions()),
        { ...info("ses_info"), agent: "ask", model: { ...first, variant: "high" } },
      ],
    })
    assert.equal(value.selectedAgent("ses_info"), "ask")
    choice(value.selected("ses_info"), first)
    assert.equal(value.currentVariant("ses_info"), "high")
    value.setSessionAgent("ses_info", "code")
    await emit({ type: "sessionUpdated", session: { ...info("ses_info"), agent: "ask" } })
    assert.equal(value.selectedAgent("ses_info"), "code")

    assert.equal(value.variantForAgent("code", first), "high")
    assert.equal(value.variantPreference("code", first), value.variantForAgent("code", first))
    setSettings({})
  }
  // Repeated goal promotion removes empty draft caches without overwriting arriving session history.
  for (const [index, args] of ["pause", "do X"].entries()) {
    value.clearCurrentSession()
    const size = Object.keys(value.allMessages()).length
    assert.equal(value.sendCommand("goal", args), true)
    const request = sent.findLast((message) => message.type === "sendCommand")
    assert(request?.draftID)
    assert.deepEqual(unwrap(value.allMessages()[request.draftID]), [])
    const sid = `goal-cache-${index}`
    const messages =
      index === 0
        ? []
        : [
            {
              id: "goal-history",
              sessionID: sid,
              role: "user" as const,
              agent: "code",
              model: first,
              createdAt: info(sid).createdAt,
            },
          ]
    if (messages.length) await emit({ type: "messagesLoaded", sessionID: sid, messages })
    await emit({ type: "sessionCreated", session: info(sid), draftID: request.draftID })
    assert.equal(Object.hasOwn(value.allMessages(), request.draftID), false)
    assert.deepEqual(unwrap(value.allMessages()[sid]), messages)
    assert.equal(Object.keys(value.allMessages()).length, size + 1, "Only the promoted session cache should remain")
    await emit({ type: "sessionCommandCompleted", messageID: request.messageID })
  }

  {
    const kilo = { providerID: "kilo", modelID: "openai/gpt-5" }
    const openai = { providerID: "openai", modelID: "gpt-5" }
    const id = "ses_same-display-model"
    const name = "GPT-5"
    const refresh = (status: "connected" | "disconnected" | "missing" = "connected") =>
      emit({
        type: "providersLoaded",
        organizationId: "org-a",
        providers: {
          kilo: { id: "kilo", name: "Kilo", models: { [kilo.modelID]: { id: kilo.modelID, name } } },
          openai: {
            id: "openai",
            name: "OpenAI",
            models: status === "missing" ? {} : { [openai.modelID]: { id: openai.modelID, name } },
          },
        },
        connected: status === "disconnected" ? ["kilo"] : ["kilo", "openai"],
        defaults: { kilo: kilo.modelID },
        defaultSelection: kilo,
        authMethods: {},
        authStates: {},
      })
    const dispatch = (pick: ModelSelection) => {
      choice(value.selected(), pick)
      const before = requests().length
      assert.equal(value.sendMessage("send with selected provider"), true)
      assert.equal(value.sendCommand("review", ""), true)
      const [prompt, command] = requests().slice(before)
      assert(prompt?.type === "sendMessage" && command?.type === "sendCommand")
      for (const request of [prompt, command]) {
        assert.equal(request.providerID, pick.providerID)
        assert.equal(request.modelID, pick.modelID)
      }
    }

    await refresh()
    value.setCurrentSessionID(id)
    for (const pick of [kilo, openai]) {
      value.selectModel(pick.providerID, pick.modelID)
      dispatch(pick)
      await emit({ type: "providersLoading" })
      await refresh()
      dispatch(pick)
    }

    for (const status of ["disconnected", "missing"] as const) {
      await refresh(status)
      const count = sent.length
      const notices = warnings.length
      update.value("worktree", "project", id)
      assert.equal(sent.length, count, `Update from base must not dispatch when OpenAI is ${status}`)
      assert.deepEqual(warnings.slice(notices), [
        { model: status === "missing" ? openai.modelID : name, provider: "OpenAI" },
      ])
      const before = requests().length
      const prompt = value.sendMessage("do not fall back to Kilo")
      const command = value.sendCommand("review", "do not fall back to Kilo")
      assert.equal(requests().length, before, `Unavailable OpenAI model (${status}) must not dispatch`)
      assert.equal(prompt, false)
      assert.equal(command, false)
      choice(value.selected(), openai)
    }

    await refresh()
    dispatch(openai)
    update.value("worktree", "project", id)
    const request = sent.at(-1)
    assert(request?.type === "agentManager.updateFromBase" && request.model)
    assert.equal(request.sessionId, id)
    choice(request.model, openai)
  }
  assert.deepEqual(failures, [])
} finally {
  const before = state("background")
  dispose()
  post({ type: "sessionStatus", sessionID: "background", status: "retry" })
  assert.equal(state("background"), before)
  await window.happyDOM.cancelAsync()
  await window.happyDOM.close()
}

process.exit(0)
