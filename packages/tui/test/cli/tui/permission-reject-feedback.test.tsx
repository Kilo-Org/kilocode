/** @jsxImportSource @opentui/solid */ // kilocode_change - new file
import { ScrollBoxRenderable, TextareaRenderable } from "@opentui/core"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { createSlot, createSolidSlotRegistry, testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import type { PermissionRequest } from "@kilocode/sdk/v2"
import { ArgsProvider } from "../../../src/context/args"
import { KVProvider } from "../../../src/context/kv"
import { LocationProvider } from "../../../src/context/location"
import { PermissionProvider } from "../../../src/context/permission"
import { ProjectProvider } from "../../../src/context/project"
import { SDKProvider } from "../../../src/context/sdk"
import { SyncProvider, useSync } from "../../../src/context/sync"
import { ThemeProvider } from "../../../src/context/theme"
import { ExitProvider } from "../../../src/context/exit"
import { EpilogueProvider } from "../../../src/context/epilogue"
import { ToastProvider } from "../../../src/ui/toast"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "../../../src/keymap"
import { TuiConfigProvider } from "../../../src/config"
import { createPluginRuntime, PluginRuntimeProvider } from "../../../src/plugin/runtime"
import { PermissionPrompt } from "../../../src/routes/session/permission"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { createEventSource, createFetch, directory, json } from "../../fixture/tui-sdk"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { tmpdir } from "../../fixture/fixture"

async function wait(fn: () => boolean, timeout = 4000) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for condition")
    await Bun.sleep(10)
  }
}

