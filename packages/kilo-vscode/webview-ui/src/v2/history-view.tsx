import type { SessionInfo } from "@opencode/client"
import { Button } from "@kilocode/kilo-ui/button"
import { createEffect, createSignal, onCleanup, Show, type JSX } from "solid-js"
import { useLanguage } from "../context/language"
import { tabForKey } from "../utils/tab-navigation"
import type { V2 } from "./client"
import { CloudSessionList } from "./CloudSessionList"
import { SessionList } from "./history"

type Source = "local" | "cloud" | "worktree"

export default function HistoryView(props: {
  scope?: V2
  sessions?: () => SessionInfo[]
  /** Limits the Local tab to these sessions. */
  sessionIds?: () => ReadonlySet<string> | undefined
  /** The worktree sessions; the Worktree tab shows while set. */
  worktreeSessionIds?: () => ReadonlySet<string> | undefined
  store?: (id: string) => V2 | undefined
  onSelectSession: (id: string) => void
  onContinue?: (id: string) => void
  onBack: () => void
  /** Extra row actions of the Local tab. */
  rowActions?: (session: SessionInfo) => JSX.Element
}) {
  const language = useLanguage()
  const [tab, setTab] = createSignal<Source>(props.worktreeSessionIds?.() ? "worktree" : "local")
  const panels: Partial<Record<Source, HTMLDivElement>> = {}
  const tabs: Partial<Record<Source, HTMLButtonElement>> = {}
  const sources = (): Source[] => [
    "local",
    ...(props.scope ? ["cloud" as const] : []),
    ...(props.worktreeSessionIds?.() ? ["worktree" as const] : []),
  ]
  const move = (event: KeyboardEvent, current: Source) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const next = tabForKey(sources(), current, event.key)
    if (!next) return
    event.preventDefault()
    tabs[next]?.focus()
  }
  const within = (ids: ReadonlySet<string> | undefined) => () =>
    props.sessions?.().filter((item) => !ids || ids.has(item.id)) ?? []

  createEffect(() => {
    if (tab() === "worktree" && !props.worktreeSessionIds?.()) setTab("local")
    if (tab() === "cloud" && !props.scope) setTab("local")
  })
  // Focus the search field of the shown list, as the sidebar history does.
  createEffect(() => {
    const panel = panels[tab()]
    const frame = requestAnimationFrame(() =>
      panel?.querySelector<HTMLInputElement>('[data-slot="list-search"] input')?.focus(),
    )
    onCleanup(() => cancelAnimationFrame(frame))
  })

  const button = (source: Source, label: string) => (
    <button
      id={`history-tab-${source}`}
      class="history-tab-btn"
      classList={{ "history-tab-btn--active": tab() === source }}
      type="button"
      role="tab"
      aria-selected={tab() === source}
      aria-controls={`history-panel-${source}`}
      tabIndex={tab() === source ? 0 : -1}
      ref={(element) => (tabs[source] = element)}
      onClick={() => setTab(source)}
      onKeyDown={(event) => move(event, source)}
    >
      {label}
    </button>
  )

  const panel = (source: Source, list: () => JSX.Element) => (
    <div
      class="history-view-content"
      ref={(element) => (panels[source] = element)}
      id={`history-panel-${source}`}
      role="tabpanel"
      aria-labelledby={`history-tab-${source}`}
      hidden={tab() !== source}
    >
      <Show when={tab() === source}>{list()}</Show>
    </div>
  )

  return (
    <div class="history-view">
      <div class="history-view-header">
        <Button variant="ghost" size="small" icon="arrow-left" onClick={props.onBack}>
          {language.t("common.goBack")}
        </Button>
        <div class="history-view-tabs" role="tablist" aria-label={language.t("session.history.sources")}>
          {button("local", language.t("session.tab.local"))}
          <Show when={props.scope}>{button("cloud", language.t("session.tab.cloud"))}</Show>
          <Show when={props.worktreeSessionIds?.()}>{button("worktree", language.t("session.tab.worktree"))}</Show>
        </div>
      </div>
      {panel("local", () => (
        <SessionList
          onOpen={props.onSelectSession}
          sessions={props.sessions && (() => within(props.sessionIds?.())())}
          store={props.store}
          rowActions={props.rowActions}
        />
      ))}
      <Show when={props.scope} keyed>
        {(scope) =>
          panel("cloud", () => <CloudSessionList scope={scope} onOpen={props.onContinue ?? props.onSelectSession} />)
        }
      </Show>
      <Show when={props.worktreeSessionIds?.()}>
        {(ids) =>
          panel("worktree", () => (
            <SessionList onOpen={props.onSelectSession} sessions={within(ids())} store={props.store} />
          ))
        }
      </Show>
    </div>
  )
}
