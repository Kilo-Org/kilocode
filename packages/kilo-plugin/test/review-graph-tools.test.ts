import { Agent } from "@opencode/schema/agent"
import type { FileDiff } from "@opencode/schema/file-diff"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { buildDeterministicGraph } from "../src/review/graph"
import { packReviewBatches, type ReviewBatch } from "../src/review/graph-format"
import {
  BatchHunkPayload,
  createReviewStore,
  makeReviewTools,
  MAX_FULL_HUNK_SIDE_CHARS,
  type ReviewFinding,
} from "../src/review/graph-tools"

const parentSessionID = SessionID.make("ses_review_parent")
const workerSessionID = SessionID.make("ses_review_worker")

function toolContext(sessionID: SessionID): Tool.Context {
  return {
    sessionID,
    agent: Agent.ID.make("explore"),
    messageID: SessionMessage.ID.make("msg_review"),
    id: Tool.CallID.make("call_review"),
    progress: () => Effect.void,
    tool: { call: () => Effect.die("Unexpected nested tool call") },
  }
}

const parent = toolContext(parentSessionID)
const worker = toolContext(workerSessionID)

function deletion(file: string, lines: readonly string[]): FileDiff.Info {
  return {
    file,
    status: "deleted",
    additions: 0,
    deletions: lines.length,
    patch: `--- a/${file}\n+++ /dev/null\n@@ -1,${lines.length} +0,0 @@\n${lines.map((line) => `-${line}`).join("\n")}\n`,
  }
}

function json(result: Effect.Effect<Tool.Result<typeof Schema.String>, Tool.Error>) {
  return JSON.parse(Effect.runSync(result).output!)
}

function setupDeletion(...patches: FileDiff.Info[]) {
  const graph = buildDeterministicGraph({ patches })
  const batches = packReviewBatches(graph, { targetChars: 100_000 })
  expect(batches).toHaveLength(1)
  const batch = batches[0]!
  const store = createReviewStore()
  const run = store.register({ graph, batches, parentSessionID })
  run.assignBatch(batch.id, workerSessionID)
  const [getBatch, , submitBatch, getResults] = makeReviewTools(store)
  const input = { reviewId: run.reviewId, batchId: batch.id }
  return {
    graph,
    batch,
    getBatch: (params: Omit<Parameters<typeof getBatch.execute>[0], keyof typeof input>, context = worker) =>
      json(getBatch.execute({ ...input, ...params }, context)),
    submit: (findings: readonly ReviewFinding[] = []) =>
      json(submitBatch.execute({ ...input, tracksEvaluated: ["dead code"], tags: [], risk: "low", findings }, worker)),
    results: () => json(getResults.execute({ reviewId: run.reviewId }, parent)),
  }
}

test("review tool access is bound to each assigned worker and the initiating session", () => {
  const graph = buildDeterministicGraph({
    patches: [deletion("a.ts", ["const apple = 1"]), deletion("b.ts", ["const berry = 2"])],
    externalCallers: [
      { id: "E1", file: "caller-a.ts", line: 1, symbol: "apple", snippet: "apple()" },
      { id: "E2", file: "caller-b.ts", line: 1, symbol: "berry", snippet: "berry()" },
    ],
  })
  const batches = Object.values(graph.hunks).map(
    (hunk, index): ReviewBatch => ({
      id: `B${index + 1}`,
      hunkIds: [hunk.id],
      externalCallerIds: [`E${index + 1}`],
      files: [hunk.file],
      componentIds: [],
      symbols: [],
      isPureEcho: false,
      estimatedChars: 50,
    }),
  )
  const store = createReviewStore()
  const run = store.register({ graph, batches, parentSessionID })
  const [getBatch, getCallers, submitBatch, getResults] = makeReviewTools(store)
  const id = { reviewId: run.reviewId }
  const submission = { ...id, batchId: "B1", tracksEvaluated: [], tags: [], risk: "low", findings: [] } as const

  expect(json(getBatch.execute({ ...id, batchId: "B1" }, worker)).ok).toBe(false)
  expect(json(getCallers.execute(id, worker)).ok).toBe(false)
  expect(json(getResults.execute(id, worker)).ok).toBe(false)
  expect(json(submitBatch.execute(submission, worker)).ok).toBe(false)
  expect(json(submitBatch.execute(submission, parent)).ok).toBe(false)
  expect(json(getCallers.execute(id, parent)).total).toBe(2)
  expect(json(getBatch.execute({ ...id, batchId: "B2" }, parent)).ok).toBe(true)

  run.assignBatch("B1", workerSessionID)
  expect(json(getBatch.execute({ ...id, batchId: "B1" }, worker)).ok).toBe(true)
  expect(json(getBatch.execute({ ...id, batchId: "B2" }, worker)).ok).toBe(false)
  expect(json(getCallers.execute(id, worker)).callers.map((caller: { id: string }) => caller.id)).toEqual(["E1"])
  expect(json(getCallers.execute({ ...id, batchId: "B2" }, worker)).ok).toBe(false)
  expect(json(submitBatch.execute({ ...submission, batchId: "unknown" }, worker))).toEqual({
    ok: false,
    error: "Session is not authorized to submit results for batch unknown.",
  })
  expect(json(submitBatch.execute(submission, parent)).ok).toBe(false)
  expect(json(submitBatch.execute(submission, worker)).ok).toBe(true)
  expect(json(getResults.execute(id, parent)).submittedBatches).toEqual(["B1"])

  const detached = store.register({ graph, batches })
  expect(json(getBatch.execute({ reviewId: detached.reviewId, batchId: "B1" }, worker)).ok).toBe(false)
})

