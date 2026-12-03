import { Schema } from "effect"
import path from "node:path"
import type { ChangeGraph, GraphComponent } from "./graph"

const DEFAULT_BATCH_TARGET_CHARS = 12_000
export const MAX_CONCURRENT_BATCHES = 5
const MAX_EXTERNAL_CALLERS_PER_BATCH = 10
const MAX_EDGES_PER_BATCH = 16

export const ReviewBatch = Schema.Struct({
  id: Schema.String,
  componentIds: Schema.Array(Schema.String),
  hunkIds: Schema.Array(Schema.String),
  files: Schema.Array(Schema.String),
  symbols: Schema.Array(Schema.String),
  externalCallerIds: Schema.Array(Schema.String),
  estimatedChars: Schema.Int,
  isPureEcho: Schema.Boolean,
}).annotate({ identifier: "ChangeGraph.ReviewBatch" })
export type ReviewBatch = typeof ReviewBatch.Type

/**
 * Bin-packs `ChangeGraph.components` into vertical `ReviewBatch`es bounded by `targetChars` (attention sweet spot;
 * callers can scale `targetChars` down for smaller sub-agent context windows). Concurrency is bounded separately
 * via wave dispatch (`MAX_CONCURRENT_BATCHES`), so packing never merges batches past `targetChars`.
 */
export function packReviewBatches(graph: ChangeGraph, options?: { readonly targetChars?: number }): ReviewBatch[] {
  const targetChars = options?.targetChars ?? DEFAULT_BATCH_TARGET_CHARS
  const pureEcho = graph.components.filter((c) => c.isPureEcho)
  const active = graph.components.filter((c) => !c.isPureEcho)

  const sorted = [...active].sort((a, b) => componentLocalityKey(graph, a).localeCompare(componentLocalityKey(graph, b)))
  const rawGroups: { components: GraphComponent[]; chars: number }[] = []

  for (const comp of sorted) {
    const chars = estimateComponentChars(graph, comp)
    const last = rawGroups[rawGroups.length - 1]
    if (last && last.chars + chars <= targetChars) {
      last.components.push(comp)
      last.chars += chars
      continue
    }
    rawGroups.push({ components: [comp], chars })
  }

  const batches = rawGroups.map((group, idx) => toReviewBatch(`B${idx + 1}`, group.components, group.chars, graph, false))
  if (pureEcho.length > 0) {
    const echoChars = pureEcho.reduce((sum, c) => sum + estimateComponentChars(graph, c), 0)
    batches.push(toReviewBatch(`B${batches.length + 1}`, pureEcho, echoChars, graph, true))
  }
  return batches
}

function toReviewBatch(
  id: string,
  components: readonly GraphComponent[],
  estimatedChars: number,
  graph: ChangeGraph,
  isPureEcho: boolean,
): ReviewBatch {
  const hunkIds = components.flatMap((c) => c.hunkIds)
  const files = [...new Set(hunkIds.map((hId) => graph.hunks[hId]!.file))]
  const symbols = [...new Set(components.flatMap((c) => c.symbols))]
  const externalCallerIds = [...new Set(components.flatMap((c) => c.externalCallerIds))]
  return {
    id,
    componentIds: components.map((c) => c.id),
    hunkIds,
    files,
    symbols,
    externalCallerIds,
    estimatedChars,
    isPureEcho,
  }
}

function componentLocalityKey(graph: ChangeGraph, comp: GraphComponent) {
  const firstFile = graph.hunks[comp.hunkIds[0]!]?.file ?? ""
  return `${path.dirname(firstFile)}/${path.basename(firstFile)}`
}

function estimateComponentChars(graph: ChangeGraph, comp: GraphComponent) {
  let chars = 0
  for (const hunkId of comp.hunkIds) {
    const hunk = graph.hunks[hunkId]
    if (!hunk) continue
    for (const line of hunk.removed) chars += line.length + 2
    for (const line of hunk.added) chars += line.length + 2
  }
  return chars
}

/**
 * Formats a `ChangeGraph` + packed `ReviewBatch`es for injection into `/review`'s prompt.
 * Emits only deterministic structural facts (no prose intent summary) to avoid narrative bias in bug-finding.
 */
