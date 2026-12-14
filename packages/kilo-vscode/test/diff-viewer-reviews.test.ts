import { describe, expect, it } from "bun:test"
import { Storage } from "happy-dom"
import type { PRTarget } from "../src/shared/pr-comment-actions"
import type { AnnotationMeta } from "../webview-ui/diff-viewer/review-annotations"
import type { ReviewComment } from "../webview-ui/diff-viewer/review-comments"
import { createReviewSources, viewerReviewKey } from "../webview-ui/diff-viewer/review-storage"

const comment: ReviewComment = {
  id: "c1",
  file: "a.ts",
  side: "additions",
  line: 42,
  comment: "saved",
  selectedText: "first version",
}
const draft: AnnotationMeta = {
  type: "draft",
  comment: null,
  file: "a.ts",
  side: "deletions",
  line: 42,
  endLine: 44,
  destination: "github",
  selectedText: "removed lines",
  text: "half written",
}
const pr: PRTarget = {
  projectId: "ephemeral",
  worktreeId: "diff",
  prNumber: 8,
  prUrl: "https://github.com/example/repo/pull/8",
}

describe("standalone diff reviews", () => {
  it("restores a draft, pending comments and an edit after the panel reopens", () => {
    const storage = new Storage()
    const open = () => createReviewSources(undefined, storage)
    const key = viewerReviewKey("/repo", "staged")
    const first = open().mount(key)
    first.setComments([comment])
    first.composer.edit = { ...draft, type: "comment", editing: true, comment, text: "in-progress edit" }
    first.composer.draft = { ...draft }
    first.composer.draft.text = "last keystroke"
    first.composer.changed()

    const restored = open().mount(key)
    expect(restored.comments()).toEqual([comment])
    expect(restored.composer.draft).toEqual({ ...draft, text: "last keystroke" })
    expect(restored.composer.edit).toEqual(first.composer.edit)

    restored.composer.edit = null
    restored.composer.draft = null
    expect(open().mount(key).comments()).toEqual([comment])
    restored.setComments([])
    expect(storage.length).toBe(0)
  })

  it("keeps local, staged and PR reviews apart while source and PR data change", () => {
    const storage = new Storage()
    const open = () => createReviewSources(undefined, storage)
    const reviews = open().mount
    const local = viewerReviewKey("/repo", "workspace")
    const remote = viewerReviewKey("/repo", "workspace", pr)
    reviews(local).composer.draft = { ...draft, text: "local" }
    const owner = reviews(remote)
    owner.setComments([comment])
    expect(reviews(viewerReviewKey("/repo", "staged")).composer.draft).toBeNull()
    expect(reviews(viewerReviewKey("/other", "workspace")).composer.draft).toBeNull()
    expect(reviews(viewerReviewKey("/repo", "workspace", { ...pr, prNumber: 9 })).comments()).toEqual([])
    const refreshed = viewerReviewKey("/repo", "workspace", { ...pr, projectId: "after reload", headRefOid: "new" })
    expect(reviews(refreshed)).toBe(owner)
    owner.setComments([])
    expect(open().mount(local).composer.draft?.text).toBe("local")
    expect(open().mount(remote).comments()).toEqual([])
  })
})
