import path from "node:path"
import type { ChangeGraph } from "./graph"

/** Compact human-readable dump of a `ChangeGraph` for CLI inspection, logs, and debugging. */
export function formatChangeGraph(graph: ChangeGraph): string {
  const s = graph.stats
  const lines = [
    `ChangeGraph v${graph.version} (${graph.contentHash})`,
    `files=${s.totalFiles} hunks=${s.totalHunks} collapsedEcho=${s.collapsedEchoHunks} components=${s.componentCount} externalCallers=${s.externalCallerCount}`,
  ]

  const echoes = Object.values(graph.shapeClasses).filter((cls) => cls.isEcho)
  if (echoes.length > 0) {
    lines.push("", "Echo Classes:")
    for (const cls of echoes) {
      const rep = graph.hunks[cls.representativeHunkId]
      lines.push(`  ${cls.id} (x${cls.hunkIds.length}) rep=${rep?.file}:${rep?.newStart} hunks=[${cls.hunkIds.join(", ")}]`)
    }
  }

  lines.push("", "Components:")
  for (const comp of graph.components) {
    const tag = comp.isPureEcho ? " [PURE-ECHO]" : ""
    const syms =
      comp.symbols.length > 0
        ? ` symbols=[${comp.symbols.slice(0, 8).join(", ")}${comp.symbols.length > 8 ? ", ..." : ""}]`
        : ""
    lines.push(`  ${comp.id}${tag} hunks=${comp.hunkIds.length} externalCallers=${comp.externalCallerIds.length}${syms}`)
    for (const hunkId of comp.hunkIds) {
      const h = graph.hunks[hunkId]!
      const cls = graph.shapeClasses[h.shapeClassId]
      const echo = cls?.isEcho ? ` [${cls.id} x${cls.hunkIds.length}]` : ""
      const fn = h.enclosingSymbol ? ` (${h.enclosingSymbol})` : ""
      lines.push(`    - ${h.id} ${h.file}:${h.newStart}-${h.newStart + Math.max(h.newLines - 1, 0)}${fn}${echo}`)
    }
    const compEdges = graph.edges.filter((e) => comp.hunkIds.includes(e.fromId) && e.kind !== "external-caller")
    for (const edge of compEdges.slice(0, 12)) {
      lines.push(`    edge: ${edge.fromId} --${edge.kind}${edge.symbol ? `:${edge.symbol}` : ""}--> ${edge.toId}`)
    }
    if (compEdges.length > 12) lines.push(`    ... +${compEdges.length - 12} more internal edges`)
    for (const callerId of comp.externalCallerIds.slice(0, 5)) {
      const c = graph.externalCallers[callerId]!
      lines.push(`    ext: ${c.file}:${c.line} [${c.symbol}] ${c.snippet.slice(0, 80)}`)
    }
    if (comp.externalCallerIds.length > 5) lines.push(`    ... +${comp.externalCallerIds.length - 5} more external callers`)
  }

  return lines.join("\n")
}

/** Emits a Mermaid `graph LR` diagram of components, hunks, causal edges, and external-caller counts. */
export function formatChangeGraphMermaid(graph: ChangeGraph): string {
  const lines = ["graph LR"]
  for (const comp of graph.components) {
    const label = comp.symbols.length > 0 ? `${comp.id}: ${comp.symbols.slice(0, 3).join(", ")}` : comp.id
    lines.push(`  subgraph ${comp.id}["${escapeMermaid(label)}"]`)
    for (const hunkId of comp.hunkIds) {
      const h = graph.hunks[hunkId]!
      const base = path.basename(h.file)
      const fn = h.enclosingSymbol ? ` · ${h.enclosingSymbol}` : ""
      lines.push(`    ${h.id}["${escapeMermaid(`${h.id} ${base}:${h.newStart}${fn}`)}"]`)
    }
    lines.push("  end")
    if (comp.externalCallerIds.length > 0) {
      const extNode = `EXT_${comp.id}`
      lines.push(`  ${extNode}(("${comp.externalCallerIds.length} external callers"))`)
      lines.push(`  ${comp.id} -.-> ${extNode}`)
    }
  }
  for (const edge of graph.edges) {
    if (edge.kind === "external-caller") continue
    const label = edge.symbol ? `${edge.kind}: ${edge.symbol}` : edge.kind
    lines.push(`  ${edge.fromId} -->|"${escapeMermaid(label)}"| ${edge.toId}`)
  }
  return lines.join("\n")
}

function escapeMermaid(text: string) {
  return text.replace(/"/g, "'")
}
