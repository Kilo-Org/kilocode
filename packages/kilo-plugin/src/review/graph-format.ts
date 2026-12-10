import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { Schema } from "effect"
import path from "node:path"
import {
  batchExternalCallers,
  hunkLineRange,
  indexCallersByHunk,
  type CausalEdge,
  type ChangeGraph,
  type GraphComponent,
  type IndexedHunk,
} from "./graph"
import { escapePromptText } from "./prompt-safety"
import type { Scope } from "./scope"

const DEFAULT_BATCH_TARGET_CHARS = 12_000
const MIN_BATCH_TARGET_CHARS = 4_000
export const MAX_CONCURRENT_BATCHES = KiloReviewRpc.DEFAULT_PARALLELISM
/** Caps distinct files in a single non-echo batch so multi-file grab-bags do not multiply sub-agent exploration. */
export const MAX_FILES_PER_BATCH = 3
const MAX_EXTERNAL_CALLERS_PER_BATCH = 10
export const MAX_EDGES_PER_BATCH = 16
export const MAX_GRAPH_PROMPT_CHARS = 32_000
const MAX_GRAPH_LEGEND_CHARS = 4_000
const MAX_GRAPH_ROW_CHARS = 2_000
const MAX_LISTED_HUNKS = 24
const MAX_LISTED_FILES = 24
const MAX_UNINDEXED_FILES = 50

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

type PackedGroup = {
  readonly componentIds: string[]
  readonly hunkIds: string[]
  readonly files: Set<string>
  chars: number
  readonly locked: boolean
}

type SplitSlice = {
  readonly hunkIds: readonly string[]
  readonly chars: number
  readonly isPureEcho: boolean
}

/**
 * Computes the per-batch diff char budget for a sub-agent's context window.
 * Clamps 5% of estimated context chars (`contextTokens * 4 * 0.05`) between `4_000` and `DEFAULT_BATCH_TARGET_CHARS`
 * (`12_000` attention sweet-spot ceiling), falling back to `DEFAULT_BATCH_TARGET_CHARS` when omitted or non-positive.
 */
export function computeBatchTargetChars(contextTokens?: number): number {
  if (contextTokens === undefined || !Number.isFinite(contextTokens) || contextTokens <= 0) {
    return DEFAULT_BATCH_TARGET_CHARS
  }
  return Math.min(DEFAULT_BATCH_TARGET_CHARS, Math.max(MIN_BATCH_TARGET_CHARS, Math.floor(contextTokens * 4 * 0.05)))
}

/**
 * Bin-packs `ChangeGraph.components` into vertical `ReviewBatch`es bounded by `targetChars` (attention sweet spot;
 * callers can scale `targetChars` down directly or via `contextTokens` for smaller sub-agent context windows).
 * Oversized single components are split deterministically before dispatch (topological foundation/sink/echo peel,
 * then file locality). Concurrency is bounded separately via wave dispatch (`MAX_CONCURRENT_BATCHES`), so packing
 * never merges batches past `targetChars`.
 */
