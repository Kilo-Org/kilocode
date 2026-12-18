import type { AnnotationSide, DiffLineAnnotation } from "@pierre/diffs"
import { createSignal, untrack } from "solid-js"
import type { ReviewCommentEntry, WorktreeFileDiff } from "../src/types/messages/agent-manager"
import { createReviewedDiffRetention } from "./diff-state"
import { extractLines, formatReviewCommentsMarkdown, type ReviewComment } from "./review-comments"

// The translation parameters of the kilo-ui i18n context, declared here so the host tests can load this module.
type UiI18nParams = Record<string, string | number | boolean>

export interface AnnotationLabels {
  commentOnLine: (line: number) => string
  editCommentOnLine: (line: number) => string
  placeholder: string
  cancel: string
  comment: string
  send: string
  save: string
  sendToChat: string
  edit: string
  delete: string
}

export interface CommentFormActions {
  body: string
  onBodyChange: (body: string) => void
  onSave: (body: string, selectedText: string) => void
  onSend: (body: string, selectedText: string) => boolean
  onGithubSuccess: () => void
  onCancel: () => void
  onDestination: (value: "local" | "github") => void
}

export type CommentFormMount = (
  host: HTMLElement,
  meta: AnnotationMeta,
  actions: CommentFormActions,
) => (() => void) | undefined

export function labels(t: (key: string, params?: UiI18nParams) => string): AnnotationLabels {
  return {
    commentOnLine: (line) => t("agentManager.review.commentOnLine", { line }),
    editCommentOnLine: (line) => t("agentManager.review.editCommentOnLine", { line }),
    placeholder: t("agentManager.review.commentPlaceholder"),
    cancel: t("common.cancel"),
    comment: t("agentManager.review.commentAction"),
    send: t("prompt.action.send"),
    save: t("common.save"),
    sendToChat: t("agentManager.review.sendToChat"),
    edit: t("common.edit"),
    delete: t("common.delete"),
  }
}

// A draft is the active unsaved inline comment composer opened from the gutter.
// It becomes a normal comment only after the user submits the textarea.
export interface AnnotationMeta {
  type: "comment" | "draft"
  comment: ReviewComment | null
  file: string
  side: AnnotationSide
  line: number
  endLine?: number
  editing?: boolean
  text?: string
  selectedText?: string
  destination?: "local" | "github"
}

export type ReviewDraft = Pick<AnnotationMeta, "file" | "side" | "line" | "endLine">

export interface ReviewComposerState {
  draft: AnnotationMeta | null
  edit: AnnotationMeta | null
}

export interface ReviewComposer extends ReviewComposerState {
  /** Persist an in-place input change without rebuilding the annotation DOM. */
  changed: () => void
  /** The revision a pending comment or draft was written against. */
  retain: (live: WorktreeFileDiff[], files: Set<string>) => WorktreeFileDiff[]
  /** Stop retaining a reverted file until live data drops it. */
  release: (file: string) => void
  /** Forget retained revisions after an explicit source change. */
  reset: () => void
}

export function createReviewComposer(
  initial?: ReviewComposerState,
  save?: (value: ReviewComposerState) => void,
): ReviewComposer {
  const [draft, setDraft] = createSignal(initial?.draft ?? null)
  const [edit, setEdit] = createSignal(initial?.edit ?? null)
  const retention = createReviewedDiffRetention()
  const changed = () => untrack(() => save?.({ draft: draft(), edit: edit() }))
  return {
    get draft() {
      return draft()
    },
    set draft(value) {
      setDraft(value)
      changed()
    },
    get edit() {
      return edit()
    },
    set edit(value) {
      setEdit(value)
      changed()
    },
    changed,
    retain: (live, files) => retention.retain("review", live, files),
    release: (file) => retention.release("review", file),
    reset: () => retention.clear("review"),
  }
}

export function clearReviewComposer(composer: ReviewComposer): void {
  composer.draft = null
  composer.edit = null
  composer.reset()
}