test("large-deletion completion merges only returned ranges from the assigned worker", () => {
  const lines = Array.from({ length: 200 }, (_, i) => `const item${i} = ${i}`)
  const fixture = setupDeletion(deletion("items.ts", lines))
  const page = { includeLarge: true }

  expect(fixture.getBatch(page, parent).hunks[0].removed).toEqual(lines)
  expect(fixture.getBatch({ ...page, lineOffset: 200 }).hunks[0].removed).toEqual([])
  expect(fixture.getBatch({ ...page, lineOffset: 100 }).hunks[0].removed).toEqual(lines.slice(100))
  expect(fixture.getBatch({ ...page, lineLimit: 50 }).hunks[0].removed).toEqual(lines.slice(0, 50))
  expect(fixture.submit()).toMatchObject({ ok: true, incomplete: true })
  expect(fixture.results().batchSummaries[0].complete).toBe(false)

  expect(fixture.getBatch({ ...page, lineOffset: 40, lineLimit: 70 }).hunks[0].removed).toEqual(lines.slice(40, 110))
  expect(fixture.results().incompleteBatches).toEqual([])
  expect(fixture.results().batchSummaries[0].complete).toBe(true)
  expect(fixture.submit()).toMatchObject({ ok: true, incomplete: false })
})

test("large echo members are independently paged from their exact captured deletions", () => {
  const lines = Array.from({ length: 200 }, () => "const item = 1")
  const variant = lines.map(() => "const renamed = 2")
  const fixture = setupDeletion(deletion("a.ts", lines), deletion("b.ts", lines), deletion("c.ts", variant))
  const hunkIds = fixture.batch.hunkIds
  const shape = fixture.graph.shapeClasses[fixture.graph.hunks[hunkIds[0]!]!.shapeClassId]
  expect(shape?.isEcho).toBe(true)
  expect(shape?.hunkIds).toEqual(hunkIds)
  expect(fixture.getBatch({}).hunks.map((hunk: BatchHunkPayload) => hunk.kind)).toEqual([
    "read-from-disk",
    "read-from-disk",
    "read-from-disk",
  ])
  expect(fixture.getBatch({ includeLarge: true })).toMatchObject({ ok: false })
  expect(fixture.getBatch({ includeLarge: true, hunkId: hunkIds[0] }).hunks[0].removed).toEqual(lines)
  expect(fixture.submit().incomplete).toBe(true)
  expect(fixture.getBatch({ includeLarge: true, hunkId: hunkIds[1] }).hunks[0].removed).toEqual(lines)
  expect(fixture.getBatch({ includeLarge: true, hunkId: hunkIds[2] }).hunks[0]).toMatchObject({
    file: "c.ts",
    oldStart: 1,
    oldLines: variant.length,
    removed: variant,
  })
  const finding: ReviewFinding = {
    targetId: hunkIds[2]!,
    file: "c.ts",
    line: variant.length,
    track: "dead code",
    severity: "WARNING",
    confidence: 90,
    title: "Removed an item that is still referenced",
    problem: "The remaining code still expects the item.",
    suggestion: "Keep the item until its references are removed.",
  }
  expect(fixture.submit([finding])).toMatchObject({ ok: true, acceptedFindings: 1, incomplete: false })
  expect(fixture.results().findings).toEqual([{ ...finding, batchId: fixture.batch.id }])
})

test("a line over the char bound is reported, skipped, and not credited as reviewed", () => {
  const oversized = "x".repeat(MAX_FULL_HUNK_SIDE_CHARS)
  const fixture = setupDeletion(deletion("oversized.txt", [oversized, "remaining line"]))
  const page = fixture.getBatch({ includeLarge: true }).hunks[0]
  expect(Schema.is(BatchHunkPayload)(page)).toBe(true)
  expect(page).toMatchObject({
    removed: [],
    totalRemovedLines: 2,
    oversizedRemovedOffset: 0,
    nextRemovedOffset: 1,
    truncated: true,
  })
  expect(fixture.getBatch({ includeLarge: true, lineOffset: page.nextRemovedOffset }).hunks[0].removed).toEqual([
    "remaining line",
  ])
  expect(fixture.submit()).toMatchObject({ ok: true, incomplete: true })
  expect(fixture.results().incompleteBatches).toEqual([fixture.batch.id])
})
