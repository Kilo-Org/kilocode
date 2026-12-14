import type { Bus } from "@opencode/core/bus"
import type { SessionRequestMessage } from "@opencode/plugin/effect/session"
import type { FileDiff } from "@opencode/schema/file-diff"
import type { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { SessionID } from "@opencode/schema/session-id"
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { buildDeterministicGraph } from "../src/review/graph"
import { packReviewBatches } from "../src/review/graph-format"
import {
  buildChangeGraphMermaid,
  formatReviewGraphMarkdown,
  serializeMermaidFlowchart,
} from "../src/review/graph-mermaid"
import {
  createReviewGraphStore,
  isUiOnlyReviewMessage,
  publishReviewGraphNotice,
  REVIEW_GRAPH_NOTICE_SOURCE,
  stripUiOnlyReviewMessages,
} from "../src/review/graph-summary"
import { createReviewStore } from "../src/review/graph-tools"

const makePatch = (
  file: string,
  body: string,
  opts?: { oldFile?: string; status?: FileDiff.Info["status"] },
): FileDiff.Info => {
  const header = opts?.oldFile
    ? `diff --git a/${opts.oldFile} b/${file}\nrename from ${opts.oldFile}\nrename to ${file}\n--- a/${opts.oldFile}\n+++ b/${file}\n`
    : `--- a/${file}\n+++ b/${file}\n`
  const lines = body.split("\n")
  const additions = lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length
  const deletions = lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length
  return {
    file,
    status: opts?.status ?? "modified",
    additions,
    deletions,
    patch: `${header}${body}\n`,
  }
}

const pad = (prefix: string, len: number) => `${prefix}_${"x".repeat(Math.max(0, len - prefix.length - 1))}`

describe("Review graph Mermaid IR, serialization, and UI-only notice publishing", () => {
  test("buildChangeGraphMermaid and serializeMermaidFlowchart emit valid subgraphs, shapes, edge styles, and sanitized labels", () => {
    const patches: FileDiff.Info[] = [
      makePatch(
        "src/auth.ts",
        [
          "@@ -1,2 +1,3 @@",
          "-export function verifyToken(raw: string) {",
          "+export function verifyToken(raw: string, strict: boolean) {",
          `+  ${pad("authHead", 260)}`,
          "   return raw.length > 0",
          "@@ -20,1 +21,2 @@",
          "-  return raw.trim().length > 0",
          `+  ${pad("authTail", 260)}`,
          "+  return strict ? raw.trim().length > 8 : raw.trim().length > 0",
        ].join("\n"),
      ),
      makePatch(
        "src/session.ts",
        [
          "@@ -1,1 +1,4 @@",
          "-export function createSession(tok: string) {",
          "+export function createSession(tok: string, strict: boolean) {",
          `+  ${pad("sessionA", 260)}`,
          `+  ${pad("sessionB", 260)}`,
          "+  return verifyToken(tok, strict)",
        ].join("\n"),
      ),
      makePatch(
        "src/legacy.ts",
        "@@ -1,3 +0,0 @@\n-export function legacyAuth() {\n-  return false\n-}",
        { status: "deleted" },
      ),
      makePatch("src/e1.ts", "@@ -3,1 +3,1 @@\n-const result = verifyToken(request.token)\n+const result = verifyToken(request.token, true)"),
      makePatch("src/e2.ts", "@@ -4,1 +4,1 @@\n-const output = verifyToken(context.token)\n+const output = verifyToken(context.token, true)"),
      makePatch("src/e3.ts", "@@ -5,1 +5,1 @@\n-const answer = verifyToken(payload.token)\n+const answer = verifyToken(payload.token, true)"),
    ]

    const graph = buildDeterministicGraph({
      patches,
      directory: "/repo",
      fileSymbols: {
        "src/auth.ts": {
          definitions: [{ name: 'verifyToken("raw")|<>', startLine: 1, endLine: 30, nameLine: 1, exported: true }],
          references: [],
        },
        "src/session.ts": {
          definitions: [{ name: "createSession", startLine: 1, endLine: 10, nameLine: 1, exported: true }],
          references: [{ name: 'verifyToken("raw")|<>', line: 4 }],
        },
      },
    })

    const batches = packReviewBatches(graph, { targetChars: 900 })
    const diagram = buildChangeGraphMermaid(graph, batches, { maxNodesPerBatch: 2 })
    expect(diagram.direction).toBe("TD")
    expect(diagram.subgraphs).toHaveLength(batches.length)

    // Echo batch has 3 hunks, capped at 2 visible + 1 overflow rounded node. The three `e1..e3` hunks form the
    // echo-shape class, so `isPureEcho` must come from their collapsing, not from an active batch passing through.
    const echoBatch = batches.find((b) => b.isPureEcho)!
    expect(echoBatch.hunkIds).toHaveLength(3)
    expect(graph.components.find((c) => c.id === echoBatch.componentIds[0])?.isPureEcho).toBe(true)
    const echoSubgraph = diagram.subgraphs.find((s) => s.id === echoBatch.id)!
    expect(echoSubgraph.nodeIds).toHaveLength(3)
    expect(echoSubgraph.nodeIds[2]).toBe(`${echoBatch.id}_more`)
    expect(diagram.nodes.find((n) => n.id === `${echoBatch.id}_more`)?.label).toBe("+1 more hunk")
    expect(diagram.nodes.find((n) => n.id === echoSubgraph.nodeIds[0])?.shape).toBe("rounded")

    // Causal edges targeting overflowed hunks redirect to the batch's `_more` placeholder node
    const capped = buildChangeGraphMermaid(graph, batches, { maxNodesPerBatch: 1 })
    const authBatch = batches.find((b) => b.hunkIds.includes("H1") && b.hunkIds.includes("H2"))!
    expect(capped.edges.some((e) => e.from === "H1" && e.to === `${authBatch.id}_more` && e.style === "dashed")).toBe(true)

    // Deletion-only hunk renders `del` line range
    expect(diagram.nodes.some((n) => n.label.includes("legacy.ts:del 1-3"))).toBe(true)

    // Labels have unsafe Mermaid punctuation stripped
    for (const node of diagram.nodes) {
      expect(node.label).not.toMatch(/["`|<>[\](){}]/)
    }
    for (const edge of diagram.edges) {
      expect(edge.label).not.toMatch(/["`|<>[\](){}]/)
    }

    // Causal edge styles: same-function -> dashed, def-use -> solid
    expect(diagram.edges.some((e) => e.style === "dashed" && e.label.startsWith("same-fn:"))).toBe(true)
    expect(diagram.edges.some((e) => e.style === "solid" && e.label.startsWith("def-use:"))).toBe(true)

    const source = serializeMermaidFlowchart(diagram)
    expect(source.startsWith("flowchart TD\n")).toBe(true)
    expect(source).toContain("  subgraph B1[")
    expect(source).toContain("  end")
    expect(source).toContain("-->|def-use:")
    expect(source).toContain("-.->|same-fn:")

    // Markdown wraps the Mermaid source in a fenced block followed by plain Markdown batch headings (no raw <details>)
    const markdown = formatReviewGraphMarkdown(graph, batches)
    expect(markdown).toContain("```mermaid\nflowchart TD\n")
    expect(markdown).toContain("### B1 ·")
    expect(markdown).not.toContain("<details>")
    expect(markdown).not.toContain("<summary>")
    expect(formatReviewGraphMarkdown(graph, [])).toBe("")
  })

  test("rename causal edges serialize as thick Mermaid arrows", () => {
    const graph = buildDeterministicGraph({
      patches: [
        makePatch(
          "src/newAuth.ts",
          ["@@ -1,2 +1,4 @@", "-// oldAuth", "+// newAuth", `+${pad("renA", 260)}`, `+${pad("renB", 260)}`, " export const ok = true"].join(
            "\n",
          ),
          { oldFile: "src/oldAuth.ts" },
        ),
        makePatch("src/importer.ts", '@@ -1,1 +1,1 @@\n-import { ok } from "./oldAuth"\n+import { ok } from "./newAuth"'),
      ],
    })
    const batches = packReviewBatches(graph, { targetChars: 600 })
    const source = serializeMermaidFlowchart(buildChangeGraphMermaid(graph, batches))
    expect(source).toContain("H1 ==>|rename: oldAuth| H2")
  })

  test("publishReviewGraphNotice emits RPC update and UI-only synthetic notice stripped from model context", async () => {
    const graph = buildDeterministicGraph({
      patches: [makePatch("src/a.ts", "@@ -1,1 +1,2 @@\n export const a = 1\n+export const b = 2")],
    })
    const batches = packReviewBatches(graph)
    const reviewStore = createReviewStore()
    const run = reviewStore.register({ graph, batches })
    const graphStore = createReviewGraphStore()
    const emitted: KiloReviewRpc.GraphUpdated[] = []
    graphStore.setEmitter((event) =>
      Effect.sync(() => {
        emitted.push(event)
      }),
    )

    const published: Array<{ text: string; description?: string; metadata?: Record<string, unknown> }> = []
    const bus = {
      publish: (_event: unknown, payload: { text: string; description?: string; metadata?: Record<string, unknown> }) =>
        Effect.sync(() => {
          published.push(payload)
        }),
    } as unknown as Bus.Interface

    const sessionID = SessionID.make("ses_review_graph_ui")
    const statusText = "Running /review: 1 file(s), 1 hunk(s) across 1 batch(es)..."

    await Effect.runPromise(
      publishReviewGraphNotice({
        bus,
        graphStore,
        sessionID,
        run,
        graph,
        statusText,
      }),
    )

    expect(emitted).toHaveLength(1)
    expect(emitted[0]!.sessionID).toBe(sessionID)
    expect(emitted[0]!.graph?.mermaid).toContain("flowchart TD")
    expect(emitted[0]!.graph?.markdown).toContain("```mermaid")
    expect(graphStore.get(sessionID)?.reviewId).toBe(run.reviewId)

    // Synthetic notice keeps `text` empty so no graph payload ever leaks into model prompt text
    expect(published).toHaveLength(1)
    expect(published[0]!.text).toBe("")
    expect(published[0]!.description).toBe(statusText)
    expect(published[0]!.metadata?.source).toBe(REVIEW_GRAPH_NOTICE_SOURCE)
    expect(published[0]!.metadata?.uiOnly).toBe(true)
    expect(typeof published[0]!.metadata?.markdown).toBe("string")
    expect(published[0]!.metadata?.markdown).toContain("```mermaid")
    expect(isUiOnlyReviewMessage(published[0]!.metadata)).toBe(true)

    // Rung-1 context filter removes UI-only review graph notices while keeping real messages intact
    const draft = {
      messages: [
        { role: "user", content: "Review my changes" },
        { role: "user", content: published[0]!.text, metadata: published[0]!.metadata },
        { role: "user", content: "Regular synthetic notice", metadata: { source: "goal" } },
      ] as unknown as SessionRequestMessage[],
    }
    stripUiOnlyReviewMessages(draft)
    expect(draft.messages).toHaveLength(2)
    expect(draft.messages.map((m) => (m as unknown as { content: string }).content)).toEqual([
      "Review my changes",
      "Regular synthetic notice",
    ])
  })
})
