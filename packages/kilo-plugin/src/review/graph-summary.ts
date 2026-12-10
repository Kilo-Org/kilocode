import type { Bus } from "@opencode/core/bus"
import type { SessionRequest } from "@opencode/plugin/effect/session"
import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { SessionEvent } from "@opencode/schema/session-event"
import type { SessionID } from "@opencode/schema/session-id"
import { Cause, Effect } from "effect"
import type { ChangeGraph, IndexedHunk } from "./graph"
import { batchExternalCallers, hunkLineRange } from "./graph"
import { MAX_EDGES_PER_BATCH, type ReviewBatch } from "./graph-format"
import { projectReviewGraph } from "./graph-mermaid"
import type { ReviewRun } from "./graph-tools"

export const REVIEW_GRAPH_NOTICE_SOURCE = "kilo.review.graph"
const MAX_TRACKED_SESSIONS = 32
const MAX_CALLERS_PER_BATCH_SUMMARY = 10

export interface ReviewGraphStore {
  readonly get: (sessionID: SessionID) => KiloReviewRpc.GraphSummary | null
  readonly publish: (input: {
    readonly sessionID: SessionID
    readonly run: Pick<ReviewRun, "reviewId" | "batches">
    readonly graph: ChangeGraph
    readonly title: string
    readonly preview?: boolean
  }) => Effect.Effect<KiloReviewRpc.GraphSummary>
  readonly updateBatchStatus: (input: {
    readonly sessionID: SessionID
    readonly reviewId: string
    readonly batchId: string
    readonly status: KiloReviewRpc.BatchStatus
    readonly findingsCount?: number
  }) => Effect.Effect<void>
  readonly markCancelled: (input: {
    readonly sessionID: SessionID
    readonly reviewId: string
  }) => Effect.Effect<void>
  readonly setEmitter: (emit: (event: KiloReviewRpc.GraphUpdated) => Effect.Effect<void, unknown>) => void
  readonly setDeltaEmitters: (emitters: {
    readonly batchUpdated: (event: KiloReviewRpc.BatchUpdated) => Effect.Effect<void, unknown>
    readonly graphCancelled: (event: KiloReviewRpc.GraphCancelled) => Effect.Effect<void, unknown>
  }) => void
}

function formatHunkRange(hunk: IndexedHunk): string {
  const range = hunkLineRange(hunk)
  return range.side === "old" ? `del ${range.start}-${range.end}` : `${range.start}-${range.end}`
}

export function buildBatchSummaries(
  graph: ChangeGraph,
  batches: readonly ReviewBatch[],
): KiloReviewRpc.BatchSummary[] {
  const batchByHunk = new Map<string, string>()
  for (const batch of batches) {
    for (const id of batch.hunkIds) batchByHunk.set(id, batch.id)
  }

  return batches.map((batch) => {
    const hunkSet = new Set(batch.hunkIds)
    const hunks: KiloReviewRpc.HunkSummary[] = batch.hunkIds.flatMap((id) => {
      const hunk = graph.hunks[id]
      if (!hunk) return []
      const cls = graph.shapeClasses[hunk.shapeClassId]
      const provenance =
        hunk.provenance?.kind === "session" ? `P${hunk.provenance.promptIndex}` : "manual"
      return [
        {
          id,
          file: hunk.file,
          range: formatHunkRange(hunk),
          ...(hunk.enclosingSymbol ? { symbol: hunk.enclosingSymbol } : {}),
          provenance,
          ...(cls?.isEcho ? { echoCount: cls.hunkIds.length } : {}),
        },
      ]
    })

    const edges: KiloReviewRpc.EdgeSummary[] = graph.edges
      .flatMap((edge) => {
        if (!KiloReviewRpc.isSummaryEdgeKind(edge.kind)) return []
        if (!hunkSet.has(edge.fromId) && !hunkSet.has(edge.toId)) return []
        const other = hunkSet.has(edge.fromId) ? edge.toId : edge.fromId
        const otherBatch = batchByHunk.get(other)
        const otherHunk = graph.hunks[other]
        const cross = otherBatch && otherBatch !== batch.id
        return [
          {
            from: edge.fromId,
            to: edge.toId,
            kind: edge.kind,
            ...(edge.symbol ? { symbol: edge.symbol } : {}),
            ...(cross ? { targetBatch: otherBatch } : {}),
            ...(cross && otherHunk ? { targetFile: otherHunk.file } : {}),
          },
        ]
      })
      .slice(0, MAX_EDGES_PER_BATCH)

    const callers: KiloReviewRpc.CallerSummary[] = batchExternalCallers(graph, batch)
      .slice(0, MAX_CALLERS_PER_BATCH_SUMMARY)
      .map((caller) => ({ file: caller.file, line: caller.line, symbol: caller.symbol }))

    return {
      id: batch.id,
      files: [...batch.files],
      isPureEcho: batch.isPureEcho,
      status: "pending",
      findingsCount: 0,
      hunks,
      edges,
      callers,
      totalCallers: batch.externalCallerIds.length,
    }
  })
}

export function isUiOnlyReviewMessage(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.uiOnly === true && metadata?.source === REVIEW_GRAPH_NOTICE_SOURCE
}

export function stripUiOnlyReviewMessages(draft: Pick<SessionRequest, "messages">): void {
  if (!draft.messages.some((message) => isUiOnlyReviewMessage(message.metadata))) return
  draft.messages = draft.messages.filter((message) => !isUiOnlyReviewMessage(message.metadata))
}