export function packReviewBatches(
  graph: ChangeGraph,
  options?: { readonly targetChars?: number; readonly contextTokens?: number; readonly maxFilesPerBatch?: number },
): ReviewBatch[] {
  const targetChars = options?.targetChars ?? computeBatchTargetChars(options?.contextTokens)
  const maxFiles = resolveMaxFilesPerBatch(options?.maxFilesPerBatch)
  const callersByHunk = indexCallersByHunk(graph.edges)
  const hunkChars = buildHunkCharMap(graph)
  const foundationIds = buildFoundationIds(graph.edges)
  const pureEcho = [...graph.components.filter((c) => c.isPureEcho)].sort((a, b) =>
    componentLocalityKey(graph, a).localeCompare(componentLocalityKey(graph, b)),
  )
  const active = [...graph.components.filter((c) => !c.isPureEcho)].sort((a, b) =>
    componentLocalityKey(graph, a).localeCompare(componentLocalityKey(graph, b)),
  )

  const activeGroups: PackedGroup[] = []
  const echoGroups: PackedGroup[] = []

  for (const comp of active) {
    const chars = sumHunkChars(hunkChars, comp.hunkIds)
    const files = distinctFiles(graph, comp.hunkIds)
    if (chars <= targetChars && files.size <= maxFiles) {
      appendToPackedGroups(activeGroups, comp.id, comp.hunkIds, files, chars, targetChars, maxFiles)
      continue
    }
    for (const slice of splitOversizedComponent(graph, comp, targetChars, hunkChars, foundationIds, maxFiles)) {
      const sliceFiles = distinctFiles(graph, slice.hunkIds)
      if (slice.isPureEcho) {
        appendToPackedGroups(echoGroups, comp.id, slice.hunkIds, sliceFiles, slice.chars, targetChars)
        continue
      }
      activeGroups.push({
        componentIds: [comp.id],
        hunkIds: [...slice.hunkIds],
        files: sliceFiles,
        chars: slice.chars,
        locked: true,
      })
    }
  }

  for (const comp of pureEcho) {
    const chars = sumHunkChars(hunkChars, comp.hunkIds)
    if (chars <= targetChars) {
      appendToPackedGroups(echoGroups, comp.id, comp.hunkIds, distinctFiles(graph, comp.hunkIds), chars, targetChars)
      continue
    }
    for (const ids of splitHunksByFileLocality(graph, comp.hunkIds, targetChars, hunkChars)) {
      echoGroups.push({
        componentIds: [comp.id],
        hunkIds: ids,
        files: distinctFiles(graph, ids),
        chars: sumHunkChars(hunkChars, ids),
        locked: true,
      })
    }
  }

  const activeBatches = activeGroups.map((group, idx) =>
    toReviewBatch(`B${idx + 1}`, group.componentIds, group.hunkIds, group.chars, graph, callersByHunk, false),
  )
  const echoBatches = echoGroups.map((group, idx) =>
    toReviewBatch(
      `B${activeBatches.length + idx + 1}`,
      group.componentIds,
      group.hunkIds,
      group.chars,
      graph,
      callersByHunk,
      true,
    ),
  )
  return [...activeBatches, ...echoBatches]
}

function resolveMaxFilesPerBatch(value?: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) return MAX_FILES_PER_BATCH
  return Math.floor(value)
}

function distinctFiles(graph: ChangeGraph, hunkIds: readonly string[]): Set<string> {
  return new Set(hunkIds.map((id) => graph.hunks[id]!.file))
}

function fitsFileCap(existing: ReadonlySet<string>, incoming: ReadonlySet<string>, maxFiles?: number): boolean {
  if (maxFiles === undefined) return true
  let total = existing.size
  for (const file of incoming) {
    if (!existing.has(file)) total += 1
    if (total > maxFiles) return false
  }
  return true
}

function appendToPackedGroups(
  groups: PackedGroup[],
  componentId: string,
  hunkIds: readonly string[],
  files: ReadonlySet<string>,
  chars: number,
  targetChars: number,
  maxFiles?: number,
) {
  const last = groups[groups.length - 1]
  if (last && !last.locked && last.chars + chars <= targetChars && fitsFileCap(last.files, files, maxFiles)) {
    last.componentIds.push(componentId)
    last.hunkIds.push(...hunkIds)
    for (const file of files) last.files.add(file)
    last.chars += chars
    return
  }
  groups.push({ componentIds: [componentId], hunkIds: [...hunkIds], files: new Set(files), chars, locked: false })
}

