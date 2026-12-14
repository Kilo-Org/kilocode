import { describe, expect, it } from "bun:test"
import { Storage } from "happy-dom"
import { createRoot } from "solid-js"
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
  it("salvages valid legacy records, drops corrupt editors and only writes the editor on input", () => {
    const storage = new Storage()
    const key = "kilo.inline-review.v1:scope"
    storage.setItem(
      key,
      JSON.stringify({ comments: [null, comment, {}], composer: { draft, edit: { type: "comment" } } }),
    )
    const source = createReviewSources(undefined, storage).mount("scope")
    expect(source.comments()).toEqual([comment])
    expect(source.composer.edit).toBeNull()
    expect(source.composer.draft).toEqual(draft)
    expect(JSON.parse(storage.getItem(key)!)).toEqual({ comments: [comment] })
    storage.setItem(key, '"untouched sentinel"')
    source.composer.draft!.text = "still typing"
    source.composer.changed()
    expect(storage.getItem(key)).toBe('"untouched sentinel"')
    expect(JSON.parse(storage.getItem(key + ":editor")!).draft.text).toBe("still typing")
    storage.setItem(key + ":editor", JSON.stringify({ draft: { ...draft, side: null }, edit: [] }))
    const clean = createReviewSources(undefined, storage).mount("scope")
    expect(clean.comments()).toEqual([])
    expect(clean.composer.draft).toBeNull()
    expect(storage.length).toBe(0)
  })

  it("keeps the draft and its diff revision when storage is full and releases the revision after a successful retry", () => {
    let full = true
    const storage = new Storage()
    const write = storage.setItem
    Object.defineProperty(storage, "setItem", {
      value(key: string, value: string) {
        if (full) throw new Error("Quota exceeded")
        write(key, value)
      },
    })
    const sources = createReviewSources(undefined, storage)
    const view = createRoot((close) => ({ close, source: sources.mount("full") }))
    const revision = { file: draft.file, before: "removed lines", after: "", additions: 0, deletions: 1 }
    view.source.diffs([revision])
    view.source.composer.draft = { ...draft, line: 1, endLine: 1, selectedText: revision.before }
    view.close()
    expect(sources.get("full")?.writeError()).toBe("Quota exceeded")
    const next = createRoot((close) => ({ close, source: sources.mount("full") }))
    expect(next.source.composer.draft?.text).toBe(draft.text)
    expect(next.source.diffs([])).toEqual([revision])
    full = false
    next.source.composer.changed()
    expect(next.source.writeError()).toBeUndefined()
    next.close()
    expect(sources.get("full")).toBeUndefined()
    expect(next.source.diffs([])).toEqual([])
    expect(sources.mount("full").composer.draft?.text).toBe(draft.text)
  })

  it("holds the original source for a late reply, then releases it after the last view and send close", () => {
    const sources = createReviewSources(undefined, new Storage())
    const view = createRoot((close) => ({ close, source: sources.mount("a") }))
    const finish = view.source.hold()
    view.source.composer.draft = { ...draft }
    view.close()
    const returned = createRoot((close) => ({ close, source: sources.mount("a") }))
    expect(returned.source).toBe(view.source)
    view.source.composer.draft = null
    finish()
    expect(returned.source.composer.draft).toBeNull()
    returned.close()
    expect(sources.get("a")).toBeUndefined()
  })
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
