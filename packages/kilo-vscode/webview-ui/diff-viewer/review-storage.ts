import { createSignal, onCleanup } from "solid-js"
import type { PRTarget } from "../../src/shared/pr-comment-actions"
import type { WorktreeFileDiff } from "../src/types/messages/agent-manager"
import { createReviewComposer, type ReviewComposerState } from "./review-annotations"
import type { ReviewComment } from "./review-comments"

interface StoredReview {
  comments: ReviewComment[]
  composer?: ReviewComposerState
}

/** A push or a new host request token does not change which PR is being reviewed. */
export function viewerReviewKey(context: string, source: string | undefined, pr?: PRTarget) {
  return JSON.stringify([context, source, pr?.prUrl, pr?.prNumber])
}

export type SourceReview = ReturnType<typeof createStoredReview>

export function createReviewSources(workspace?: string, storage?: Storage) {
  const entries = new Map<string, SourceReview & { mounts: number }>()

  function mount(key: string) {
    const storedKey = workspace === undefined ? key : JSON.stringify(["agent-manager", workspace, key])
    const entry = entries.get(key) ?? {
      ...createStoredReview("kilo.inline-review.v1:" + storedKey, storage),
      mounts: 0,
    }
    entries.set(key, entry)
    entry.mounts++
    onCleanup(() => {
      // Side and fullscreen views can share a source. Keep only pending reviews after both close.
      entry.mounts--
      if (!entry.mounts && !entry.trim()) entries.delete(key)
    })
    return entry
  }
  return { mount, get: (key: string) => entries.get(key) }
}

function createStoredReview(key: string, storage?: Storage) {
  const saved = readStoredReview(key, storage)
  const [comments, setComments] = createSignal(saved.comments)
  const composer = createReviewComposer(saved.composer, (state) => {
    writeStoredReview(key, { comments: comments(), composer: state }, storage)
  })
  const reviewedFiles = () => {
    const files = new Set(comments().map((comment) => comment.file))
    if (composer.draft) files.add(composer.draft.file)
    if (composer.edit) files.add(composer.edit.file)
    return files
  }
  return {
    composer,
    comments,
    /** Keep the revision a pending review was written against. */
    diffs: (live: WorktreeFileDiff[]) => composer.retain(live, reviewedFiles()),
    trim() {
      const files = reviewedFiles()
      composer.retain([], files)
      return files.size > 0
    },
    setComments(next: ReviewComment[]) {
      setComments(next)
      composer.changed()
    },
  }
}

// Webview state is disposed with its editor. The panel's storage origin survives closing and reopening it.
function readStoredReview(key: string, storage?: Storage): StoredReview {
  try {
    const raw = (storage ?? globalThis.localStorage)?.getItem(key)
    if (raw) {
      const saved = JSON.parse(raw) as StoredReview | null
      if (Array.isArray(saved?.comments)) return saved
    }
  } catch (error) {
    console.warn("[Kilo] Could not restore inline review", error)
  }
  return { comments: [] }
}

function writeStoredReview(key: string, value: StoredReview, storage?: Storage): void {
  try {
    const target = storage ?? globalThis.localStorage
    if (value.comments.length || value.composer?.draft || value.composer?.edit)
      target?.setItem(key, JSON.stringify(value))
    else target?.removeItem(key)
  } catch (error) {
    console.warn("[Kilo] Could not persist inline review", error)
  }
}
