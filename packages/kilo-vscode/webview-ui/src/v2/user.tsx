import type { SessionMessageUser } from "@opencode/client"
import { BoardMessage, BoardRoute } from "@kilocode/kilo-ui/board-message"
import { UserMessageDisplay, type ToolActions, type UserMessagePending } from "@kilocode/kilo-ui/message-part"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { partFeedback } from "../../../src/shared/browser-feedback"
import { epicMessages, type EpicMessage } from "../../../src/shared/epic-messages"
import { injectedView, withoutSource } from "../../../src/shared/injected-prompt"
import type { ToHost } from "../../../src/protocol"
import { imageMime } from "../../../src/shared/image-data-url"
import { ReviewComments } from "../components/chat/ReviewComments"
import { linkedAgents } from "../components/chat/linked-agents"
import { swarmParent } from "../components/chat/swarm-board"
import { useLanguage } from "../context/language"
import { useVSCode } from "../context/vscode"
import { BrowserReferences } from "./browser-references"
import { useV2 } from "./client"
import { useViewActive } from "./view-active"

type UserMessageProps = {
  message: SessionMessageUser
  rowKey?: string
  sessionID?: string
  onFork?: () => void
  onRevert?: () => void
  revertDisabled?: boolean
  /** Opens a session linked from the prompt or its Epic route. */
  onSelectSession?: (id: string) => void
  /** Whether the current transcript search match is in this row. */
  searchActive?: boolean
  pending?: UserMessagePending
  /** Opens the files and past chats the message's `@` mentions name. */
  actions?: ToolActions
}

export function UserMessage(props: UserMessageProps) {
  const epic = createMemo(() => epicMessages(props.message.metadata))
  return (
    <div
      class="vscode-session-turn"
      data-row="user"
      data-message={props.message.id}
      data-row-key={props.rowKey}
      data-pending={props.pending ? "" : undefined}
      data-search-active={props.searchActive ? "" : undefined}
    >
      <Show when={epic()} fallback={<Prompt {...props} />}>
        {(rows) => <AgentMessages rows={rows()} onSelect={props.onSelectSession} />}
      </Show>
    </div>
  )
}

export function AgentMessages(props: { rows: readonly EpicMessage[]; onSelect?: (id: string) => void }) {
  return (
    <div data-component="board-messages" class="epic-messages">
      <For each={props.rows}>{(row) => <EpicRow message={row} onSelect={props.onSelect} />}</For>
    </div>
  )
}

function EpicRow(props: { message: EpicMessage; onSelect?: (id: string) => void }) {
  const v2 = useV2()
  const active = useViewActive()
  const language = useLanguage()
  // Epic messages are displayed in their recipient's session. Only workers carry a Swarm parent.
  const parent = () => {
    if (props.message.independent) return
    const recipient = v2.data.session.get(props.message.to)
    return swarmParent(recipient) ?? recipient?.id
  }
  const title = (id: string, label?: string) =>
    linkedAgents()?.name(id) || v2.data.session.get(id)?.title?.trim() || (label !== id && label?.trim()) || language.t("session.untitled")
  const [open, setOpen] = createSignal(false)
  const [clipped, setClipped] = createSignal(false)
  let body!: HTMLDivElement
  let content!: HTMLDivElement
  // Measure rendered Markdown: a narrow sidebar and a wide editor wrap the same post differently.
  onMount(() => {
    const observer = new ResizeObserver(() => {
      if (active() && !open()) setClipped(content.offsetHeight > body.clientHeight)
    })
    observer.observe(content)
    observer.observe(body)
    onCleanup(() => observer.disconnect())
  })
  return (
    <div class="epic-message" data-event={props.message.event ? "" : undefined}>
      <div class="epic-message-header" dir="ltr">
        <BoardRoute
          from={props.message.from}
          to={props.message.to}
          parentID={parent()}
          fromLabel={title(props.message.from, props.message.fromLabel)}
          toLabel={title(props.message.to, props.message.toLabel)}
          onSessionClick={props.onSelect}
        />
        <Show when={clipped()}>
          <IconButton
            icon="chevron-right"
            size="small"
            variant="ghost"
            aria-label={language.t(open() ? "dialog.model.collapse" : "dialog.model.expand")}
            aria-expanded={open()}
            onClick={() => setOpen((value) => !value)}
          />
        </Show>
      </div>
      <div ref={body} class="epic-message-body" data-open={open() ? "" : undefined} inert={clipped() && !open()}>
        <div ref={content}>
          <BoardMessage body={props.message.body} route={false} />
        </div>
      </div>
    </div>
  )
}

