import { describe, expect, it, mock } from "bun:test"
import { solidDomFixture } from "./fixtures/solid-dom"

// The preview clears through a Solid effect; the package resolves the server build outside a renderer, where
// effects never run. Use the client build so session and selection changes clear the preview.
const CLIENT_SOLID = "solid-js/dist/solid.js"
await mock.module("solid-js", () => import(CLIENT_SOLID))
const { createRoot, createSignal } = await import("solid-js")
const { SidePanel } = await import("../webview-ui/agent-manager/side-panel-layout")
const { createSidePanel } = await import("../webview-ui/agent-manager/side-panel-state")
const { createPreviewState } = await import("../webview-ui/agent-manager/preview")

const image = (src: string, title = "shot.png") => ({ kind: "image" as const, title, src, alt: title })
const mermaid = (svg: string, title = "Zoom") => ({ kind: "mermaid" as const, title, svg })
const imageSrc = (preview: { kind: string; src?: string } | undefined) =>
  preview?.kind === "image" ? preview.src : undefined

function setup() {
  const [selection, setSelection] = createSignal<string | null>("wt-a")
  const [session, setSession] = createSignal<string | undefined>("ses-a")
  let panels!: ReturnType<typeof createSidePanel>
  const preview = createPreviewState({
    session,
    selection,
    show: () => panels.open(SidePanel.Preview),
    hide: () => panels.close(SidePanel.Preview),
  })
  panels = createSidePanel({
    project: () => "project-a",
    selection,
    current: () => session(),
    visible: (value) => value !== SidePanel.Preview || !!preview.preview(),
  })
  return { selection, setSelection, session, setSession, panels, preview }
}

describe("agent manager preview panel", () => {
  it("opens a session-owned preview panel and replaces the active preview", () => {
    createRoot((dispose) => {
      const state = setup()
      expect(state.preview.open(image("one.png"))).toBe(true)
      expect(state.panels.panel()).toBe(SidePanel.Preview)
      expect(state.panels.selected()).toBe(SidePanel.Preview)
      expect(state.panels.session()).toBeDefined()
      expect(state.preview.preview()).toEqual({
        session: "ses-a",
        kind: "image",
        title: "shot.png",
        src: "one.png",
        alt: "shot.png",
      })

      expect(state.preview.open(image("two.png", "two.png"))).toBe(true)
      expect(imageSrc(state.preview.preview())).toBe("two.png")
      expect(state.panels.panel()).toBe(SidePanel.Preview)
      dispose()
    })
  })

  it("requires a session and keeps the panel hidden when the preview belongs to another session", () => {
    createRoot((dispose) => {
      const state = setup()
      state.setSession(undefined)
      expect(state.preview.open(image("one.png"))).toBe(false)
      expect(state.preview.preview()).toBeUndefined()
      expect(state.panels.panel()).toBeNull()

      state.setSession("ses-a")
      state.panels.open(SidePanel.Preview)
      expect(state.panels.selected()).toBe(SidePanel.Preview)
      expect(state.panels.panel()).toBeNull()

      expect(state.preview.open(image("one.png"))).toBe(true)
      expect(state.panels.panel()).toBe(SidePanel.Preview)
      dispose()
    })
  })

  it("clears the preview when the session changes", async () => {
    let dispose!: () => void
    let state!: ReturnType<typeof setup>
    createRoot((d) => {
      dispose = d
      state = setup()
    })
    await Promise.resolve()
    state.preview.open(image("one.png"))
    state.setSession("ses-b")
    expect(state.preview.preview()).toBeUndefined()
    state.setSession("ses-a")
    expect(state.preview.preview()).toBeUndefined()
    expect(state.panels.panel()).toBeNull()
    dispose()
  })

  it("clears the preview when the selection changes", async () => {
    let dispose!: () => void
    let state!: ReturnType<typeof setup>
    createRoot((d) => {
      dispose = d
      state = setup()
    })
    await Promise.resolve()
    state.preview.open(image("one.png"))
    state.setSelection("wt-b")
    expect(state.preview.preview()).toBeUndefined()
    state.setSelection("wt-a")
    expect(state.preview.preview()).toBeUndefined()
    expect(state.panels.panel()).toBeNull()
    dispose()
  })

  it("closes the preview and its panel", () => {
    createRoot((dispose) => {
      const state = setup()
      state.preview.open(image("one.png"))
      state.preview.close()
      expect(state.preview.preview()).toBeUndefined()
      expect(state.panels.panel()).toBeNull()
      dispose()
    })
  })

  it("toggles the panel without clearing the active preview", () => {
    createRoot((dispose) => {
      const state = setup()
      state.preview.toggle(false)
      expect(state.panels.panel()).toBeNull()

      state.preview.open(image("one.png"))
      state.preview.toggle(true)
      expect(state.panels.panel()).toBeNull()
      expect(imageSrc(state.preview.preview())).toBe("one.png")

      state.preview.toggle(false)
      expect(state.panels.panel()).toBe(SidePanel.Preview)
      expect(imageSrc(state.preview.preview())).toBe("one.png")
      dispose()
    })
  })

  it("opens a Mermaid preview, replaces the active preview, and clears it on close", () => {
    createRoot((dispose) => {
      const state = setup()
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>diagram</title></svg>'
      expect(state.preview.open(image("one.png"))).toBe(true)
      expect(state.preview.open(mermaid(svg))).toBe(true)
      expect(state.panels.panel()).toBe(SidePanel.Preview)
      expect(state.preview.preview()).toEqual({
        session: "ses-a",
        kind: "mermaid",
        title: "Zoom",
        svg,
      })

      const next = '<svg xmlns="http://www.w3.org/2000/svg"><title>next</title></svg>'
      expect(state.preview.open(mermaid(next, "Next"))).toBe(true)
      expect(state.preview.preview()).toEqual({
        session: "ses-a",
        kind: "mermaid",
        title: "Next",
        svg: next,
      })

      state.preview.close()
      expect(state.preview.preview()).toBeUndefined()
      expect(state.panels.panel()).toBeNull()
      dispose()
    })
  })

  it("clears a Mermaid preview when the selection changes", async () => {
    let dispose!: () => void
    let state!: ReturnType<typeof setup>
    createRoot((d) => {
      dispose = d
      state = setup()
    })
    await Promise.resolve()
    state.preview.open(mermaid("<svg></svg>"))
    state.setSelection("wt-b")
    expect(state.preview.preview()).toBeUndefined()
    expect(state.panels.panel()).toBeNull()
    dispose()
  })

  it("renders a Mermaid preview in the inspector panel without the full-screen overlay", async () => {
    const fixture = solidDomFixture("agent-manager-preview-render", { svg: "text", worker: /\?worker(&url)?$/ })
    try {
      await fixture.build()
      fixture.run()
    } finally {
      fixture.cleanup()
    }
  }, 20_000)
})