function splitOversizedComponent(
  graph: ChangeGraph,
  comp: GraphComponent,
  targetChars: number,
  hunkChars: ReadonlyMap<string, number>,
  foundationIds: ReadonlySet<string>,
  maxFiles?: number,
): SplitSlice[] {
  const buckets = partitionComponentHunks(graph, comp.hunkIds, foundationIds)
  return buckets.flatMap((hunkIds) => {
    const isEchoBucket = hunkIds.length > 0 && hunkIds.every((id) => isEchoHunk(graph, id))
    const bucketMaxFiles = isEchoBucket ? undefined : maxFiles
    const chars = sumHunkChars(hunkChars, hunkIds)
    const needsSplit =
      chars > targetChars || (bucketMaxFiles !== undefined && distinctFiles(graph, hunkIds).size > bucketMaxFiles)
    const slices = needsSplit
      ? splitHunksByFileLocality(graph, hunkIds, targetChars, hunkChars, bucketMaxFiles)
      : [hunkIds]
    return slices.map((ids) => ({
      hunkIds: ids,
      chars: sumHunkChars(hunkChars, ids),
      isPureEcho: ids.length > 0 && ids.every((id) => isEchoHunk(graph, id)),
    }))
  })
}

function buildFoundationIds(edges: readonly CausalEdge[]): Set<string> {
  return new Set(
    edges
      .filter((edge) => edge.kind === "def-use" || edge.kind === "rename" || edge.kind === "external-caller")
      .map((edge) => edge.fromId),
  )
}

function partitionComponentHunks(
  graph: ChangeGraph,
  hunkIds: readonly string[],
  foundationIds: ReadonlySet<string>,
): readonly (readonly string[])[] {
  const echoHunks = hunkIds.filter((id) => isEchoHunk(graph, id))
  const nonEcho = hunkIds.filter((id) => !isEchoHunk(graph, id))
  const foundationHunks = nonEcho.filter((id) => foundationIds.has(id))
  const sinkHunks = nonEcho.filter((id) => !foundationIds.has(id))
  return [foundationHunks, sinkHunks, echoHunks].filter((bucket) => bucket.length > 0)
}

function splitHunksByFileLocality(
  graph: ChangeGraph,
  hunkIds: readonly string[],
  targetChars: number,
  hunkChars: ReadonlyMap<string, number>,
  maxFiles?: number,
): string[][] {
  const byFile = new Map<string, string[]>()
  for (const hunkId of hunkIds) {
    const file = graph.hunks[hunkId]!.file
    const list = byFile.get(file) ?? []
    list.push(hunkId)
    byFile.set(file, list)
  }

  const fileGroups = [...byFile.entries()]
    .sort(([fileA], [fileB]) => fileLocalityKey(fileA).localeCompare(fileLocalityKey(fileB)))
    .map(([, ids]) => ({ item: ids, chars: sumHunkChars(hunkChars, ids) }))

  const slices: string[][] = []
  let pending: { readonly item: string[]; readonly chars: number }[] = []
  const flushPending = () => {
    if (pending.length === 0) return
    slices.push(...packByBudget(pending, targetChars, maxFiles).map((group) => group.flat()))
    pending = []
  }

  for (const group of fileGroups) {
    if (group.chars > targetChars) {
      flushPending()
      slices.push(
        ...packByBudget(
          group.item.map((id) => ({ item: id, chars: hunkChars.get(id) ?? 0 })),
          targetChars,
        ),
      )
      continue
    }
    pending.push(group)
  }
  flushPending()
  return slices
}

function packByBudget<T>(
  items: readonly { readonly item: T; readonly chars: number }[],
  targetChars: number,
  maxItems?: number,
): T[][] {
  const groups: T[][] = []
  let current: T[] = []
  let currentChars = 0
  for (const entry of items) {
    const overChars = currentChars + entry.chars > targetChars
    const overItems = maxItems !== undefined && current.length >= maxItems
    if (current.length > 0 && (overChars || overItems)) {
      groups.push(current)
      current = []
      currentChars = 0
    }
    current.push(entry.item)
    currentChars += entry.chars
  }
  if (current.length > 0) groups.push(current)
  return groups
}

