import { Environment } from "@opencode/core/environment/index"
import { Ripgrep } from "@opencode/core/ripgrep"
import { FileDiff } from "@opencode/schema/file-diff"
import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { isSupportedGrammarExtension } from "@kilocode/kilo-indexing/tree-sitter"
import { Effect, Option, Schema } from "effect"
import path from "node:path"
import { findExternalCallers, loadCachedLanguageParsers, type ParserMap, type SyntaxNode } from "./graph-callers"
import { hunkEditSpans, indexHunks, rangeOverlapsEditSpans } from "./graph-hunks"
import { deriveSessionProvenance, HunkProvenance, type ProvenanceMessage } from "./graph-provenance"
import type { CallerDiscoveryAccess } from "./permissions"
import { readRepoFileText, resolveCanonicalRoot } from "./safe-read"

export { hunkEditSpans, indexHunks }

/** Minimum identical-shape hunks required before collapsing into an echo class (precision over recall). */
const ECHO_THRESHOLD = 3
/** Cap full bipartite def-use expansion per symbol before falling back to linear anchor wiring ($O(D + R)$). */
export const MAX_DEF_USE_EDGES_PER_SYMBOL = 64
/** Fall back to linear lexical shape normalization above this changed-line count to avoid event-loop stalls. */
export const MAX_AST_SHAPE_LINES = 2_000

const isExportNodeType = Schema.is(Schema.Literals(["export_statement", "export_declaration"]))

const isJsLikeExtension = Schema.is(Schema.Literals(["js", "jsx", "ts", "tsx", "vue"]))

const isFunctionScopeNodeType = Schema.is(
  Schema.Literals([
    "function_declaration",
    "function_expression",
    "arrow_function",
    "method_definition",
    "function_definition",
    "function_item",
    "func_literal",
    "closure_expression",
    "call_expression",
  ]),
)

const isIdentifierNodeType = Schema.is(
  Schema.Literals([
    "identifier",
    "type_identifier",
    "property_identifier",
    "shorthand_property_identifier",
    "shorthand_property_identifier_pattern",
    "field_identifier",
  ]),
)

const isStringNodeType = Schema.is(
  Schema.Literals(["string", "template_string", "interpreted_string_literal", "raw_string_literal", "string_literal"]),
)

const isNumberNodeType = Schema.is(
  Schema.Literals(["number", "integer", "float", "integer_literal", "float_literal", "int_literal"]),
)

export const LineSpan = Schema.Struct({
  start: Schema.Int,
  end: Schema.Int,
}).annotate({ identifier: "ChangeGraph.LineSpan" })
export type LineSpan = typeof LineSpan.Type

export const IndexedHunk = Schema.Struct({
  id: Schema.String,
  file: FileDiff.Info.fields.file,
  oldFile: Schema.optionalKey(Schema.String),
  status: FileDiff.Info.fields.status,
  moved: FileDiff.Info.fields.moved,
  oldStart: Schema.Int,
  oldLines: Schema.Int,
  newStart: Schema.Int,
  newLines: Schema.Int,
  editSpans: Schema.optionalKey(Schema.Array(LineSpan)),
  removed: Schema.Array(Schema.String),
  added: Schema.Array(Schema.String),
  enclosingSymbol: Schema.optionalKey(Schema.String),
  symbolsDefined: Schema.Array(Schema.String),
  exportedSymbols: Schema.Array(Schema.String),
  symbolsReferenced: Schema.Array(Schema.String),
  shapeClassId: Schema.String,
  provenance: Schema.optionalKey(HunkProvenance),
}).annotate({ identifier: "ChangeGraph.IndexedHunk" })
export type IndexedHunk = typeof IndexedHunk.Type

/** A parsed hunk before echo classification assigns its `shapeClassId`. */
export type IndexedHunkDraft = Omit<IndexedHunk, "shapeClassId">

/** The one hunk line-range rule: new-file coordinates, or the removed old-file lines for a deletion-only hunk. */
export function hunkLineRange(hunk: Pick<IndexedHunk, "newStart" | "newLines" | "oldStart" | "oldLines">) {
  return hunk.newLines > 0
    ? { start: hunk.newStart, end: hunk.newStart + hunk.newLines - 1, side: "new" as const }
    : { start: hunk.oldStart, end: hunk.oldStart + Math.max(hunk.oldLines - 1, 0), side: "old" as const }
}

export const ShapeClass = Schema.Struct({
  id: Schema.String,
  hunkIds: Schema.Array(Schema.String),
  representativeHunkId: Schema.String,
  isEcho: Schema.Boolean,
}).annotate({ identifier: "ChangeGraph.ShapeClass" })
export type ShapeClass = typeof ShapeClass.Type

export const ExternalCaller = Schema.Struct({
  id: Schema.String,
  file: Schema.String,
  line: Schema.Int,
  symbol: Schema.String,
  snippet: Schema.String,
}).annotate({ identifier: "ChangeGraph.ExternalCaller" })
export type ExternalCaller = typeof ExternalCaller.Type

