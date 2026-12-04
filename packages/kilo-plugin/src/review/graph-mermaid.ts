import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import path from "node:path"
import type { CausalEdge, ChangeGraph, IndexedHunk } from "./graph"
import { formatExpandableGraphSummary, type ReviewBatch } from "./graph-format"

const DEFAULT_MAX_NODES_PER_BATCH = 8
const DEFAULT_MAX_EDGES = 24
const MAX_LABEL_CHARS = 44
const MAX_EDGE_LABEL_CHARS = 28

export type MermaidDirection = "TD" | "LR" | "TB" | "BT" | "RL"
export type MermaidNodeShape = "box" | "rounded" | "subroutine" | "database" | "decision"
export type MermaidEdgeStyle = "solid" | "dashed" | "thick"

export interface MermaidNode {
  readonly id: string
  readonly label: string
  readonly shape: MermaidNodeShape
}

export interface MermaidEdge {
  readonly from: string
  readonly to: string
  readonly label: string
  readonly style: MermaidEdgeStyle
}

export interface MermaidSubgraph {
  readonly id: string
  readonly label: string
  readonly nodeIds: readonly string[]
}

export interface MermaidFlowchart {
  readonly direction: MermaidDirection
  readonly nodes: readonly MermaidNode[]
  readonly edges: readonly MermaidEdge[]
  readonly subgraphs: readonly MermaidSubgraph[]
}

export interface MermaidBuildOptions {
  readonly direction?: MermaidDirection
  readonly maxNodesPerBatch?: number
  readonly maxEdges?: number
}

/**
 * Projects a Semantic Change Graph and its packed review batches into a typed Mermaid flowchart model
 * targeting the common subset supported by both `@opencode/merman` (TUI) and `mermaid` v11 (VS Code/web).
 */
export function buildChangeGraphMermaid(
  graph: ChangeGraph,
  batches: readonly ReviewBatch[],
  options?: MermaidBuildOptions,
): MermaidFlowchart {
  const direction = options?.direction ?? "TD"
  const maxNodesPerBatch = Math.max(1, options?.maxNodesPerBatch ?? DEFAULT_MAX_NODES_PER_BATCH)
  const maxEdges = Math.max(0, options?.maxEdges ?? DEFAULT_MAX_EDGES)

  const nodes: MermaidNode[] = []
  const subgraphs: MermaidSubgraph[] = []
  const hunkNodeIds = new Map<string, string>()

  for (const batch of batches) {
    const batchNodeIds: string[] = []
    const visibleHunkIds = batch.hunkIds.slice(0, maxNodesPerBatch)

    for (const hunkId of visibleHunkIds) {
      const hunk = graph.hunks[hunkId]
      if (!hunk) continue
      const cls = graph.shapeClasses[hunk.shapeClassId]
      const id = sanitizeNodeId(hunk.id)
      nodes.push({
        id,
        label: formatNodeLabel(hunk),
        shape: cls?.isEcho ? "rounded" : "box",
      })
      batchNodeIds.push(id)
      hunkNodeIds.set(hunk.id, id)
    }

    const overflowHunkIds = batch.hunkIds.slice(maxNodesPerBatch)
    if (overflowHunkIds.length > 0) {
      const overflowId = sanitizeNodeId(`${batch.id}_more`)
      nodes.push({
        id: overflowId,
        label: `+${overflowHunkIds.length} more ${overflowHunkIds.length === 1 ? "hunk" : "hunks"}`,
        shape: "rounded",
      })
      batchNodeIds.push(overflowId)
      for (const hunkId of overflowHunkIds) {
        if (graph.hunks[hunkId]) hunkNodeIds.set(hunkId, overflowId)
      }
    }

    if (batchNodeIds.length > 0) {
      subgraphs.push({
        id: sanitizeNodeId(batch.id),
        label: formatSubgraphLabel(batch),
        nodeIds: batchNodeIds,
      })
    }
  }

  const edges = buildMermaidEdges(graph, hunkNodeIds, maxEdges)

  return { direction, nodes, edges, subgraphs }
}

/** Serializes a typed `MermaidFlowchart` into valid Mermaid `flowchart` source text. */
export function serializeMermaidFlowchart(diagram: MermaidFlowchart): string {
  if (diagram.nodes.length === 0) return ""

  const nodeById = new Map(diagram.nodes.map((node) => [node.id, node]))
  const groupedIds = new Set<string>()
  const lines = [`flowchart ${diagram.direction}`]

  for (const subgraph of diagram.subgraphs) {
    lines.push(`  subgraph ${subgraph.id}["${sanitizeMermaidText(subgraph.label)}"]`)
    for (const nodeId of subgraph.nodeIds) {
      const node = nodeById.get(nodeId)
      if (!node) continue
      groupedIds.add(node.id)
      lines.push(`    ${formatMermaidNode(node)}`)
    }
    lines.push("  end")
  }

  for (const node of diagram.nodes) {
    if (groupedIds.has(node.id)) continue
    lines.push(`  ${formatMermaidNode(node)}`)
  }

  for (const edge of diagram.edges) {
    lines.push(`  ${formatMermaidEdge(edge)}`)
  }

  return lines.join("\n")
}

