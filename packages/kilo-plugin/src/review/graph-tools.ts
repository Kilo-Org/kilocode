import type { Tool } from "@opencode/schema/tool"
import { Effect, Schema } from "effect"
import type { ChangeGraph } from "./graph"
import type { ReviewBatch } from "./graph-format"

const MAX_STORED_RUNS = 16
const DEFAULT_CALLER_LIMIT = 50
const MAX_CALLER_LIMIT = 200

export const ReviewTrack = Schema.Literals([
  "security",
  "performance",
  "business logic",
  "deploy safety",
  "duplication",
  "dead code",
]).annotate({ identifier: "ChangeGraph.ReviewTrack" })
export type ReviewTrack = typeof ReviewTrack.Type

export const ReviewSeverity = Schema.Literals(["CRITICAL", "WARNING", "SUGGESTION"]).annotate({
  identifier: "ChangeGraph.ReviewSeverity",
})
export type ReviewSeverity = typeof ReviewSeverity.Type

export const ReviewRisk = Schema.Literals(["high", "medium", "low"]).annotate({
  identifier: "ChangeGraph.ReviewRisk",
})
export type ReviewRisk = typeof ReviewRisk.Type

export const ReviewFinding = Schema.Struct({
  targetId: Schema.String.annotate({
    description: "Hunk ID (e.g. H3) or ExternalCaller ID (e.g. E1) from this batch in the Semantic Change Graph.",
  }),
  file: Schema.String.annotate({ description: "Repository-relative file path matching the target hunk or external caller." }),
  line: Schema.Int.annotate({ description: "1-based line number inside the target hunk or external caller." }),
  track: ReviewTrack,
  severity: ReviewSeverity,
  confidence: Schema.Int.annotate({ description: "Confidence score from 1 to 100." }),
  title: Schema.String.annotate({ description: "Short, specific issue title." }),
  problem: Schema.String.annotate({ description: "Concrete failure mode and why it matters." }),
  suggestion: Schema.String.annotate({ description: "Actionable fix recommendation." }),
}).annotate({ identifier: "ChangeGraph.ReviewFinding" })
export type ReviewFinding = typeof ReviewFinding.Type

export const BatchSubmission = Schema.Struct({
  reviewId: Schema.String.annotate({ description: "Review run ID from <change-graph> (e.g. rev_...)." }),
  batchId: Schema.String.annotate({ description: "Batch ID being submitted (e.g. B1)." }),
  tracksEvaluated: Schema.Array(ReviewTrack).annotate({ description: "Tracks evaluated as lenses for this batch." }),
  tags: Schema.Array(ReviewTrack).annotate({ description: "Tracks/concerns that this batch materially touches." }),
  risk: ReviewRisk,
  findings: Schema.Array(ReviewFinding).annotate({
    description: "High-confidence findings anchored to hunkIds or externalCallerIds in this batch (empty array if clean).",
  }),
}).annotate({ identifier: "ChangeGraph.BatchSubmission" })
export type BatchSubmission = typeof BatchSubmission.Type

const GetCallersInput = Schema.Struct({
  reviewId: Schema.String.annotate({ description: "Review run ID from <change-graph>." }),
  symbol: Schema.optional(Schema.String).annotate({ description: "Filter external callers by exported symbol name." }),
  batchId: Schema.optional(Schema.String).annotate({ description: "Filter external callers to a specific batch ID." }),
  offset: Schema.optional(Schema.Int).annotate({ description: "0-based pagination offset (default 0)." }),
  limit: Schema.optional(Schema.Int).annotate({ description: "Max callers to return (default 50, max 200)." }),
})

const GetResultsInput = Schema.Struct({
  reviewId: Schema.String.annotate({ description: "Review run ID from <change-graph>." }),
})

const SEVERITY_RANK: Record<ReviewSeverity, number> = {
  CRITICAL: 0,
  WARNING: 1,
  SUGGESTION: 2,
}

export type ReviewRun = {
  readonly reviewId: string
  readonly graph: ChangeGraph
  readonly batches: readonly ReviewBatch[]
  readonly submissions: Map<string, BatchSubmission>
  lastAccessed: number
}

export type ReviewStore = {
  readonly register: (input: { readonly graph: ChangeGraph; readonly batches: readonly ReviewBatch[] }) => ReviewRun
  readonly get: (reviewId: string) => ReviewRun | undefined
  readonly hasRuns: () => boolean
}