export const CausalEdge = Schema.Struct({
  fromId: Schema.String,
  toId: Schema.String,
  kind: Schema.Literals([...KiloReviewRpc.SummaryEdgeKind.literals, "same-file", "use-use", "external-caller"]),
  symbol: Schema.optionalKey(Schema.String),
}).annotate({ identifier: "ChangeGraph.CausalEdge" })
export type CausalEdge = typeof CausalEdge.Type

export const GraphComponent = Schema.Struct({
  id: Schema.String,
  hunkIds: Schema.Array(Schema.String),
  shapeClassIds: Schema.Array(Schema.String),
  externalCallerIds: Schema.Array(Schema.String),
  symbols: Schema.Array(Schema.String),
  isPureEcho: Schema.Boolean,
}).annotate({ identifier: "ChangeGraph.GraphComponent" })
export type GraphComponent = typeof GraphComponent.Type

export const ChangeGraph = Schema.Struct({
  version: Schema.Literal(1),
  contentHash: Schema.String,
  hunks: Schema.Record(Schema.String, IndexedHunk),
  shapeClasses: Schema.Record(Schema.String, ShapeClass),
  externalCallers: Schema.Record(Schema.String, ExternalCaller),
  edges: Schema.Array(CausalEdge),
  components: Schema.Array(GraphComponent),
  stats: Schema.Struct({
    totalFiles: Schema.Int,
    totalHunks: Schema.Int,
    collapsedEchoHunks: Schema.Int,
    componentCount: Schema.Int,
    externalCallerCount: Schema.Int,
  }),
}).annotate({ identifier: "ChangeGraph" })
export type ChangeGraph = typeof ChangeGraph.Type

/** Resolves a batch's external caller IDs in order, dropping stale IDs. */
export function batchExternalCallers(
  graph: ChangeGraph,
  batch: { readonly externalCallerIds: readonly string[] },
): ExternalCaller[] {
  return batch.externalCallerIds.flatMap((id) => {
    const caller = graph.externalCallers[id]
    return caller ? [caller] : []
  })
}

export const FileSymbols = Schema.Struct({
  definitions: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      startLine: Schema.Int,
      endLine: Schema.Int,
      nameLine: Schema.Int,
      exported: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  references: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      line: Schema.Int,
    }),
  ),
}).annotate({ identifier: "ChangeGraph.FileSymbols" })
export type FileSymbols = typeof FileSymbols.Type

/**
 * Layer 1 entrypoint: builds a deterministic `ChangeGraph` from `Scope.patches` (`FileDiff.Info[]`).
 * Decoupled from `/review`'s slash-command handler so end-of-turn hooks, RPCs, and CI can invoke it identically.
 */
export const buildChangeGraph = Effect.fn("KiloReview.buildChangeGraph")(function* (input: {
  readonly patches: readonly FileDiff.Info[]
  readonly directory: string
  readonly path?: string
  readonly ripgrep?: Ripgrep.Interface
  readonly environment?: Environment.Interface
  readonly access?: CallerDiscoveryAccess
  readonly renames?: ReadonlyMap<string, string>
  readonly messages?: readonly ProvenanceMessage[]
  readonly sessionDirectory?: string
}) {
  const rawHunks = indexHunks(input.patches, input.renames)
  const { fileSymbols, parsers } = yield* Effect.promise((signal) =>
    parseFileSymbols(input.patches, rawHunks, input.directory, signal),
  )
  const { enriched, changedSymbols } = enrichHunks(rawHunks, fileSymbols, parsers)
  const exportedSymbols = new Set(enriched.flatMap((hunk) => hunk.exportedSymbols))
  const serviceRipgrep = yield* Effect.serviceOption(Ripgrep.Service)
  const serviceEnvironment = yield* Effect.serviceOption(Environment.Service)
  const externalCallers = yield* findExternalCallers({
    symbols: exportedSymbols,
    hunks: enriched,
    directory: input.directory,
    path: input.path ?? process.env.PATH,
    ripgrep: input.ripgrep ?? Option.getOrUndefined(serviceRipgrep),
    environment: input.environment ?? Option.getOrUndefined(serviceEnvironment),
    access: input.access,
    parsers,
    collectReferences: collectIdentifierReferences,
  })
  const provenance =
    input.messages && input.messages.length > 0
      ? deriveSessionProvenance({ messages: input.messages, hunks: enriched, directory: input.directory, sessionDirectory: input.sessionDirectory })
      : {}
  return assembleGraph({
    patches: input.patches,
    hunks: enriched,
    changedSymbols,
    externalCallers,
    provenance,
    parsers,
  })
})

/** The shared index -> symbol -> changed-symbol pipeline used by both graph entrypoints. */
function enrichHunks(rawHunks: readonly IndexedHunkDraft[], fileSymbols: Readonly<Record<string, FileSymbols>>, parsers?: ParserMap) {
  const enriched = attachSymbols(rawHunks, fileSymbols, parsers)
  return { enriched, changedSymbols: collectChangedSymbols(enriched) }
}

