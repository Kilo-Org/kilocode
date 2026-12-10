import type { SessionID } from "@opencode/schema/session-id"
import type { Tool } from "@opencode/schema/tool"
import { Effect, Schema } from "effect"
import { batchExternalCallers, IndexedHunk, type CausalEdge, type ChangeGraph, type ExternalCaller } from "./graph"
import { hunkEditSpans, lineInHunkEditSpans } from "./graph-hunks"
import type { ReviewBatch } from "./graph-format"

const MAX_STORED_RUNS = 16
const DEFAULT_CALLER_LIMIT = 50
const MAX_CALLER_LIMIT = 200
const MAX_INLINE_HUNK_LINES = 150
const MAX_INLINE_HUNK_CHARS = 6_000
/** Per-side bound for an explicitly requested large hunk page, so a huge deletion cannot exceed the child's context. */
export const MAX_FULL_HUNK_SIDE_LINES = 1_000
export const MAX_FULL_HUNK_SIDE_CHARS = 40_000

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
  file: Schema.String.annotate({
    description: "Repository-relative file path matching the target hunk or external caller.",
  }),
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
  incomplete: Schema.optional(Schema.Boolean).annotate({
    description: "Set true if the batch review was cut short before inspecting all hunks/pages/callers.",
  }),
  findings: Schema.Array(ReviewFinding).annotate({
    description:
      "High-confidence findings anchored to hunkIds or externalCallerIds in this batch (empty array if clean).",
  }),
}).annotate({ identifier: "ChangeGraph.BatchSubmission" })
export type BatchSubmission = typeof BatchSubmission.Type

const BatchHunkHeader = {
  id: IndexedHunk.fields.id,
  file: IndexedHunk.fields.file,
  oldFile: IndexedHunk.fields.oldFile,
  status: IndexedHunk.fields.status,
  oldStart: IndexedHunk.fields.oldStart,
  oldLines: IndexedHunk.fields.oldLines,
  newStart: IndexedHunk.fields.newStart,
  newLines: IndexedHunk.fields.newLines,
  enclosingSymbol: IndexedHunk.fields.enclosingSymbol,
  symbolsDefined: IndexedHunk.fields.symbolsDefined,
  provenance: IndexedHunk.fields.provenance,
}

export const BatchHunkPayload = Schema.Union([
  Schema.Struct({
    ...BatchHunkHeader,
    kind: Schema.Literal("inline"),
    removed: Schema.Array(Schema.String),
    added: Schema.Array(Schema.String),
    lineOffset: Schema.optionalKey(Schema.Int),
    totalRemovedLines: Schema.optionalKey(Schema.Int),
    totalAddedLines: Schema.optionalKey(Schema.Int),
    nextRemovedOffset: Schema.optionalKey(Schema.Int),
    nextAddedOffset: Schema.optionalKey(Schema.Int),
    truncated: Schema.optionalKey(Schema.Boolean),
    omittedRemovedLines: Schema.optionalKey(Schema.Int),
    omittedAddedLines: Schema.optionalKey(Schema.Int),
    oversizedRemovedOffset: Schema.optionalKey(Schema.Int),
    oversizedAddedOffset: Schema.optionalKey(Schema.Int),
  }),
  Schema.Struct({
    ...BatchHunkHeader,
    kind: Schema.Literal("echo"),
    shapeClassId: Schema.String,
    echoOf: Schema.String,
  }),
  Schema.Struct({
    ...BatchHunkHeader,
    kind: Schema.Literal("read-from-disk"),
    reason: Schema.Literals(["added-file", "large-hunk"]),
  }),
]).pipe(Schema.toTaggedUnion("kind"), Schema.annotate({ identifier: "ChangeGraph.BatchHunkPayload" }))
export type BatchHunkPayload = typeof BatchHunkPayload.Type