function toReviewBatch(
  id: string,
  componentIds: readonly string[],
  hunkIds: readonly string[],
  estimatedChars: number,
  graph: ChangeGraph,
  callersByHunk: ReadonlyMap<string, readonly string[]>,
  isPureEcho: boolean,
): ReviewBatch {
  const files = [...new Set(hunkIds.map((hId) => graph.hunks[hId]!.file))]
  const symbols = [...new Set(hunkIds.flatMap((hId) => graph.hunks[hId]?.symbolsDefined ?? []))]
  const externalCallerIds = [...new Set(hunkIds.flatMap((hId) => callersByHunk.get(hId) ?? []))]
  return {
    id,
    componentIds: [...new Set(componentIds)],
    hunkIds: [...hunkIds],
    files,
    symbols,
    externalCallerIds,
    estimatedChars,
    isPureEcho,
  }
}

function isEchoHunk(graph: ChangeGraph, hunkId: string): boolean {
  const hunk = graph.hunks[hunkId]
  return hunk ? graph.shapeClasses[hunk.shapeClassId]?.isEcho === true : false
}

function fileLocalityKey(file: string) {
  return `${path.dirname(file)}/${path.basename(file)}`
}

function componentLocalityKey(graph: ChangeGraph, comp: GraphComponent) {
  return fileLocalityKey(graph.hunks[comp.hunkIds[0]!]?.file ?? "")
}

function buildHunkCharMap(graph: ChangeGraph): Map<string, number> {
  const map = new Map<string, number>()
  for (const hunk of Object.values(graph.hunks)) {
    let chars = 0
    for (const line of hunk.removed) chars += line.length + 2
    for (const line of hunk.added) chars += line.length + 2
    map.set(hunk.id, chars)
  }
  return map
}

function sumHunkChars(hunkChars: ReadonlyMap<string, number>, hunkIds: readonly string[]) {
  return hunkIds.reduce((sum, hunkId) => sum + (hunkChars.get(hunkId) ?? 0), 0)
}

/**
 * Formats a `ChangeGraph` + packed `ReviewBatch`es for injection into `/review`'s prompt.
 * Emits only deterministic structural facts (no prose intent summary) to avoid narrative bias in bug-finding.
 */
export function formatGraphForReview(
  graph: ChangeGraph,
  batches: readonly ReviewBatch[],
  options?: { readonly reviewId?: string; readonly unindexed?: readonly string[] },
): string {
  const s = graph.stats
  const escapedId = options?.reviewId ? escapeGraphRow(options.reviewId) : ""
  const omitId = escapedId.length > MAX_GRAPH_ROW_CHARS
  const idPart = escapedId && !omitId ? `reviewId=${escapedId} ` : ""
  const summary = `summary: ${idPart}files=${s.totalFiles} hunks=${s.totalHunks} collapsedEchoHunks=${s.collapsedEchoHunks} batches=${batches.length} externalCallers=${s.externalCallerCount}`
  const notice =
    "\n\nGraph preview truncated; some material is omitted. Use the review scope and the complete diff to decide what to review. Inspect unchanged callers of changed symbols in the repository as needed."

  // Budget the escaped text and reserve the notice. Small legend budgets leave room for the batches themselves.
  const echoes = collectGraphRows(formatEchoLines(graph), MAX_GRAPH_LEGEND_CHARS)
  const prompts = collectGraphRows(formatPromptLegendLines(graph), MAX_GRAPH_LEGEND_CHARS)
  const unindexed = collectGraphRows(formatUnindexedLines(options?.unindexed ?? []), MAX_GRAPH_LEGEND_CHARS)
  const preview = collectGraphRows(
    formatBatches(graph, batches, omitId ? undefined : options?.reviewId),
    MAX_GRAPH_PROMPT_CHARS - summary.length - notice.length - echoes.chars - prompts.chars - unindexed.chars,
  )
  const omitted = omitId || echoes.omitted || prompts.omitted || preview.omitted || unindexed.omitted
  return [summary, ...echoes.lines, ...prompts.lines, ...preview.lines, ...unindexed.lines].join("\n") + (omitted ? notice : "")
}