export function reviewComposerDraft(composer: ReviewComposer): ReviewDraft | null {
  const draft = composer.draft
  if (!draft || draft.type !== "draft") return null
  return { file: draft.file, side: draft.side, line: draft.line, endLine: draft.endLine }
}

export function reviewComposerEdit(composer: ReviewComposer): string | null {
  const edit = composer.edit
  if (!edit || edit.type !== "comment") return null
  return edit.comment?.id ?? null
}

interface AnnotationHandlers {
  changed?: () => void
  track?: (meta: AnnotationMeta, host: HTMLElement, dispose: () => void) => void
  diffs: WorktreeFileDiff[]
  editing: string | null
  sending?: boolean
  setEditing: (id: string | null) => void
  addComment: (file: string, side: AnnotationSide, line: number, text: string, selectedText: string) => void
  sendComment: (file: string, side: AnnotationSide, line: number, text: string, selectedText: string) => boolean
  updateComment: (id: string, text: string) => void
  deleteComment: (id: string) => void
  cancelDraft: () => void
  completeRemoteDraft?: (meta: AnnotationMeta) => void
  /** Remember the destination so the next comment keeps the same choice. */
  onDestination?: (value: "local" | "github") => void
  mount?: CommentFormMount
  labels: AnnotationLabels
  activeTerminalId: () => string | undefined
}

// Annotation nodes are disposable (Pierre may replace them during a refresh).
const selections = new WeakMap<
  AnnotationMeta,
  { start: number; end: number; direction: "forward" | "backward" | "none" }
>()

function focusWhenConnected(el: HTMLTextAreaElement, meta: AnnotationMeta): () => void {
  const focus = () => {
    const position = selections.get(meta)
    el.focus({ preventScroll: true })
    if (position) el.setSelectionRange(position.start, position.end, position.direction)
  }
  const remember = () => {
    selections.set(meta, { start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection })
  }
  el.addEventListener("input", remember)
  el.addEventListener("select", remember)
  el.addEventListener("keyup", remember)
  el.addEventListener("pointerup", remember)
  if (el.isConnected) {
    focus()
    return () => {}
  }
  let attempts = 0
  let frame = 0
  const tick = () => {
    if (el.isConnected) {
      focus()
      return
    }
    attempts += 1
    if (attempts < 20) frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
  return () => cancelAnimationFrame(frame)
}

// Keep composer text off the disposable annotation DOM without making each keystroke reactive.
function trackText(meta: AnnotationMeta, textarea: HTMLTextAreaElement, changed?: () => void, fallback = ""): void {
  textarea.value = meta.text ?? fallback
  textarea.addEventListener("input", () => {
    meta.text = textarea.value
    changed?.()
  })
}

function makeIcon(pathData: string): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("width", "14")
  svg.setAttribute("height", "14")
  svg.setAttribute("viewBox", "0 0 16 16")
  svg.setAttribute("fill", "currentColor")
  const path = document.createElementNS(ns, "path")
  path.setAttribute("d", pathData)
  svg.appendChild(path)
  return svg
}

function makeActionButton(title: string, icon: SVGSVGElement, action: () => void, disabled = false): HTMLButtonElement {
  const button = document.createElement("button")
  button.className = "am-annotation-icon-btn"
  button.title = title
  button.disabled = disabled
  button.appendChild(icon)
  button.addEventListener("click", (event) => {
    event.stopPropagation()
    action()
  })
  return button
}

/** Browser event that hands review comments to the prompt composer or a terminal of the panel. */
export const APPEND_REVIEW_COMMENTS = "agentManager.appendReviewComments"

export interface AppendReviewCommentsDetail {
  comments: ReviewCommentEntry[]
  autoSend: boolean
  targetTerminalId?: string
  /** Set by the consumer that took the batch, so exactly one consumer appends it. */
  handled?: boolean
}

