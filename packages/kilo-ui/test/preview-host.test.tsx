import { afterEach, expect, test } from "bun:test"
import type { SessionMessageUser } from "@opencode/client"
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
