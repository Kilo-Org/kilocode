import type { FileDiff } from "@opencode/schema/file-diff"
import { parsePatch } from "diff"
import type { IndexedHunk, IndexedHunkDraft, LineSpan } from "./graph"

/**
 * Maximum consecutive unchanged context lines allowed inside a single indexed hunk before splitting.
 * Matches standard unified diff (`-U3`, up to 6 shared context lines between adjacent edits) so whole-file
 * diffs (`-U999999`) decompose into distinct per-edit hunks instead of covering unchanged functions.
 */
const MAX_INTERNAL_CONTEXT_GAP = 6
/** Cap display context around each edit cluster to standard `-U3` even when Git emits whole-file context. */
const MAX_DISPLAY_CONTEXT_LINES = 3

interface EditCluster {
  firstOld: number | undefined
  lastOld: number | undefined
  firstNew: number | undefined
  lastNew: number | undefined
  anchorOld: number
  anchorNew: number
  leadingContext: number
  trailingContext: number
  readonly removed: string[]
  readonly added: string[]
  readonly newEditSpans: LineSpan[]
  readonly oldEditSpans: LineSpan[]
}

function appendSpan(spans: LineSpan[], line: number) {
  const last = spans[spans.length - 1]
  if (last && line === last.end + 1) {
    spans[spans.length - 1] = { start: last.start, end: line }
    return
  }
  spans.push({ start: line, end: line })
}

function splitHunkIntoEditClusters(hunk: {
  readonly oldStart: number
  readonly newStart: number
  readonly lines: readonly string[]
}): EditCluster[] {
  const clusters: EditCluster[] = []
  let current: EditCluster | undefined
  let oldLine = hunk.oldStart
  let newLine = hunk.newStart
  let contextRun = 0

  const flush = () => {
    if (!current) return
    current.trailingContext = Math.min(contextRun, MAX_DISPLAY_CONTEXT_LINES)
    clusters.push(current)
    current = undefined
  }

  const startCluster = (): EditCluster => ({
    firstOld: undefined,
    lastOld: undefined,
    firstNew: undefined,
    lastNew: undefined,
    anchorOld: oldLine,
    anchorNew: newLine,
    leadingContext: Math.min(contextRun, MAX_DISPLAY_CONTEXT_LINES),
    trailingContext: 0,
    removed: [],
    added: [],
    newEditSpans: [],
    oldEditSpans: [],
  })

  for (const raw of hunk.lines) {
    if (raw.startsWith("\\")) continue
    if (raw.startsWith("-")) {
      if (current && contextRun > MAX_INTERNAL_CONTEXT_GAP) flush()
      if (!current) current = startCluster()
      contextRun = 0
      if (current.firstOld === undefined) current.firstOld = oldLine
      current.lastOld = oldLine
      appendSpan(current.oldEditSpans, oldLine)
      current.removed.push(raw.slice(1))
      oldLine += 1
      continue
    }
    if (raw.startsWith("+")) {
      if (current && contextRun > MAX_INTERNAL_CONTEXT_GAP) flush()
      if (!current) current = startCluster()
      contextRun = 0
      if (current.firstNew === undefined) current.firstNew = newLine
      current.lastNew = newLine
      appendSpan(current.newEditSpans, newLine)
      current.added.push(raw.slice(1))
      newLine += 1
      continue
    }
    contextRun += 1
    oldLine += 1
    newLine += 1
  }

  flush()
  return clusters
}

