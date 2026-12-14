import { createSignal, onCleanup } from "solid-js"
import type { PRTarget } from "../../src/shared/pr-comment-actions"
import type { WorktreeFileDiff } from "../src/types/messages/agent-manager"
import { createReviewComposer } from "./review-annotations"
import type { ReviewComment } from "./review-comments"
import { restoreReview } from "./stored-review"

/** A push or a new host request token does not change which PR is being reviewed. */
export function viewerReviewKey(context: string, source: string | undefined, pr?: PRTarget) {
  return JSON.stringify([context, source, pr?.prUrl, pr?.prNumber])
}

export type SourceReview = ReturnType<typeof createStoredReview>

export function createReviewSources(workspace?: string, storage?: Storage) {
  const entries = new Map<string, SourceReview>()

  function mount(key: string) {
    const storedKey = workspace === undefined ? key : JSON.stringify(["agent-manager", workspace, key])
    const entry =
      entries.get(key) ?? createStoredReview("kilo.inline-review.v1:" + storedKey, storage, () => entries.delete(key))
    entries.set(key, entry)
    onCleanup(entry.hold())
    return entry
  }
  return { mount, get: (key: string) => entries.get(key) }
}

function createStoredReview(key: string, storage: Storage | undefined, evict: () => void) {
  const editorKey = key + ":editor"
  const saved = restoreReview(key, editorKey, storage)
  const [comments, setComments] = createSignal(saved.comments)
  const [sending, setSending] = createSignal(false)
  const [writeError, setWriteError] = createSignal<string>()
  let users = 0
  let dirtyComments = saved.rewriteComments
  let dirtyEditor = saved.rewriteEditor
  const composer = createReviewComposer(saved.composer, () => {
    dirtyEditor = true
    flush()
  })
  function flush() {
    if (!dirtyEditor && !dirtyComments) return
    try {
      const target = storage ?? globalThis.localStorage
      // Write the editor first so a failed legacy migration cannot erase its only copy.
      if (dirtyEditor) {
        const { draft, edit } = composer
        if (draft || edit) target.setItem(editorKey, JSON.stringify({ draft, edit }))
        else target.removeItem(editorKey)
        dirtyEditor = false
      }
      if (dirtyComments) {
        if (comments().length) target.setItem(key, JSON.stringify({ comments: comments() }))
        else target.removeItem(key)
        dirtyComments = false
      }
      setWriteError(undefined)
    } catch (error) {
      setWriteError(error instanceof Error ? error.message : String(error))
    }
  }
  flush()
  const reviewedFiles = () => {
    const files = new Set(comments().map((comment) => comment.file))
    if (composer.draft) files.add(composer.draft.file)
    if (composer.edit) files.add(composer.edit.file)
    return files
  }
  return {
    composer,
    comments,
    sending,
    setSending,
    writeError,
    // Mounted views and outstanding sends share the same owner. Evict after the last
    // one closes, unless a failed write leaves this as the only copy of user input.
    hold() {
      users++
      return () => {
        if (--users) return
        flush()
        if (writeError() !== undefined) return
        composer.reset()
        evict()
      }
    },
    /** Keep the revision a pending review was written against. */
    diffs: (live: WorktreeFileDiff[]) => composer.retain(live, reviewedFiles()),
    setComments(next: ReviewComment[]) {
      setComments(next)
      dirtyComments = true
      flush()
    },
  }
}
