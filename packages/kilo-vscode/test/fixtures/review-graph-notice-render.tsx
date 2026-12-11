import assert from "node:assert/strict"
import { Window } from "happy-dom"

const window = new Window({ url: "http://localhost" })
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLDivElement: window.HTMLDivElement,
  HTMLPreElement: window.HTMLPreElement,
  HTMLSpanElement: window.HTMLSpanElement,
  HTMLButtonElement: window.HTMLButtonElement,
  SVGElement: window.SVGElement,
  DocumentFragment: window.DocumentFragment,
  DOMParser: window.DOMParser,
  MutationObserver: window.MutationObserver,
  ResizeObserver: window.ResizeObserver,
  getComputedStyle: window.getComputedStyle.bind(window),
  matchMedia: window.matchMedia.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
})

Object.assign(globalThis, {
  acquireVsCodeApi: () => ({
    postMessage: () => undefined,
    getState: () => undefined,
    setState: () => undefined,
  }),
})

const { render } = await import("solid-js/web")
const { ClipboardProvider } = await import("@kilocode/kilo-ui/context/clipboard")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { I18nProvider } = await import("@kilocode/kilo-ui/context/i18n")
const { MarkedProvider } = await import("@kilocode/kilo-ui/context/marked")
const { dict: uiEn } = await import("../../../ui/src/i18n/en")
const { dict: kiloEn } = await import("@kilocode/kilo-ui/i18n/en")
const { LanguageContext } = await import("../../webview-ui/src/context/language")
const { VSCodeProvider } = await import("../../webview-ui/src/context/vscode")
const { resolveTemplate } = await import("../../webview-ui/src/context/language-utils")
const { dict: appEn } = await import("../../webview-ui/src/i18n/en")
const { TranscriptRowView } = await import("../../webview-ui/src/v2/transcript-row")
import type { TranscriptRow } from "../../webview-ui/src/v2/transcript"

const merged = { ...uiEn, ...kiloEn, ...appEn } as Record<string, string>
const t = (key: string, params?: Record<string, string | number | boolean | undefined>) =>
  resolveTemplate(merged[key] ?? key, params)

const language = {
  locale: () => "en" as const,
  setLocale: () => undefined,
  userOverride: () => "" as const,
  t,
}

const host = document.createElement("div")
document.body.append(host)

const markdown = [
  "```mermaid",
  "flowchart TD",
  '  subgraph B1["B1 · 1 file · 1 hunk"]',
  '    H1["H1 auth.ts:1-3 · verifyToken"]',
  "  end",
  "```",
  "",
  "### B1 · 1 file · 1 hunk · 0 external callers",
  "",
  "- H1 src/auth.ts:1-3 (verifyToken)",
].join("\n")

const reviewNotice: TranscriptRow = {
  type: "notice",
  key: "msg_review:notice",
  turn: "msg_user",
  userTurn: "msg_user",
  message: {
    id: "msg_review",
    type: "synthetic",
    text: "",
    description: "Running /review: 1 file(s), 1 hunk(s) across 1 batch(es)...",
    metadata: { source: "kilo.review.graph", uiOnly: true, markdown },
    time: { created: 1 },
  } as never,
  text: "Running /review: 1 file(s), 1 hunk(s) across 1 batch(es)...",
  markdown,
}

const plainNotice: TranscriptRow = {
  type: "notice",
  key: "msg_plain:notice",
  turn: "msg_user",
  userTurn: "msg_user",
  message: {
    id: "msg_plain",
    type: "synthetic",
    text: "Goal paused",
    description: "Goal paused",
    metadata: { source: "goal" },
    time: { created: 2 },
  } as never,
  text: "Goal paused",
}

const dispose = render(
  () => (
    <VSCodeProvider>
      <LanguageContext.Provider value={language}>
        <I18nProvider value={{ locale: () => "en", t }}>
          <MarkedProvider>
            <DialogProvider>
              <ClipboardProvider value={{ copy: async () => undefined }}>
                <TranscriptRowView row={reviewNotice} session="ses_test" />
                <TranscriptRowView row={plainNotice} session="ses_test" />
              </ClipboardProvider>
            </DialogProvider>
          </MarkedProvider>
        </I18nProvider>
      </LanguageContext.Provider>
    </VSCodeProvider>
  ),
  host,
)

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 25))
await flush()

const reviewRow = host.querySelector('[data-message="msg_review"]')
assert.ok(reviewRow, "review notice row should mount")
const trigger = reviewRow.querySelector<HTMLButtonElement>('[data-slot="collapsible-trigger"]')
assert.ok(trigger, "review notice with markdown should render a collapsible trigger")
assert.ok(trigger.textContent?.includes("Running /review: 1 file(s), 1 hunk(s) across 1 batch(es)..."))
assert.equal(reviewRow.querySelector('[data-component="markdown"]'), null, "markdown body should stay collapsed initially")

// Expand the collapsible notice and verify Markdown + Mermaid block mounts
trigger.click()
await flush()

const content = reviewRow.querySelector('[data-slot="collapsible-content"]')
assert.ok(content, "collapsible content should mount on toggle")
const md = content.querySelector('[data-component="markdown"]')
assert.ok(md, "expanded review notice should render Markdown")
assert.ok(
  content.querySelector('[data-lang="mermaid"]') || content.textContent?.includes("flowchart TD"),
  "expanded review notice should include the Mermaid block",
)
assert.ok(content.textContent?.includes("B1 · 1 file · 1 hunk"), "expanded review notice should include batch details")

// Plain notice without markdown stays a simple non-collapsible row
const plainRow = host.querySelector('[data-message="msg_plain"]')
assert.ok(plainRow, "plain notice row should mount")
assert.equal(plainRow.querySelector('[data-slot="collapsible-trigger"]'), null, "plain notice should not be collapsible")
assert.ok(plainRow.textContent?.includes("Goal paused"))

dispose()
window.close()
