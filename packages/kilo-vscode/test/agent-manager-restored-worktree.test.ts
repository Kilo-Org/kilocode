// The Agent Manager restores a worktree folder deleted on disk from its own worktree card. Once the folder is back, the
// session must stop showing the failed Location load, so the directory whose health entry the host cleared is reloaded.
import { afterAll, describe, expect, mock, test } from "bun:test"
import { OpenCode } from "@opencode/client"

// The reload is an effect, and the package resolves the server build of Solid outside a renderer, where effects never
// run. The panel-data test needs the same mock for its effects.
const CLIENT_SOLID = "solid-js/dist/solid.js"
await mock.module("solid-js", () => import(CLIENT_SOLID))
const CLIENT_STORE = "solid-js/store/dist/store.js"
await mock.module("solid-js/store", () => import(CLIENT_STORE))
const { createEffect, createRoot } = await import("solid-js")
// The webview page: the event stream reconnects on page lifecycle events.
Object.assign(globalThis, {
  window: new EventTarget(),
  document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
})
const { createPanelData } = await import("../webview-ui/agent-manager/v2/panel-data")
const { createAppDirectories } = await import("../webview-ui/agent-manager/app-directories")
const { createProjectStore } = await import("../webview-ui/agent-manager/project/store")
const { reloadRestoredDirectories } = await import("../webview-ui/agent-manager/restored-directories")

const ROOT = "/repo"
const WORKTREE = "/repo/.kilo/worktrees/one"
const PROJECT = "prj_1"

const notFound = `Location not found: ${WORKTREE}`
const worktree = { restored: false, loads: 0 }
const encoder = new TextEncoder()
const streams = new Set<ReadableStreamDefaultController<Uint8Array>>()

const server = Bun.serve({
  port: 0,
  fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/api/location" && url.searchParams.get("location[directory]") === WORKTREE) {
      worktree.loads++
      if (worktree.restored)
        return Response.json({ directory: WORKTREE, project: { id: PROJECT, directory: ROOT, canonical: ROOT } })
      return Response.json(
        { _tag: "LocationNotFoundError", location: { directory: WORKTREE }, message: notFound },
        { status: 404 },
      )
    }
    if (url.pathname === "/api/event") {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streams.add(controller)
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ type: "server.connected", id: "evt_0", created: 0, data: {} })}\n\n`,
            ),
          )
        },
        cancel(controller) {
          streams.delete(controller as unknown as ReadableStreamDefaultController<Uint8Array>)
        },
      })
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    }
    return new Response(JSON.stringify({ _tag: "NotFound", message: "not found" }), { status: 404 })
  },
})

afterAll(() => {
  for (const controller of streams) controller.close()
  server.stop(true)
})

function when(check: () => boolean) {
  return new Promise<void>((resolve) => {
    createEffect(() => {
      if (check()) resolve()
    })
  })
}

function state(health: Record<string, string>) {
  return {
    type: "agentManager.state",
    worktrees: [
      { id: "wt-1", branch: "one", path: WORKTREE, parentBranch: "main", createdAt: "2026-08-01T00:00:00.000Z" },
    ],
    sessions: [],
    worktreeHealth: health,
  } as never
}

describe("reloadRestoredDirectories", () => {
  test("reloads the directory of a worktree folder restored on disk", async () => {
    worktree.restored = false
    worktree.loads = 0
    const store = createProjectStore(PROJECT)
    const directories = createAppDirectories({
      projects: () => [
        {
          id: PROJECT,
          root: ROOT,
          label: "repo",
          expanded: true,
          active: true,
          pinned: false,
          worktrees: [],
          sessions: [],
        } as never,
      ],
      activeProjectId: () => PROJECT,
      store: () => store,
      currentProjectId: () => PROJECT,
      selection: () => "wt-1",
      managedSessions: () => [],
      openTabs: () => [],
    })
    await createRoot(async (dispose) => {
      const panel = createPanelData({ post: () => {}, api: OpenCode.make({ baseUrl: `http://127.0.0.1:${server.port}` }) })
      reloadRestoredDirectories(panel, directories)
      const scope = panel.store(WORKTREE)
      const missing = when(() => scope.failure()?.message === notFound)
      const loaded = when(() => scope.data.location.info()?.directory === WORKTREE)

      // Wait for the client to consume the 404. At request receipt a reload can still reuse the in-flight GET.
      store.applyState(state({ "wt-1": "absent-restorable" }))
      panel.show(directories.visibleDirectories())
      await missing
      expect(worktree.loads).toBe(1)

      // Restore worktree answers with a folder that exists again, so the next push drops its health entry.
      worktree.restored = true
      store.applyState(state({}))
      await loaded
      expect(worktree.loads).toBe(2)
      dispose()
    })
  })
})