/** Pure synchronous builder for deterministic tests and headless callers that already have symbols & callers. */
export function buildDeterministicGraph(input: {
  readonly patches: readonly FileDiff.Info[]
  readonly fileSymbols?: Readonly<Record<string, FileSymbols>>
  readonly externalCallers?: readonly ExternalCaller[]
  readonly messages?: readonly ProvenanceMessage[]
  readonly directory?: string
  readonly parsers?: ParserMap
  readonly renames?: ReadonlyMap<string, string>
}): ChangeGraph {
  const rawHunks = indexHunks(input.patches, input.renames)
  const { enriched, changedSymbols } = enrichHunks(rawHunks, input.fileSymbols ?? {}, input.parsers)
  const provenance =
    input.messages && input.messages.length > 0
      ? deriveSessionProvenance({ messages: input.messages, hunks: enriched, directory: input.directory ?? "." })
      : {}
  return assembleGraph({
    patches: input.patches,
    hunks: enriched,
    changedSymbols,
    externalCallers: input.externalCallers ?? [],
    provenance,
    parsers: input.parsers,
  })
}

function attachSymbols(
  rawHunks: readonly IndexedHunkDraft[],
  fileSymbols: Readonly<Record<string, FileSymbols>>,
  parsers?: ParserMap,
): readonly IndexedHunkDraft[] {
  return rawHunks.map((hunk) => {
    const removedSymbols = extractRemovedSymbols(hunk, parsers)
    const removedDefs = removedSymbols.definitions.map((def) => def.name)
    const removedExported = removedSymbols.definitions.filter((def) => def.exported !== false).map((def) => def.name)
    const symbols = fileSymbols[hunk.file]
    if (!symbols) {
      const definedSet = new Set(removedDefs)
      const refs =
        removedSymbols.references.length > 0
          ? removedSymbols.references.map((ref) => ref.name)
          : extractLexicalIdentifiers([...hunk.removed, ...hunk.added])
      return {
        ...hunk,
        symbolsDefined: unique(removedDefs),
        exportedSymbols: unique(removedExported),
        symbolsReferenced: unique(refs.filter((name) => !definedSet.has(name))),
      }
    }
    const isPureDeletion = hunk.newLines === 0
    // `symbols` comes from the post-change file on disk. Use exact edit spans (never surrounding unchanged context)
    // for symbol attribution so whole-file or wide-context diffs never pick up unrelated exports or references.
    // For pure deletions (`newLines === 0`), `newStart` is the insertion gap in the post-change file.
    const editSpans = isPureDeletion ? [] : hunkEditSpans(hunk)
    const start = hunk.newStart
    const enclosing = [...symbols.definitions]
      .filter((def) =>
        isPureDeletion
          ? def.startLine < start && def.endLine >= start
          : rangeOverlapsEditSpans(editSpans, def.startLine, def.endLine),
      )
      .sort((a, b) => a.endLine - a.startLine - (b.endLine - b.startLine))[0]
    const matchedDefs = isPureDeletion
      ? []
      : symbols.definitions.filter((def) => rangeOverlapsEditSpans(editSpans, def.nameLine, def.nameLine))
    // A name removed by this hunk does not exist in the post-change file, so a same-named definition matched against
    // new-file coordinates is only real when the hunk re-adds that name.
    const presentInNewFile = (def: FileSymbols["definitions"][number]) =>
      !removedDefs.includes(def.name) || hunk.added.some((line) => line.includes(def.name))
    const matchedNames = matchedDefs.filter(presentInNewFile).map((def) => def.name)
    // A removed nested local is parsed from the hunk fragment as if it were top-level, so a hunk that only removes
    // lines prefers its enclosing definition. Every removal still contributes its own definitions.
    const definedOrEnclosing =
      isPureDeletion && removedDefs.length > 0
        ? unique(removedDefs)
        : matchedNames.length > 0
          ? unique([...matchedNames, ...removedDefs])
          : removedDefs.length > 0
            ? unique([...removedDefs, ...(enclosing ? [enclosing.name] : [])])
            : enclosing
              ? [enclosing.name]
              : []
    const exported = unique([
      ...matchedDefs.filter((def) => def.exported !== false && presentInNewFile(def)).map((def) => def.name),
      ...(enclosing && enclosing.exported !== false ? [enclosing.name] : []),
      ...removedExported,
    ])
    // Keep removed names out of reference attribution even when they are not the hunk's defining symbol.
    const definedSet = new Set([...definedOrEnclosing, ...removedDefs])
    const astRefs = isPureDeletion
      ? []
      : symbols.references
          .filter((ref) => rangeOverlapsEditSpans(editSpans, ref.line, ref.line) && !definedSet.has(ref.name))
          .map((ref) => ref.name)
    const removedRefs =
      removedSymbols.references.length > 0
        ? removedSymbols.references.map((ref) => ref.name).filter((name) => !definedSet.has(name))
        : extractLexicalIdentifiers(hunk.removed).filter((name) => !definedSet.has(name))
    return {
      ...hunk,
      ...(enclosing ? { enclosingSymbol: enclosing.name } : {}),
      symbolsDefined: definedOrEnclosing,
      exportedSymbols: exported,
      symbolsReferenced: unique([...astRefs, ...removedRefs]),
    }
  })
}

