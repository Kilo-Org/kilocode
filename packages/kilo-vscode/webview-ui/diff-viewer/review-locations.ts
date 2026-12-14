import type { DiffLineAnnotation } from "@pierre/diffs"
import type { WorktreeFileDiff } from "../src/types/messages/agent-manager"
import type { AnnotationMeta } from "./review-annotations"
import { hasReviewRange, reviewSelectionText } from "./review-comments"

export function locateAnnotations(annotations: AnnotationMeta[], diffs: WorktreeFileDiff[]) {
  const files = new Map(diffs.map((diff) => [diff.file, diff]))
  const inline = new Map<string, DiffLineAnnotation<AnnotationMeta>[]>()
  const outside: AnnotationMeta[] = []
  for (const meta of annotations) {
    const diff = files.get(meta.file)
    if (!matchesAnchor(diff, meta)) {
      outside.push(meta)
      continue
    }
    const list = inline.get(meta.file) ?? []
    list.push({ side: meta.side, lineNumber: meta.line, metadata: meta })
    inline.set(meta.file, list)
  }
  return { inline, outside }
}

function matchesAnchor(diff: WorktreeFileDiff | undefined, meta: AnnotationMeta) {
  if (!diff || diff.kind === "image" || diff.summarized) return false
  const selected = meta.selectedText ?? meta.comment?.selectedText
  const end = meta.endLine ?? meta.line + (selected?.split("\n").length ?? 1) - 1
  if (!hasReviewRange(diff, meta.side, meta.line, end)) return false
  return selected === undefined || reviewSelectionText(diff, meta.side, meta.line, end) === selected
}