const GetBatchInput = Schema.Struct({
  reviewId: Schema.String.annotate({ description: "Review run ID from <change-graph>." }),
  batchId: Schema.String.annotate({ description: "Batch ID to fetch parsed hunks for (e.g. B1)." }),
  includeLarge: Schema.optional(Schema.Boolean).annotate({
    description:
      "Include removed/added lines for hunks too large to inline by default (paginated per side). Needed for deleted hunks, whose removed lines no longer exist on disk.",
  }),
  hunkId: Schema.optional(Schema.String).annotate({
    description: "Hunk ID inside this batch. Required with includeLarge when the batch contains multiple hunks.",
  }),
  lineOffset: Schema.optional(Schema.Int).annotate({
    description: "0-based line offset for paginating large hunks when `includeLarge: true` (default 0).",
  }),
  lineLimit: Schema.optional(Schema.Int).annotate({
    description: `Maximum lines per side to return when \`includeLarge: true\` (1..${MAX_FULL_HUNK_SIDE_LINES}).`,
  }),
})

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
  readonly parentSessionID?: SessionID
  readonly graph: ChangeGraph
  readonly batches: readonly ReviewBatch[]
  readonly submissions: Map<string, BatchSubmission>
  readonly assignedBatches: Map<string, SessionID>
  readonly wrapUpTriggered: Set<string>
  readonly incompleteBatches: Set<string>
  readonly fetchedRemovedRanges: Map<string, [start: number, end: number][]>
  closed: boolean
  lastAccessed: number
  readonly assignBatch: (batchId: string, workerSessionID: SessionID) => void
  readonly markWrapUpTriggered: (batchId: string) => void
  readonly close: () => void
}

export type ReviewStore = {
  readonly register: (input: {
    readonly graph: ChangeGraph
    readonly batches: readonly ReviewBatch[]
    readonly parentSessionID?: SessionID
  }) => ReviewRun
  readonly get: (reviewId: string) => ReviewRun | undefined
  readonly hasRuns: () => boolean
}

let reviewRunSequence = 0

/** Distinguishes two registrations of identical patches within one process. */
function nextReviewRunId() {
  reviewRunSequence += 1
  return `r${reviewRunSequence}`
}