function collectGraphRows(rows: Iterable<string>, limit: number) {
  const lines: string[] = []
  let chars = 0
  let omitted = false
  for (const raw of rows) {
    const line = raw.length > MAX_GRAPH_ROW_CHARS ? undefined : escapeGraphRow(raw)
    if (line === undefined || line.length > MAX_GRAPH_ROW_CHARS) {
      omitted = true
      continue
    }
    const next = chars + line.length + 1
    if (next > limit) return { lines, chars, omitted: true }
    lines.push(line)
    chars = next
  }
  return { lines, chars, omitted }
}

function escapeGraphRow(raw: string) {
  return escapePromptText(raw)
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029")
}

function* formatEchoLines(graph: ChangeGraph) {
  const echoes = Object.values(graph.shapeClasses).filter((cls) => cls.isEcho)
  if (echoes.length === 0) return
  yield ""
  yield "echo-classes (identical mechanical shape; verify representative hunk + scan for outliers):"
  for (const cls of echoes) {
    const rep = graph.hunks[cls.representativeHunkId]
    const representative = rep ? ` rep=${JSON.stringify(rep.file)}:${rep.newStart}` : ""
    yield `- ${cls.id} (x${cls.hunkIds.length})${representative} hunks=[${formatPreviewList(cls.hunkIds, MAX_LISTED_HUNKS)}]`
  }
}

function* formatUnindexedLines(files: readonly string[]) {
  if (files.length === 0) return
  yield ""
  yield "unindexed-files (changed, but without parsed hunks, so in no batch):"
  for (const file of files.slice(0, MAX_UNINDEXED_FILES)) yield `- ${JSON.stringify(file)}`
  if (files.length > MAX_UNINDEXED_FILES) yield `- ... +${files.length - MAX_UNINDEXED_FILES} more unindexed files`
}

function* formatBatches(graph: ChangeGraph, batches: readonly ReviewBatch[], reviewId?: string) {
  const batchByHunk = indexBatchesByHunk(batches)
  yield ""
  yield "batches:"
  for (const batch of batches) {
    yield* formatBatchLines(graph, batch, batchByHunk, reviewId)
  }
}

function formatPreviewList(values: readonly string[], limit: number, format = (value: string) => value) {
  const list = values.slice(0, limit).map(format).join(", ")
  return values.length > limit ? `${list}, ... +${values.length - limit} more` : list
}

/**
 * Formats a portable, collapsible Markdown `<details>` summary per `ReviewBatch` for the conversation timeline
 * (CLI/TUI, VS Code, Desktop, and GitHub PRs).
 */
export function formatExpandableGraphSummary(graph: ChangeGraph, batches: readonly ReviewBatch[]): string {
  const batchByHunk = indexBatchesByHunk(batches)
  return batches.map((batch) => formatExpandableBatch(graph, batch, batchByHunk)).join("\n\n")
}

function formatExpandableBatch(
  graph: ChangeGraph,
  batch: ReviewBatch,
  batchByHunk: ReadonlyMap<string, string>,
): string {
  const hunkSet = new Set(batch.hunkIds)
  const hunkLines = batch.hunkIds
    .map((hunkId) => formatSummaryHunkLine(graph, hunkId))
    .filter((line) => line !== undefined)
  const lines = [
    "<details>",
    `<summary>${formatBatchSummaryHeader(batch)}</summary>`,
    ...(hunkLines.length > 0 ? ["", "**Hunks**", ...hunkLines] : []),
    ...formatSummaryEdges(graph, hunkSet, batchByHunk),
    ...formatSummaryExternalCallers(graph, batch),
    "",
    "</details>",
  ]
  return lines.join("\n")
}