function extractRemovedSymbols(
  hunk: { readonly file: string; readonly removed: readonly string[] },
  parsers?: ParserMap,
): FileSymbols {
  if (hunk.removed.length === 0 || !parsers) return { definitions: [], references: [] }
  const ext = path.extname(hunk.file).toLowerCase().slice(1)
  const entry = parsers[ext]
  if (!entry) return { definitions: [], references: [] }
  return extractSymbolsWithParser(hunk.removed.join("\n"), entry, ext)
}

/** Linear-time single-pass scanner replacing closed single/double/backtick string literals (no regex backtracking). */
function replaceQuotedStrings(line: string, replacement: string): string {
  let out = ""
  const unclosed = new Set<string>()
  let i = 0
  while (i < line.length) {
    const ch = line[i]!
    if ((ch !== '"' && ch !== "'" && ch !== "`") || unclosed.has(ch)) {
      out += ch
      i += 1
      continue
    }
    let j = i + 1
    while (j < line.length) {
      const cur = line[j]!
      if (cur === "\\") {
        j += 2
        continue
      }
      if (cur === ch) break
      j += 1
    }
    if (j < line.length) {
      out += replacement
      i = j + 1
      continue
    }
    unclosed.add(ch)
    out += ch
    i += 1
  }
  return out
}

function extractLexicalIdentifiers(lines: readonly string[]) {
  const found: string[] = []
  for (const line of lines) {
    const stripped = replaceQuotedStrings(line, " ")
    for (const match of stripped.matchAll(/\b[A-Za-z_][A-Za-z0-9_]{2,}\b/g)) {
      found.push(match[0])
    }
  }
  return unique(found)
}

function collectChangedSymbols(hunks: readonly IndexedHunkDraft[]) {
  return new Set(hunks.flatMap((hunk) => hunk.symbolsDefined))
}

/**
 * Symbol-preserving echo filter (`thepartly/differential` baseline).
 * When a Tree-sitter parser is available for the file's language, normalizes by AST leaf type (preserving keywords,
 * operators, and changed symbols verbatim while collapsing all local identifiers). Falls back to lexical regex
 * normalization (`>= 4` char identifiers) for non-grammar files.
 */
export function normalizeLineForShape(
  line: string,
  preserveSymbols: ReadonlySet<string>,
  parser?: ParserMap[string]["parser"],
): string {
  const trimmed = line.trim()
  if (!trimmed) return ""
  if (parser) return normalizeLinesWithAst([trimmed], preserveSymbols, parser)[0] ?? trimmed
  return normalizeLineLexical(trimmed, preserveSymbols)
}

function normalizeLineLexical(trimmed: string, preserveSymbols: ReadonlySet<string>): string {
  return replaceQuotedStrings(trimmed, '"S"')
    .replace(/\b\d+(?:\.\d+)?\b/g, "N")
    .replace(/\b[A-Za-z_][A-Za-z0-9_]{3,}\b/g, (ident) => (preserveSymbols.has(ident) ? ident : "I"))
    .replace(/\s+/g, " ")
}

function normalizeLinesWithAst(
  trimmedLines: readonly string[],
  preserveSymbols: ReadonlySet<string>,
  parser: ParserMap[string]["parser"],
): string[] {
  if (trimmedLines.length === 0) return []
  const tree = parser.parse(trimmedLines.join("\n"))
  if (!tree) return trimmedLines.map((line) => normalizeLineLexical(line, preserveSymbols))
  const rows: string[][] = Array.from({ length: trimmedLines.length }, () => [])
  const stack = [tree.rootNode]
  while (stack.length > 0) {
    const node = stack.pop()!
    const bucket = rows[node.startPosition.row]
    if (isStringNodeType(node.type)) {
      bucket?.push('"S"')
      continue
    }
    if (isNumberNodeType(node.type)) {
      bucket?.push("N")
      continue
    }
    if (isIdentifierNodeType(node.type)) {
      bucket?.push(preserveSymbols.has(node.text) ? node.text : "I")
      continue
    }
    if (node.childCount === 0) {
      if (node.text.trim()) bucket?.push(node.text)
      continue
    }
    for (let i = node.childCount - 1; i >= 0; i--) {
      const child = node.child(i)
      if (child) stack.push(child)
    }
  }
  tree.delete()
  return rows.map((tokens) => tokens.join(" "))
}

function normalizeBlockForShape(
  lines: readonly string[],
  preserveSymbols: ReadonlySet<string>,
  parser?: ParserMap[string]["parser"],
): string {
  const trimmed = lines.map((line) => line.trim()).filter(Boolean)
  if (trimmed.length === 0) return ""
  const normalized = parser
    ? normalizeLinesWithAst(trimmed, preserveSymbols, parser)
    : trimmed.map((line) => normalizeLineLexical(line, preserveSymbols))
  return normalized.filter(Boolean).sort().join("\n")
}

