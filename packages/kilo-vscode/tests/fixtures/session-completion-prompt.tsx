import assert from "node:assert/strict"
import { Window } from "happy-dom"

const window = new Window({ url: "http://localhost" })
const style = window.getComputedStyle.bind(window)
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLDivElement: window.HTMLDivElement,
  HTMLSpanElement: window.HTMLSpanElement,
  HTMLHeadElement: window.HTMLHeadElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  HTMLTemplateElement: window.HTMLTemplateElement,
  HTMLCollection: window.HTMLCollection,
  NodeList: window.NodeList,
  Comment: window.Comment,
  Text: window.Text,
  DocumentFragment: window.DocumentFragment,
  SVGElement: window.SVGElement,
  MutationObserver: window.MutationObserver,
  IntersectionObserver: window.IntersectionObserver,
  ResizeObserver: window.ResizeObserver,
  CustomEvent: window.CustomEvent,
  Event: window.Event,
  FocusEvent: window.FocusEvent,
  InputEvent: window.InputEvent,
  KeyboardEvent: window.KeyboardEvent,
  MouseEvent: window.MouseEvent,
  PointerEvent: window.PointerEvent,
  getComputedStyle: style,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
})

const { createSignal } = await import("solid-js")
const { render } = await import("solid-js/web")

const translations: Record<string, string> = {
  "session.completion.finished": "Agent finished",
  "session.completion.error": "Agent stopped with an error",
  "session.completion.open": "Open chat",
  "session.completion.more": "{{count}} more finished",
  "session.untitled": "Untitled",
  "common.close": "Close",
}
Object.assign(globalThis, { __mockLanguage: translations })

const [list, setList] = createSignal(["tab-a", "tab-b", "tab-c"])
const [active, setActive] = createSignal<string | undefined>("tab-c")
const selected: string[] = []
const acked: string[] = []
const posted: unknown[] = []
const handlers = new Set<(message: unknown) => void>()
let opened = 0

Object.assign(globalThis, {
  __mockVscode: {
    onMessage: (handler: (message: unknown) => void) => {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    postMessage: (message: unknown) => posted.push(message),
  },
  __mockSession: {
    sessions: () => [
      { id: "tab-a", title: "Background task", createdAt: "", updatedAt: "" },
      { id: "tab-b", title: "Error task", createdAt: "", updatedAt: "" },
      { id: "tab-c", title: "Active task", createdAt: "", updatedAt: "" },
    ],
    acknowledge: (id: string) => acked.push(id),
  },
  __mockTabs: {
    display: list,
    active,
    select: (id: string) => {
      selected.push(id)
      if (list().includes(id)) setActive(id)
    },
  },
})

const send = (message: unknown) => handlers.forEach((handler) => handler(message))
const settle = async () => {
  await Promise.resolve()
  await window.happyDOM.waitUntilComplete()
}
const dialog = () => document.querySelector<HTMLElement>(".session-completion-dialog")
const text = () => dialog()?.textContent ?? ""
const click = (selector: string) => {
  const node = document.querySelector<HTMLButtonElement>(selector)
  assert(node, `missing ${selector}`)
  node.click()
}

const { SessionCompletionPrompt } = await import("../../webview-ui/src/components/chat/SessionCompletionPrompt")
const root = document.createElement("div")
document.body.append(root)
const dispose = render(() => <SessionCompletionPrompt onOpen={() => opened++} />, root)
await settle()

assert(posted.some((message) => (message as { type?: string }).type === "requestNotificationSettings"))
assert.equal(dialog(), null, "prompt rendered before settings loaded")

send({
  type: "notificationSettingsLoaded",
  settings: {
    attentionEnabled: false,
    attentionNotifications: false,
    attentionCompletionPrompt: true,
    attentionOSNotifications: false,
    attentionSound: "default",
    osNotificationsAvailable: true,
  },
})
await settle()

send({ type: "sessionTurnClosed", sessionID: "tab-a", eventID: "e1", reason: "completed" })
await settle()
assert(dialog(), "completed background tab did not show prompt")
assert.match(text(), /Agent finished/)
assert.match(text(), /Background task/)

// The same event must not queue a second prompt.
send({ type: "sessionTurnClosed", sessionID: "tab-a", eventID: "e1", reason: "completed" })
// Active tab completion must be ignored.
send({ type: "sessionTurnClosed", sessionID: "tab-c", eventID: "e2", reason: "completed" })
await settle()
assert.equal(document.querySelector(".session-completion-more")?.textContent ?? "", "")

// An error in another tab queues behind the first prompt.
send({ type: "sessionTurnClosed", sessionID: "tab-b", eventID: "e3", reason: "error" })
await settle()
assert.match(text(), /Background task/)
assert.equal(document.querySelector(".session-completion-more")?.textContent, "1 more finished")

click(".session-completion-footer button")
await settle()
assert.deepEqual(selected, ["tab-a"])
assert.deepEqual(acked, ["tab-a"])
assert.equal(opened, 1)
assert(dialog(), "queued error prompt did not appear after switching")
assert.match(text(), /Agent stopped with an error/)
assert.match(text(), /Error task/)

// Closing keeps the current tab and removes the prompt.
const before = selected.length
click(".session-completion-close")
await settle()
assert.equal(dialog(), null)
assert.equal(selected.length, before)

// Dismiss with Escape.
setActive("tab-c")
send({ type: "sessionTurnClosed", sessionID: "tab-b", eventID: "e4", reason: "completed" })
await settle()
assert(dialog())
window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
await settle()
assert.equal(dialog(), null)

// Disabled setting suppresses prompts.
send({ type: "settingUpdated", key: "attention.completionPrompt", value: false })
send({ type: "sessionTurnClosed", sessionID: "tab-a", eventID: "e5", reason: "completed" })
await settle()
assert.equal(dialog(), null)

// Re-enabling and pruning when the tab becomes active.
send({ type: "settingUpdated", key: "attention.completionPrompt", value: true })
send({ type: "sessionTurnClosed", sessionID: "tab-a", eventID: "e6", reason: "completed" })
await settle()
assert(dialog())
setActive("tab-a")
await settle()
assert.equal(dialog(), null, "prompt for the now active tab was not pruned")

// Pruning when the tab closes.
setActive("tab-c")
send({ type: "sessionTurnClosed", sessionID: "tab-b", eventID: "e7", reason: "completed" })
await settle()
assert(dialog())
setList(["tab-a", "tab-c"])
await settle()
assert.equal(dialog(), null, "prompt for a closed tab was not pruned")

dispose()
