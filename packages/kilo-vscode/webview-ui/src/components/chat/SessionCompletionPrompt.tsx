import { Component, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { Portal } from "solid-js/web"
import { Button } from "@kilocode/kilo-ui/button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { useVSCode } from "../../context/vscode"
import { useSession } from "../../context/session"
import { useLocalTabs } from "../../context/local-tabs"
import { useLanguage } from "../../context/language"
import type { ExtensionMessage } from "../../types/messages"
import {
  completionItem,
  dismissItem,
  enqueueItem,
  pruneItems,
  type CompletionItem,
} from "../../utils/session-completion"

interface SessionCompletionPromptProps {
  onOpen: () => void
}

/** In-panel prompt to jump to a background chat tab whose agent just finished. */
export const SessionCompletionPrompt: Component<SessionCompletionPromptProps> = (props) => {
  const vscode = useVSCode()
  const session = useSession()
  const tabs = useLocalTabs()
  const language = useLanguage()
  const [enabled, setEnabled] = createSignal(false)
  const [queue, setQueue] = createSignal<CompletionItem[]>([])
  const seen = new Set<string>()

  const current = () => queue()[0]

  const title = (item: CompletionItem) => {
    const info = session.sessions().find((entry) => entry.id === item.id)
    return info?.title?.trim() || item.title || language.t("session.untitled")
  }

  const dismiss = () => setQueue((list) => dismissItem(list))

  const open = () => {
    const item = current()
    if (!item) return
    setQueue((list) => dismissItem(list))
    if (tabs?.display().includes(item.id)) tabs.select(item.id)
    session.acknowledge(item.id)
    props.onOpen()
  }

  const remember = (eventID: string) => {
    if (seen.has(eventID)) return false
    seen.add(eventID)
    if (seen.size > 400) {
      const first = seen.values().next().value
      if (first) seen.delete(first)
    }
    return true
  }

  const dispose = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "notificationSettingsLoaded") {
      setEnabled(message.settings.attentionCompletionPrompt)
      if (!message.settings.attentionCompletionPrompt) setQueue([])
      return
    }
    if (message.type === "settingUpdated" && message.key === "attention.completionPrompt") {
      const value = typeof message.value === "boolean" ? message.value : false
      setEnabled(value)
      if (!value) setQueue([])
      return
    }
    if (message.type !== "sessionTurnClosed") return
    if (message.eventID && !remember(message.eventID)) return
    const item = completionItem(message, {
      enabled: enabled(),
      open: tabs?.display() ?? [],
      active: tabs?.active(),
      session: session.sessions().find((entry) => entry.id === message.sessionID),
      untitled: language.t("session.untitled"),
    })
    if (!item) return
    setQueue((list) => enqueueItem(list, item))
  })

  const keydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !current() || event.defaultPrevented) return
    if (document.querySelector('[data-component="dialog-overlay"]')) return
    event.preventDefault()
    event.stopPropagation()
    dismiss()
  }

  window.addEventListener("keydown", keydown, true)
  vscode.postMessage({ type: "requestNotificationSettings" })

  onCleanup(() => {
    dispose()
    window.removeEventListener("keydown", keydown, true)
  })

  createEffect(() => {
    const list = tabs?.display() ?? []
    const active = tabs?.active()
    setQueue((queue) => pruneItems(queue, list, active))
  })

  return (
    <Show when={current()}>
      {(item) => (
        <Portal>
          <div class="session-completion-overlay" onClick={dismiss}>
            <div
              class="session-completion-dialog"
              data-kind={item().kind}
              role="dialog"
              aria-modal="false"
              aria-labelledby="session-completion-title"
              onClick={(event) => event.stopPropagation()}
            >
              <IconButton
                class="session-completion-close"
                icon="close"
                variant="ghost"
                size="small"
                aria-label={language.t("common.close")}
                onClick={dismiss}
              />
              <div class="session-completion-head">
                <div class="session-completion-icon" data-kind={item().kind}>
                  <Icon name={item().kind === "error" ? "warning" : "circle-check"} size="medium" />
                </div>
                <div class="session-completion-copy">
                  <div class="session-completion-eyebrow">
                    {language.t(item().kind === "error" ? "session.completion.error" : "session.completion.finished")}
                  </div>
                  <div class="session-completion-title" id="session-completion-title">
                    {title(item())}
                  </div>
                </div>
              </div>
              <div class="session-completion-footer">
                <Show when={queue().length > 1}>
                  <span class="session-completion-more">
                    {language.t("session.completion.more", { count: queue().length - 1 })}
                  </span>
                </Show>
                <Button variant="primary" size="normal" onClick={open}>
                  {language.t("session.completion.open")}
                </Button>
              </div>
            </div>
          </div>
        </Portal>
      )}
    </Show>
  )
}