export function sendReviewComments(comments: ReviewCommentEntry[], activeTerminalId?: string): boolean {
  const detail: AppendReviewCommentsDetail = { comments, autoSend: true, targetTerminalId: activeTerminalId }
  window.dispatchEvent(new CustomEvent<AppendReviewCommentsDetail>(APPEND_REVIEW_COMMENTS, { detail }))
  return detail.handled === true
}

/**
 * Prompt composer side of the handoff. It takes only batches with no terminal
 * target, so a targeted send never reaches the composer as well.
 */
export function takeReviewCommentsForPromptBatch(
  detail: AppendReviewCommentsDetail | undefined,
): ReviewCommentEntry[] | undefined {
  if (!detail || detail.handled || detail.targetTerminalId) return undefined
  if (detail.comments.length === 0) return undefined
  detail.handled = true
  return detail.comments
}

/** The same handoff as markdown text, for a composer that has no review-comment chips. */
export function takeReviewCommentsForPrompt(detail: AppendReviewCommentsDetail | undefined): string | undefined {
  const comments = takeReviewCommentsForPromptBatch(detail)
  return comments ? formatReviewCommentsMarkdown(comments) : undefined
}

/** Terminal side of the handoff. It takes only the batch addressed to `terminalId`. */
export function takeReviewCommentsForTerminal(
  detail: AppendReviewCommentsDetail | undefined,
  terminalId: string,
): string | undefined {
  if (!detail || detail.handled || detail.targetTerminalId !== terminalId) return undefined
  if (detail.comments.length === 0) return undefined
  detail.handled = true
  return `${formatReviewCommentsMarkdown(detail.comments)}\n`
}

export function buildFileAnnotations(
  file: string,
  fileComments: ReviewComment[],
  edit: string | null,
  draft: ReviewDraft | null,
  draftMeta: AnnotationMeta | null,
  editMeta: AnnotationMeta | null,
): {
  annotations: DiffLineAnnotation<AnnotationMeta>[]
  draftMeta: AnnotationMeta | null
  editMeta: AnnotationMeta | null
} {
  if (!edit) editMeta = null
  const result: DiffLineAnnotation<AnnotationMeta>[] = fileComments.map((c) => {
    if (c.id !== edit) {
      return {
        side: c.side,
        lineNumber: c.line,
        metadata: {
          type: "comment" as const,
          comment: c,
          file: c.file,
          side: c.side,
          line: c.line,
        },
      }
    }
    if (
      !editMeta ||
      editMeta.comment?.id !== c.id ||
      editMeta.file !== c.file ||
      editMeta.side !== c.side ||
      editMeta.line !== c.line
    ) {
      editMeta = {
        type: "comment",
        comment: c,
        file: c.file,
        side: c.side,
        line: c.line,
        editing: true,
      }
    }
    editMeta.comment = c
    return { side: c.side, lineNumber: c.line, metadata: editMeta }
  })

  if (draft && draft.file === file) {
    if (
      !draftMeta ||
      draftMeta.file !== draft.file ||
      draftMeta.side !== draft.side ||
      draftMeta.line !== draft.line ||
      draftMeta.endLine !== draft.endLine
    ) {
      draftMeta = {
        type: "draft",
        comment: null,
        file: draft.file,
        side: draft.side,
        line: draft.line,
        endLine: draft.endLine,
      }
    }
    result.push({ side: draft.side, lineNumber: draft.line, metadata: draftMeta })
  }
  return { annotations: result, draftMeta, editMeta }
}

