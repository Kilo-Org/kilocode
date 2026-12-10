import type { FileDiff } from "@opencode/schema/file-diff"
import { expect, test } from "bun:test"
import { buildDeterministicGraph, type ChangeGraph } from "../src/review/graph"
import { formatGraphForReview, MAX_EDGES_PER_BATCH, MAX_GRAPH_PROMPT_CHARS, packReviewBatches } from "../src/review/graph-format"
import { generatePrompt } from "../src/review/prompt"
import type { Scope } from "../src/review/scope"

function patch(file: string, added = "updated notes"): FileDiff.Info {
  return { file, patch: `@@ -1,1 +1,1 @@\n-old notes\n+${added}\n`, additions: 1, deletions: 1, status: "modified" }
}

function provenance(index: number, summary: string) {
  return {
    kind: "session" as const,
    promptIndex: index,
    promptId: `msg_${index}`,
    promptSummary: summary,
    tool: "edit",
    matchedLines: 1,
  }
}

test("graph quotes the hunk file and echo representative as one line each", () => {
  const file = 'notes/Weekend\n"plans".txt'
  const graph = buildDeterministicGraph({ patches: [patch(file), patch("notes/a.txt"), patch("notes/b.txt")] })
  const preview = formatGraphForReview(graph, packReviewBatches(graph))
  const quoted = JSON.stringify(file)

  expect(preview).toContain(`rep=${quoted}:1 hunks=[H1, H2, H3]`)
  expect(preview).toContain(`  hunk H1: ${quoted}:1-1`)
  expect(preview).not.toContain(file)
  expect(preview).not.toContain("Graph preview truncated")
})

test("graph prompt bounds many batches and legends after escaping and closes before the review policy", () => {
  const patches = Array.from({ length: 180 }, (_, i) =>
    patch(`notes/${"Research & Development/".repeat(6)}draft-${i}.txt`, "new paragraph ".repeat(360)),
  )
  const base = buildDeterministicGraph({ patches })
  const hunks = Object.values(base.hunks).map((hunk, i) => ({
    ...hunk,
    shapeClassId: `S${Math.floor(i / 3)}`,
    provenance: provenance(i + 1, `Revise draft ${i}`),
  }))
  const graph: ChangeGraph = {
    ...base,
    hunks: Object.fromEntries(hunks.map((hunk) => [hunk.id, hunk])),
    shapeClasses: Object.fromEntries(
      hunks.values().filter((_, i) => i % 3 === 0).map((hunk, i) => [
        hunk.shapeClassId,
        {
          id: hunk.shapeClassId,
          hunkIds: hunks.slice(i * 3, i * 3 + 3).map((h) => h.id),
          representativeHunkId: hunk.id,
          isEcho: true,
        },
      ]),
    ),
  }
  const files = [...patches, ...Array.from({ length: 50 }, (_, i) => patch(`pending/${"drafts/".repeat(16)}${i}.txt`))]
  const scope: Scope = { target: "uncommitted", files, size: { lines: 360, files: files.length, tier: "large" }, patches }
  const prompt = generatePrompt({ target: { kind: "uncommitted" }, guidance: "" }, scope, graph, "rev_fixture", {
    contextTokens: 20_000,
  })
  const preview = /<change-graph>\n([\s\S]*?)\n<\/change-graph>/.exec(prompt)?.[1] ?? ""

  expect(preview.length).toBeLessThanOrEqual(MAX_GRAPH_PROMPT_CHARS)
  expect(preview).toContain("batches=180")
  expect(preview).toContain("- B1 ")
  expect(preview).not.toContain("- B180 ")
  expect(preview).toContain("Research &amp; Development")
  expect(preview).toContain("- S0 ")
  expect(preview).not.toContain("- S59 ")
  expect(preview).toContain('P1: "Revise draft 0"')
  expect(preview).not.toContain("P180:")
  expect(preview).toContain("unindexed-files")
  expect(preview).not.toContain('/49.txt"')
  expect(preview).toContain("Graph preview truncated; some material is omitted. Use the review scope and the complete diff")
  expect(prompt).toContain("</change-graph>\n\n---\n\n## Review Policy")
  expect(prompt).toContain("B1 through B180")
})

test("oversized values are omitted without clipping rows or suggesting unavailable caller tools", () => {
  const longPath = `notes/${"research-project-archive/".repeat(100)}first-draft.txt`
  const longSymbol = "draftVersion".repeat(220)
  const base = buildDeterministicGraph({ patches: [patch(longPath), patch("notes/revised.txt"), patch("notes/final.txt")] })
  const graph: ChangeGraph = {
    ...base,
    hunks: {
      ...base.hunks,
      H1: { ...base.hunks.H1!, provenance: provenance(1, "Update notes ".repeat(200)) },
      H2: { ...base.hunks.H2!, provenance: provenance(2, "Revise the outline") },
    },
    edges: [
      { fromId: "H1", toId: "H2", kind: "def-use", symbol: longSymbol },
      { fromId: "H2", toId: "H3", kind: "def-use", symbol: "draftVersion" },
      ...Array.from({ length: MAX_EDGES_PER_BATCH + 2 }, (_, i) => ({
        fromId: "H2",
        toId: "H3",
        kind: "def-use" as const,
        symbol: `draftSection${i}`,
      })),
    ],
    externalCallers: Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => {
        const id = `E${i + 1}`
        return [
          id,
          {
            id,
            file: i === 0 ? longPath : `notes/reader-${i}.ts`,
            line: 2,
            symbol: "draftVersion",
            snippet: "draftVersion()",
          },
        ]
      }),
    ),
  }
  const batches = packReviewBatches(graph).map((batch) => ({ ...batch, externalCallerIds: Object.keys(graph.externalCallers) }))
  const preview = formatGraphForReview(graph, batches, { unindexed: [longPath, "notes/pending.txt"] })

  expect(preview).toContain('P2: "Revise the outline"')
  expect(preview).toContain('  hunk H2: "notes/revised.txt":1-1')
  expect(preview).toContain("  edge: H2 --def-use:draftVersion--&gt; H3")
  expect(preview).toContain("+4 more causal edges")
  expect(preview).toContain('  external-caller E2: "notes/reader-1.ts":2')
  expect(preview).toContain("+2 more external callers (total 12; inspect changed symbols' callers in the repository)")
  expect(preview).toContain('- "notes/pending.txt"')
  expect(preview).toContain("Graph preview truncated")
  expect(preview).not.toContain("research-project-archive/")
  expect(preview).not.toContain("draftVersiondraftVersion")
  expect(preview).not.toContain("P1:")
  expect(preview).not.toContain("review_get_callers")
})