/** Bounded LRU in-memory store for active `/review` ChangeGraph runs shared across lead + child sub-agents. */
export function createReviewStore(): ReviewStore {
  const runs = new Map<string, ReviewRun>()
  return {
    register: ({ graph, batches }) => {
      const reviewId = `rev_${graph.contentHash.slice(0, 12)}`
      const run: ReviewRun = { reviewId, graph, batches, submissions: new Map(), lastAccessed: Date.now() }
      runs.delete(reviewId)
      runs.set(reviewId, run)
      if (runs.size > MAX_STORED_RUNS) {
        const completed = [...runs.entries()]
          .filter(([, r]) => r.submissions.size >= r.batches.length)
          .sort((a, b) => a[1].lastAccessed - b[1].lastAccessed)
        const evictId = completed[0]?.[0] ?? runs.keys().next().value
        if (evictId) runs.delete(evictId)
      }
      return run
    },
    get: (reviewId) => {
      const run = runs.get(reviewId)
      if (run) run.lastAccessed = Date.now()
      return run
    },
    hasRuns: () => runs.size > 0,
  }
}

export function makeReviewTools(store: ReviewStore) {
  return [makeGetCallersTool(store), makeSubmitBatchTool(store), makeGetResultsTool(store)] as const
}

function makeGetCallersTool(store: ReviewStore): Tool.Info<typeof GetCallersInput, typeof Schema.String> {
  return {
    name: "review_get_callers",
    description:
      "Retrieve AST-verified unchanged external callers from the active Semantic Change Graph. Use this to inspect external callers beyond those shown in <change-graph>, filtered by symbol or batchId.",
    input: GetCallersInput,
    output: Schema.String,
    execute: (params) =>
      Effect.sync(() => {
        const run = store.get(params.reviewId)
        if (!run) return { output: JSON.stringify({ ok: false, error: `Unknown reviewId: ${params.reviewId}` }) }

        const batch = params.batchId ? run.batches.find((b) => b.id === params.batchId) : undefined
        if (params.batchId && !batch) {
          return { output: JSON.stringify({ ok: false, error: `Unknown batchId: ${params.batchId}` }) }
        }

        const pool = batch
          ? batch.externalCallerIds.map((id) => run.graph.externalCallers[id]).filter((c) => c !== undefined)
          : Object.values(run.graph.externalCallers)
        const filtered = params.symbol ? pool.filter((c) => c.symbol === params.symbol) : pool
        const offset = Math.max(0, params.offset ?? 0)
        const limit = Math.min(MAX_CALLER_LIMIT, Math.max(1, params.limit ?? DEFAULT_CALLER_LIMIT))
        const callers = filtered.slice(offset, offset + limit)

        return {
          output: JSON.stringify({
            ok: true,
            reviewId: run.reviewId,
            total: filtered.length,
            offset,
            limit,
            callers,
          }),
        }
      }),
  }
}

function makeSubmitBatchTool(store: ReviewStore): Tool.Info<typeof BatchSubmission, typeof Schema.String> {
  return {
    name: "review_submit_batch",
    description:
      "Submit structured review tags, risk level, and high-confidence findings for a Semantic Change Graph batch. Validates every finding's targetId (hunkId or externalCallerId) and file path against the live ChangeGraph.",
    input: BatchSubmission,
    output: Schema.String,
    execute: (params) =>
      Effect.sync(() => {
        const run = store.get(params.reviewId)
        if (!run) return { output: JSON.stringify({ ok: false, error: `Unknown reviewId: ${params.reviewId}` }) }

        const batch = run.batches.find((b) => b.id === params.batchId)
        if (!batch) {
          return {
            output: JSON.stringify({
              ok: false,
              error: `Unknown batchId: ${params.batchId}`,
              validBatchIds: run.batches.map((b) => b.id),
            }),
          }
        }

        const errors = validateSubmission(run.graph, batch, params.findings)
        if (errors.length > 0) {
          return {
            output: JSON.stringify({
              ok: false,
              errors,
              validHunkIds: batch.hunkIds,
              validExternalCallerIds: batch.externalCallerIds,
            }),
          }
        }

        run.submissions.set(batch.id, params)
        return {
          output: JSON.stringify({
            ok: true,
            reviewId: run.reviewId,
            batchId: batch.id,
            acceptedFindings: params.findings.length,
            tags: params.tags,
            risk: params.risk,
          }),
        }
      }),
  }
}

