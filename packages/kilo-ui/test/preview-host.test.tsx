import { afterEach, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import type { SessionMessageUser } from "@opencode/client"
import { MermaidActions } from "../../kilo-ui-base/src/kilocode/mermaid/markdown-mermaid-actions"
import { MermaidDiagramContent } from "../src/components/mermaid-diagram"
import { UserMessageDisplay } from "../src/components/message-part"
import { ToolImages } from "../src/components/tool-images"
import { PreviewHostProvider, type PreviewRequest } from "../src/context/preview"
import { mountRich, waitFor, type Mounted } from "./harness"

let mounted: Mounted[] = []

afterEach(() => {
  for (const view of mounted) view.dispose()
  mounted = []
  document.body.innerHTML = ""
})

const mermaidLabels = {
  rendering: "Rendering",
  renderError: (message: string) => `Render failed: ${message}`,
  errorDefault: "Unable to render",
  errorEmpty: "Empty diagram",
  copied: "Copied",
  copy: "Copy",
  download: "Download",
  copySource: "Copy source",
  copySvg: "Copy SVG",
  copyPng: "Copy PNG",
  downloadSvg: "Download SVG",
  downloadPng: "Download PNG",
  zoom: "Zoom",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  zoomReset: "Reset zoom",
  close: "Close",
}

const mermaidSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" /></svg>'

const noopActions = {
  labels: mermaidLabels,
  svg: () => mermaidSvg,
  onCopySource: async () => {},
  onCopySvg: async () => {},
  onCopyPng: async () => {},
  onDownloadSvg: () => {},
  onDownloadPng: async () => {},
}

const zoomButton = (host: ParentNode) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
    button.textContent?.includes(mermaidLabels.zoom),
  )!

const src = "data:image/png;base64,AA=="
const files = [{ type: "file" as const, uri: src, mime: "image/png", name: "shots/a.png" }]

const message = {
  id: "msg_1",
  type: "user",
  text: "Look",
  time: { created: 1 },
  files: [{ data: "AA==", mime: "image/png", name: "photo.png", source: { type: "uri", uri: "file:///photo.png" } }],
} as unknown as SessionMessageUser

test("without a preview host, a tool image opens the ImagePreview dialog", async () => {
  const view = mountRich(() => <ToolImages files={files} />)
  mounted.push(view)
  view.host.querySelector<HTMLElement>('[data-slot="tool-image"]')!.click()
  const image = await waitFor(() =>
    document.body.querySelector<HTMLImageElement>('[data-component="image-preview"] [data-slot="image-preview-image"]'),
  )
  expect(image.getAttribute("src")).toBe(src)
  expect(image.getAttribute("alt")).toBe("shots/a.png")
})

test("a preview host opens the image and skips the dialog", () => {
  const opened: PreviewRequest[] = []
  const view = mountRich(() => (
    <PreviewHostProvider
      value={{
        openPreview: (preview) => {
          opened.push(preview)
          return true
        },
      }}
    >
      <ToolImages files={files} />
    </PreviewHostProvider>
  ))
  mounted.push(view)
  view.host.querySelector<HTMLElement>('[data-slot="tool-image"]')!.click()
  expect(opened).toEqual([{ kind: "image", title: "shots/a.png", src, alt: "shots/a.png" }])
  expect(document.body.querySelector('[data-component="image-preview"]')).toBeNull()
})

test("a preview host that declines keeps the ImagePreview dialog fallback", async () => {
  const view = mountRich(() => (
    <PreviewHostProvider value={{ openPreview: () => false }}>
      <ToolImages files={files} />
    </PreviewHostProvider>
  ))
  mounted.push(view)
  view.host.querySelector<HTMLElement>('[data-slot="tool-image"]')!.click()
  const image = await waitFor(() =>
    document.body.querySelector<HTMLImageElement>('[data-component="image-preview"] [data-slot="image-preview-image"]'),
  )
  expect(image.getAttribute("src")).toBe(src)
})

