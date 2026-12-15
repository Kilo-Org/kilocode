import assert from "node:assert/strict"
import { Window } from "happy-dom"

const window = new Window({ url: "http://localhost" })
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  Node: window.Node,
  NodeList: window.NodeList,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLDivElement: window.HTMLDivElement,
  HTMLSpanElement: window.HTMLSpanElement,
  HTMLImageElement: window.HTMLImageElement,
  SVGElement: window.SVGElement,
  MutationObserver: window.MutationObserver,
  ResizeObserver: window.ResizeObserver,
  Event: window.Event,
  MouseEvent: window.MouseEvent,
  KeyboardEvent: window.KeyboardEvent,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
})

const { createSignal } = await import("solid-js")
const { render } = await import("solid-js/web")
const { LanguageContext } = await import("../../webview-ui/src/context/language")
const { PreviewPanel } = await import("../../webview-ui/agent-manager/PreviewPanel")

const messages: Record<string, string> = {
  "ui.common.close": "Close",
  "ui.mermaid.zoomIn": "Zoom in",
  "ui.mermaid.zoomOut": "Zoom out",
  "ui.mermaid.zoomReset": "Reset zoom",
}

const language = {
  locale: () => "en" as const,
  setLocale: () => {},
  userOverride: () => "" as const,
  t: (key: string) => messages[key] ?? key,
}

const svg = (shape: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 12"><rect data-shape="${shape}" width="24" height="12" /></svg>`

type Preview = { session: string; kind: "mermaid"; title: string; svg: string }

const createPreview = () => ({
  session: "ses-a",
  kind: "mermaid" as const,
  title: "Zoom",
  svg: svg("one"),
})

const [preview, setPreview] = createSignal<Preview | undefined>(createPreview())
let closed = 0
const trigger = document.createElement("button")
document.body.append(trigger)
trigger.focus()
const root = document.createElement("div")
document.body.append(root)
const dispose = render(
  () => (
    <LanguageContext.Provider value={language}>
      <PreviewPanel
        preview={preview}
        visible={() => true}
        onClose={() => {
          closed++
          setPreview(undefined)
        }}
      />
    </LanguageContext.Provider>
  ),
  root,
)

const panel = root.querySelector<HTMLElement>(".am-preview-panel")
assert.ok(panel, "the preview panel renders")
assert.ok(panel.classList.contains("am-preview-panel-visible"), "the preview panel is visible")
assert.equal(panel.getAttribute("aria-label"), "Zoom")
assert.equal(panel.querySelector(".am-preview-title")?.textContent, "Zoom")
assert.ok(panel.querySelector('use[href="#opencode-icon-eye"]'), "the Mermaid preview uses the eye icon")
assert.ok(panel.querySelector(".am-preview-close"), "the header close button renders")

const body = panel.querySelector<HTMLElement>(".am-preview-body")
assert.ok(body, "the preview body renders")
assert.equal(document.body.querySelector('[data-component="markdown-mermaid-zoom"]'), null, "no full-screen overlay opens")
const diagram = body.querySelector<HTMLElement>('[data-component="markdown-mermaid-diagram"]')
assert.ok(diagram, "the embedded diagram renders in the preview body")
assert.equal(diagram.getAttribute("role"), "group")
assert.equal(diagram.getAttribute("aria-label"), "Zoom")
assert.ok(diagram.querySelector('[data-shape="one"]'), "the sanitized SVG renders in the diagram canvas")

const percent = () => diagram.querySelector<HTMLElement>('[data-slot="markdown-mermaid-zoom-percent"]')!.textContent
assert.equal(percent(), "100%")
diagram.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!.click()
assert.equal(percent(), "125%")
diagram.querySelector<HTMLButtonElement>('button[aria-label="Reset zoom"]')!.click()
assert.equal(percent(), "100%")

// Replacing the active Mermaid preview updates the diagram and resets the local zoom state.
diagram.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!.click()
assert.equal(percent(), "125%")
setPreview({ ...createPreview(), title: "Next", svg: svg("two") })
assert.equal(panel.querySelector(".am-preview-title")?.textContent, "Next")
assert.equal(diagram.getAttribute("aria-label"), "Next")
assert.ok(diagram.querySelector('[data-shape="two"]'), "the replacement diagram renders")
assert.equal(percent(), "100%")

// Escape through PreviewPanel closes the preview and clears the diagram.
diagram.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
assert.equal(closed, 1)
assert.equal(root.querySelector(".am-preview-header"), null, "Escape closes the preview")
assert.equal(document.activeElement, trigger, "Escape restores focus to the Zoom trigger")

// Reopen and close through the focused header button; focus returns to the Zoom trigger.
setPreview(createPreview())
const reopened = root.querySelector<HTMLElement>(".am-preview-panel")
assert.ok(reopened, "the preview reopens")
assert.ok(reopened.querySelector('[data-component="markdown-mermaid-diagram"]'), "the preview reopens")
const close = reopened.querySelector<HTMLButtonElement>(".am-preview-close")!
close.focus()
close.click()
assert.equal(closed, 2)
assert.equal(root.querySelector(".am-preview-header"), null, "closing clears the preview")
assert.equal(document.activeElement, trigger, "header close restores focus to the Zoom trigger")

dispose()
root.remove()
trigger.remove()
await window.happyDOM.close()
