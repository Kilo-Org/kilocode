import { describe, expect, it, mock } from "bun:test"
import { rmSync } from "node:fs"
import path from "node:path"
import { build } from "esbuild"
import { createSolidPlugin } from "../script/solid-cache"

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
    const root = path.resolve(import.meta.dir, "..")
    const webview = path.join(root, "webview-ui")
    const solid = path.dirname(Bun.resolveSync("solid-js/package.json", webview))
    const aliases: Record<string, string> = {
      "solid-js": path.join(solid, "dist/solid.js"),
      "solid-js/web": path.join(solid, "web/dist/web.js"),
      "solid-js/store": path.join(solid, "store/dist/store.js"),
    }
    const result = await build({
      entryPoints: [path.join(root, "test/fixtures/agent-manager-preview-render.tsx")],
      bundle: true,
      conditions: ["browser"],
      external: ["happy-dom"],
      format: "esm",
      platform: "node",
      logLevel: "silent",
      loader: { ".css": "empty", ".svg": "text" },
      plugins: [
        {
          name: "solid-dedupe",
          setup(ctx) {
            ctx.onResolve({ filter: /^solid-js(\/web|\/store)?$/ }, (args) => ({ path: aliases[args.path] }))
          },
        },
        {
          name: "worker-url",
          setup(ctx) {
            ctx.onResolve({ filter: /\?worker(&url)?$/ }, (args) => ({ path: args.path, namespace: "worker-url" }))
            ctx.onLoad({ filter: /.*/, namespace: "worker-url" }, () => ({ contents: "export default ''" }))
          },
        },
        createSolidPlugin({ root }),
      ],
      target: "es2022",
      write: false,
    })
    const file = path.join(root, `.agent-manager-preview-render-${crypto.randomUUID()}.mjs`)
    try {
      await Bun.write(file, result.outputFiles[0]!.contents)
      const child = Bun.spawnSync([process.execPath, file], { cwd: webview, stdout: "pipe", stderr: "pipe" })
      expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0)
    } finally {
      rmSync(file, { force: true })
    }
  }, 20_000)
})
