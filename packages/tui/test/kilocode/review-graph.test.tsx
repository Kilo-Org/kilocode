import type { OpenCodeEvent } from "@opencode/client"
import type { Plugin } from "@opencode/plugin/tui"
import type { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { SessionID } from "@opencode/schema/session-id"
import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { createReviewGraphStore, reviewGraph } from "../../src/kilocode/review-graph"
import { createAppFixture } from "../fixture/app"
import { tmpdir } from "../fixture/fixture"
import { directory, json } from "../fixture/tui-client"

const makeSummary = (sessionID: string, overrides?: Partial<KiloReviewRpc.GraphSummary>): KiloReviewRpc.GraphSummary => {
  const mermaid = [
    "flowchart TD",
    '  subgraph B1["B1 · 1 file · 1 hunk"]',
    '    H1["H1 auth.ts:1-3 · verifyToken"]',
    "  end",
    '  subgraph B2["B2 · 1 file · 1 hunk"]',
    '    H2["H2 session.ts:1-4 · createSession"]',
    "  end",
    "  H1 -->|def-use: verifyToken| H2",
  ].join("\n")

  return {
    sessionID: SessionID.make(sessionID),
    reviewId: "rev_tui_test_r1",
    title: "Running /review: 2 file(s), 2 hunk(s) across 2 batch(es)...",
    mermaid,
    markdown: [
      "```mermaid",
      mermaid,
      "```",
      "",
      "### B1 · 1 file · 1 hunk · 0 external callers",
      "",
      "**Hunks**",
      "- H1 src/auth.ts:1-3 (verifyToken)",
    ].join("\n"),
    batches: [
      {
        id: "B1",
        files: ["src/auth.ts"],
        isPureEcho: false,
        status: "done",
        findingsCount: 0,
        hunks: [{ id: "H1", file: "src/auth.ts", range: "1-3", symbol: "verifyToken", provenance: "P1" }],
        edges: [
          {
            from: "H1",
            to: "H2",
            kind: "def-use",
            symbol: "verifyToken",
            targetBatch: "B2",
            targetFile: "src/session.ts",
          },
        ],
        callers: [{ file: "src/api.ts", line: 42, symbol: "verifyToken" }],
        totalCallers: 1,
      },
      {
        id: "B2",
        files: ["src/session.ts"],
        isPureEcho: false,
        status: "running",
        findingsCount: 0,
        hunks: [{ id: "H2", file: "src/session.ts", range: "1-4", symbol: "createSession", provenance: "manual" }],
        edges: [],
        callers: [],
        totalCallers: 0,
      },
    ],
    stats: { files: 2, hunks: 2, batches: 2, externalCallers: 1 },
    updatedAt: 1_000,
    ...overrides,
  }
}

describe("TUI review graph store and session panel", () => {
  test("createReviewGraphStore guards stale loads against newer SSE updates", async () => {
    let resolveLoad: ((value: KiloReviewRpc.GraphSummary | null) => void) | undefined
    const store = createReviewGraphStore({
      stored: () => "/repo",
      getGraph: () =>
        new Promise((resolve) => {
          resolveLoad = resolve
        }),
    })

    const pending = store.load("ses_1")
    store.set("ses_1", makeSummary("ses_1", { reviewId: "rev_fresh" }))
    resolveLoad?.(makeSummary("ses_1", { reviewId: "rev_stale" }))
    await pending

    expect(store.get("ses_1")?.reviewId).toBe("rev_fresh")

    store.set("ses_1", null)
    expect(store.get("ses_1")).toBeUndefined()
  })

  test("createReviewGraphStore applies a fresh load without a newer SSE update", async () => {
    const store = createReviewGraphStore({
      stored: () => "/repo",
      getGraph: async (sessionID) => makeSummary(sessionID, { reviewId: "rev_loaded" }),
    })

    expect(store.get("ses_1")).toBeUndefined()
    await store.load("ses_1")

    expect(store.get("ses_1")?.reviewId).toBe("rev_loaded")
  })

  test("reloads review graph reactively when navigating between sessions", async () => {
    const [route, setRoute] = createSignal<{ type: "home" } | { type: "session"; sessionID: string }>({ type: "home" })
    const loaded: string[] = []
    const cleanup = reviewGraph({
      client: {
        rpc: () => ({
          getGraph: async ({ sessionID }: { sessionID: string }) => {
            loaded.push(sessionID)
            return makeSummary(sessionID)
          },
          getStatus: async () => ({
            active: false,
            kind: null,
            phase: null,
            reviewId: null,
            completedBatches: 0,
            totalBatches: 0,
          }),
          events: { on: () => () => {} },
        }),
      },
      data: {
        session: { get: () => ({ location: { directory } }) },
        on: () => () => {},
      },
      ui: {
        router: { current: route },
        panel: { open: () => false, close: () => {}, current: () => undefined },
        slot: () => () => {},
      },
      keymap: { layer: () => () => {} },
    } as unknown as Plugin.Context)

    try {
      expect(loaded).toEqual([])
      setRoute({ type: "session", sessionID: "ses_nav_1" })
      await Promise.resolve()
      expect(loaded).toEqual(["ses_nav_1"])

      setRoute({ type: "session", sessionID: "ses_nav_2" })
      await Promise.resolve()
      expect(loaded).toEqual(["ses_nav_1", "ses_nav_2"])
    } finally {
      cleanup()
    }
  })

  test("updates sidebar on graphUpdated SSE without opening session.panel, opens navigable tree via /review-graph, and closes on Escape", async () => {
    const sessionID = "ses_review_graph_panel"
    const summary = makeSummary(sessionID)
    let currentGraph: KiloReviewRpc.GraphSummary | null = null

    await using state = await tmpdir()
    await using setup = await createAppFixture({
      width: 140,
      height: 44,
      state: state.path,
      args: { sessionID },
      fetch: (url) => {
        if (url.pathname === `/api/session/${sessionID}`) {
          return json({
            data: {
              id: sessionID,
              projectID: "proj_test",
              title: "Review graph panel test",
              location: { directory },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: 0, updated: 0 },
            },
          })
        }
        if (url.pathname === `/api/session/${sessionID}/message`) return json({ data: [], cursor: {} })
        if (url.pathname === `/api/session/${sessionID}/inbox` || url.pathname === `/api/session/${sessionID}/permission`) {
          return json({ data: [] })
        }
        if (url.pathname === "/api/rpc/kilocode.review/getGraph") {
          return json({ output: currentGraph })
        }
        return undefined
      },
    })
    await setup.ready

    // Emit rpc.kilocode.review.graphUpdated SSE event — updates the sidebar summary without hijacking the panel.
    currentGraph = summary
    setup.events.emit({
      id: "evt_review_graph_1",
      type: "rpc.kilocode.review.graphUpdated",
      created: Date.now(),
      data: {
        sessionID,
        graph: summary,
      },
    } as unknown as OpenCodeEvent)

    // SSE updates the sidebar summary without hijacking the panel.
    const sidebarFrame = await setup.waitForFrame((text) => text.includes("Review Batches (1/2)"))
    expect(sidebarFrame).toContain("B1")
    expect(sidebarFrame).toContain("B2")
    expect(setup.renderer.root.findDescendantById("review-graph-panel")).toBeUndefined()

    // Running /review-graph opens the navigable vertical tree/DAG panel.
    await setup.mockInput.typeText("/review-graph")
    await setup.waitForFrame((text) => text.includes("Toggle review graph"))
    setup.mockInput.pressEnter()
    await setup.waitFor(() => setup.renderer.root.findDescendantById("review-graph-panel") !== undefined)

    const panelFrame = await setup.waitForFrame(
      (text) =>
        text.includes("Running /review:") &&
        text.includes("H1 src/auth.ts:1-3 (verifyToken) [P1]") &&
        text.includes("def-use:verifyToken") &&
        text.includes("caller src/api.ts:42 [verifyToken]"),
    )
    expect(panelFrame).toContain("B1")
    expect(panelFrame).toContain("B2")

    // Navigating with j + Enter expands B2 in the vertical tree.
    setup.mockInput.pressKey("j")
    setup.mockInput.pressEnter()
    const expandedFrame = await setup.waitForFrame((text) =>
      text.includes("H2 src/session.ts:1-4 (createSession) [manual]"),
    )
    expect(expandedFrame).toContain("B2")

    // Live batch status SSE update for the same reviewId updates B2 in place without collapsing or resetting navigation.
    setup.events.emit({
      id: "evt_review_graph_2",
      type: "rpc.kilocode.review.graphUpdated",
      created: Date.now(),
      data: {
        sessionID,
        graph: {
          ...summary,
          updatedAt: 2_000,
          batches: summary.batches!.map((b) => (b.id === "B2" ? { ...b, status: "done" as const } : b)),
        },
      },
    } as unknown as OpenCodeEvent)
    const updatedFrame = await setup.waitForFrame(
      (text) =>
        text.includes("✓ B2") && text.includes("H2 src/session.ts:1-4 (createSession) [manual]"),
    )
    expect(updatedFrame).toContain("H2 src/session.ts:1-4 (createSession) [manual]")

    // A subsequent review with a new reviewId reusing batch/hunk IDs ("B1"/"H1") replaces stale tree details.
    const nextSummary = makeSummary(sessionID, {
      reviewId: "rev_tui_test_r2",
      title: "Running /review: 2 file(s), 2 hunk(s) across 2 batch(es) [cycle 2]",
      batches: [
        {
          id: "B1",
          files: ["src/billing.ts"],
          isPureEcho: false,
          status: "done",
          findingsCount: 1,
          hunks: [{ id: "H1", file: "src/billing.ts", range: "10-18", symbol: "chargeCard", provenance: "P2" }],
          edges: [
            {
              from: "H1",
              to: "H2",
              kind: "def-use",
              symbol: "chargeCard",
              targetBatch: "B2",
              targetFile: "src/checkout.ts",
            },
          ],
          callers: [{ file: "src/webhook.ts", line: 88, symbol: "chargeCard" }],
          totalCallers: 1,
        },
        {
          id: "B2",
          files: ["src/checkout.ts"],
          isPureEcho: false,
          status: "pending",
          findingsCount: 0,
          hunks: [{ id: "H2", file: "src/checkout.ts", range: "5-12", symbol: "submitOrder", provenance: "P2" }],
          edges: [],
          callers: [],
          totalCallers: 0,
        },
      ],
    })
    setup.events.emit({
      id: "evt_review_graph_3",
      type: "rpc.kilocode.review.graphUpdated",
      created: Date.now(),
      data: {
        sessionID,
        graph: nextSummary,
      },
    } as unknown as OpenCodeEvent)
    const nextReviewFrame = await setup.waitForFrame(
      (text) =>
        text.includes("H1 src/billing.ts:10-18 (chargeCard) [P2]") &&
        text.includes("def-use:chargeCard") &&
        text.includes("caller src/webhook.ts:88 [chargeCard]"),
    )
    expect(nextReviewFrame).not.toContain("src/auth.ts")

    // Pressing Escape closes the focused review-graph panel.
    setup.mockInput.pressEscape()
    await setup.waitFor(() => setup.renderer.root.findDescendantById("review-graph-panel") === undefined)
  }, 30_000)

  test("shows preparing review status in prompt footer, cancels on double-Escape, and saves parallelism via /review-parallelism", async () => {
    const sessionID = "ses_review_cancel_and_parallelism"
    let cancelCalls = 0
    const savedPatches: KiloReviewRpc.SetSettingsInput[] = []
    let settings: KiloReviewRpc.ReviewSettings = {
      autoReviewEnabled: false,
      reviewModel: null,
      autoReviewModel: null,
      reviewParallelism: null,
    }

    await using state = await tmpdir()
    await using setup = await createAppFixture({
      width: 140,
      height: 44,
      state: state.path,
      args: { sessionID },
      fetch: async (url, request) => {
        if (url.pathname === `/api/session/${sessionID}`) {
          return json({
            data: {
              id: sessionID,
              projectID: "proj_test",
              title: "Review cancel & parallelism test",
              location: { directory },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: 0, updated: 0 },
            },
          })
        }
        if (url.pathname === `/api/session/${sessionID}/message`) return json({ data: [], cursor: {} })
        if (url.pathname === `/api/session/${sessionID}/inbox` || url.pathname === `/api/session/${sessionID}/permission`) {
          return json({ data: [] })
        }
        if (url.pathname === "/api/rpc/kilocode.review/getGraph") return json({ output: null })
        if (url.pathname === "/api/rpc/kilocode.review/getStatus") {
          return json({
            output: { active: false, kind: null, phase: null, reviewId: null, completedBatches: 0, totalBatches: 0 },
          })
        }
        if (url.pathname === "/api/rpc/kilocode.review/cancel") {
          cancelCalls += 1
          return json({ output: { cancelled: true } })
        }
        if (url.pathname === "/api/rpc/kilocode.review/getSettings") return json({ output: settings })
        if (url.pathname === "/api/rpc/kilocode.review/setSettings") {
          const body = (await request.json()) as { input?: KiloReviewRpc.SetSettingsInput }
          const patch = body.input ?? {}
          savedPatches.push(patch)
          settings = {
            ...settings,
            ...(patch.reviewParallelism !== undefined ? { reviewParallelism: patch.reviewParallelism } : {}),
          }
          return json({ output: settings })
        }
        return undefined
      },
    })
    await setup.ready

    // Emit statusUpdated for preparing phase (before any sub-agents or graph exist).
    setup.events.emit({
      id: "evt_review_status_1",
      type: "rpc.kilocode.review.statusUpdated",
      created: Date.now(),
      data: {
        sessionID,
        status: {
          active: true,
          kind: "manual",
          phase: "preparing",
          reviewId: null,
          completedBatches: 0,
          totalBatches: 0,
        },
      },
    } as unknown as OpenCodeEvent)

    const preparingFrame = await setup.waitForFrame(
      (text) => text.includes("Reviewing…") && text.includes("esc cancel"),
    )
    expect(preparingFrame).toContain("esc cancel")

    // First Escape arms cancel confirmation; second Escape triggers kilocode.review.cancel RPC.
    setup.mockInput.pressEscape()
    await setup.waitForFrame((text) => text.includes("esc again to cancel review"))
    expect(cancelCalls).toBe(0)

    setup.mockInput.pressEscape()
    await setup.waitFor(() => cancelCalls === 1)

    // Clear active status once review finishes cancelling.
    setup.events.emit({
      id: "evt_review_status_2",
      type: "rpc.kilocode.review.statusUpdated",
      created: Date.now(),
      data: {
        sessionID,
        status: {
          active: false,
          kind: null,
          phase: null,
          reviewId: null,
          completedBatches: 0,
          totalBatches: 0,
        },
      },
    } as unknown as OpenCodeEvent)
    await setup.waitForFrame((text) => !text.includes("Reviewing…"))

    // Configure review parallelism from the prompt input via /review-parallelism.
    await setup.mockInput.typeText("/review-parallelism")
    await setup.waitForFrame((text) => text.includes("Configure review parallelism"))
    setup.mockInput.pressEnter()
    await setup.waitForFrame((text) => text.includes("Select Review Agent Parallelism"))
    // Move down from Default to "Max 1 parallel" and confirm.
    setup.mockInput.pressArrow("down")
    setup.mockInput.pressEnter()
    await setup.waitFor(() => savedPatches.some((p) => p.reviewParallelism === 1))
    expect(savedPatches).toContainEqual({ reviewParallelism: 1 })
  }, 30_000)

  test("applies batchUpdated and graphCancelled delta events in place without refetching full graph", async () => {
    const [route, setRoute] = createSignal<{ type: "home" } | { type: "session"; sessionID: string }>({
      type: "session",
      sessionID: "ses_delta_tui",
    })
    const listeners = new Map<string, (event: { data: unknown }) => void>()
    let getGraphCalls = 0
    const initial = makeSummary("ses_delta_tui")
    const cleanup = reviewGraph({
      client: {
        rpc: () => ({
          getGraph: async () => {
            getGraphCalls += 1
            return initial
          },
          getStatus: async () => ({
            active: false,
            kind: null,
            phase: null,
            reviewId: null,
            completedBatches: 0,
            totalBatches: 0,
          }),
          events: {
            on: (name: string, fn: (event: { data: unknown }) => void) => {
              listeners.set(name, fn)
              return () => listeners.delete(name)
            },
          },
        }),
      },
      data: {
        session: { get: () => ({ location: { directory } }) },
        on: () => () => {},
      },
      ui: {
        router: { current: route },
        panel: { open: () => false, close: () => {}, current: () => undefined },
        slot: () => () => {},
      },
      keymap: { layer: () => () => {} },
    } as unknown as Plugin.Context)

    try {
      await Promise.resolve()
      expect(getGraphCalls).toBe(1)
      listeners.get("batchUpdated")?.({
        data: {
          sessionID: "ses_delta_tui",
          reviewId: initial.reviewId,
          batchId: "B1",
          status: "done",
          findingsCount: 3,
          updatedAt: 999,
        },
      })
      listeners.get("graphCancelled")?.({
        data: {
          sessionID: "ses_delta_tui",
          reviewId: initial.reviewId,
          updatedAt: 1000,
        },
      })
      expect(getGraphCalls).toBe(1)
      setRoute({ type: "home" })
    } finally {
      cleanup()
    }
  })
})