function computeShapeKey(
  hunk: { readonly file: string; readonly removed: readonly string[]; readonly added: readonly string[] },
  preserveSymbols: ReadonlySet<string>,
  parsers?: ParserMap,
) {
  const ext = path.extname(hunk.file).toLowerCase().slice(1)
  const parser = parsers?.[ext]?.parser
  const del = normalizeBlockForShape(hunk.removed, preserveSymbols, parser)
  const add = normalizeBlockForShape(hunk.added, preserveSymbols, parser)
  return Bun.hash(`${del}\0${add}`).toString(16)
}

function classifyShapes(
  raw: readonly IndexedHunkDraft[],
  changedSymbols: ReadonlySet<string>,
  parsers?: ParserMap,
) {
  const buckets = new Map<string, string[]>()
  const keyToClassId = new Map<string, string>()
  const hunks: IndexedHunk[] = []
  const totalLines = raw.reduce((sum, item) => sum + item.removed.length + item.added.length, 0)
  const shapeParsers = totalLines <= MAX_AST_SHAPE_LINES ? parsers : undefined

  for (const item of raw) {
    const key = computeShapeKey(item, changedSymbols, shapeParsers)
    const existingId = keyToClassId.get(key)
    const shapeClassId = existingId ?? `C${keyToClassId.size + 1}`
    if (!existingId) keyToClassId.set(key, shapeClassId)
    const list = buckets.get(shapeClassId) ?? []
    list.push(item.id)
    buckets.set(shapeClassId, list)
    hunks.push({ ...item, shapeClassId })
  }

  const shapeClasses: Record<string, ShapeClass> = {}
  for (const [id, hunkIds] of buckets) {
    shapeClasses[id] = {
      id,
      hunkIds,
      representativeHunkId: hunkIds[0]!,
      isEcho: hunkIds.length >= ECHO_THRESHOLD,
    }
  }

  return { hunks, shapeClasses }
}

/**
 * `ClusterChanges` 3-rule deterministic edge extractor:
 * 1. Same enclosing function -> atomic edge
 * 2. Def -> Use for symbols defined in the diff
 * 3. Use <-> Use strictly restricted to symbols defined inside the diff (never external/stdlib calls)
 * Plus file rename links and unchanged external caller edges.
 */
function extractEdges(
  hunks: readonly IndexedHunk[],
  changedSymbols: ReadonlySet<string>,
  externalCallers: readonly ExternalCaller[],
) {
  const edges: CausalEdge[] = []
  const seen = new Set<string>()
  const add = (edge: CausalEdge) => {
    if (edge.fromId === edge.toId) return
    const key = `${edge.fromId}->${edge.toId}:${edge.kind}:${edge.symbol ?? ""}`
    if (seen.has(key)) return
    seen.add(key)
    edges.push(edge)
  }

  addSameFunctionEdges(hunks, add)
  addDefUseEdges(hunks, changedSymbols, add)
  addRenameEdges(hunks, add)
  addSameFileOrphanEdges(hunks, edges, add)
  addExternalCallerEdges(hunks, externalCallers, add)

  return edges
}

/**
 * Coalesces unconnected (degree-0) hunks within the same file so non-grammar files (e.g. Markdown, JSON) and
 * standalone top-of-file import hunks do not shatter into singleton components, without ever merging two
 * already-distinct connected components that happen to share a file.
 */
function addSameFileOrphanEdges(
  hunks: readonly IndexedHunk[],
  currentEdges: readonly CausalEdge[],
  add: (edge: CausalEdge) => void,
) {
  const dsu = createDisjointSet(hunks.map((hunk) => hunk.id))
  // Connectivity follows every hunk-to-hunk edge, while `degree` only counts edges that tie two changed hunks
  // together (same-function, rename). A def-use/use-use edge may end on a reference-only hunk with no definition,
  // which is a poor anchor for a whole file's orphans.
  const degree = new Map<string, number>()
  for (const edge of currentEdges) {
    if (edge.kind === "external-caller") continue
    if (dsu.has(edge.fromId) && dsu.has(edge.toId)) dsu.union(edge.fromId, edge.toId)
    if (edge.kind === "def-use" || edge.kind === "use-use") continue
    if (!dsu.has(edge.fromId) || !dsu.has(edge.toId)) continue
    degree.set(edge.fromId, (degree.get(edge.fromId) ?? 0) + 1)
    degree.set(edge.toId, (degree.get(edge.toId) ?? 0) + 1)
  }

  const byFile = new Map<string, IndexedHunk[]>()
  for (const hunk of hunks) {
    const list = byFile.get(hunk.file) ?? []
    list.push(hunk)
    byFile.set(hunk.file, list)
  }

  for (const fileHunks of byFile.values()) {
    const orphans = fileHunks.filter((hunk) => isOrphanHunk(hunk, degree))
    if (orphans.length === 0) continue
    // Orphans coalesce into their own component. Anchoring them to one file-wide node would merge the file's distinct
    // connected components, so only a file with a single connected component may adopt them; otherwise they stay a
    // separate shared-file component.
    const connected = fileHunks.filter((hunk) => !isOrphanHunk(hunk, degree))
    const anchor = orphanAnchor(connected, orphans, dsu)
    for (const orphan of orphans) {
      if (orphan.id !== anchor.id) add({ fromId: anchor.id, toId: orphan.id, kind: "same-file" })
    }
  }
}