export function createReviewGraphStore(): ReviewGraphStore {
  const summaries = new Map<SessionID, KiloReviewRpc.GraphSummary>()
  let emit: (event: KiloReviewRpc.GraphUpdated) => Effect.Effect<void, unknown> = () => Effect.void
  let emitBatch: (event: KiloReviewRpc.BatchUpdated) => Effect.Effect<void, unknown> = () => Effect.void
  let emitCancelled: (event: KiloReviewRpc.GraphCancelled) => Effect.Effect<void, unknown> = () => Effect.void

  return {
    get: (sessionID) => summaries.get(sessionID) ?? null,
    setEmitter: (next) => {
      emit = next
    },
    setDeltaEmitters: (emitters) => {
      emitBatch = emitters.batchUpdated
      emitCancelled = emitters.graphCancelled
    },
    publish: ({ sessionID, run, graph, title, preview }) =>
      Effect.gen(function* () {
        const { mermaid, markdown } = projectReviewGraph(graph, run.batches)
        const summary: KiloReviewRpc.GraphSummary = {
          sessionID,
          reviewId: run.reviewId,
          title,
          markdown,
          mermaid,
          ...(preview ? {} : { batches: buildBatchSummaries(graph, run.batches) }),
          stats: {
            files: graph.stats.totalFiles,
            hunks: graph.stats.totalHunks,
            batches: run.batches.length,
            externalCallers: graph.stats.externalCallerCount,
          },
          updatedAt: Date.now(),
        }
        summaries.delete(sessionID)
        summaries.set(sessionID, summary)
        if (summaries.size > MAX_TRACKED_SESSIONS) {
          const oldest = summaries.keys().next().value
          if (oldest !== undefined) summaries.delete(oldest)
        }
        yield* emit({ sessionID, graph: summary }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Could not emit review graph RPC update", { sessionID, cause: Cause.pretty(cause) }),
          ),
        )
        return summary
      }),
    updateBatchStatus: ({ sessionID, reviewId, batchId, status, findingsCount }) =>
      Effect.gen(function* () {
        const current = summaries.get(sessionID)
        if (!current || current.reviewId !== reviewId || !current.batches) return
        const existing = current.batches.find((b) => b.id === batchId)
        if (!existing) return
        const nextFindingsCount = findingsCount ?? existing.findingsCount
        const updatedAt = Date.now()
        const updated: KiloReviewRpc.GraphSummary = {
          ...current,
          batches: current.batches.map((b) =>
            b.id === batchId ? { ...b, status, findingsCount: nextFindingsCount } : b,
          ),
          updatedAt,
        }
        summaries.set(sessionID, updated)
        yield* emitBatch({
          sessionID,
          reviewId,
          batchId,
          status,
          findingsCount: nextFindingsCount,
          updatedAt,
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Could not emit review batch status RPC update", {
                  sessionID,
                  batchId,
                  cause: Cause.pretty(cause),
                }),
          ),
        )
      }),
    markCancelled: ({ sessionID, reviewId }) =>
      Effect.gen(function* () {
        const current = summaries.get(sessionID)
        if (!current || current.reviewId !== reviewId || !current.batches) return
        const updatedAt = Date.now()
        const updated: KiloReviewRpc.GraphSummary = {
          ...current,
          batches: current.batches.map((b) =>
            b.status === "pending" || b.status === "running" ? { ...b, status: "cancelled" } : b,
          ),
          updatedAt,
        }
        summaries.set(sessionID, updated)
        yield* emitCancelled({ sessionID, reviewId, updatedAt }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Could not emit review cancellation RPC update", {
                  sessionID,
                  reviewId,
                  cause: Cause.pretty(cause),
                }),
          ),
        )
      }),
  }
}

/**
 * Publishes a UI-only review status notice with empty model `text`: the single-line `description` renders in the
 * transcript while the plugin's session hooks strip the message before any model call. Use it as soon as a review
 * starts so a slow scope or graph build still shows immediate feedback.
 */
export const publishReviewStatusNotice = Effect.fn("KiloReview.publishReviewStatusNotice")(function* (input: {
  readonly bus: Bus.Interface
  readonly sessionID: SessionID
  readonly description: string
  readonly metadata?: Record<string, unknown>
}) {
  yield* input.bus.publish(SessionEvent.Synthetic, {
    sessionID: input.sessionID,
    text: "",
    description: input.description,
    metadata: {
      source: REVIEW_GRAPH_NOTICE_SOURCE,
      uiOnly: true,
      ...input.metadata,
    },
  })
})

/**
 * Publishes the review start notice for UI surfaces while keeping the rendered graph out of model context:
 * - Emits `KiloReviewRpc.graphUpdated` for TUI `session.panel` and RPC subscribers.
 * - Publishes a `SessionEvent.Synthetic` UI notice with empty model `text`, single-line `description`, and
 *   expandable Markdown/Mermaid in `metadata` (stripped before model calls by the plugin's session hooks).
 */
export const publishReviewGraphNotice = Effect.fn("KiloReview.publishReviewGraphNotice")(function* (input: {
  readonly bus: Bus.Interface
  readonly graphStore?: ReviewGraphStore
  readonly sessionID: SessionID
  readonly run: Pick<ReviewRun, "reviewId" | "batches">
  readonly graph: ChangeGraph
  readonly statusText: string
  readonly preview?: boolean
}) {
  const summary = input.graphStore
    ? yield* input.graphStore.publish({
        sessionID: input.sessionID,
        run: input.run,
        graph: input.graph,
        title: input.statusText,
        preview: input.preview,
      })
    : projectReviewGraph(input.graph, input.run.batches)

  yield* publishReviewStatusNotice({
    bus: input.bus,
    sessionID: input.sessionID,
    description: input.statusText,
    metadata: {
      reviewId: input.run.reviewId,
      markdown: summary.markdown,
      mermaid: summary.mermaid,
    },
  })
})