async function capture(app: Awaited<ReturnType<typeof testRender>>, text: string, timeout = 4000) {
  const start = Date.now()
  let frame = app.captureCharFrame()
  while (!frame.includes(text)) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for "${text}" in frame:\n${frame}`)
    await app.renderOnce()
    await Bun.sleep(10)
    frame = app.captureCharFrame()
  }
  return frame
}

const diff = ["--- a/demo.txt", "+++ b/demo.txt", "@@ -1 +1 @@", "-world", "+hello", ""].join("\n")

function request(
  metadata: PermissionRequest["metadata"] = { filepath: "/workspace/demo.txt", diff },
): PermissionRequest {
  return {
    id: "perm-reject-1",
    sessionID: "session-1",
    permission: "edit",
    patterns: ["/workspace/demo.txt"],
    metadata,
    always: [],
  }
}

async function mount(
  root: string,
  requests: { path: string; body: unknown }[],
  req: PermissionRequest | (() => PermissionRequest) = request(),
  opts: { exit?: () => void; shortcut?: string } = {},
) {
  await Bun.write(`${root}/kv.json`, JSON.stringify({ animations_enabled: false, vim_enabled: false }))
  const events = createEventSource()
  const calls = createFetch((url) => (url.pathname.endsWith("/reply") ? json(true) : undefined), events)
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const raw = input instanceof Request ? await input.clone().text() : await new Response(init?.body).text()
    if (url.pathname.endsWith("/reply")) requests.push({ path: url.pathname, body: raw ? JSON.parse(raw) : undefined })
    return calls.fetch(input, init)
  }) as typeof globalThis.fetch

  const config = createTuiResolvedConfig(opts.shortcut ? { keybinds: { app_exit: opts.shortcut } } : {})

  function Ready() {
    const sync = useSync()
    const current = createMemo(() => (typeof req === "function" ? req() : req))
    return (
      <Show when={sync.status === "complete"}>
        <ThemeProvider mode="dark" source={{ discover: async () => ({}) }}>
          <LocationProvider>
            <box width={80} height={24}>
              <PermissionPrompt request={current()} directory={directory} />
            </box>
          </LocationProvider>
        </ThemeProvider>
      </Show>
    )
  }

  function Harness() {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    const runtime = {
      ...createPluginRuntime(),
      Slot: createSlot(createSolidSlotRegistry<Record<string, object>>(renderer, {})),
    }
    onCleanup(registerOpencodeKeymap(keymap, renderer, config))
    return (
      <TestTuiContexts directory={root} paths={{ home: root, state: root, worktree: root }}>
        <OpencodeKeymapProvider keymap={keymap}>
          <ArgsProvider>
            <KVProvider>
              <ToastProvider>
                <TuiConfigProvider config={config}>
                  <PluginRuntimeProvider value={runtime}>
                    <SDKProvider url="http://test" directory={directory} fetch={fetch} events={events.source}>
                      <PermissionProvider>
                        <ProjectProvider>
                          <ExitProvider
                            exit={
                              opts.exit ??
                              (() => {
                                throw new Error("Unexpected exit")
                              })
                            }
                          >
                            <EpilogueProvider set={() => {}}>
                              <SyncProvider>
                                <Ready />
                              </SyncProvider>
                            </EpilogueProvider>
                          </ExitProvider>
                        </ProjectProvider>
                      </PermissionProvider>
                    </SDKProvider>
                  </PluginRuntimeProvider>
                </TuiConfigProvider>
              </ToastProvider>
            </KVProvider>
          </ArgsProvider>
        </OpencodeKeymapProvider>
      </TestTuiContexts>
    )
  }

  const app = await testRender(() => <Harness />, { width: 80, height: 24, kittyKeyboard: true })
  try {
    await app.renderOnce()
    await Bun.sleep(200)
    await app.flush()
    return app
  } catch (error) {
    app.renderer.destroy()
    throw error
  }
}

test("managed prompts only offer once or reject and send a manual reply", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const app = await mount(tmp.path, requests, { ...request(), managed: { revision: 7 } })
  try {
    const frame = await capture(app, "Allow once")
    expect(frame).not.toContain("Allow always")
    expect(frame).toContain("Your organization requires a one-time approval for this action.")
    expect(requests).toEqual([])
    app.mockInput.pressEnter()
    await app.flush()
    await wait(() => requests.length > 0)
    expect(requests).toEqual([{ path: "/permission/perm-reject-1/reply", body: { reply: "once", interactive: true } }])
  } finally {
    app.renderer.destroy()
  }
})

test("organization policy approval shows one-time copy and cannot persist", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const app = await mount(tmp.path, requests, {
    ...request(),
    approval: {
      provenance: "organization_policy",
      capabilities: { always: false, automatic: false },
      revalidation: { revision: 7 },
    },
  })
  try {
    const frame = await capture(app, "Allow once")
    expect(frame).toContain("Your organization requires a one-time approval for this action.")
    expect(frame).not.toContain("Your organization has disabled automatic approval")
    expect(frame).not.toContain("Allow always")
    app.mockInput.pressEnter()
    await app.flush()
    await wait(() => requests.length > 0)
    expect(requests).toEqual([{ path: "/permission/perm-reject-1/reply", body: { reply: "once", interactive: true } }])
  } finally {
    app.renderer.destroy()
  }
})

test("manual-only approval explains disabled automatic approval and keeps explicit choices usable", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const app = await mount(tmp.path, requests, {
    ...request(),
    managed: { revision: 7 },
    approval: {
      provenance: "organization_manual",
      capabilities: { always: true, automatic: false },
      revalidation: { revision: 7 },
    },
  })
  try {
    const frame = await capture(app, "Your organization has disabled automatic approval")
    expect(frame.replace(/[┃\s]+/g, " ")).toContain(
      "Your organization has disabled automatic approval, so this action needs your approval.",
    )
    expect(frame).not.toContain("one-time approval")
    expect(frame).toContain("Allow once")
    expect(frame).toContain("Allow always")
    expect(frame).toContain("Reject")
    app.mockInput.pressKey("l")
    await app.flush()
    app.mockInput.pressEnter()
    await capture(app, "Always allow")
    app.mockInput.pressEnter()
    await app.flush()
    await wait(() => requests.length > 0)
    expect(requests).toEqual([
      { path: "/permission/perm-reject-1/reply", body: { reply: "always", interactive: true } },
    ])
  } finally {
    app.renderer.destroy()
  }
})

test("local revalidation keeps the generic prompt and local choices", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const app = await mount(tmp.path, requests, {
    ...request(),
    approval: {
      provenance: "local",
      capabilities: { always: true, automatic: true },
      revalidation: { revision: 7 },
    },
  })
  try {
    const frame = await capture(app, "Allow once")
    expect(frame).toContain("Permission required")
    expect(frame).not.toContain("one-time approval")
    expect(frame).not.toContain("disabled automatic approval")
    expect(frame).toContain("Allow always")
    app.mockInput.pressEnter()
    await app.flush()
    await wait(() => requests.length > 0)
    expect(requests).toEqual([{ path: "/permission/perm-reject-1/reply", body: { reply: "once", interactive: true } }])
  } finally {
    app.renderer.destroy()
  }
})

test("a capability-denied local approval hides always without organization copy", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const app = await mount(tmp.path, requests, {
    ...request(),
    approval: {
      provenance: "local",
      capabilities: { always: false, automatic: true },
    },
  })
  try {
    const frame = await capture(app, "Permission required")
    expect(frame).not.toContain("Allow always")
    expect(frame).not.toContain("one-time approval")
    expect(frame).not.toContain("disabled automatic approval")
  } finally {
    app.renderer.destroy()
  }
})

test("a republished approval update changes the prompt copy and choices", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const [live, setLive] = createSignal<PermissionRequest>({
    ...request(),
    approval: {
      provenance: "organization_policy",
      capabilities: { always: false, automatic: false },
      revalidation: { revision: 7 },
    },
  })
  const app = await mount(tmp.path, requests, live)
  try {
    let frame = await capture(app, "one-time approval")
    expect(frame).not.toContain("Allow always")
    setLive({
      ...request(),
      managed: { revision: 8 },
      approval: {
        provenance: "organization_manual",
        capabilities: { always: true, automatic: false },
        revalidation: { revision: 8 },
      },
    })
    frame = await capture(app, "disabled automatic approval")
    expect(frame).not.toContain("one-time approval")
    expect(frame).toContain("Allow always")
    setLive({
      ...request(),
      approval: {
        provenance: "local",
        capabilities: { always: true, automatic: true },
        revalidation: { revision: 9 },
      },
    })
    await wait(() => !app.captureCharFrame().includes("disabled automatic approval"))
    frame = await capture(app, "Permission required")
    expect(frame).not.toContain("disabled automatic approval")
    expect(frame).not.toContain("one-time approval")
    expect(frame).toContain("Allow always")
  } finally {
    app.renderer.destroy()
  }
})

test("a republished approval update preserves a highlighted choice that remains available", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const [live, setLive] = createSignal<PermissionRequest>({
    ...request(),
    approval: {
      provenance: "organization_policy",
      capabilities: { always: false, automatic: false },
      revalidation: { revision: 7 },
    },
  })
  const app = await mount(tmp.path, requests, live)
  try {
    await capture(app, "one-time approval")
    app.mockInput.pressKey("l")
    await app.flush()
    setLive({
      ...request(),
      managed: { revision: 8 },
      approval: {
        provenance: "organization_manual",
        capabilities: { always: true, automatic: false },
        revalidation: { revision: 8 },
      },
    })
    await capture(app, "disabled automatic approval")
    app.mockInput.pressEnter()
    await app.flush()
    await wait(() => app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    expect(requests).toEqual([])
  } finally {
    app.renderer.destroy()
  }
})

test("withdrawing always while confirming resets to the current permission prompt", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const [live, setLive] = createSignal<PermissionRequest>({
    ...request(),
    managed: { revision: 7 },
    approval: {
      provenance: "organization_manual",
      capabilities: { always: true, automatic: false },
      revalidation: { revision: 7 },
    },
  })
  const app = await mount(tmp.path, requests, live)
  try {
    await capture(app, "disabled automatic approval")
    app.mockInput.pressKey("l")
    await app.flush()
    app.mockInput.pressEnter()
    await capture(app, "Always allow")
    setLive({
      ...request(),
      managed: { revision: 8 },
      approval: {
        provenance: "organization_policy",
        capabilities: { always: false, automatic: false },
        revalidation: { revision: 8 },
      },
    })
    const frame = await capture(app, "one-time approval")
    expect(frame).not.toContain("This will allow")
    expect(frame).not.toContain("Allow always")
    expect(frame).toContain("Allow once")
    expect(requests).toEqual([])
  } finally {
    app.renderer.destroy()
  }
})

test("rejecting a manual-only approval sends an interactive rejection without persisting", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const app = await mount(tmp.path, requests, {
    ...request(),
    approval: {
      provenance: "organization_manual",
      capabilities: { always: true, automatic: false },
      revalidation: { revision: 7 },
    },
  })
  try {
    await capture(app, "disabled automatic approval")
    app.mockInput.pressEscape()
    await app.flush()
    await wait(() => app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    app.mockInput.pressEnter()
    await app.flush()
    const reply = requests.find((item) => item.path === "/permission/perm-reject-1/reply")
    expect(reply).toBeDefined()
    expect((reply?.body as { reply?: string; message?: string; interactive?: boolean })?.reply).toBe("reject")
    expect((reply?.body as { reply?: string; message?: string; interactive?: boolean })?.interactive).toBe(true)
    expect(requests).toHaveLength(1)
  } finally {
    app.renderer.destroy()
  }
})

for (const key of ["c", "x"]) {
  for (const stage of ["permission", "feedback", "always"]) {
    test(`Ctrl+${key} interrupts ${stage} without exiting the app`, async () => {
      await using tmp = await tmpdir()
      const requests: { path: string; body: unknown }[] = []
      let exits = 0
      const app = await mount(tmp.path, requests, request(), {
        exit: () => {
          exits++
        },
        ...(key === "x" ? { shortcut: "ctrl+x" } : {}),
      })
      try {
        await capture(app, "Permission required")
        if (stage === "feedback") {
          app.mockInput.pressEscape()
          await app.flush()
          await wait(() => app.renderer.currentFocusedEditor instanceof TextareaRenderable)
          await app.mockInput.typeText("keep this feedback")
        }
        if (stage === "always") {
          await app.mockInput.pressKey("l")
          await app.flush()
          await app.mockInput.pressEnter()
        }
        const title =
          stage === "feedback" ? "Reject permission" : stage === "always" ? "Always allow" : "Permission required"
        await capture(app, title)
        app.mockInput.pressKey(key, { ctrl: true })
        await app.flush()
        expect(exits).toBe(0)
        if (stage === "always") {
          expect(requests).toEqual([])
          expect(await capture(app, "Permission required")).toContain("Permission required")
        }
        if (stage !== "always") {
          await wait(() => requests.some((item) => item.path === "/permission/perm-reject-1/reply"))
          const reply = requests.find((item) => item.path === "/permission/perm-reject-1/reply")
          expect((reply?.body as { reply?: string }).reply).toBe("reject")
          expect((reply?.body as { message?: string }).message).toBeUndefined()
        }
      } finally {
        app.renderer.destroy()
      }
    })
  }
}

test("Escape cancels feedback and allows rejection again without exiting or replying", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const app = await mount(tmp.path, requests)
  try {
    await capture(app, "Permission required")
    app.mockInput.pressEscape()
    await capture(app, "Reject permission")
    app.mockInput.pressEscape()
    await capture(app, "Permission required")
    app.mockInput.pressEscape()
    await capture(app, "Reject permission")
    expect(requests).toEqual([])
  } finally {
    app.renderer.destroy()
  }
})

test("rejecting a permission stages a feedback prompt and sends the message", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const app = await mount(tmp.path, requests)

  try {
    app.mockInput.pressEscape()
    await app.flush()
    await wait(() => app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    await Bun.sleep(50)
    await app.flush()

    expect(app.renderer.currentFocusedEditor).toBeInstanceOf(TextareaRenderable)

    await app.mockInput.typeText("use spaces, not tabs")
    await app.flush()
    app.mockInput.pressEnter()
    await app.flush()
    await Bun.sleep(50)

    const reply = requests.find((item) => item.path === "/permission/perm-reject-1/reply")
    expect(reply).toBeDefined()
    expect((reply?.body as { reply?: string; message?: string })?.reply).toBe("reject")
    expect((reply?.body as { message?: string })?.message).toBe("use spaces, not tabs")
    expect((reply?.body as { interactive?: boolean })?.interactive).toBe(true)
  } finally {
    app.renderer.destroy()
  }
})

test("rejecting with no feedback omits the message", async () => {
  await using tmp = await tmpdir()
  const requests: { path: string; body: unknown }[] = []
  const app = await mount(tmp.path, requests)

  try {
    app.mockInput.pressEscape()
    await app.flush()
    await wait(() => app.renderer.currentFocusedEditor instanceof TextareaRenderable)
    await Bun.sleep(50)
    await app.flush()
    app.mockInput.pressEnter()
    await app.flush()
    await Bun.sleep(50)

    const reply = requests.find((item) => item.path === "/permission/perm-reject-1/reply")
    expect(reply).toBeDefined()
    expect((reply?.body as { reply?: string })?.reply).toBe("reject")
    expect((reply?.body as { message?: string })?.message).toBeUndefined()
    expect((reply?.body as { interactive?: boolean })?.interactive).toBe(true)
  } finally {
    app.renderer.destroy()
  }
})

test("renders a real edit diff instead of a fallback", async () => {
  await using tmp = await tmpdir()
  const app = await mount(tmp.path, [], request())

  try {
    const frame = await capture(app, "hello")
    expect(frame).toContain("hello")
    expect(frame).toContain("world")
    expect(frame).not.toContain("No changes to review")
    expect(frame).not.toContain("No diff provided")
  } finally {
    app.renderer.destroy()
  }
})

test("shows a no changes fallback for a header-only edit patch", async () => {
  await using tmp = await tmpdir()
  const app = await mount(
    tmp.path,
    [],
    request({ filepath: "/workspace/demo.txt", diff: "--- a/demo.txt\n+++ b/demo.txt" }),
  )

  try {
    const frame = await capture(app, "No changes to review")
    expect(frame).toContain("No changes to review")
    expect(frame).not.toContain("No diff provided")
  } finally {
    app.renderer.destroy()
  }
})

test("shows the no diff provided fallback when metadata has no diff", async () => {
  await using tmp = await tmpdir()
  const app = await mount(tmp.path, [], request({ filepath: "/workspace/demo.txt" }))

  try {
    const frame = await capture(app, "No diff provided")
    expect(frame).toContain("No diff provided")
    expect(frame).not.toContain("No changes to review")
  } finally {
    app.renderer.destroy()
  }
})

test("scrolls a large edit to the last changed line and opens rejection feedback", async () => {
  await using tmp = await tmpdir()
  const lines = Array.from({ length: 200 }, (_, index) => index + 1)
  const patch = [
    "--- a/demo.txt",
    "+++ b/demo.txt",
    "@@ -1,200 +1,200 @@",
    ...lines.map((line) => `-before ${line}`),
    ...lines.map((line) => `+after ${line}`),
    "",
  ].join("\n")
  const app = await mount(tmp.path, [], request({ filepath: "/workspace/demo.txt", diff: patch }))
  try {
    expect(await capture(app, "before 1")).not.toContain("after 200")
    const nodes = app.renderer.root.getChildren()
    for (const node of nodes) nodes.push(...node.getChildren())
    const scroll = nodes.find((node) => node instanceof ScrollBoxRenderable)
    expect(scroll).toBeInstanceOf(ScrollBoxRenderable)
    if (!(scroll instanceof ScrollBoxRenderable)) throw new Error("Missing edit scrollbox")
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.height)
    scroll.scrollTo(scroll.scrollHeight)
    expect(await capture(app, "after 200")).toContain("after 200")
    app.mockInput.pressEscape()
    await app.flush()
    expect(await capture(app, "Reject permission")).toContain("Tell Kilo what to do differently")
  } finally {
    app.renderer.destroy()
  }
})