export function buildReviewAnnotation(
  annotation: DiffLineAnnotation<AnnotationMeta>,
  handlers: AnnotationHandlers,
): HTMLElement | undefined {
  const meta = annotation.metadata
  if (!meta) return undefined

  const wrapper = document.createElement("div")

  if (meta.type === "draft") {
    wrapper.className = "am-annotation am-annotation-draft"

    if (handlers.mount) {
      wrapper.dataset.mounted = "true"
      const header = document.createElement("div")
      header.className = "am-annotation-header"
      header.textContent = handlers.labels.commentOnLine(meta.line)
      wrapper.appendChild(header)
      const host = document.createElement("div")
      host.className = "am-annotation-form"
      wrapper.appendChild(host)

      let dispose: (() => void) | undefined
      let unfocus: (() => void) | undefined

      // Keep focus attached to the mounted form's editor.
      const afterMount = () => {
        const field = host.querySelector<HTMLTextAreaElement>("textarea")
        if (!field) return
        unfocus?.()
        unfocus = focusWhenConnected(field, meta)
      }

      dispose = handlers.mount(host, meta, {
        body: meta.text ?? "",
        onBodyChange: (body) => {
          meta.text = body
          handlers.changed?.()
        },
        onSave: (body, selected) => handlers.addComment(meta.file, meta.side, meta.line, body.trim(), selected),
        onSend: (body, selected) => handlers.sendComment(meta.file, meta.side, meta.line, body.trim(), selected),
        onGithubSuccess: () => handlers.completeRemoteDraft?.(meta),
        onCancel: handlers.cancelDraft,
        onDestination: (value) => {
          meta.destination = value
          handlers.changed?.()
          handlers.onDestination?.(value)
        },
      })
      afterMount()

      handlers.track?.(meta, wrapper, () => {
        unfocus?.()
        dispose?.()
        dispose = undefined
      })
      return wrapper
    }

    // Fallback native composer for surfaces without a mounted form (for example the document panel).
    const header = document.createElement("div")
    header.className = "am-annotation-header"
    header.textContent = handlers.labels.commentOnLine(meta.line)

    const textarea = document.createElement("textarea")
    textarea.className = "am-annotation-textarea"
    textarea.rows = 3
    textarea.placeholder = handlers.labels.placeholder
    trackText(meta, textarea, handlers.changed)

    const actions = document.createElement("div")
    actions.className = "am-annotation-actions"

    const cancelButton = document.createElement("button")
    cancelButton.className = "am-annotation-btn"
    cancelButton.textContent = handlers.labels.cancel

    const submitButton = document.createElement("button")
    submitButton.className = "am-annotation-btn am-annotation-btn-submit"
    submitButton.textContent = handlers.labels.comment

    const sendButton = document.createElement("button")
    sendButton.className = "am-annotation-btn am-annotation-btn-submit"
    sendButton.textContent = handlers.labels.send
    sendButton.title = handlers.labels.sendToChat

    const update = () => {
      const disabled = textarea.value.trim().length === 0
      submitButton.disabled = disabled
      sendButton.disabled = disabled
    }

    actions.appendChild(cancelButton)
    actions.appendChild(submitButton)
    actions.appendChild(sendButton)
    wrapper.appendChild(header)
    wrapper.appendChild(textarea)
    wrapper.appendChild(actions)

    focusWhenConnected(textarea, meta)
    update()

    const submit = () => {
      const text = textarea.value.trim()
      if (!text) return
      const diff = handlers.diffs.find((item) => item.file === meta.file)
      const content = meta.side === "deletions" ? (diff?.before ?? "") : (diff?.after ?? "")
      const selected = extractLines(content, meta.line, meta.endLine ?? meta.line)
      handlers.addComment(meta.file, meta.side, meta.line, text, selected)
    }

    const send = () => {
      const text = textarea.value.trim()
      if (!text) return
      const diff = handlers.diffs.find((item) => item.file === meta.file)
      const content = meta.side === "deletions" ? (diff?.before ?? "") : (diff?.after ?? "")
      const selected = extractLines(content, meta.line, meta.endLine ?? meta.line)
      handlers.sendComment(meta.file, meta.side, meta.line, text, selected)
    }

    cancelButton.addEventListener("click", (event) => {
      event.stopPropagation()
      handlers.cancelDraft()
    })

    submitButton.addEventListener("click", (event) => {
      event.stopPropagation()
      submit()
    })

    sendButton.addEventListener("click", (event) => {
      event.stopPropagation()
      send()
    })

    textarea.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === "Escape") {
        event.preventDefault()
        handlers.cancelDraft()
        return
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault()
        event.stopPropagation()
        submit()
      }
    })
    textarea.addEventListener("input", update)

    return wrapper
  }

  return buildSavedAnnotation(meta, handlers)
}