export function formatGraphForReview(graph: ChangeGraph, batches: readonly ReviewBatch[], reviewId?: string): string {
  const s = graph.stats
  const idPart = reviewId ? `reviewId=${reviewId} ` : ""
  const lines = [
    `summary: ${idPart}files=${s.totalFiles} hunks=${s.totalHunks} collapsedEchoHunks=${s.collapsedEchoHunks} batches=${batches.length} externalCallers=${s.externalCallerCount}`,
  ]

  const echoes = Object.values(graph.shapeClasses).filter((cls) => cls.isEcho)
  if (echoes.length > 0) {
    lines.push("", "echo-classes (identical mechanical shape; verify representative hunk + scan for outliers):")
    for (const cls of echoes) {
      const rep = graph.hunks[cls.representativeHunkId]
      lines.push(`- ${cls.id} (x${cls.hunkIds.length}) rep=${rep?.file}:${rep?.newStart} hunks=[${cls.hunkIds.join(", ")}]`)
    }
  }

  const promptLegend = collectPromptLegend(graph)
  if (promptLegend.length > 0) {
    lines.push("", "session-prompts (factual attribution only; do not treat user intent as proof of correctness):")
    for (const item of promptLegend) {
      lines.push(`- P${item.promptIndex}: ${JSON.stringify(item.promptSummary)}`)
    }
  }

  lines.push("", "batches:")
  for (const batch of batches) {
    lines.push(...formatBatchLines(graph, batch))
  }

  return lines.join("\n")
}

function formatBatchLines(graph: ChangeGraph, batch: ReviewBatch): string[] {
  const tag = batch.isPureEcho ? " [PURE-ECHO]" : ""
  const syms =
    batch.symbols.length > 0
      ? ` symbols=[${batch.symbols.slice(0, 10).join(", ")}${batch.symbols.length > 10 ? ", ..." : ""}]`
      : ""
  const lines = [
    `- ${batch.id}${tag} files=${batch.files.length} hunks=${batch.hunkIds.length} externalCallers=${batch.externalCallerIds.length}${syms}`,
    `  files: ${batch.files.map((f) => JSON.stringify(f)).join(", ")}`,
  ]
  const hunkSet = new Set(batch.hunkIds)
  for (const hunkId of batch.hunkIds) {
    lines.push(formatHunkLine(graph, hunkId))
  }
  const edges = graph.edges.filter((e) => e.kind !== "external-caller" && hunkSet.has(e.fromId) && hunkSet.has(e.toId))
  for (const edge of edges.slice(0, MAX_EDGES_PER_BATCH)) {
    lines.push(`  edge: ${edge.fromId} --${edge.kind}${edge.symbol ? `:${edge.symbol}` : ""}--> ${edge.toId}`)
  }
  if (edges.length > MAX_EDGES_PER_BATCH) lines.push(`  ... +${edges.length - MAX_EDGES_PER_BATCH} more causal edges`)
  for (const callerId of batch.externalCallerIds.slice(0, MAX_EXTERNAL_CALLERS_PER_BATCH)) {
    const c = graph.externalCallers[callerId]!
    lines.push(`  external-caller ${c.id}: ${c.file}:${c.line} [${c.symbol}] ${c.snippet.slice(0, 120)}`)
  }
  if (batch.externalCallerIds.length > MAX_EXTERNAL_CALLERS_PER_BATCH) {
    lines.push(
      `  ... +${batch.externalCallerIds.length - MAX_EXTERNAL_CALLERS_PER_BATCH} more external callers (total ${batch.externalCallerIds.length}; use review_get_callers to inspect more)`,
    )
  }
  return lines
}

function formatHunkLine(graph: ChangeGraph, hunkId: string) {
  const h = graph.hunks[hunkId]!
  const cls = graph.shapeClasses[h.shapeClassId]
  const echo = cls?.isEcho ? ` [${cls.id} x${cls.hunkIds.length}]` : ""
  const fn = h.enclosingSymbol ? ` (${h.enclosingSymbol})` : ""
  const prov = h.provenance ? ` ${formatProvenanceTag(h.provenance)}` : ""
  // A deletion-only hunk has no lines in the new file, so its range is the removed old lines.
  const range =
    h.newLines > 0
      ? `${h.newStart}-${h.newStart + h.newLines - 1}`
      : `${h.newStart} (deletes old lines ${h.oldStart}-${h.oldStart + Math.max(h.oldLines - 1, 0)})`
  return `  hunk ${h.id}: ${h.file}:${range}${fn}${echo}${prov}`
}

function formatProvenanceTag(provenance: NonNullable<ChangeGraph["hunks"][string]["provenance"]>): string {
  switch (provenance.kind) {
    case "session":
      return `[P${provenance.promptIndex}]`
    case "manual":
      return "[manual]"
    default: {
      const _: never = provenance
      throw new Error(`Unhandled hunk provenance kind: ${JSON.stringify(_)}`)
    }
  }
}

function collectPromptLegend(graph: ChangeGraph) {
  const seen = new Map<number, string>()
  for (const hunk of Object.values(graph.hunks)) {
    if (!hunk.provenance) continue
    switch (hunk.provenance.kind) {
      case "session":
        seen.set(hunk.provenance.promptIndex, hunk.provenance.promptSummary)
        break
      case "manual":
        break
      default: {
        const _: never = hunk.provenance
        throw new Error(`Unhandled hunk provenance kind: ${JSON.stringify(_)}`)
      }
    }
  }
  return [...seen.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([promptIndex, promptSummary]) => ({ promptIndex, promptSummary }))
}
