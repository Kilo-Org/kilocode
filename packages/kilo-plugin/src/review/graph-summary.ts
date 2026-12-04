import type { Bus } from "@opencode/core/bus"
import type { SessionRequest } from "@opencode/plugin/effect/session"
import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { SessionEvent } from "@opencode/schema/session-event"
import type { SessionID } from "@opencode/schema/session-id"
import { Cause, Effect } from "effect"
import type { CausalEdge, ChangeGraph, IndexedHunk } from "./graph"
import { MAX_EDGES_PER_BATCH, type ReviewBatch } from "./graph-format"
import { buildChangeGraphMermaid, formatReviewGraphMarkdown, serializeMermaidFlowchart } from "./graph-mermaid"
import type { ReviewRun } from "./graph-tools"

export const REVIEW_GRAPH_NOTICE_SOURCE = "kilo.review.graph"
const MAX_TRACKED_SESSIONS = 32
const MAX_CALLERS_PER_BATCH_SUMMARY = 10
const TREE_EDGE_KINDS = new Set<CausalEdge["kind"]>(["def-use", "same-function", "rename"])

export interface ReviewGraphStore {
  readonly get: (sessionID: SessionID) => KiloReviewRpc.GraphSummary | null
  readonly publish: (input: {
    readonly sessionID: SessionID
    readonly run: ReviewRun
    readonly graph: ChangeGraph
    readonly title: string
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
}

function formatHunkRange(hunk: IndexedHunk): string {
  if (hunk.newLines === 0) {
    const end = Math.max(hunk.oldStart, hunk.oldStart + hunk.oldLines - 1)
    return `del ${hunk.oldStart}-${end}`
  }
  const end = Math.max(hunk.newStart, hunk.newStart + hunk.newLines - 1)
  return `${hunk.newStart}-${end}`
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
      .filter((edge) => TREE_EDGE_KINDS.has(edge.kind) && (hunkSet.has(edge.fromId) || hunkSet.has(edge.toId)))
      .slice(0, MAX_EDGES_PER_BATCH)
      .map((edge) => {
        const other = hunkSet.has(edge.fromId) ? edge.toId : edge.fromId
        const otherBatch = batchByHunk.get(other)
        const otherHunk = graph.hunks[other]
        const cross = otherBatch && otherBatch !== batch.id
        return {
          from: edge.fromId,
          to: edge.toId,
          kind: edge.kind,
          ...(edge.symbol ? { symbol: edge.symbol } : {}),
          ...(cross ? { targetBatch: otherBatch } : {}),
          ...(cross && otherHunk ? { targetFile: otherHunk.file } : {}),
        }
      })

    const callers: KiloReviewRpc.CallerSummary[] = batch.externalCallerIds
      .slice(0, MAX_CALLERS_PER_BATCH_SUMMARY)
      .flatMap((id) => {
        const caller = graph.externalCallers[id]
        return caller ? [{ file: caller.file, line: caller.line, symbol: caller.symbol }] : []
      })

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

  return {
    get: (sessionID) => summaries.get(sessionID) ?? null,
    setEmitter: (next) => {
      emit = next
    },
    publish: ({ sessionID, run, graph, title }) =>
      Effect.gen(function* () {
        const diagram = buildChangeGraphMermaid(graph, run.batches)
        const mermaid = serializeMermaidFlowchart(diagram)
        const markdown = formatReviewGraphMarkdown(graph, run.batches)
        const summary: KiloReviewRpc.GraphSummary = {
          sessionID,
          reviewId: run.reviewId,
          title,
          markdown,
          mermaid,
          batches: buildBatchSummaries(graph, run.batches),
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
        const updated: KiloReviewRpc.GraphSummary = {
          ...current,
          batches: current.batches.map((b) =>
            b.id === batchId
              ? { ...b, status, findingsCount: findingsCount ?? b.findingsCount }
              : b,
          ),
          updatedAt: Date.now(),
        }
        summaries.set(sessionID, updated)
        yield* emit({ sessionID, graph: updated }).pipe(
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
        const updated: KiloReviewRpc.GraphSummary = {
          ...current,
          batches: current.batches.map((b) =>
            b.status === "pending" || b.status === "running" ? { ...b, status: "cancelled" } : b,
          ),
          updatedAt: Date.now(),
        }
        summaries.set(sessionID, updated)
        yield* emit({ sessionID, graph: updated }).pipe(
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
  readonly run: ReviewRun
  readonly graph: ChangeGraph
  readonly statusText: string
}) {
  const summary = input.graphStore
    ? yield* input.graphStore.publish({
        sessionID: input.sessionID,
        run: input.run,
        graph: input.graph,
        title: input.statusText,
      })
    : (() => {
        const diagram = buildChangeGraphMermaid(input.graph, input.run.batches)
        return {
          markdown: formatReviewGraphMarkdown(input.graph, input.run.batches),
          mermaid: serializeMermaidFlowchart(diagram),
        }
      })()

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