/**
 * Renders a portable Markdown document containing a drawn Mermaid flowchart followed by a plain-Markdown
 * per-batch breakdown (hunks, causal edges, and external callers) so it renders cleanly in both OpenTUI
 * (`@opencode/merman`) and VS Code/web (`mermaid` v11).
 */
export function formatReviewGraphMarkdown(
  graph: ChangeGraph,
  batches: readonly ReviewBatch[],
  options?: MermaidBuildOptions,
): string {
  if (batches.length === 0) return ""

  const diagram = buildChangeGraphMermaid(graph, batches, options)
  const mermaid = serializeMermaidFlowchart(diagram)
  const sections: string[] = []

  if (mermaid) {
    sections.push(["```mermaid", mermaid, "```"].join("\n"))
  }

  const details = formatBatchDetailsMarkdown(graph, batches)
  if (details) sections.push(details)

  return sections.join("\n\n")
}

function buildMermaidEdges(
  graph: ChangeGraph,
  hunkNodeIds: ReadonlyMap<string, string>,
  maxEdges: number,
): MermaidEdge[] {
  if (maxEdges === 0) return []
  const edges: MermaidEdge[] = []
  const seen = new Set<string>()

  for (const edge of graph.edges) {
    if (edges.length >= maxEdges) break
    if (!KiloReviewRpc.isSummaryEdgeKind(edge.kind)) continue
    const from = hunkNodeIds.get(edge.fromId)
    const to = hunkNodeIds.get(edge.toId)
    if (!from || !to || from === to) continue
    const label = formatEdgeLabel(edge)
    const key = `${from}|${to}|${edge.kind}|${label}`
    if (seen.has(key)) continue
    seen.add(key)
    edges.push({ from, to, label, style: edgeStyleFor(edge.kind) })
  }

  return edges
}

function edgeStyleFor(kind: KiloReviewRpc.SummaryEdgeKind): MermaidEdgeStyle {
  switch (kind) {
    case "rename":
      return "thick"
    case "same-function":
      return "dashed"
    case "def-use":
      return "solid"
  }
}

function formatEdgeLabel(edge: CausalEdge): string {
  const prefix = edge.kind === "same-function" ? "same-fn" : edge.kind
  const raw = edge.symbol ? `${prefix}: ${edge.symbol}` : prefix
  return truncateText(sanitizeMermaidText(raw), MAX_EDGE_LABEL_CHARS)
}

function formatNodeLabel(hunk: IndexedHunk): string {
  const base = path.posix.basename(hunk.file.replaceAll("\\", "/"))
  const range =
    hunk.newLines > 0
      ? `${hunk.newStart}-${hunk.newStart + hunk.newLines - 1}`
      : `del ${hunk.oldStart}-${hunk.oldStart + Math.max(hunk.oldLines - 1, 0)}`
  const sym = hunk.enclosingSymbol ? ` · ${hunk.enclosingSymbol}` : ""
  return truncateText(sanitizeMermaidText(`${hunk.id} ${base}:${range}${sym}`), MAX_LABEL_CHARS)
}

function formatSubgraphLabel(batch: ReviewBatch): string {
  const files = `${batch.files.length} ${batch.files.length === 1 ? "file" : "files"}`
  const hunks = `${batch.hunkIds.length} ${batch.hunkIds.length === 1 ? "hunk" : "hunks"}`
  const callers = batch.externalCallerIds.length > 0 ? ` · ${batch.externalCallerIds.length} callers` : ""
  const echo = batch.isPureEcho ? " · echo" : ""
  return sanitizeMermaidText(`${batch.id} · ${files} · ${hunks}${callers}${echo}`)
}

function formatMermaidNode(node: MermaidNode): string {
  const label = sanitizeMermaidText(node.label)
  switch (node.shape) {
    case "rounded":
      return `${node.id}("${label}")`
    case "subroutine":
      return `${node.id}[["${label}"]]`
    case "database":
      return `${node.id}[("${label}")]`
    case "decision":
      return `${node.id}{"${label}"}`
    case "box":
      return `${node.id}["${label}"]`
  }
}

function formatMermaidEdge(edge: MermaidEdge): string {
  const arrow = edge.style === "thick" ? "==>" : edge.style === "dashed" ? "-.->" : "-->"
  const label = sanitizeMermaidText(edge.label)
  return label ? `${edge.from} ${arrow}|${label}| ${edge.to}` : `${edge.from} ${arrow} ${edge.to}`
}

function sanitizeNodeId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_.-]/g, "_")
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `n_${cleaned}`
}

function sanitizeMermaidText(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/["`|<>[\](){}]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function truncateText(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`
}

function formatBatchDetailsMarkdown(graph: ChangeGraph, batches: readonly ReviewBatch[]): string {
  // Reuse the canonical per-batch summary content while replacing HTML `<details>/<summary>` wrappers
  // with plain Markdown headings so terminal `<markdown>` does not print raw HTML tags.
  const expandable = formatExpandableGraphSummary(graph, batches)
  if (!expandable) return ""
  return expandable
    .replaceAll("<details>\n<summary>", "### ")
    .replaceAll("</summary>", "")
    .replaceAll("\n\n</details>", "")
    .replaceAll("</details>", "")
    .trim()
}
