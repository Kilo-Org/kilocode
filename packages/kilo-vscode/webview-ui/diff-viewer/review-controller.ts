import { createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { createAnnotationLifecycle } from "./annotation-lifecycle"
import type { DiffLineAnnotation, AnnotationSide, SelectedLineRange } from "@pierre/diffs"
import type { UiI18nParams } from "@kilocode/kilo-ui/context"
import type { DiffHandle } from "@kilocode/kilo-ui/pierre"
import type { VirtualizerHandle } from "virtua/solid"
import type { PRComment } from "../agent-manager/pr/pr-types"
import { useLanguage } from "../src/context/language"
import { useBridge } from "../agent-manager/v2/vscode"
import type { WorktreeFileDiff } from "../src/types/messages/agent-manager"
import { reviewSelectionText, type ReviewComment } from "./review-comments"
import { locateAnnotations } from "./review-locations"
import {
  buildReviewAnnotation,
  reviewComposerEdit,
  sendReviewComments,
  labels,
  type AnnotationMeta,
  type CommentFormMount,
} from "./review-annotations"
import { keepsNativeFocus, reviewFocus } from "./review-setup"
import { createRemoteCommentController, createRemoteFocus, type DiffAnnotationMeta } from "./remote-comment-renderer"
import { createReviewOpenState } from "./review-state"
import { createReviewScrollPreserver } from "./review-scroll"
import { createDiffRows } from "./diff-state"
import { createDiffRequests } from "./diff-requests"
import { postAllGithub, type CommentsGithub } from "./comments-github"
import { treeOrder } from "./file-tree-utils"
import { isDiffExpandable, shouldVirtualizeDiff } from "./diff-open-policy"
import { isMarkdownFile } from "./MarkdownDiffView"
import { createReactionController } from "../agent-manager/pr/pr-comment-state"
import type { PRTarget } from "../../src/shared/pr-comment-actions"
import type { SourceReview } from "./review-storage"

type Props = {
  diffs: Accessor<WorktreeFileDiff[]>
  rows: Accessor<WorktreeFileDiff[]>
  source: SourceReview
  preserveScroll: (run: () => void) => void
  focus: () => void
  label: (key: string, params?: UiI18nParams) => string
  activeTerminalId: Accessor<string | undefined>
  canComment?: Accessor<boolean>
  onSendClick?: () => void
  onSendAll?: () => void
  commentForm: CommentFormMount
  commentsGithub: CommentsGithub
  active: Accessor<boolean>
}

export function createReviewController(props: Props) {
  const lifecycle = createAnnotationLifecycle()
  onCleanup(lifecycle.clear)
  const [preferredDestination, setPreferredDestination] = createSignal<"local" | "github">("local")
  const canComment = props.canComment ?? (() => true)
  const composer = props.source.composer
  const editing = () => reviewComposerEdit(composer)
  let nextId = 0

  const commentsByFile = createMemo(() => {
    const map = new Map<string, ReviewComment[]>()
    for (const comment of props.source.comments()) {
      const list = map.get(comment.file) ?? []
      list.push(comment)
      map.set(comment.file, list)
    }
    return map
  })

  const pinned = createMemo(() => {
    const files = [composer.draft?.file, composer.edit?.file]
    return props.rows().flatMap((diff, index) => (files.includes(diff.file) ? [index] : []))
  })

  const cancelDraft = () => {
    props.preserveScroll(() => {
      composer.draft = null
    })
    props.focus()
  }

  const addComment = (file: string, side: AnnotationSide, line: number, text: string, selectedText: string) => {
    props.preserveScroll(() => {
      const id = `c-${++nextId}-${Date.now()}`
      props.source.setComments([...props.source.comments(), { id, file, side, line, comment: text, selectedText }])
      composer.draft = null
    })
    props.focus()
  }

  const sendComment = (file: string, side: AnnotationSide, line: number, text: string, selectedText: string) => {
    const comment = { id: `c-${++nextId}-${Date.now()}`, file, side, line, comment: text, selectedText }
    if (!sendReviewComments([comment], props.activeTerminalId())) return false
    props.preserveScroll(() => {
      composer.draft = null
    })
    props.onSendClick?.()
    props.focus()
    return true
  }

  const updateComment = (id: string, text: string) => {
    props.preserveScroll(() => {
      const current = props.source.comments()
      const original = composer.edit?.comment
      // Older records may contain only an edit, with no saved comment. Recover
      // that text as a new local comment only when the user explicitly saves.
      if (original?.id === id && !current.some((comment) => comment.id === id))
        props.source.setComments([...current, { ...original, id: crypto.randomUUID(), comment: text }])
      else
        props.source.setComments(
          current.map((comment) => (comment.id === id ? { ...comment, comment: text } : comment)),
        )
      composer.edit = null
    })
    props.focus()
  }

  const deleteComment = (id: string) => {
    props.preserveScroll(() => {
      props.source.setComments(props.source.comments().filter((comment) => comment.id !== id))
      if (editing() === id) composer.edit = null
    })
    props.focus()
  }

  const setEditState = (id: string | null) => {
    if (id && (editing() || props.source.sending())) return
    const comment = props.source.comments().find((item) => item.id === id)
    props.preserveScroll(() => {
      composer.edit = comment
        ? { type: "comment", file: comment.file, line: comment.line, side: comment.side, editing: true, comment }
        : null
    })
    if (id === null) props.focus()
  }

  // Saved annotation buttons are native DOM; rebuild them when their disabled state changes.
  const saved = createMemo(
    on([props.source.comments, editing, props.source.sending], ([comments]) =>
      comments.map(
        (comment): AnnotationMeta => ({
          type: "comment",
          comment,
          file: comment.file,
          side: comment.side,
          line: comment.line,
        }),
      ),
    ),
  )
  const annotations = createMemo(() => {
    if (!props.active()) return locateAnnotations([], [])
    const list = saved().filter((meta) => meta.comment!.id !== editing())
    if (composer.edit) list.push(composer.edit)
    if (composer.draft) list.push(composer.draft)
    return locateAnnotations(list, props.diffs())
  })

  const annotationsForFile = (file: string) => annotations().inline.get(file) ?? []

  const buildAnnotation = (annotation: DiffLineAnnotation<AnnotationMeta>): HTMLElement | undefined => {
    return buildReviewAnnotation(annotation, {
      changed: composer.changed,
      track: lifecycle.track,
      diffs: props.diffs(),
      editing: editing(),
      sending: props.source.sending(),
      setEditing: setEditState,
      addComment,
      sendComment,
      updateComment,
      deleteComment,
      cancelDraft,
      completeRemoteDraft: (meta) => {
        if (composer.draft === meta) composer.draft = null
      },
      onDestination: setPreferredDestination,
      mount: props.commentForm,
      labels: labels(props.label),
      activeTerminalId: props.activeTerminalId,
    })
  }

  const handleGutterClick = (file: string, range: SelectedLineRange) => {
    if (!canComment() || composer.draft) return
    const side: AnnotationSide = range.side === "deletions" ? "deletions" : "additions"
    const destination = preferredDestination()
    props.preserveScroll(() => {
      const line = Math.min(range.start, range.end)
      const endLine = Math.max(range.start, range.end)
      const diff = props.diffs().find((item) => item.file === file)
      const selectedText = diff && reviewSelectionText(diff, side, line, endLine)
      composer.draft = { type: "draft", comment: null, file, side, line, endLine, destination, selectedText }
    })
  }

  const sendAllToChat = () => {
    const comments = props.source.comments()
    if (comments.length === 0 || editing() || props.source.sending()) return
    if (!sendReviewComments(comments, props.activeTerminalId())) return
    props.preserveScroll(() => props.source.setComments([]))
    props.onSendAll?.()
  }

  const [sendAllError, setSendAllError] = createSignal<string>()

  const githubComments = () => {
    const github = props.commentsGithub
    return props.source.comments().filter((comment) => {
      const context = github.resolve(comment)
      return !!context && !context.closed
    })
  }

  const sendAllGithubCount = () => githubComments().length
  const sendAllGithubAvailable = () => sendAllGithubCount() > 0

  const sendAllToGithub = async () => {
    const github = props.commentsGithub
    if (props.source.sending() || editing()) return
    const pending = githubComments()
    if (pending.length === 0) return
    const release = props.source.hold()
    props.source.setSending(true)
    props.onSendClick?.()
    setSendAllError(undefined)
    const { posted, failure } = await postAllGithub(pending, github)
    if (posted.length > 0) {
      const sent = new Map(posted.map((comment) => [comment.id, comment.comment]))
      props.preserveScroll(() =>
        props.source.setComments(props.source.comments().filter((comment) => sent.get(comment.id) !== comment.comment)),
      )
    }
    props.source.setSending(false)
    release()
    if (failure !== undefined || posted.length < pending.length) {
      setSendAllError(
        props.label("agentManager.review.sendAllToGithubFailed", {
          error: failure || props.label("common.requestFailed"),
        }),
      )
    }
  }

  const sendAllClick = () => {
    props.onSendClick?.()
    sendAllToChat()
  }

  return {
    pinned,
    outside: () => annotations().outside,
    commentsByFile,
    annotationsForFile,
    buildAnnotation,
    cancelDraft,
    addComment,
    sendComment,
    updateComment,
    deleteComment,
    setEditState,
    handleGutterClick,
    sendAllToChat,
    sendAllToGithub,
    sendAllClick,
    sendAllGithubCount,
    sendAllGithubAvailable,
    sendAllPending: props.source.sending,
    sendAllError,
  }
}

export interface ReviewViewProps {
  diffs: WorktreeFileDiff[]
  loadingFiles?: Set<string>
  source: SourceReview
  sessionKey?: string
  active?: boolean
  activeTerminalId?: string
  onSendClick?: () => void
  onSendAll?: () => void
  remoteComments?: PRComment[]
  /** Stable checkout identity when the PR project ID is a temporary host token. */
  replyScope?: string
  projectId?: string
  worktreeId?: string
  remoteTarget?: (comment: PRComment) => PRTarget | undefined
  applySuggestions?: boolean
  focusedComment?: { id: string; file: string }
  markdownRender?: boolean
  onRequestDiff?: (file: string) => void
  onOpenFile?: (file: string, line?: number) => void
  /** Opens a Markdown file in the Documents panel instead of the editor. */
  onOpenDocument?: (file: string) => void
  canComment?: boolean
  canPublish?: boolean
}

export function createReviewView(
  props: ReviewViewProps,
  root: Accessor<HTMLDivElement | undefined>,
  source: Accessor<WorktreeFileDiff[]>,
  forms: { mount: CommentFormMount; github: CommentsGithub },
) {
  const { t } = useLanguage()
  const vscode = useBridge()
  const state = createReviewOpenState(source, () => props.sessionKey)
  const { open, setOpen } = state
  const sorted = createMemo(() => treeOrder(source()))
  const rows = createDiffRows(sorted, () => props.sessionKey)
  const remote = createRemoteCommentController({
    key: () => props.sessionKey,
    replyScope: () => props.replyScope,
    comments: () => props.remoteComments,
    target: (comment) => props.remoteTarget?.(comment),
    applySuggestions: () => props.applySuggestions !== false,
    diffs: rows,
    active: () => true,
    activeTerminalId: () => props.activeTerminalId,
    onSendClick: props.onSendClick,
    onOpenFile: props.onOpenFile,
    onOpenUrl: (url) => vscode.postMessage({ type: "open", url }),
    reactions: createReactionController({
      worktree: () => props.worktreeId,
      project: () => props.projectId,
      post: vscode.postMessage,
      onMessage: (handler) =>
        vscode.onMessage((message) => {
          if (message.type === "agentManager.commentReactionResult") handler(message)
        }),
      fail: (error) => t("agentManager.pr.comment.reactionFailed", { error: error || t("common.requestFailed") }),
    }),
  })
  const [scroller, setScroller] = createSignal<HTMLDivElement>()
  const [virtualizer, setVirtualizer] = createSignal<VirtualizerHandle>()
  const [focused, setFocused] = createSignal<string>()
  const focus = createRemoteFocus(root, setFocused, { root: scroller, to: (offset) => virtualizer()?.scrollTo(offset) })
  const focusViewport = () => (scroller() ? reviewFocus(scroller) : reviewFocus(root))
  const handles = new Map<string, DiffHandle>()
  const reveal = (file: string) => {
    const diff = source().find((item) => item.file === file)
    if (!diff || (props.markdownRender && isMarkdownFile(file)) || !shouldVirtualizeDiff(diff)) return true
    const target = props.focusedComment
    const anchor = target
      ? remote
          .map()
          .anchors.get(file)
          ?.find((item) => item.comments.some((comment) => comment.threadId === target.id))
      : undefined
    return anchor ? (handles.get(file)?.scrollToLine(anchor.line, anchor.side) ?? false) : false
  }
  const register = (file: string, handle: DiffHandle | undefined) => {
    if (!handle) return void handles.delete(file)
    handles.set(file, handle)
    if (focused() === file) reveal(file)
  }
  const comments = props.source.comments
  const review = createReviewController({
    diffs: source,
    rows,
    source: props.source,
    preserveScroll: createReviewScrollPreserver(rows, virtualizer),
    focus: focusViewport,
    label: t,
    activeTerminalId: () => props.activeTerminalId,
    canComment: () => props.canComment !== false,
    active: () => props.active !== false,
    onSendClick: props.onSendClick,
    onSendAll: props.onSendAll,
    commentForm: forms.mount,
    commentsGithub: forms.github,
  })
  const pinned = createMemo(() => {
    const keep = new Set(review.pinned())
    const target = focused()
    return rows().flatMap((diff, index) => (keep.has(index) || diff.file === target ? [index] : []))
  })
  const render = (annotation: DiffLineAnnotation<DiffAnnotationMeta>): HTMLElement | undefined => {
    if (annotation.metadata?.type === "remote") return remote.render(annotation.metadata)
    return review.buildAnnotation(annotation as DiffLineAnnotation<AnnotationMeta>)
  }
  const request = createDiffRequests({
    key: () => props.sessionKey,
    diffs: source,
    open,
    loading: () => props.loadingFiles,
    send: () => (props.active === false ? undefined : props.onRequestDiff),
    eager: false,
  })
  createEffect(
    on(
      () => [props.focusedComment, props.active, props.sessionKey, virtualizer()] as const,
      ([target]) => {
        if (!target || props.active === false) return focus.stop()
        focus.request(
          target.id,
          target.file,
          () => {
            remote.open(target.id)
            const diff = props.diffs.find((item) => item.file === target.file)
            if (!diff) return
            if (isDiffExpandable(diff) && !open().includes(target.file)) setOpen((prev) => [...prev, target.file])
            const index = rows().findIndex((item) => item.file === target.file)
            if (index >= 0) virtualizer()?.scrollToIndex(index, { offset: -8, smooth: false })
            request(diff)
          },
          () => remote.location(target.file, target.id),
          () => reveal(target.file),
        )
      },
    ),
  )
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.key !== "Enter" || !(event.metaKey || event.ctrlKey))
      return
    if (event.composedPath().some(keepsNativeFocus) || props.canComment === false || !comments().length) return
    event.preventDefault()
    event.stopPropagation()
    review.sendAllToChat()
  }
  return {
    open,
    setOpen,
    rows,
    remote,
    register,
    scroller,
    setScroller,
    virtualizer,
    setVirtualizer,
    comments,
    review,
    pinned,
    render,
    request,
    handleKeyDown,
    commentsByFile: review.commentsByFile,
    handleGutterClick: review.handleGutterClick,
    sendAllClick: review.sendAllClick,
    sendAllToGithub: review.sendAllToGithub,
    sendAllGithubCount: review.sendAllGithubCount,
    sendAllGithubAvailable: review.sendAllGithubAvailable,
    sendAllPending: review.sendAllPending,
    sendAllError: review.sendAllError,
  }
}