function buildSavedAnnotation(meta: AnnotationMeta, handlers: AnnotationHandlers): HTMLElement {
  const wrapper = document.createElement("div")
  const comment = meta.comment!
  if (meta.editing) {
    wrapper.className = "am-annotation am-annotation-draft"

    const header = document.createElement("div")
    header.className = "am-annotation-header"
    header.textContent = handlers.labels.editCommentOnLine(comment.line)

    const textarea = document.createElement("textarea")
    textarea.className = "am-annotation-textarea"
    textarea.rows = 3
    trackText(meta, textarea, handlers.changed, comment.comment)

    const actions = document.createElement("div")
    actions.className = "am-annotation-actions"

    const cancelButton = document.createElement("button")
    cancelButton.className = "am-annotation-btn"
    cancelButton.textContent = handlers.labels.cancel

    const saveButton = document.createElement("button")
    saveButton.className = "am-annotation-btn am-annotation-btn-submit"
    saveButton.textContent = handlers.labels.save

    actions.appendChild(cancelButton)
    actions.appendChild(saveButton)
    wrapper.appendChild(header)
    wrapper.appendChild(textarea)
    wrapper.appendChild(actions)

    focusWhenConnected(textarea, meta)

    cancelButton.addEventListener("click", (event) => {
      event.stopPropagation()
      handlers.setEditing(null)
    })

    const save = () => {
      const text = textarea.value.trim()
      if (!text) return
      handlers.updateComment(comment.id, text)
    }

    saveButton.addEventListener("click", (event) => {
      event.stopPropagation()
      save()
    })

    textarea.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === "Escape") {
        event.preventDefault()
        handlers.setEditing(null)
        return
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault()
        event.stopPropagation()
        save()
      }
    })

    return wrapper
  }

  wrapper.className = "am-annotation"

  const body = document.createElement("div")
  body.className = "am-annotation-comment"

  const text = document.createElement("div")
  text.className = "am-annotation-comment-text"
  text.textContent = comment.comment
  body.appendChild(text)

  const actions = document.createElement("div")
  actions.className = "am-annotation-comment-actions"

  actions.appendChild(
    makeActionButton(
      handlers.labels.sendToChat,
      makeIcon("M1 1l14 7-14 7V9l10-1L1 7z"),
      () => {
        if (!sendReviewComments([comment], handlers.activeTerminalId())) return
        handlers.deleteComment(comment.id)
      },
      handlers.sending,
    ),
  )

  actions.appendChild(
    makeActionButton(
      handlers.labels.edit,
      makeIcon("M13.2 1.1l1.7 1.7-1.1 1.1-1.7-1.7zM1 11.5V13.2h1.7l7.8-7.8-1.7-1.7z"),
      () => handlers.setEditing(comment.id),
      !!handlers.editing || handlers.sending,
    ),
  )

  actions.appendChild(
    makeActionButton(
      handlers.labels.delete,
      makeIcon(
        "M8 1a7 7 0 100 14A7 7 0 008 1zm3.1 9.3l-.8.8L8 8.8l-2.3 2.3-.8-.8L7.2 8 4.9 5.7l.8-.8L8 7.2l2.3-2.3.8.8L8.8 8z",
      ),
      () => handlers.deleteComment(comment.id),
      handlers.sending,
    ),
  )

  wrapper.appendChild(body)
  wrapper.appendChild(actions)
  return wrapper
}