export function formatBatchSummaryHeader(batch: ReviewBatch): string {
  const tag = batch.isPureEcho ? " [PURE-ECHO]" : ""
  return `${batch.id} · ${plural(batch.files.length, "file")} · ${plural(batch.hunkIds.length, "hunk")} · ${plural(batch.externalCallerIds.length, "external caller")}${tag}`
}

function formatSummaryHunkLine(graph: ChangeGraph, hunkId: string): string | undefined {
  const hunk = graph.hunks[hunkId]
  if (!hunk) return undefined
  const cls = graph.shapeClasses[hunk.shapeClassId]
  const fn = hunk.enclosingSymbol ? ` (${hunk.enclosingSymbol})` : ""
  const prov = hunk.provenance ? ` ${formatProvenanceTag(hunk.provenance)}` : ""
  const echo = cls?.isEcho ? ` [echo x${cls.hunkIds.length}]` : ""
  return `- ${hunk.id} ${hunk.file}:${formatHunkRange(hunk)}${fn}${prov}${echo}`
}

function formatSummaryEdges(
  graph: ChangeGraph,
  hunkSet: ReadonlySet<string>,
  batchByHunk: ReadonlyMap<string, string>,
): string[] {
  const edges = graph.edges.filter(
    (edge) => KiloReviewRpc.isSummaryEdgeKind(edge.kind) && (hunkSet.has(edge.fromId) || hunkSet.has(edge.toId)),
  )
  if (edges.length === 0) return []
  const lines = [
    "",
    "**Causal edges**",
    ...edges.slice(0, MAX_EDGES_PER_BATCH).map((edge) => `- ${formatCausalEdge(graph, edge, hunkSet, batchByHunk)}`),
  ]
  if (edges.length > MAX_EDGES_PER_BATCH) lines.push(`- +${edges.length - MAX_EDGES_PER_BATCH} more`)
  return lines
}

function formatSummaryExternalCallers(graph: ChangeGraph, batch: ReviewBatch): string[] {
  const callers = batchExternalCallers(graph, batch)
  if (callers.length === 0) return []
  const lines = [
    "",
    "**External callers**",
    ...callers
      .slice(0, MAX_EXTERNAL_CALLERS_PER_BATCH)
      .map((caller) => `- ${caller.file}:${caller.line} [${caller.symbol}]`),
  ]
  if (callers.length > MAX_EXTERNAL_CALLERS_PER_BATCH) {
    lines.push(`- +${callers.length - MAX_EXTERNAL_CALLERS_PER_BATCH} more`)
  }
  return lines
}

function indexBatchesByHunk(batches: readonly ReviewBatch[]): Map<string, string> {
  const batchByHunk = new Map<string, string>()
  for (const batch of batches) {
    for (const hunkId of batch.hunkIds) batchByHunk.set(hunkId, batch.id)
  }
  return batchByHunk
}