/** Bounded LRU in-memory store for active `/review` ChangeGraph runs shared across lead + child sub-agents. */
export function createReviewStore(): ReviewStore {
  const runs = new Map<string, ReviewRun>()
  return {
    register: ({ graph, batches, parentSessionID }) => {
      // The ID must be unique per registration, never derived from the diff alone: a second review of the same
      // patches (manual `/review` while auto-review is in flight) would otherwise share one submission map, and
      // children that still hold the older ID would submit into the newer run.
      const reviewId = `rev_${graph.contentHash.slice(0, 12)}_${nextReviewRunId()}`
      const assignedBatches = new Map<string, SessionID>()
      const wrapUpTriggered = new Set<string>()
      const incompleteBatches = new Set<string>()
      const run: ReviewRun = {
        reviewId,
        ...(parentSessionID ? { parentSessionID } : {}),
        graph,
        batches,
        submissions: new Map(),
        assignedBatches,
        wrapUpTriggered,
        incompleteBatches,
        fetchedRemovedRanges: new Map(),
        closed: false,
        lastAccessed: Date.now(),
        assignBatch: (batchId, workerSessionID) => {
          assignedBatches.set(batchId, workerSessionID)
        },
        markWrapUpTriggered: (batchId) => {
          wrapUpTriggered.add(batchId)
        },
        close: () => {
          run.closed = true
        },
      }
      runs.delete(reviewId)
      runs.set(reviewId, run)
      if (runs.size > MAX_STORED_RUNS) {
        // Never evict the run just registered: its children are about to fetch and submit against it. Prefer the
        // least recently used closed/completed run, then the least recently used run overall.
        const candidates = [...runs.entries()].filter(([id]) => id !== reviewId)
        const completed = candidates.filter(([, r]) => r.closed || r.submissions.size >= r.batches.length)
        const evictId = (completed.length > 0 ? completed : candidates).sort(
          (a, b) => a[1].lastAccessed - b[1].lastAccessed,
        )[0]?.[0]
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
  return [
    makeGetBatchTool(store),
    makeGetCallersTool(store),
    makeSubmitBatchTool(store),
    makeGetResultsTool(store),
  ] as const
}

function findAssignedBatchForWorker(run: ReviewRun, sessionID: SessionID): string | undefined {
  for (const [batchId, workerID] of run.assignedBatches.entries()) {
    if (workerID === sessionID) return batchId
  }
  return undefined
}

function authorizeRead(
  run: ReviewRun,
  caller: SessionID | undefined,
  batchId?: string,
): { ok: true; batchId: string | undefined } | { ok: false; error: string } {
  if (!caller) return { ok: false, error: "Session identity is required to access review runs." }
  if (caller === run.parentSessionID) return { ok: true, batchId }
  const assigned = run.parentSessionID && findAssignedBatchForWorker(run, caller)
  if (!assigned) return { ok: false, error: "Session is not authorized to access this review run." }
  if (batchId !== undefined && assigned !== batchId) {
    return { ok: false, error: `Worker session is only authorized to access its assigned batch ${assigned}.` }
  }
  return { ok: true, batchId: assigned }
}

function authorizeSubmit(run: ReviewRun, caller: SessionID | undefined, batchId: string): string | undefined {
  if (!caller) return "Session identity is required to submit batch results."
  if (!run.parentSessionID || caller === run.parentSessionID || run.assignedBatches.get(batchId) !== caller) {
    return `Session is not authorized to submit results for batch ${batchId}.`
  }
  if (run.closed) return "Review run is closed; submissions are no longer accepted."
}

export type BatchPayload =
  | { readonly ok: false; readonly error: string; readonly validBatchIds?: readonly string[] }
  | {
      readonly ok: true
      readonly reviewId: string
      readonly batchId: string
      readonly isPureEcho: boolean
      readonly files: readonly string[]
      readonly symbols: readonly string[]
      readonly hunks: readonly BatchHunkPayload[]
      readonly edges: readonly CausalEdge[]
      readonly externalCallerTotal: number
      readonly externalCallers: readonly ExternalCaller[]
    }

/**
 * Single source of truth for a batch's parsed payload, shared by `review_get_batch` and harness child prompts so a
 * preloaded batch and a tool-fetched batch never drift. `includeLarge` inlines hunks that the default payload only
 * references by header (paginated per side via `lineOffset`/`lineLimit`), which is the only way to read the full
 * removed side of a large deletion.
 */
export function buildBatchPayload(
  run: ReviewRun,
  batchId: string,
  options?: {
    readonly includeLarge?: boolean
    readonly hunkId?: string
    readonly lineOffset?: number
    readonly lineLimit?: number
    readonly recordFetch?: boolean
  },
): BatchPayload {
  const batch = run.batches.find((b) => b.id === batchId)
  if (!batch) {
    return { ok: false, error: `Unknown batchId: ${batchId}`, validBatchIds: run.batches.map((b) => b.id) }
  }
  if (options?.hunkId !== undefined && !batch.hunkIds.includes(options.hunkId)) {
    return { ok: false, error: `Unknown hunkId ${options.hunkId} in batch ${batchId}` }
  }
  const includeLarge = options?.includeLarge === true
  if (includeLarge && options?.hunkId === undefined && batch.hunkIds.length > 1) {
    return { ok: false, error: "Specify a hunkId to page through one hunk at a time." }
  }

  const targetHunkIds = options?.hunkId ? [options.hunkId] : batch.hunkIds
  const hunkSet = new Set(batch.hunkIds)
  const batchEchoReps = new Map<string, string>()
  const lineOffset = includeLarge ? Math.max(0, options?.lineOffset ?? 0) : 0
  const lineLimit = includeLarge
    ? Math.min(MAX_FULL_HUNK_SIDE_LINES, Math.max(1, options?.lineLimit ?? MAX_FULL_HUNK_SIDE_LINES))
    : MAX_FULL_HUNK_SIDE_LINES
  const hunks = targetHunkIds.map((hunkId) =>
    formatHunkPayload({
      run,
      hunkId,
      batchEchoReps,
      includeLarge,
      lineOffset,
      lineLimit,
      recordFetch: options?.recordFetch === true,
    }),
  )
  const edges = run.graph.edges.filter(
    (e) => e.kind !== "external-caller" && (hunkSet.has(e.fromId) || hunkSet.has(e.toId)),
  )
  const allCallers = batchExternalCallers(run.graph, batch)

  return {
    ok: true,
    reviewId: run.reviewId,
    batchId: batch.id,
    isPureEcho: batch.isPureEcho,
    files: batch.files,
    symbols: batch.symbols,
    hunks,
    edges,
    externalCallerTotal: allCallers.length,
    externalCallers: allCallers.slice(0, DEFAULT_CALLER_LIMIT),
  }
}

function makeGetBatchTool(store: ReviewStore): Tool.Info<typeof GetBatchInput, typeof Schema.String> {
  return {
    name: "review_get_batch",
    description:
      "Retrieve the parsed diff hunks, causal edges, and external callers for a Semantic Change Graph batch. Pass `includeLarge: true` and `hunkId` to read exact captured lines for one hunk, including large deletions and echo members. Follow `nextRemovedOffset` / `nextAddedOffset` separately to page each side. An `oversizedRemovedOffset` or `oversizedAddedOffset` identifies a line skipped because it cannot fit a page.",
    input: GetBatchInput,
    output: Schema.String,
    options: { codemode: false },
    execute: (params, context) =>
      Effect.sync(() => {
        const run = store.get(params.reviewId)
        if (!run) return { output: JSON.stringify({ ok: false, error: `Unknown reviewId: ${params.reviewId}` }) }
        const access = authorizeRead(run, context?.sessionID, params.batchId)
        if (!access.ok) return { output: JSON.stringify(access) }
        return {
          output: JSON.stringify(
            buildBatchPayload(run, params.batchId, {
              includeLarge: params.includeLarge === true,
              hunkId: params.hunkId,
              lineOffset: params.lineOffset,
              lineLimit: params.lineLimit,
              recordFetch: !run.closed && context.sessionID !== run.parentSessionID,
            }),
          ),
        }
      }),
  }
}

function isLargeHunk(hunk: { readonly removed: readonly string[]; readonly added: readonly string[] }): boolean {
  if (hunk.removed.length + hunk.added.length > MAX_INLINE_HUNK_LINES) return true
  const charCount =
    hunk.removed.reduce((sum, l) => sum + l.length + 1, 0) + hunk.added.reduce((sum, l) => sum + l.length + 1, 0)
  return charCount > MAX_INLINE_HUNK_CHARS
}

/** Merge overlapping or adjacent pages without crediting gaps or storing the removed text again. */
function recordFetchedRemovedRange(run: ReviewRun, hunkId: string, start: number, end: number) {
  if (start >= end) return
  const ranges = run.fetchedRemovedRanges.get(hunkId) ?? []
  let index = 0
  while (index < ranges.length && ranges[index]![1] < start) index++
  let after = index
  while (after < ranges.length && ranges[after]![0] <= end) {
    const range = ranges[after++]!
    start = Math.min(start, range[0])
    end = Math.max(end, range[1])
  }
  ranges.splice(index, after - index, [start, end])
  run.fetchedRemovedRanges.set(hunkId, ranges)
}

function buildInlineHunkPayload(input: {
  readonly run: ReviewRun
  readonly header: {
    readonly id: string
    readonly file: string
    readonly oldFile?: string
    readonly status: IndexedHunk["status"]
    readonly oldStart: number
    readonly oldLines: number
    readonly newStart: number
    readonly newLines: number
    readonly enclosingSymbol?: string
    readonly symbolsDefined: readonly string[]
    readonly provenance?: IndexedHunk["provenance"]
  }
  readonly hunk: IndexedHunk
  readonly lineOffset: number
  readonly lineLimit: number
  readonly recordFetch: boolean
}): BatchHunkPayload {
  const { run, header, hunk, lineOffset, lineLimit, recordFetch } = input
  const removed = clampHunkSide(hunk.removed, lineOffset, lineLimit)
  const added = clampHunkSide(hunk.added, lineOffset, lineLimit)
  if (recordFetch && hunk.status !== "added" && isLargeHunk(hunk)) {
    recordFetchedRemovedRange(run, hunk.id, lineOffset, lineOffset + removed.lines.length)
  }
  const truncated = removed.omitted > 0 || added.omitted > 0
  return {
    ...header,
    kind: "inline",
    removed: removed.lines,
    added: added.lines,
    ...(lineOffset > 0 ? { lineOffset } : {}),
    ...(truncated || lineOffset > 0
      ? { totalRemovedLines: hunk.removed.length, totalAddedLines: hunk.added.length }
      : {}),
    ...(removed.nextOffset !== undefined ? { nextRemovedOffset: removed.nextOffset } : {}),
    ...(added.nextOffset !== undefined ? { nextAddedOffset: added.nextOffset } : {}),
    ...(removed.oversizedOffset !== undefined ? { oversizedRemovedOffset: removed.oversizedOffset } : {}),
    ...(added.oversizedOffset !== undefined ? { oversizedAddedOffset: added.oversizedOffset } : {}),
    ...(truncated
      ? {
          truncated: true,
          ...(removed.omitted > 0 ? { omittedRemovedLines: removed.omitted } : {}),
          ...(added.omitted > 0 ? { omittedAddedLines: added.omitted } : {}),
        }
      : {}),
  }
}

function formatHunkPayload(input: {
  readonly run: ReviewRun
  readonly hunkId: string
  readonly batchEchoReps: Map<string, string>
  readonly includeLarge: boolean
  readonly lineOffset: number
  readonly lineLimit: number
  readonly recordFetch: boolean
}): BatchHunkPayload {
  const { run, hunkId, batchEchoReps, includeLarge, lineOffset, lineLimit, recordFetch } = input
  const graph = run.graph
  const hunk = graph.hunks[hunkId]!
  const header = {
    id: hunk.id,
    file: hunk.file,
    ...(hunk.oldFile ? { oldFile: hunk.oldFile } : {}),
    status: hunk.status,
    oldStart: hunk.oldStart,
    oldLines: hunk.oldLines,
    newStart: hunk.newStart,
    newLines: hunk.newLines,
    ...(hunk.enclosingSymbol ? { enclosingSymbol: hunk.enclosingSymbol } : {}),
    symbolsDefined: hunk.symbolsDefined,
    ...(hunk.provenance ? { provenance: hunk.provenance } : {}),
  }

  if (includeLarge) return buildInlineHunkPayload({ run, header, hunk, lineOffset, lineLimit, recordFetch })
  if (hunk.status === "added") return { ...header, kind: "read-from-disk", reason: "added-file" }
  if (isLargeHunk(hunk)) return { ...header, kind: "read-from-disk", reason: "large-hunk" }

  if (graph.shapeClasses[hunk.shapeClassId]?.isEcho) {
    // Collapse only small in-batch hunks with identical captured text, not just a normalized shape.
    const exactKey = JSON.stringify([hunk.shapeClassId, hunk.removed, hunk.added])
    const repId = batchEchoReps.get(exactKey)
    if (repId) {
      return {
        ...header,
        kind: "echo",
        shapeClassId: hunk.shapeClassId,
        echoOf: repId,
      }
    }
    batchEchoReps.set(exactKey, hunk.id)
  }

  return { ...header, kind: "inline", removed: hunk.removed, added: hunk.added }
}

/** Bounds one page of a hunk side starting at `offset`, reporting remaining lines and `nextOffset`. */
function clampHunkSide(lines: readonly string[], offset: number, limit: number) {
  const start = Math.min(offset, lines.length)
  let chars = 0
  let count = 0
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!
    const next = chars + line.length + 1
    if (count >= limit || next > MAX_FULL_HUNK_SIDE_CHARS) break
    chars = next
    count += 1
  }
  const endOffset = start + count
  const omitted = lines.length - endOffset
  // If the first line cannot fit, skip it explicitly while leaving it outside the recorded read range.
  const oversized = count === 0 && omitted > 0
  const nextOffset = endOffset + (oversized ? 1 : 0)
  return {
    lines: lines.slice(start, endOffset),
    omitted,
    ...(nextOffset < lines.length ? { nextOffset } : {}),
    ...(oversized ? { oversizedOffset: start } : {}),
  }
}

function makeGetCallersTool(store: ReviewStore): Tool.Info<typeof GetCallersInput, typeof Schema.String> {
  return {
    name: "review_get_callers",
    description:
      "Retrieve AST-verified unchanged external callers from the active Semantic Change Graph. Use this to inspect external callers beyond those shown in <change-graph>, filtered by symbol or batchId.",
    input: GetCallersInput,
    output: Schema.String,
    options: { codemode: false },
    execute: (params, context) =>
      Effect.sync(() => {
        const run = store.get(params.reviewId)
        if (!run) return { output: JSON.stringify({ ok: false, error: `Unknown reviewId: ${params.reviewId}` }) }
        const access = authorizeRead(run, context?.sessionID, params.batchId)
        if (!access.ok) return { output: JSON.stringify(access) }

        const batch = run.batches.find((b) => b.id === access.batchId)
        if (access.batchId !== undefined && !batch) {
          return { output: JSON.stringify({ ok: false, error: `Unknown batchId: ${access.batchId}` }) }
        }

        const pool = batch ? batchExternalCallers(run.graph, batch) : Object.values(run.graph.externalCallers)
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
    options: { codemode: false },
    execute: (params, context) =>
      Effect.sync(() => {
        const run = store.get(params.reviewId)
        if (!run) return { output: JSON.stringify({ ok: false, error: `Unknown reviewId: ${params.reviewId}` }) }
        const denied = authorizeSubmit(run, context?.sessionID, params.batchId)
        if (denied) return { output: JSON.stringify({ ok: false, error: denied }) }

        const batch = run.batches.find((b) => b.id === params.batchId)
        if (!batch) {
          return { output: JSON.stringify({ ok: false, error: `Unknown batchId: ${params.batchId}` }) }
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
        if (params.incomplete === true || run.wrapUpTriggered.has(batch.id)) {
          run.incompleteBatches.add(batch.id)
        }
        return {
          output: JSON.stringify({
            ok: true,
            reviewId: run.reviewId,
            batchId: batch.id,
            acceptedFindings: params.findings.length,
            tags: params.tags,
            risk: params.risk,
            incomplete: isBatchIncomplete(run, batch, params),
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
    options: { codemode: false },
    execute: (params, context) =>
      Effect.sync(() => {
        const run = store.get(params.reviewId)
        if (!run) return { output: JSON.stringify({ ok: false, error: `Unknown reviewId: ${params.reviewId}` }) }
        if (context?.sessionID !== run.parentSessionID || !run.parentSessionID) {
          return {
            output: JSON.stringify({
              ok: false,
              error: "Only the initiating review session may read aggregated review results.",
            }),
          }
        }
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
      if (!lineInHunkEditSpans(hunk, finding.line)) {
        const spans = hunkEditSpans(hunk)
          .map((span) => (span.start === span.end ? `${span.start}` : `${span.start}-${span.end}`))
          .join(", ")
        errors.push(
          `findings[${idx}]: line ${finding.line} is outside hunk ${finding.targetId} edited lines (${spans})`,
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
    errors.push(
      `findings[${idx}]: targetId "${finding.targetId}" is not a hunkId or externalCallerId in batch ${batch.id}`,
    )
  }

  return errors
}

function isBatchIncomplete(run: ReviewRun, batch: ReviewBatch, sub: BatchSubmission): boolean {
  if (sub.incomplete || run.wrapUpTriggered.has(batch.id) || run.incompleteBatches.has(batch.id)) return true
  for (const hunkId of batch.hunkIds) {
    const hunk = run.graph.hunks[hunkId]
    if (!hunk || hunk.status === "added" || hunk.removed.length === 0) continue
    if (!isLargeHunk(hunk)) continue
    const firstRange = run.fetchedRemovedRanges.get(hunkId)?.[0]
    if (firstRange?.[0] !== 0 || firstRange[1] !== hunk.removed.length) return true
  }
  return false
}

/** Deterministic aggregator shared by `review_get_results` and auto-review consumers. */
export function summarizeReviewRun(run: ReviewRun) {
  const submittedBatches = [...run.submissions.keys()]
  const missingBatches = run.batches.map((b) => b.id).filter((id) => !run.submissions.has(id))
  const incompleteSet = new Set<string>()
  for (const batch of run.batches) {
    const sub = run.submissions.get(batch.id)
    if (sub && isBatchIncomplete(run, batch, sub)) incompleteSet.add(batch.id)
  }
  const incompleteBatches = run.batches.map((b) => b.id).filter((id) => incompleteSet.has(id))
  const batchSummaries = run.batches
    .map((b) => run.submissions.get(b.id))
    .filter((sub) => sub !== undefined)
    .map((sub) => ({
      batchId: sub.batchId,
      risk: sub.risk,
      tags: sub.tags,
      tracksEvaluated: sub.tracksEvaluated,
      findingCount: sub.findings.length,
      complete: !incompleteSet.has(sub.batchId),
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
    incompleteBatches,
    batchSummaries,
    findings,
  }
}
