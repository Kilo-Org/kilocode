import { For, Show, createMemo, createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@kilocode/kilo-ui/button"
import { DropdownMenu } from "@kilocode/kilo-ui/dropdown-menu"
import { Icon } from "@kilocode/kilo-ui/icon"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { TextField } from "@kilocode/kilo-ui/text-field"
import { useLanguage } from "../../src/context/language"
import { useBridge } from "../v2/vscode"
import { PRCommentMarkdown } from "./PRCommentMarkdown"
import type { PRCommentRequest, PRTarget } from "../../../src/shared/pr-comment-actions"
import type { AnnotationMeta } from "../../diff-viewer/review-annotations"
import { readPRDraft, writePRDraft, type PRLineDraft } from "./pr-form-storage"
import { reviewRequest } from "./pr-review-request"

interface Draft {
  body: string
  open: boolean
  pending?: string
  error?: string
  unsaved?: boolean
  preview?: boolean
  destination?: "local" | "github"
  sent?: "reply" | "create" | "edit" | "delete" | "line" | "review"
  event?: "APPROVE" | "REQUEST_CHANGES" | "COMMENT"
}

type Props = {
  projectId?: string
  worktreeId: string
  inline?: boolean
  /** Keep this draft's owner alive until an asynchronous submission settles. */
  hold?: () => () => void
} & (
  | (PRTarget & { action: "reply"; threadId: string; draftKey: string })
  | { action: "create"; prNumber: number; prUrl: string }
  | {
      action: "diff"
      annotation: AnnotationMeta
      file: string
      side: "LEFT" | "RIGHT"
      startLine: number
      endLine: number
      selectedText: string
      destination: "local" | "github"
      github?: {
        prNumber: number
        prUrl: string
        snapshotId: string
        closed: boolean
      }
      initialBody?: string
      onBodyChange?: (body: string) => void
      onDestinationChange?: (value: "local" | "github") => void
      onSave: (body: string, selectedText: string) => void
      onSendKilo: (body: string, selectedText: string) => boolean
      onGithubSuccess: () => void
      onCancel: () => void
    }
  | (PRTarget & {
      action: "line"
      snapshotId: string
      anchor: PRLineDraft
      onBodyChange: (body: string) => void
      closed?: boolean
      onCancel: () => void
      onSuccess: () => void
    })
  | (PRTarget & {
      action: "review"
      snapshotId: string
      head: string
      own?: boolean
      closed?: boolean
      blocked?: boolean
      onSuccess: () => void
    })
  | {
      action: "edit"
      draftKey?: string
      prNumber: number
      prUrl: string
      commentId: string
      body: string
      canEdit?: boolean
      canDelete?: boolean
      suggestion?: boolean
      published?: PRTarget
    }
)

// Keep drafts and in-flight replies across thread collapse and panel remounts.
const [drafts, setDrafts] = createStore<Record<string, Draft | undefined>>({})
const blank: Draft = { body: "", open: false }
interface FormDraft {
  readonly state: Draft
  patch: (value: Partial<Draft>) => void
}
const inlineDrafts = new WeakMap<AnnotationMeta | PRLineDraft, FormDraft>()

function formDraft(props: Props): FormDraft {
  if (props.action === "diff" || props.action === "line") {
    // The annotation outlives disposable DOM and PR snapshots. A second draft at
    // the same line still gets its own body, destination and in-flight request.
    const owner = props.action === "diff" ? props.annotation : props.anchor
    const cached = inlineDrafts.get(owner)
    if (cached) return cached
    const body = props.action === "diff" ? (props.initialBody ?? "") : props.anchor.body
    const [state, patch] = createStore<Draft>({ ...blank, body })
    const draft = { state, patch }
    inlineDrafts.set(owner, draft)
    return draft
  }
  return namedDraft(props)
}

function namedDraft(props: Exclude<Props, { action: "diff" | "line" }>): FormDraft {
  const edit = props.action === "edit"
  const storedKey = props.action === "edit" || props.action === "reply" ? props.draftKey : undefined
  const key =
    storedKey ??
    JSON.stringify([
      props.projectId,
      props.worktreeId,
      props.action,
      props.prUrl,
      props.action === "edit" ? props.commentId : undefined,
      props.action === "review" ? props.head : undefined,
    ])
  const body = storedKey ? readPRDraft(storedKey) : null
  // An existing edit entry, even an empty string, represents an open editor.
  const initial = body === null ? blank : { body, open: edit }
  return {
    get state() {
      return drafts[key] ?? initial
    },
    patch: (value) => {
      const body = edit && value.open === false ? null : value.body
      const persisted =
        storedKey && body !== undefined ? { unsaved: !writePRDraft(storedKey, edit ? body : body || null) } : undefined
      setDrafts(key, (prev) => ({ ...(prev ?? initial), ...value, ...persisted }))
    },
  }
}

const decisions = [
  { event: "COMMENT", action: "review-comment", label: "agentManager.pr.review.comment" },
  { event: "APPROVE", action: "review-approve", label: "agentManager.pr.review.approve" },
  { event: "REQUEST_CHANGES", action: "review-request-changes", label: "agentManager.pr.review.requestChanges" },
] as const

// The form supports diff, inline, reply, edit, and review actions in one shared UI.
// eslint-disable-next-line complexity
export function PRCommentForm(props: Props) {
  const { t } = useLanguage()
  const vscode = useBridge()
  let editor: HTMLInputElement | undefined
  // The discriminated union does not narrow inside JSX callbacks, so read the
  // diff-only fields through accessors that keep TypeScript happy.
  const github = () => (props.action === "diff" ? props.github : undefined)
  const draft = createMemo(() => formDraft(props))
  const state = () => draft().state
  const patch = (value: Partial<Draft>, owner = draft()) => owner.patch(value)
  const destination = () => {
    if (props.action !== "diff") return "local" as const
    return state().destination ?? props.destination
  }
  const [collapsed, setCollapsed] = createSignal<FormDraft>()
  const compact = () => props.action === "reply" || props.action === "create"
  const cancellable = () => props.action === "edit" || props.action === "diff" || compact()
  const expanded = () =>
    !!state().pending || state().open || (collapsed() !== draft() && !!(state().body || state().error))
  const placeholder = () =>
    t(props.action === "reply" ? "agentManager.pr.comment.replyPlaceholder" : "agentManager.pr.comment.placeholder")
  const label = () =>
    props.action === "reply"
      ? t("agentManager.pr.comment.reply")
      : props.action === "review"
        ? t("agentManager.pr.review.summary")
        : props.action === "create" || props.action === "line" || props.action === "diff"
          ? t("agentManager.pr.comment.add")
          : t("common.edit")
  const ready = () =>
    !state().pending &&
    (props.action !== "line" || !props.closed) &&
    (props.action !== "review" ||
      (!props.closed && !props.blocked && (!props.own || !state().event || state().event === "COMMENT"))) &&
    (!!state().body.trim() || (props.action === "review" && state().event === "APPROVE"))
  const suggestion = () =>
    props.action === "reply" ||
    (props.action === "edit" && props.suggestion) ||
    (props.action === "line" && props.anchor.side === "RIGHT")
  const published = () =>
    props.action === "edit" && props.published ? { ...props.published, commentId: props.commentId } : undefined
  const own = () => props.action === "review" && props.own

  function suggest() {
    if (!editor || state().pending) return
    const body = editor.value
    const start = editor.selectionStart ?? body.length
    const end = editor.selectionEnd ?? start
    const code = props.action === "line" ? props.anchor.source : body.slice(start, end)
    const fence = "`".repeat(Math.max(3, ...Array.from(code.matchAll(/`+/g), (match) => match[0].length + 1)))
    const before = body.slice(0, start)
    const after = body.slice(end)
    const prefix = `${before && !before.endsWith("\n") ? "\n" : ""}${fence}suggestion\n`
    const suffix = `${code.endsWith("\n") ? "" : "\n"}${fence}${after.startsWith("\n") ? "" : "\n"}`
    const next = before + prefix + code + suffix + after
    patch({ body: next, preview: false, sent: undefined })
    if (props.action === "line") props.onBodyChange(next)
    editor.focus()
    editor.setSelectionRange(start + prefix.length, start + prefix.length + code.length)
  }

  function open() {
    if (state().pending) return
    patch({
      open: true,
      sent: undefined,
      preview: false,
      ...(props.action === "edit" && (props.draftKey || state() === blank || state().sent) ? { body: props.body } : {}),
    })
    queueMicrotask(() => editor?.focus())
  }

  function cancel() {
    if (state().pending) return
    if (props.action === "diff") {
      patch({ body: "", error: undefined, preview: false, sent: undefined })
      props.onCancel()
      return
    }
    if (props.action === "edit" && props.draftKey) {
      patch({ open: false, body: "", error: undefined, preview: false })
      return
    }
    setCollapsed(draft())
    patch({ open: false })
  }

  function sendKilo() {
    if (props.action !== "diff" || !ready()) return
    const id = draft()
    if (props.onSendKilo(state().body, props.selectedText))
      patch({ body: "", open: false, preview: false, sent: "line" }, id)
  }

  function saveLocal() {
    if (props.action !== "diff" || !ready()) return
    const id = draft()
    props.onSave(state().body, props.selectedText)
    patch({ body: "", open: false, preview: false, sent: "line" }, id)
  }

  function sendGithub() {
    const gh = github()
    if (props.action !== "diff" || !gh || gh.closed) return
    if (!ready()) return
    const requestId = crypto.randomUUID()
    const message: PRCommentRequest = {
      type: "agentManager.createReviewComment",
      projectId: props.projectId,
      worktreeId: props.worktreeId,
      prNumber: gh.prNumber,
      prUrl: gh.prUrl,
      requestId,
      snapshotId: gh.snapshotId,
      path: props.file,
      side: props.side,
      startLine: props.startLine,
      endLine: props.endLine,
      body: state().body,
    }
    const id = draft()
    const success = props.onGithubSuccess
    const release = props.hold?.()
    patch({ pending: requestId, error: undefined, sent: undefined })
    reviewRequest(message, vscode.postMessage, (result) => {
      if (result.success) {
        patch({ body: "", open: false, preview: false, pending: undefined, sent: "line" }, id)
        success()
      } else patch({ pending: undefined, error: result.error || t("common.requestFailed") }, id)
      release?.()
    })
  }

  function sendPrimary() {
    if (destination() === "github") sendGithub()
    else sendKilo()
  }

  function submit(deleting = false) {
    if (props.action === "diff") return
    const body = state().body
    if (
      deleting
        ? props.action !== "edit" || !props.canDelete || !!state().pending || state().sent === "delete"
        : !ready()
    )
      return
    const id = draft()
    const requestId = crypto.randomUUID()
    const route = { projectId: props.projectId, worktreeId: props.worktreeId }
    const operation = deleting ? "delete" : props.action
    const message: PRCommentRequest = (() => {
      if (props.action === "reply")
        return { type: "agentManager.replyComment", ...route, threadId: props.threadId, body, requestId }
      const target = { ...route, prNumber: props.prNumber, prUrl: props.prUrl, requestId }
      if (props.action === "line")
        return {
          ...target,
          type: "agentManager.createReviewComment",
          snapshotId: props.snapshotId,
          path: props.anchor.path,
          side: props.anchor.side,
          startLine: props.anchor.startLine,
          endLine: props.anchor.endLine,
          body,
        }
      if (props.action === "review")
        return {
          ...target,
          type: "agentManager.submitPRReview",
          snapshotId: props.snapshotId,
          head: props.head,
          event: state().event ?? "COMMENT",
          body,
        }
      return {
        ...target,
        type: "agentManager.mutateComment",
        action: deleting ? "delete" : props.action,
        ...(props.action === "edit" ? { commentId: props.commentId } : {}),
        ...(operation === "delete" ? {} : { body }),
      }
    })()
    const success = props.action === "line" || props.action === "review" ? props.onSuccess : undefined
    const release = props.hold?.()
    patch({ pending: requestId, error: undefined, sent: undefined })
    reviewRequest(message, vscode.postMessage, (result) => {
      patch(
        result.success
          ? {
              body: "",
              open: false,
              preview: false,
              pending: undefined,
              sent: operation,
              event: undefined,
            }
          : { pending: undefined, error: result.error || t("common.requestFailed") },
        id,
      )
      if (result.success) success?.()
      release?.()
    })
  }

  return (
    <div class="am-pr-comment-composer" data-action={props.action} data-inline={props.inline || undefined}>
      <Show
        when={!compact() || expanded()}
        fallback={
          <Button
            data-action="expand"
            class="am-pr-comment-input"
            variant="secondary"
            aria-label={label()}
            aria-expanded={false}
            onFocus={() => open()}
            onClick={() => open()}
          >
            {state().body || placeholder()}
          </Button>
        }
      >
        <Show
          when={props.action !== "edit" || state().open}
          fallback={
            <Show when={state().sent !== "delete"}>
              <Show when={props.action === "edit"}>
                <div class="am-pr-comment-body">
                  <PRCommentMarkdown text={props.action === "edit" ? props.body : ""} published={published()} />
                </div>
              </Show>
              <div class="am-pr-row am-pr-comment-form-buttons">
                <Show when={props.action !== "edit" || props.canEdit}>
                  <Button
                    data-action="edit"
                    variant="secondary"
                    size="small"
                    disabled={!!state().pending}
                    onClick={() => open()}
                  >
                    {label()}
                  </Button>
                </Show>
                <Show when={props.action === "edit" && props.canDelete}>
                  <Button
                    data-action="delete"
                    variant="secondary"
                    size="small"
                    disabled={!!state().pending}
                    onClick={() => submit(true)}
                  >
                    <Show when={state().pending}>
                      <Spinner class="am-pr-comment-spinner" />
                    </Show>
                    {t("common.delete")}
                  </Button>
                </Show>
              </div>
            </Show>
          }
        >
          <div data-slot="comment-editor">
            <Show when={props.action === "review"}>
              <div
                class="am-pr-row am-pr-comment-form-buttons"
                role="group"
                aria-label={t("agentManager.pr.review.title")}
              >
                <For each={decisions}>
                  {(item) => (
                    <Button
                      size="small"
                      variant="secondary"
                      data-action={item.action}
                      aria-pressed={(state().event ?? "COMMENT") === item.event}
                      disabled={!!state().pending || (item.event !== "COMMENT" && own())}
                      onClick={() => patch({ event: item.event, sent: undefined })}
                    >
                      {t(item.label)}
                    </Button>
                  )}
                </For>
              </div>
              <Show when={own()}>
                <p>{t("agentManager.pr.review.own")}</p>
              </Show>
            </Show>
            <Show when={!props.inline}>
              <div data-slot="comment-toolbar">
                <Button
                  data-action="write"
                  variant="ghost"
                  size="small"
                  aria-pressed={!state().preview}
                  onClick={() => patch({ preview: false })}
                >
                  {t("agentManager.pr.comment.write")}
                </Button>
                <Button
                  data-action="preview"
                  variant="ghost"
                  size="small"
                  aria-pressed={!!state().preview}
                  onClick={() => patch({ preview: true })}
                >
                  {t("agentManager.pr.comment.preview")}
                </Button>
                <Show when={suggestion()}>
                  <span data-slot="comment-suggestion">
                    <Tooltip value={t("agentManager.pr.comment.suggestion")} placement="top">
                      <IconButton
                        data-action="suggestion"
                        icon="code"
                        variant="ghost"
                        size="small"
                        aria-label={t("agentManager.pr.comment.suggestion")}
                        disabled={!!state().pending || !!state().preview}
                        onClick={suggest}
                      />
                    </Tooltip>
                  </span>
                </Show>
              </div>
            </Show>
            <div hidden={!!state().preview}>
              <TextField
                ref={(node: HTMLInputElement) => {
                  editor = node
                }}
                multiline
                autoResize={!props.inline}
                label={label()}
                hideLabel
                placeholder={placeholder()}
                value={state().body}
                disabled={!!state().pending}
                onChange={(body) => {
                  patch({ body, sent: undefined })
                  if (props.action === "line" || props.action === "diff") props.onBodyChange?.(body)
                }}
                onKeyDown={(event: KeyboardEvent) => {
                  if (event.isComposing || event.keyCode === 229) return
                  if (props.action === "diff") {
                    if (event.key !== "Enter" || event.shiftKey) return
                    // Cmd/Ctrl+Enter saves the comment. Plain Enter sends it to Kilo,
                    // and GitHub is never published from the keyboard.
                    if (event.ctrlKey || event.metaKey) {
                      event.preventDefault()
                      saveLocal()
                      return
                    }
                    if (destination() === "github") return
                    event.preventDefault()
                    sendKilo()
                    return
                  }
                  if (event.key !== "Enter") return
                  if (event.ctrlKey || event.metaKey) {
                    event.preventDefault()
                    submit()
                    return
                  }
                }}
              />
            </div>
            <Show when={state().preview}>
              <div data-slot="comment-preview">
                <Show when={state().body.trim()} fallback={t("agentManager.pr.comment.previewEmpty")}>
                  <PRCommentMarkdown text={state().body} />
                </Show>
              </div>
            </Show>
            <Show when={props.action === "diff"}>
              <div class="am-pr-comment-actions am-pr-row" data-slot="comment-actions">
                <Button data-action="save" variant="secondary" size="small" disabled={!ready()} onClick={saveLocal}>
                  {t("common.save")}
                </Button>
                <Button
                  data-action="cancel"
                  variant="secondary"
                  size="small"
                  disabled={!!state().pending}
                  onClick={cancel}
                >
                  {t("common.cancel")}
                </Button>
                <span data-slot="comment-actions-gap" />
                <Button
                  data-action={state().preview ? "write" : "preview"}
                  variant="ghost"
                  size="small"
                  aria-pressed={!!state().preview}
                  onClick={() => {
                    patch({ preview: !state().preview })
                    if (!state().preview) editor?.focus()
                  }}
                >
                  {t(state().preview ? "agentManager.pr.comment.write" : "agentManager.pr.comment.preview")}
                </Button>
                <Show
                  when={github()}
                  fallback={
                    <Button
                      data-action="send-kilo"
                      variant="primary"
                      size="small"
                      disabled={!ready()}
                      onClick={sendKilo}
                    >
                      {t("diffViewer.comment.sendToKilo")}
                    </Button>
                  }
                >
                  {(pr) => (
                    <div class="am-split-button" data-variant="primary" data-disabled={!ready() ? "" : undefined}>
                      <Button
                        data-action="send-primary"
                        data-destination={destination()}
                        variant="primary"
                        size="small"
                        disabled={!ready() || (destination() === "github" && pr().closed)}
                        aria-busy={!!state().pending}
                        onClick={sendPrimary}
                      >
                        <Show when={state().pending}>
                          <Spinner class="am-pr-comment-spinner" />
                        </Show>
                        {destination() === "github"
                          ? t("diffViewer.comment.sendToGithub", { number: pr().prNumber })
                          : t("diffViewer.comment.sendToKilo")}
                      </Button>
                      <DropdownMenu gutter={4} placement="bottom-end">
                        <DropdownMenu.Trigger
                          class="am-split-arrow"
                          disabled={!!state().pending}
                          aria-label={t("diffViewer.comment.chooseDestination")}
                        >
                          <Icon name="chevron-down" size="small" />
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                          <DropdownMenu.Content class="am-split-menu">
                            <DropdownMenu.Item
                              onSelect={() => {
                                if (props.action !== "diff") return
                                patch({ destination: "local" })
                                props.onDestinationChange?.("local")
                              }}
                            >
                              <span class="am-menu-check" aria-hidden="true">
                                <Show when={destination() !== "github"}>
                                  <Icon name="check" size="small" />
                                </Show>
                              </span>
                              <DropdownMenu.ItemLabel>{t("diffViewer.comment.sendToKilo")}</DropdownMenu.ItemLabel>
                            </DropdownMenu.Item>
                            <DropdownMenu.Item
                              disabled={pr().closed}
                              onSelect={() => {
                                if (props.action !== "diff") return
                                patch({ destination: "github" })
                                props.onDestinationChange?.("github")
                              }}
                            >
                              <span class="am-menu-check" aria-hidden="true">
                                <Show when={destination() === "github"}>
                                  <Icon name="check" size="small" />
                                </Show>
                              </span>
                              <DropdownMenu.ItemLabel>
                                {t("diffViewer.comment.sendToGithub", { number: pr().prNumber })}
                              </DropdownMenu.ItemLabel>
                            </DropdownMenu.Item>
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu>
                    </div>
                  )}
                </Show>
              </div>
              <Show when={destination() === "github" && github()?.closed}>
                <div class="am-pr-comment-error" role="status">
                  {t("diffViewer.comment.unavailable")}
                </div>
              </Show>
            </Show>
            <Show when={props.action !== "diff"}>
              <div class="am-pr-comment-actions am-pr-row">
                <Show when={props.inline}>
                  <Button
                    data-action={state().preview ? "write" : "preview"}
                    variant="ghost"
                    size="small"
                    aria-pressed={!!state().preview}
                    onClick={() => {
                      patch({ preview: !state().preview })
                      if (!state().preview) editor?.focus()
                    }}
                  >
                    {t(state().preview ? "agentManager.pr.comment.write" : "agentManager.pr.comment.preview")}
                  </Button>
                  <span data-slot="comment-actions-gap" />
                </Show>
                <Button
                  data-action="submit"
                  variant="primary"
                  size="small"
                  disabled={!ready()}
                  onClick={() => submit()}
                >
                  <Show when={state().pending}>
                    <Spinner class="am-pr-comment-spinner" />
                  </Show>
                  {state().pending
                    ? t("agentManager.pr.comment.replySending")
                    : props.inline && props.action === "line"
                      ? t("diffViewer.comment.postToGithub")
                      : props.action === "reply"
                        ? t("agentManager.pr.comment.reply")
                        : props.action === "review"
                          ? t("agentManager.pr.review.title")
                          : props.action === "create" || props.action === "line"
                            ? t("agentManager.pr.comment.addSubmit")
                            : t("common.save")}
                </Button>
                <Show when={cancellable()}>
                  <Button
                    data-action="cancel"
                    variant="secondary"
                    size="small"
                    disabled={!!state().pending}
                    onClick={cancel}
                  >
                    {t("common.cancel")}
                  </Button>
                </Show>
                <Show when={props.action === "line"}>
                  <Button
                    data-action="discard"
                    variant="secondary"
                    size="small"
                    disabled={!!state().pending}
                    onClick={() => {
                      patch({ body: "", error: undefined, preview: false, sent: undefined })
                      if (props.action === "line") props.onCancel()
                    }}
                  >
                    {t(props.inline ? "common.cancel" : "agentManager.pr.review.discard")}
                  </Button>
                </Show>
              </div>
            </Show>
          </div>
        </Show>
      </Show>
      <Show when={props.inline && props.action === "line" && props.closed}>
        <div class="am-pr-comment-error" role="status">
          {t("diffViewer.comment.unavailable")}
        </div>
      </Show>
      <Show when={state().unsaved}>
        <div class="am-pr-comment-error" role="alert">
          {t("settings.saveBar.unsavedChanges")}
        </div>
      </Show>
      <Show when={(!compact() || expanded()) && state().error}>
        {(error) => (
          <div class="am-pr-comment-error" role="alert">
            {t(
              props.action === "reply" ? "agentManager.pr.comment.replyFailed" : "agentManager.pr.comment.actionFailed",
              { error: error() },
            )}
          </div>
        )}
      </Show>
      <Show when={state().sent}>
        <span role="status">
          {t(
            state().sent === "review"
              ? "agentManager.pr.review.submitted"
              : state().sent === "reply"
                ? "agentManager.pr.comment.replySent"
                : state().sent === "create" || state().sent === "line"
                  ? "agentManager.pr.comment.added"
                  : state().sent === "delete"
                    ? "agentManager.pr.comment.deleted"
                    : "agentManager.pr.comment.updated",
          )}
        </span>
      </Show>
    </div>
  )
}
