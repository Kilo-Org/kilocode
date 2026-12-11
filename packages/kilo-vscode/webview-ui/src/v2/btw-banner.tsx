import { Icon } from "@kilocode/kilo-ui/icon"
import { Markdown, openMarkdownWebLink } from "@kilocode/kilo-ui/markdown"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { createSignal, onCleanup, Show } from "solid-js"
import { useLanguage } from "../context/language"
import type { BtwState } from "./btw"
import { useV2 } from "./client"

// The answer of a /btw side question, laid out like the session recap above the composer.
export function BtwBanner(props: { btw: BtwState; onDismiss: () => void }) {
  const language = useLanguage()
  const v2 = useV2()
  const [copied, setCopied] = createSignal(false)
  const answer = () => (props.btw.status === "answered" ? props.btw.answer : undefined)
  const timer = { id: undefined as ReturnType<typeof setTimeout> | undefined }
  onCleanup(() => clearTimeout(timer.id))

  const copy = () => {
    const text = answer()
    if (!text) return
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      clearTimeout(timer.id)
      timer.id = setTimeout(() => setCopied(false), 2000)
    })
  }

  return (
    <div
      class="session-recap-banner session-btw-banner"
      role="status"
      data-component="v2-btw"
      data-status={props.btw.status}
    >
      <span class="session-recap-icon" aria-hidden="true">
        <Show when={props.btw.status === "generating"} fallback={<Icon name="speech-bubble" size="small" />}>
          <Spinner class="session-recap-spinner" />
        </Show>
      </span>
      <div class="session-recap-body">
        <div class="session-btw-question" title={props.btw.question}>
          <span class="session-recap-label">/btw </span>
          <span>{props.btw.question}</span>
        </div>
        <Show when={answer()} fallback={<BtwPending status={props.btw.status} />}>
          {(text) => (
            <div class="session-btw-answer">
              <Markdown text={text()} onClick={(event) => openMarkdownWebLink(event, v2.open)} />
            </div>
          )}
        </Show>
      </div>
      <div class="session-btw-actions">
        <Show when={answer()}>
          <button
            type="button"
            class="session-recap-dismiss"
            data-copied={copied() ? "" : undefined}
            onClick={copy}
            title={language.t("session.btw.copy")}
            aria-label={language.t("session.btw.copy")}
          >
            <Icon name={copied() ? "check-small" : "copy"} size="small" />
          </button>
        </Show>
        <button
          type="button"
          class="session-recap-dismiss"
          onClick={() => props.onDismiss()}
          title={language.t("session.btw.dismiss")}
          aria-label={language.t("session.btw.dismiss")}
        >
          <Icon name="close-small" size="small" />
        </button>
      </div>
    </div>
  )
}

// Generating, or answered with an empty text, which happens when the model tried to call a tool.
function BtwPending(props: { status: BtwState["status"] }) {
  const language = useLanguage()
  return (
    <span class="session-recap-text session-btw-placeholder">
      {props.status === "generating" ? language.t("session.btw.generating") : language.t("session.btw.empty")}
    </span>
  )
}