function isOrphanHunk(hunk: IndexedHunk, degree: ReadonlyMap<string, number>): boolean {
  return (degree.get(hunk.id) ?? 0) === 0 && hunk.symbolsDefined.length === 0 && !hunk.enclosingSymbol
}

function orphanAnchor(
  connected: readonly IndexedHunk[],
  orphans: readonly IndexedHunk[],
  dsu: ReturnType<typeof createDisjointSet>,
): IndexedHunk {
  if (connected.length === 0) return orphans[0]!
  const roots = new Set(connected.map((hunk) => dsu.find(hunk.id)))
  return roots.size === 1 ? connected[0]! : orphans[0]!
}

function addSameFunctionEdges(hunks: readonly IndexedHunk[], add: (edge: CausalEdge) => void) {
  const byFunction = new Map<string, IndexedHunk[]>()
  for (const hunk of hunks) {
    if (!hunk.enclosingSymbol) continue
    const key = `${hunk.file}::${hunk.enclosingSymbol}`
    const group = byFunction.get(key) ?? []
    group.push(hunk)
    byFunction.set(key, group)
  }
  for (const group of byFunction.values()) {
    const anchor = group[0]!
    for (const member of group.slice(1)) {
      add({ fromId: anchor.id, toId: member.id, kind: "same-function", symbol: anchor.enclosingSymbol })
    }
  }
}

function addDefUseEdges(
  hunks: readonly IndexedHunk[],
  changedSymbols: ReadonlySet<string>,
  add: (edge: CausalEdge) => void,
) {
  const defsBySymbol = new Map<string, IndexedHunk[]>()
  const refsBySymbol = new Map<string, IndexedHunk[]>()

  for (const hunk of hunks) {
    for (const sym of hunk.symbolsDefined) {
      const list = defsBySymbol.get(sym) ?? []
      list.push(hunk)
      defsBySymbol.set(sym, list)
    }
    for (const sym of hunk.symbolsReferenced) {
      if (!changedSymbols.has(sym)) continue
      const list = refsBySymbol.get(sym) ?? []
      list.push(hunk)
      refsBySymbol.set(sym, list)
    }
  }

  for (const [symbol, defs] of defsBySymbol) {
    const refs = refsBySymbol.get(symbol) ?? []
    addSymbolDefUseEdges(symbol, defs, refs, add)
    if (refs.length > 1) {
      const anchor = refs[0]!
      for (const other of refs.slice(1)) {
        add({ fromId: anchor.id, toId: other.id, kind: "use-use", symbol })
      }
    }
  }
}

function addSymbolDefUseEdges(
  symbol: string,
  defs: readonly IndexedHunk[],
  refs: readonly IndexedHunk[],
  add: (edge: CausalEdge) => void,
) {
  if (defs.length === 0 || refs.length === 0) return
  if (defs.length * refs.length <= MAX_DEF_USE_EDGES_PER_SYMBOL) {
    for (const def of defs) {
      for (const ref of refs) {
        add({ fromId: def.id, toId: ref.id, kind: "def-use", symbol })
      }
    }
    return
  }
  // Bound worst-case def-use fan-out to O(D + R) while preserving connected components,
  // outgoing def-use edges on every definition hunk (foundation peeling), and same-file preference.
  const anchorDef = defs[0]!
  const defByFile = new Map<string, IndexedHunk>()
  for (const def of defs) {
    if (!defByFile.has(def.file)) defByFile.set(def.file, def)
    const targetRef = refs.find((ref) => ref.id !== def.id)
    if (targetRef) add({ fromId: def.id, toId: targetRef.id, kind: "def-use", symbol })
  }
  for (const ref of refs) {
    const sameFile = defByFile.get(ref.file)
    const source = sameFile && sameFile.id !== ref.id ? sameFile : anchorDef
    add({ fromId: source.id, toId: ref.id, kind: "def-use", symbol })
  }
}

function addRenameEdges(hunks: readonly IndexedHunk[], add: (edge: CausalEdge) => void) {
  // Index removed text once per hunk so rename matching is O(hunks x removed lines) instead of
  // O(renamed hunks x hunks x removed lines) on large generated patch sets.
  const removedByHunk = hunks.map((hunk) => ({ id: hunk.id, file: hunk.file, text: hunk.removed.join("\n") }))
  for (const src of hunks.filter((hunk) => hunk.oldFile)) {
    const oldStem = path.basename(src.oldFile!, path.extname(src.oldFile!))
    for (const other of removedByHunk) {
      if (other.id === src.id) continue
      if (other.file === src.oldFile || (oldStem.length >= 3 && other.text.includes(oldStem))) {
        add({ fromId: src.id, toId: other.id, kind: "rename", symbol: oldStem })
      }
    }
  }
}

