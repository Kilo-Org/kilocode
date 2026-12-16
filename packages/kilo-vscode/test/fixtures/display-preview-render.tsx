import assert from "node:assert/strict"
import { Window } from "happy-dom"

const window = new Window({ url: "http://localhost" })
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  Node: window.Node,
  NodeList: window.NodeList,
  HTMLCollection: window.HTMLCollection,
  DOMRect: window.DOMRect,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLDivElement: window.HTMLDivElement,
  HTMLSpanElement: window.HTMLSpanElement,
  HTMLAnchorElement: window.HTMLAnchorElement,
  HTMLImageElement: window.HTMLImageElement,
  HTMLPreElement: window.HTMLPreElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  HTMLSelectElement: window.HTMLSelectElement,
  HTMLTemplateElement: window.HTMLTemplateElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLButtonElement: window.HTMLButtonElement,
  SVGElement: window.SVGElement,
  DocumentFragment: window.DocumentFragment,
  Text: window.Text,
  Comment: window.Comment,
  NodeFilter: window.NodeFilter,
  MutationObserver: window.MutationObserver,
  ResizeObserver: window.ResizeObserver,
  IntersectionObserver: window.IntersectionObserver,
  Event: window.Event,
  MouseEvent: window.MouseEvent,
  customElements: window.customElements,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
})
Object.assign(globalThis, {
  acquireVsCodeApi: () => ({ postMessage: () => undefined, getState: () => undefined, setState: () => undefined }),
})
Object.assign(window, { KILO_SETTINGS: {} })

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const { render } = await import("solid-js/web")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { VSCodeProvider } = await import("../../webview-ui/src/context/vscode")
const { LanguageProvider } = await import("../../webview-ui/src/context/language")
const { V2Scope } = await import("../../webview-ui/src/v2/client")
const { SettingsConfigProvider } = await import("../../webview-ui/src/v2/settings-config")
const { default: DisplayTab } = await import("../../webview-ui/src/components/settings/DisplayTab")

// The scopes the Display tab reads: the live config list and the opening of a link. The preview itself draws only
// from its fixtures, so the rest stays empty.
const scope = {
  connection: { status: () => "connected" },
  report: () => undefined,
  directory: "/preview",
  open: () => undefined,
  api: {
    rpc: () => ({ settings: async () => ({ enabled: true, source: "default" }) }),
    session: { diff: async () => [] },
  },
  data: { location: { config: { list: () => [], sync: async () => undefined } }, on: () => () => {} },
} as never

const root = document.createElement("div")
document.body.append(root)
const dispose = render(
  () => (
    <DialogProvider>
      <VSCodeProvider>
        <LanguageProvider>
          <V2Scope value={scope}>
            <SettingsConfigProvider>
              <DisplayTab />
            </SettingsConfigProvider>
          </V2Scope>
        </LanguageProvider>
      </VSCodeProvider>
    </DialogProvider>
  ),
  root,
)

const preview = () => root.querySelector<HTMLElement>(".settings-session-preview")!

// The sample streams before the tools run, so the first paint covers the reasoning block.
await wait(300)
assert.ok(preview(), "the Display tab renders the preview")
assert.ok(
  preview().querySelector('[data-component="reasoning-part"]'),
  "the reasoning block renders through the rich content providers",
)

// Give the playback enough painted time to reach its final frame.
await wait(2700)
const tool = (name: string) =>
  preview().querySelector(`[data-component="tool-part-wrapper"][data-part-type="tool"][data-tool="${name}"]`)
for (const name of ["sample_docs_lookup", "edit", "execute", "shell"])
  assert.ok(tool(name), `${name} renders in the preview`)
assert.ok(preview().querySelector('[data-part-type="text"]'), "the answer part renders")

const slider = root.querySelector<HTMLInputElement>('input[type="range"][aria-label="Maximum Session Width"]')!
const field = slider
  .closest('[data-slot="settings-row"]')!
  .querySelector<HTMLInputElement>('input[inputmode="numeric"]')!
assert.equal(slider.value, "98")
for (const [width, position] of [
  ["0", "201"],
  ["25", "40"],
  ["40", "40"],
  ["200", "200"],
  ["201", "200"],
  ["300", "200"],
]) {
  field.value = width
  field.dispatchEvent(new window.Event("input", { bubbles: true }))
  field.dispatchEvent(new window.Event("blur"))
  assert.equal(slider.value, position, `slider position for ${width}ch`)
  assert.equal(field.value, width, "the slider does not clamp the exact setting")
}
for (const [position, width] of [
  ["40", "40"],
  ["200", "200"],
  ["201", "0"],
]) {
  slider.value = position
  slider.dispatchEvent(new window.Event("input", { bubbles: true }))
  assert.equal(field.value, width, `exact setting for slider position ${position}`)
}

dispose()
root.remove()
await window.happyDOM.close()