test("a user message image goes to the preview host", () => {
  const opened: PreviewRequest[] = []
  const view = mountRich(() => (
    <PreviewHostProvider
      value={{
        openPreview: (preview) => {
          opened.push(preview)
          return true
        },
      }}
    >
      <UserMessageDisplay message={message} />
    </PreviewHostProvider>
  ))
  mounted.push(view)
  view.host.querySelector<HTMLElement>('[data-slot="user-message-attachment"]')!.click()
  expect(opened).toEqual([{ kind: "image", title: "photo.png", src, alt: "photo.png" }])
  expect(document.body.querySelector('[data-component="image-preview"]')).toBeNull()
})

test("an explicit onOpenImage handler runs before the preview host", () => {
  const opened: PreviewRequest[] = []
  const handled: string[] = []
  const view = mountRich(() => (
    <PreviewHostProvider
      value={{
        openPreview: (preview) => {
          opened.push(preview)
          return true
        },
      }}
    >
      <UserMessageDisplay
        message={message}
        onOpenImage={(_uri, name) => {
          handled.push(name ?? "")
          return true
        }}
      />
    </PreviewHostProvider>
  ))
  mounted.push(view)
  view.host.querySelector<HTMLElement>('[data-slot="user-message-attachment"]')!.click()
  expect(handled).toEqual(["photo.png"])
  expect(opened).toEqual([])
  expect(document.body.querySelector('[data-component="image-preview"]')).toBeNull()
})

test("without a preview host, a user message image opens the ImagePreview dialog", async () => {
  const view = mountRich(() => <UserMessageDisplay message={message} />)
  mounted.push(view)
  view.host.querySelector<HTMLElement>('[data-slot="user-message-attachment"]')!.click()
  const image = await waitFor(() =>
    document.body.querySelector<HTMLImageElement>('[data-component="image-preview"] [data-slot="image-preview-image"]'),
  )
  expect(image.getAttribute("src")).toBe(src)
  expect(image.getAttribute("alt")).toBe("photo.png")
})

test("Mermaid Zoom asks the host callback first and skips the local overlay when handled", () => {
  const calls: string[] = []
  const view = mountRich(() => (
    <MermaidActions
      {...noopActions}
      onZoom={() => {
        calls.push("zoom")
        return true
      }}
    />
  ))
  mounted.push(view)
  zoomButton(view.host).click()
  expect(calls).toEqual(["zoom"])
  expect(document.body.querySelector('[data-component="markdown-mermaid-zoom"]')).toBeNull()
})

test("Mermaid Zoom keeps the local overlay when the host declines", () => {
  const view = mountRich(() => <MermaidActions {...noopActions} onZoom={() => false} />)
  mounted.push(view)
  zoomButton(view.host).click()
  expect(document.body.querySelector('[data-component="markdown-mermaid-zoom"]')?.getAttribute("role")).toBe("dialog")
})

test("without a host callback, Mermaid Zoom opens the existing overlay and closes on Escape", () => {
  const view = mountRich(() => <MermaidActions {...noopActions} />)
  mounted.push(view)
  const zoom = zoomButton(view.host)
  zoom.focus()
  zoom.click()
  const overlay = document.body.querySelector<HTMLElement>('[data-component="markdown-mermaid-zoom"]')
  expect(overlay?.getAttribute("role")).toBe("dialog")
  expect(overlay?.getAttribute("aria-modal")).toBe("true")
  expect(document.activeElement).toBe(overlay?.querySelector('[data-slot="markdown-mermaid-zoom-panel"]'))
  expect(overlay?.querySelector('[data-slot="markdown-mermaid-zoom-title"]')?.textContent).toBe(mermaidLabels.zoom)
  expect(overlay?.querySelector('[data-slot="markdown-mermaid-zoom-canvas"]')?.innerHTML).toContain("<svg")
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
  expect(document.body.querySelector('[data-component="markdown-mermaid-zoom"]')).toBeNull()
  expect(document.activeElement).toBe(zoom)
})