function addExternalCallerEdges(
  hunks: readonly IndexedHunk[],
  externalCallers: readonly ExternalCaller[],
  add: (edge: CausalEdge) => void,
) {
  const defsBySymbol = new Map<string, IndexedHunk[]>()
  for (const hunk of hunks) {
    for (const sym of hunk.symbolsDefined) {
      const list = defsBySymbol.get(sym) ?? []
      list.push(hunk)
      defsBySymbol.set(sym, list)
    }
  }
  for (const caller of externalCallers) {
    for (const def of defsBySymbol.get(caller.symbol) ?? []) {
      add({ fromId: def.id, toId: caller.id, kind: "external-caller", symbol: caller.symbol })
    }
  }
}

/** Partitions 100% of hunks into disjoint connected components over hunk-to-hunk causal edges. */
function partitionComponents(
  hunks: readonly IndexedHunk[],
  shapeClasses: Readonly<Record<string, ShapeClass>>,
  edges: readonly CausalEdge[],
): GraphComponent[] {
  const dsu = createDisjointSet(hunks.map((hunk) => hunk.id))

  for (const edge of edges) {
    if (edge.kind === "external-caller") continue
    if (dsu.has(edge.fromId) && dsu.has(edge.toId)) dsu.union(edge.fromId, edge.toId)
  }

  const callersByHunk = indexCallersByHunk(edges)

  const groups = new Map<string, IndexedHunk[]>()
  for (const hunk of hunks) {
    const root = dsu.find(hunk.id)
    const list = groups.get(root) ?? []
    list.push(hunk)
    groups.set(root, list)
  }

  let seq = 0
  return [...groups.values()].map((members) => {
    seq += 1
    const shapeClassIds = unique(members.map((m) => m.shapeClassId))
    return {
      id: `G${seq}`,
      hunkIds: members.map((m) => m.id),
      shapeClassIds,
      externalCallerIds: unique(members.flatMap((m) => callersByHunk.get(m.id) ?? [])),
      symbols: unique(members.flatMap((m) => m.symbolsDefined)),
      isPureEcho: shapeClassIds.every((id) => shapeClasses[id]?.isEcho === true),
    }
  })
}

export function computePatchesHash(patches: readonly FileDiff.Info[]): string {
  return Bun.hash(patches.map((p) => `${p.file}:${p.status}:${p.patch}`).join("\0")).toString(16)
}

function assembleGraph(input: {
  readonly patches: readonly FileDiff.Info[]
  readonly hunks: readonly IndexedHunkDraft[]
  readonly changedSymbols: ReadonlySet<string>
  readonly externalCallers: readonly ExternalCaller[]
  readonly provenance?: Readonly<Record<string, HunkProvenance>>
  readonly parsers?: ParserMap
}): ChangeGraph {
  const { hunks, shapeClasses } = classifyShapes(input.hunks, input.changedSymbols, input.parsers)
  const withProvenance = hunks.map((hunk) => {
    const prov = input.provenance?.[hunk.id]
    return prov ? { ...hunk, provenance: prov } : hunk
  })
  const edges = extractEdges(withProvenance, input.changedSymbols, input.externalCallers)
  const components = partitionComponents(withProvenance, shapeClasses, edges)

  const hunkRecord: Record<string, IndexedHunk> = {}
  for (const hunk of withProvenance) hunkRecord[hunk.id] = hunk

  const callerRecord: Record<string, ExternalCaller> = {}
  for (const caller of input.externalCallers) callerRecord[caller.id] = caller

  const collapsedEchoHunks = Object.values(shapeClasses)
    .filter((cls) => cls.isEcho)
    .reduce((sum, cls) => sum + (cls.hunkIds.length - 1), 0)

  const contentHash = computePatchesHash(input.patches)

  return {
    version: 1,
    contentHash,
    hunks: hunkRecord,
    shapeClasses,
    externalCallers: callerRecord,
    edges,
    components,
    stats: {
      totalFiles: input.patches.length,
      totalHunks: hunks.length,
      collapsedEchoHunks,
      componentCount: components.length,
      externalCallerCount: input.externalCallers.length,
    },
  }
}

function capturedFileText(patch: FileDiff.Info, hunks: readonly IndexedHunkDraft[]): string | undefined {
  if (patch.status !== "added") return undefined
  const fileHunks = hunks.filter((h) => h.file === patch.file)
  if (fileHunks.length !== 1) return undefined
  const hunk = fileHunks[0]!
  if (hunk.newStart !== 1 || hunk.removed.length > 0 || hunk.added.length === 0) return undefined
  return hunk.added.join("\n")
}