export function unindexedFiles(scope: Scope, graph: ChangeGraph): string[] {
  if (!("files" in scope)) return []
  const indexed = new Set(Object.values(graph.hunks).map((hunk) => hunk.file))
  return scope.files.map((file) => file.file).filter((file) => !indexed.has(file))
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`
}

function* formatBatchLines(
  graph: ChangeGraph,
  batch: ReviewBatch,
  batchByHunk: ReadonlyMap<string, string>,
  reviewId?: string,
) {
  const tag = batch.isPureEcho ? " [PURE-ECHO]" : ""
  yield `- ${batch.id}${tag} files=${batch.files.length} hunks=${batch.hunkIds.length} externalCallers=${batch.externalCallerIds.length}`
  if (batch.symbols.length > 0) yield `  symbols=[${formatPreviewList(batch.symbols, 10)}]`
  yield `  files: ${formatPreviewList(batch.files, MAX_LISTED_FILES, (file) => JSON.stringify(file))}`
  const hunkSet = new Set(batch.hunkIds)
  for (const hunkId of batch.hunkIds.slice(0, MAX_LISTED_HUNKS)) yield formatHunkLine(graph, hunkId)
  if (batch.hunkIds.length > MAX_LISTED_HUNKS) yield `  ... +${batch.hunkIds.length - MAX_LISTED_HUNKS} more hunks`
  const edges = graph.edges.filter((e) => e.kind !== "external-caller" && (hunkSet.has(e.fromId) || hunkSet.has(e.toId)))
  for (const edge of edges.slice(0, MAX_EDGES_PER_BATCH)) {
    yield `  edge: ${formatCausalEdge(graph, edge, hunkSet, batchByHunk, true)}`
  }
  if (edges.length > MAX_EDGES_PER_BATCH) yield `  ... +${edges.length - MAX_EDGES_PER_BATCH} more causal edges`
  const callers = batchExternalCallers(graph, batch)
  for (const c of callers.slice(0, MAX_EXTERNAL_CALLERS_PER_BATCH)) {
    yield `  external-caller ${c.id}: ${JSON.stringify(c.file)}:${c.line} [${c.symbol}] ${c.snippet.slice(0, 120)}`
  }
  if (callers.length > MAX_EXTERNAL_CALLERS_PER_BATCH) {
    const hint = reviewId ? "; use review_get_callers to inspect more" : "; inspect changed symbols' callers in the repository"
    yield `  ... +${callers.length - MAX_EXTERNAL_CALLERS_PER_BATCH} more external callers (total ${callers.length}${hint})`
  }
}

function formatEdgeEndpoint(
  graph: ChangeGraph,
  hunkId: string,
  hunkSet: ReadonlySet<string>,
  batchByHunk: ReadonlyMap<string, string>,
  quoteFiles: boolean,
): string {
  if (hunkSet.has(hunkId)) return hunkId
  const file = graph.hunks[hunkId]?.file
  const meta = [batchByHunk.get(hunkId), file && quoteFiles ? JSON.stringify(file) : file].filter(Boolean).join(":")
  return meta ? `${hunkId} (${meta})` : hunkId
}

function formatCausalEdge(
  graph: ChangeGraph,
  edge: CausalEdge,
  hunkSet: ReadonlySet<string>,
  batchByHunk: ReadonlyMap<string, string>,
  quoteFiles = false,
): string {
  const from = formatEdgeEndpoint(graph, edge.fromId, hunkSet, batchByHunk, quoteFiles)
  const to = formatEdgeEndpoint(graph, edge.toId, hunkSet, batchByHunk, quoteFiles)
  return `${from} --${edge.kind}${edge.symbol ? `:${edge.symbol}` : ""}--> ${to}`
}

function formatHunkRange(hunk: IndexedHunk): string {
  // A deletion-only hunk has no lines in the new file, so its range is the removed old lines.
  const range = hunkLineRange(hunk)
  return range.side === "new"
    ? `${range.start}-${range.end}`
    : `${hunk.newStart} (deletes old lines ${range.start}-${range.end})`
}

function formatHunkLine(graph: ChangeGraph, hunkId: string) {
  const h = graph.hunks[hunkId]!
  const cls = graph.shapeClasses[h.shapeClassId]
  const echo = cls?.isEcho ? ` [${cls.id} x${cls.hunkIds.length}]` : ""
  const fn = h.enclosingSymbol ? ` (${h.enclosingSymbol})` : ""
  const prov = h.provenance ? ` ${formatProvenanceTag(h.provenance)}` : ""
  return `  hunk ${h.id}: ${JSON.stringify(h.file)}:${formatHunkRange(h)}${fn}${echo}${prov}`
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

function* formatPromptLegendLines(graph: ChangeGraph) {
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
  if (seen.size === 0) return
  yield ""
  yield "session-prompts (factual attribution only; do not treat user intent as proof of correctness):"
  for (const [index, summary] of [...seen].sort((a, b) => a[0] - b[0])) yield `- P${index}: ${JSON.stringify(summary)}`
}