test("an embedded Mermaid diagram sanitizes untrusted SVG before writing it to the canvas", async () => {
  const [markup, setMarkup] = createSignal(
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect data-shape="one" /><script>alert(1)</script></svg>',
  )
  const view = mountRich(() => <MermaidDiagramContent svg={() => markup()} labels={mermaidLabels} />)
  mounted.push(view)
  const canvas = view.host.querySelector<HTMLElement>('[data-slot="markdown-mermaid-zoom-canvas"]')!
  expect(canvas.innerHTML).toContain("<svg")
  expect(canvas.innerHTML).toContain('data-shape="one"')
  expect(canvas.innerHTML).not.toContain("<script")

  setMarkup(
    '<svg xmlns="http://www.w3.org/2000/svg"><circle data-shape="two" /><script>alert(1)</script></svg>',
  )
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(canvas.innerHTML).toContain('data-shape="two"')
  expect(canvas.innerHTML).not.toContain("<script")
})

test("unmounting an embedded Mermaid diagram does not steal focus from another control", () => {
  const previous = document.createElement("button")
  const next = document.createElement("button")
  document.body.append(previous, next)
  previous.focus()
  const view = mountRich(() => <MermaidDiagramContent svg={() => mermaidSvg} labels={mermaidLabels} />)
  mounted.push(view)
  const root = view.host.querySelector<HTMLElement>('[data-component="markdown-mermaid-diagram"]')!
  expect(document.activeElement).toBe(root)
  next.focus()
  view.dispose()
  mounted = mounted.filter((item) => item !== view)
  expect(document.activeElement).toBe(next)
  previous.remove()
  next.remove()
})

test("an embedded Mermaid diagram fills its host without a portal and keeps zoom and focus behavior", () => {
  const previous = document.createElement("button")
  document.body.append(previous)
  previous.focus()
  let closed = 0
  const view = mountRich(() => (
    <MermaidDiagramContent svg={() => mermaidSvg} labels={mermaidLabels} onClose={() => closed++} />
  ))
  mounted.push(view)
  const root = view.host.querySelector<HTMLElement>('[data-component="markdown-mermaid-diagram"]')!
  expect(document.body.querySelector('[data-component="markdown-mermaid-zoom"]')).toBeNull()
  expect(root.getAttribute("role")).toBe("group")
  expect(root.getAttribute("aria-label")).toBe(mermaidLabels.zoom)
  expect(root.tabIndex).toBe(0)
  expect(document.activeElement).toBe(root)
  expect(root.querySelector('[data-slot="markdown-mermaid-zoom-canvas"]')?.innerHTML).toContain("<rect")

  const percent = root.querySelector<HTMLElement>('[data-slot="markdown-mermaid-zoom-percent"]')!
  expect(percent.textContent).toBe("100%")
  root.querySelector<HTMLButtonElement>(`button[title="${mermaidLabels.zoomIn}"]`)!.click()
  expect(percent.textContent).toBe("125%")
  root.querySelector<HTMLButtonElement>(`button[title="${mermaidLabels.zoomReset}"]`)!.click()
  expect(percent.textContent).toBe("100%")

  root.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }))
  expect(percent.textContent).toBe("125%")
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }))
  expect(percent.textContent).toBe("100%")

  const viewport = root.querySelector<HTMLElement>('[data-slot="markdown-mermaid-zoom-viewport"]')!
  viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true, cancelable: true }))
  expect(percent.textContent).toBe("125%")
  root.querySelector<HTMLButtonElement>(`button[title="${mermaidLabels.zoomReset}"]`)!.click()
  viewport.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 10, clientY: 20, pointerId: 1, bubbles: true }))
  viewport.dispatchEvent(
    new PointerEvent("pointermove", { clientX: 30, clientY: 50, buttons: 1, pointerId: 1, bubbles: true }),
  )
  viewport.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, bubbles: true }))
  expect(root.querySelector<HTMLElement>('[data-slot="markdown-mermaid-zoom-canvas"]')!.style.transform).toContain(
    "translate(20px, 30px)",
  )

  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
  expect(closed).toBe(1)

  view.dispose()
  mounted = mounted.filter((item) => item !== view)
  expect(document.activeElement).toBe(previous)
  previous.remove()
})
