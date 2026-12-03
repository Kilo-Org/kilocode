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

  test("opens session.panel on graphUpdated SSE, draws Mermaid via @opencode/merman, closes on Escape, and reopens via /review-graph", async () => {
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
          return json({ data: currentGraph })
        }
        return undefined
      },
    })
    await setup.ready

    // Emit rpc.kilocode.review.graphUpdated SSE event — panel opens automatically and renders Mermaid via @opencode/merman.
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

    // Pressing Escape closes the focused review-graph panel.
    setup.mockInput.pressEscape()
    await setup.waitFor(() => setup.renderer.root.findDescendantById("review-graph-panel") === undefined)
  }, 30_000)
})