async function parseFileSymbols(
  patches: readonly FileDiff.Info[],
  rawHunks: readonly IndexedHunkDraft[],
  directory: string,
  signal?: AbortSignal,
) {
  if (signal?.aborted) return { fileSymbols: {} as Record<string, FileSymbols>, parsers: undefined }
  const files = unique(patches.map((patch) => patch.file))
  const supported = files.filter((file) => isSupportedGrammarExtension(path.extname(file).toLowerCase().slice(1)))
  if (supported.length === 0) return { fileSymbols: {} as Record<string, FileSymbols>, parsers: undefined }

  const parsers = await loadCachedLanguageParsers(supported, signal)
  if (!parsers || signal?.aborted) return { fileSymbols: {} as Record<string, FileSymbols>, parsers: undefined }

  const patchByFile = new Map(patches.map((patch) => [patch.file, patch]))
  const canonicalRoot = await resolveCanonicalRoot(directory)
  const fileSymbols: Record<string, FileSymbols> = {}
  await Promise.all(
    supported.map(async (file) => {
      if (signal?.aborted) return
      const ext = path.extname(file).toLowerCase().slice(1)
      const entry = parsers[ext]
      if (!entry) return
      const patch = patchByFile.get(file)
      const content =
        (patch ? capturedFileText(patch, rawHunks) : undefined) ??
        (await readRepoFileText(directory, file, { canonicalRoot, signal }))
      if (!content || signal?.aborted) return
      fileSymbols[file] = extractSymbolsWithParser(content, entry, ext)
    }),
  )
  return { fileSymbols, parsers }
}

function extractSymbolsWithParser(
  content: string,
  entry: ParserMap[string],
  ext: string,
): FileSymbols {
  const tree = entry.parser.parse(content)
  if (!tree) return { definitions: [], references: [] }
  const captures = entry.query.captures(tree.rootNode)
  const definitions = buildSymbolSpans(captures, ext)
  const references = collectIdentifierReferences(tree.rootNode)
  tree.delete()
  return { definitions, references }
}

function buildSymbolSpans(
  captures: ReturnType<ParserMap[string]["query"]["captures"]>,
  ext: string,
) {
  const defNodes: { startLine: number; endLine: number }[] = []
  const nameNodes: { name: string; line: number; exported: boolean }[] = []
  const checkExport = isJsLikeExtension(ext)

  for (const capture of captures) {
    if (isNestedInsideFunctionBody(capture.node)) continue
    if (capture.name.startsWith("name.definition.")) {
      const exported = checkExport ? hasExportAncestor(capture.node) : !capture.node.text.startsWith("_")
      nameNodes.push({ name: capture.node.text, line: capture.node.startPosition.row + 1, exported })
      continue
    }
    if (capture.name.startsWith("definition.")) {
      defNodes.push({
        startLine: capture.node.startPosition.row + 1,
        endLine: capture.node.endPosition.row + 1,
      })
    }
  }

  return nameNodes.map((named) => {
    const enclosing = defNodes
      .filter((span) => span.startLine <= named.line && span.endLine >= named.line)
      .sort((a, b) => a.endLine - a.startLine - (b.endLine - b.startLine))[0]
    return {
      name: named.name,
      startLine: enclosing?.startLine ?? named.line,
      endLine: enclosing?.endLine ?? named.line,
      nameLine: named.line,
      exported: named.exported,
    }
  })
}

function hasExportAncestor(
  node: SyntaxNode,
): boolean {
  let cursor = node.parent
  while (cursor) {
    if (isExportNodeType(cursor.type)) return true
    cursor = cursor.parent
  }
  return false
}

/** Excludes local declarations/arrows nested inside a function or test callback body (e.g. `const fetch = () => ...`). */
function isNestedInsideFunctionBody(
  node: SyntaxNode,
): boolean {
  let cursor = node.parent?.parent
  while (cursor) {
    if (isFunctionScopeNodeType(cursor.type)) return true
    cursor = cursor.parent
  }
  return false
}

function collectIdentifierReferences(
  root: SyntaxNode,
) {
  const refs: { name: string; line: number }[] = []
  const stack = [root]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (isIdentifierNodeType(node.type)) {
      refs.push({ name: node.text, line: node.startPosition.row + 1 })
      continue
    }
    for (let i = node.childCount - 1; i >= 0; i--) {
      const child = node.child(i)
      if (child) stack.push(child)
    }
  }
  return refs
}

/** Indexes `external-caller` edges by defining `hunkId` (single source of truth shared with batch packing). */
export function indexCallersByHunk(edges: readonly CausalEdge[]): Map<string, string[]> {
  const callersByHunk = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.kind !== "external-caller") continue
    const list = callersByHunk.get(edge.fromId) ?? []
    list.push(edge.toId)
    callersByHunk.set(edge.fromId, list)
  }
  return callersByHunk
}

function createDisjointSet(ids: readonly string[]) {
  const parent = new Map<string, string>(ids.map((id) => [id, id]))
  const find = (id: string): string => {
    const p = parent.get(id)!
    if (p === id) return id
    const root = find(p)
    parent.set(id, root)
    return root
  }
  const union = (a: string, b: string) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(rb, ra)
  }
  return { has: (id: string) => parent.has(id), find, union }
}

function unique<T>(items: readonly T[]) {
  return [...new Set(items)]
}