function makeGetResultsTool(store: ReviewStore): Tool.Info<typeof GetResultsInput, typeof Schema.String> {
  return {
    name: "review_get_results",
    description:
      "Collect merged, deduplicated, severity-sorted findings and batch tags/risk across all submitted batches for a reviewId.",
    input: GetResultsInput,
    output: Schema.String,
    execute: (params) =>
      Effect.sync(() => {
        const run = store.get(params.reviewId)
        if (!run) return { output: JSON.stringify({ ok: false, error: `Unknown reviewId: ${params.reviewId}` }) }
        return { output: JSON.stringify({ ok: true, ...summarizeReviewRun(run) }) }
      }),
  }
}

function validateSubmission(graph: ChangeGraph, batch: ReviewBatch, findings: readonly ReviewFinding[]): string[] {
  const validHunks = new Set(batch.hunkIds)
  const validCallers = new Set(batch.externalCallerIds)
  const errors: string[] = []

  for (const [idx, finding] of findings.entries()) {
    if (finding.confidence < 1 || finding.confidence > 100) {
      errors.push(`findings[${idx}]: confidence must be 1..100 (got ${finding.confidence})`)
    }
    if (validHunks.has(finding.targetId)) {
      const hunk = graph.hunks[finding.targetId]!
      if (finding.file !== hunk.file) {
        errors.push(`findings[${idx}]: file "${finding.file}" does not match hunk ${finding.targetId} ("${hunk.file}")`)
        continue
      }
      const rangeStart = hunk.newLines > 0 ? hunk.newStart : hunk.oldStart
      const rangeEnd =
        hunk.newLines > 0 ? hunk.newStart + hunk.newLines - 1 : hunk.oldStart + Math.max(hunk.oldLines - 1, 0)
      if (finding.line < rangeStart || finding.line > rangeEnd) {
        errors.push(
          `findings[${idx}]: line ${finding.line} is outside hunk ${finding.targetId} range ${rangeStart}-${rangeEnd}`,
        )
      }
      continue
    }
    if (validCallers.has(finding.targetId)) {
      const caller = graph.externalCallers[finding.targetId]!
      if (finding.file !== caller.file) {
        errors.push(
          `findings[${idx}]: file "${finding.file}" does not match external caller ${finding.targetId} ("${caller.file}")`,
        )
        continue
      }
      if (finding.line !== caller.line) {
        errors.push(
          `findings[${idx}]: line ${finding.line} does not match external caller ${finding.targetId} (line ${caller.line})`,
        )
      }
      continue
    }
    errors.push(`findings[${idx}]: targetId "${finding.targetId}" is not a hunkId or externalCallerId in batch ${batch.id}`)
  }

  return errors
}

/** Deterministic aggregator shared by `review_get_results` and future Track 2 auto-review consumers. */
export function summarizeReviewRun(run: ReviewRun) {
  const submittedBatches = [...run.submissions.keys()]
  const missingBatches = run.batches.map((b) => b.id).filter((id) => !run.submissions.has(id))
  const batchSummaries = run.batches
    .map((b) => run.submissions.get(b.id))
    .filter((sub) => sub !== undefined)
    .map((sub) => ({
      batchId: sub.batchId,
      risk: sub.risk,
      tags: sub.tags,
      tracksEvaluated: sub.tracksEvaluated,
      findingCount: sub.findings.length,
    }))

  const deduped = new Map<string, ReviewFinding & { readonly batchId: string }>()
  for (const sub of run.submissions.values()) {
    for (const finding of sub.findings) {
      const key = `${finding.file}:${finding.line}:${finding.track}:${finding.title.toLowerCase().trim()}`
      const existing = deduped.get(key)
      if (!existing || finding.confidence > existing.confidence) {
        deduped.set(key, { ...finding, batchId: sub.batchId })
      }
    }
  }

  const findings = [...deduped.values()].sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      b.confidence - a.confidence ||
      a.file.localeCompare(b.file) ||
      a.line - b.line,
  )

  return {
    reviewId: run.reviewId,
    submittedBatches,
    missingBatches,
    batchSummaries,
    findings,
  }
}