function Prompt(props: UserMessageProps) {
  const language = useLanguage()
  const vscode = useVSCode()
  // The host opens decodable data URLs in a VS Code editor tab; any other image keeps the in-page preview.
  const openImage = (uri: string, name: string | undefined) => {
    if (!imageMime(uri)) return false
    vscode.postMessage({ type: "previewImage", dataUrl: uri, filename: name || "image" } satisfies ToHost)
    return true
  }
  // A prompt can carry review comments and browser references in metadata, and starts with their Markdown. When the
  // parts agree, the cards show them and the bubble shows only the user's own text. Copy keeps the full text the
  // model received.
  const parsed = createMemo(() => partFeedback(props.message.metadata, props.message.text))
  const review = () => parsed()?.review
  const feedback = () => parsed()?.browserFeedback
  // A prompt Kilo composed, extended or delivered for another session reads as a labeled notice whose body can be
  // collapsed, instead of looking like something the user typed.
  const view = createMemo(() => injectedView(props.message.metadata, parsed()?.body ?? props.message.text))
  const [open, setOpen] = createSignal(false)
  const collapsed = createMemo(() => !!view()?.preview && !open())
  const message = createMemo(() => {
    const value = view()
    if (value) {
      const preview = value.preview
      return { ...props.message, text: preview && !open() ? preview : value.text }
    }
    const body = parsed()
    return body ? { ...props.message, text: body.body } : props.message
  })
  // Build the header nodes once: UserMessageDisplay reads this prop in several Show conditions, and a getter would
  // rebuild a detached subtree (with mounted Tooltip effects) on every read. The attribute and label reads inside are
  // their own effects, so toggling updates them in place and the activated toggle keeps its node and keyboard focus.
  const bubble = createMemo(() => {
    const value = view()
    if (!value) return undefined
    return (
      <div class="agent-manager-attribution" data-collapsed={collapsed() ? "" : undefined} dir="ltr">
        <span class="agent-manager-attribution-label">{value.label}</span>
        <Show when={value.source && props.onSelectSession}>
          <Tooltip value={language.t("chat.injected.goToSource")} placement="top">
            <IconButton
              icon="square-arrow-top-right"
              size="small"
              variant="ghost"
              class="agent-manager-attribution-link"
              aria-label={language.t("chat.injected.goToSource")}
              onClick={() => {
                if (value.source) props.onSelectSession?.(value.source)
              }}
            />
          </Tooltip>
        </Show>
        <Show when={value.preview}>
          <button
            type="button"
            class="agent-manager-attribution-toggle"
            aria-expanded={open()}
            onClick={() => setOpen((current) => !current)}
          >
            {language.t(open() ? "chat.injected.hidePrompt" : "chat.injected.showPrompt")}
          </button>
        </Show>
      </div>
    )
  })
  return (
    <div
      class="vscode-session-turn-user"
      data-revert-disabled={props.revertDisabled ? "" : undefined}
      title={props.revertDisabled ? language.t("revert.disabled.agentBusy") : undefined}
    >
      <Show when={review()}>
        {(value) => <ReviewComments comments={value().comments} sessionID={props.sessionID} variant="message" />}
      </Show>
      <UserMessageDisplay
        message={message()}
        copyLabel={language.t("ui.message.copyMessage")}
        // Copy keeps the whole text the model received, review section included, without the source marker.
        copyText={withoutSource(props.message.text)}
        header={
          <Show when={feedback()}>
            {(browser) => <BrowserReferences references={browser().references} variant="message" />}
          </Show>
        }
        bubbleHeader={bubble()}
        onFork={props.onFork}
        onRevert={props.onRevert}
        revertDisabled={props.revertDisabled}
        pending={props.pending}
        onOpenImage={openImage}
        onOpenFile={
          props.actions?.openFile
            ? (path) => props.actions?.openFile?.(path, undefined, undefined, props.sessionID)
            : undefined
        }
        onOpenSession={props.actions?.openSession}
      />
    </div>
  )
}
