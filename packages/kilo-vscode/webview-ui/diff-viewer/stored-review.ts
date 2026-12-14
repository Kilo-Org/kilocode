import { record, type ReviewCommentData } from "../../src/shared/review-comments"
import type { AnnotationMeta } from "./review-annotations"

function line(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function anchor(item: Record<string, unknown>) {
  return (
    typeof item.file === "string" &&
    !!item.file &&
    line(item.line) &&
    (item.side === "deletions" || item.side === "additions")
  )
}

function comment(value: unknown): value is ReviewCommentData {
  const item = record(value)
  return (
    !!item &&
    anchor(item) &&
    typeof item.id === "string" &&
    !!item.id &&
    typeof item.comment === "string" &&
    typeof item.selectedText === "string"
  )
}

function annotation(value: unknown, type: AnnotationMeta["type"]): value is AnnotationMeta {
  const item = record(value)
  if (!item || item.type !== type || !anchor(item)) return false
  if (item.endLine !== undefined && (!line(item.endLine) || item.endLine < Number(item.line))) return false
  if (item.text !== undefined && typeof item.text !== "string") return false
  if (item.selectedText !== undefined && typeof item.selectedText !== "string") return false
  if (item.destination !== undefined && item.destination !== "local" && item.destination !== "github") return false
  return type === "draft" ? item.comment === null : comment(item.comment)
}

function read(key: string, storage?: Storage): unknown {
  let raw: string | null | undefined
  try {
    raw = (storage ?? globalThis.localStorage)?.getItem(key)
  } catch (error) {
    console.warn("[Kilo] Could not restore inline review", error)
  }
  if (raw == null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    // A malformed record can be removed; a temporarily inaccessible one cannot.
    return null
  }
}

export function restoreReview(key: string, editorKey: string, storage?: Storage) {
  const raw = read(key, storage)
  const saved = record(raw)
  const rawEditor = read(editorKey, storage)
  // The original record combined comments and the open editor. Migrate each valid part.
  const editor = restoreEditor(rawEditor === undefined ? saved?.composer : rawEditor)
  const items = Array.isArray(saved?.comments) ? saved.comments : []
  const comments = items.filter(comment)
  const legacy = saved?.composer !== undefined
  return {
    comments,
    composer: editor.state,
    rewriteComments: legacy || (raw !== undefined && (!comments.length || comments.length !== items.length)),
    rewriteEditor: legacy || (rawEditor !== undefined && editor.repair),
  }
}

function restoreEditor(value: unknown) {
  const item = record(value)
  const draft = annotation(item?.draft, "draft") ? item.draft : null
  const edit = annotation(item?.edit, "comment") ? { ...item.edit, editing: true } : null
  return {
    state: { draft, edit },
    repair: (!draft && !edit) || (!draft && item?.draft != null) || (!edit && item?.edit != null),
  }
}