function clusterToHunk(
  seq: number,
  fileDiff: FileDiff.Info,
  oldFile: string | undefined,
  cluster: EditCluster,
): IndexedHunkDraft {
  const isPureDeletion = cluster.firstNew === undefined
  const oldStart =
    cluster.firstOld !== undefined
      ? Math.max(1, cluster.firstOld - (isPureDeletion ? 0 : cluster.leadingContext))
      : Math.max(1, cluster.anchorOld - cluster.leadingContext)
  const oldEnd =
    cluster.lastOld !== undefined
      ? cluster.lastOld + (isPureDeletion ? 0 : cluster.trailingContext)
      : cluster.anchorOld + cluster.trailingContext - 1
  const oldLines =
    cluster.firstOld !== undefined
      ? oldEnd - oldStart + 1
      : cluster.leadingContext + cluster.trailingContext
  const newStart = isPureDeletion
    ? cluster.anchorNew
    : Math.max(1, cluster.firstNew! - cluster.leadingContext)
  const newEnd = isPureDeletion ? cluster.anchorNew - 1 : cluster.lastNew! + cluster.trailingContext
  const newLines = isPureDeletion ? 0 : newEnd - newStart + 1
  const editSpans = isPureDeletion ? cluster.oldEditSpans : cluster.newEditSpans

  return {
    id: `H${seq}`,
    file: fileDiff.file,
    ...(oldFile ? { oldFile } : {}),
    status: fileDiff.status,
    ...(fileDiff.moved || oldFile ? { moved: true } : {}),
    oldStart,
    oldLines,
    newStart,
    newLines,
    editSpans,
    removed: cluster.removed,
    added: cluster.added,
    // Symbol attribution is filled in by `attachSymbols`; indexing alone defines no symbols.
    symbolsDefined: [],
    exportedSymbols: [],
    symbolsReferenced: [],
  }
}

/**
 * Parses `FileDiff.Info.patch` strings via `diff` (`parsePatch`) into stably addressed hunks.
 * Splits whole-file context patches (`-U999999`) into per-edit hunks with bounded `-U3` display coordinates
 * while recording exact changed line spans (`editSpans`) separately for symbol attribution, caller exclusion,
 * and finding validation. Populates `oldFile` from `rename from` headers or `renames`.
 */
export function indexHunks(
  patches: readonly FileDiff.Info[],
  renames?: ReadonlyMap<string, string>,
): IndexedHunkDraft[] {
  let seq = 0
  return patches.flatMap((fileDiff) => {
    const oldFile = fileDiff.patch.match(/^rename from (.+)$/m)?.[1]?.trim() ?? renames?.get(fileDiff.file)
    const parsed = fileDiff.patch.trim() ? parsePatch(fileDiff.patch) : []
    return parsed
      .flatMap((entry) => entry.hunks)
      .flatMap((hunk) =>
        splitHunkIntoEditClusters(hunk).map((cluster) => {
          seq += 1
          return clusterToHunk(seq, fileDiff, oldFile, cluster)
        }),
      )
  })
}

/** Exact changed line spans on the hunk's active side (`new` for additions/modifications, `old` for pure deletions). */
export function hunkEditSpans(
  hunk: Pick<IndexedHunk, "newStart" | "newLines" | "oldStart" | "oldLines" | "editSpans">,
): readonly LineSpan[] {
  if (hunk.editSpans && hunk.editSpans.length > 0) return hunk.editSpans
  if (hunk.newLines > 0) return [{ start: hunk.newStart, end: hunk.newStart + hunk.newLines - 1 }]
  return [{ start: hunk.oldStart, end: hunk.oldStart + Math.max(hunk.oldLines - 1, 0) }]
}

/** True when `line` lies on an actually edited line of `hunk` (excluding surrounding unchanged context lines). */
export function lineInHunkEditSpans(
  hunk: Pick<IndexedHunk, "newStart" | "newLines" | "oldStart" | "oldLines" | "editSpans">,
  line: number,
): boolean {
  return hunkEditSpans(hunk).some((span) => line >= span.start && line <= span.end)
}

/** True when `range` (`[start..end]`) overlaps at least one exact edit span of `hunk`. */
export function rangeOverlapsEditSpans(spans: readonly LineSpan[], start: number, end: number): boolean {
  return spans.some((span) => start <= span.end && end >= span.start)
}
