/**
 * CloudSessionList component
 * Displays cloud sessions from the Kilo cloud API, grouped by date.
 * Supports filtering by repository (git URL) and search by title.
 * Header/back button/import button are owned by the parent HistoryView.
 */

import { Component, Show, createSignal, createEffect, untrack, onMount, onCleanup } from "solid-js"
import { List } from "@kilocode/kilo-ui/list"
import { Checkbox } from "@kilocode/kilo-ui/checkbox"
import { useVSCode } from "../../context/vscode"
import { useLanguage } from "../../context/language"
import { formatRelativeDate } from "../../utils/date"
import type { CloudSessionInfo, ExtensionMessage } from "../../types/messages"
import type { CloudSessionFailure } from "../../types/messages/extension-messages"
import { settleCloudSessionPage, startCloudSessionPage, type CloudSessionListState } from "./cloud-session-list-state"

const failureKey = {
  retryable: "session.cloud.failure.retryable",
  sign_in: "session.cloud.failure.signIn",
  reconnect: "session.cloud.failure.reconnect",
  organization_auth: "session.cloud.failure.organization",
  unsupported: "session.cloud.failure.unsupported",
  denied: "session.cloud.failure.denied",
  invalid: "session.cloud.failure.invalid",
  not_found: "session.cloud.failure.notFound",
} as const satisfies Record<CloudSessionFailure, string>

const DATE_GROUP_KEYS = ["time.today", "time.yesterday", "time.thisWeek", "time.thisMonth", "time.older"] as const

function dateGroupKey(iso: string): (typeof DATE_GROUP_KEYS)[number] {
  const now = new Date()
  const then = new Date(iso)

  const DAY_MS = 24 * 60 * 60 * 1000

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const yesterday = new Date(today.getTime() - DAY_MS)
  const weekAgo = new Date(today.getTime() - 7 * DAY_MS)
  const monthAgo = new Date(today.getTime() - 30 * DAY_MS)

  if (then >= today) return DATE_GROUP_KEYS[0]
  if (then >= yesterday) return DATE_GROUP_KEYS[1]
  if (then >= weekAgo) return DATE_GROUP_KEYS[2]
  if (then >= monthAgo) return DATE_GROUP_KEYS[3]
  return DATE_GROUP_KEYS[4]
}

interface DisplaySession {
  id: string
  title: string
  updatedAt: string
}

function toDisplay(s: CloudSessionInfo): DisplaySession {
  return {
    id: s.session_id,
    title: s.title ?? "Untitled",
    updatedAt: s.updated_at,
  }
}

interface CloudSessionListProps {
  onSelectSession?: (id: string) => void
}

const CloudSessionList: Component<CloudSessionListProps> = (props) => {
  const vscode = useVSCode()
  const language = useLanguage()

  const [state, setState] = createSignal<CloudSessionListState>({
    kind: "loading",
    requestID: "",
    rows: [],
    cursor: null,
  })
  const [gitUrl, setGitUrl] = createSignal<string | null>(null)
  const [repoOnly, setRepoOnly] = createSignal(true)
  const [initialized, setInitialized] = createSignal(false)
  const [notice, setNotice] = createSignal("")

  let seq = 0

  const unsub = vscode.onMessage((message: ExtensionMessage) => {
    if (message.type === "cloudSessionsLoaded" || message.type === "cloudSessionsFailed") {
      const next = settleCloudSessionPage(untrack(state), message)
      setState(next)
      if (next.kind === "failed" && message.type === "cloudSessionsFailed") setNotice(failureText(next.failure))
    }
    // An account, connection or workspace change invalidates the rows and the repository filter.
    // A blocked change is still in progress; the unblocked invalidation that ends it reloads the list.
    if (message.type === "sessionDollarsInvalidated" && !message.local) {
      setState({ kind: "loading", requestID: "", rows: [], cursor: null })
      setInitialized(false)
      if (!message.blocked) vscode.postMessage({ type: "requestGitRemoteUrl" })
    }
    if (message.type === "gitRemoteUrlLoaded") {
      setGitUrl(message.gitUrl)
      setInitialized(true)
    }
  })

  onCleanup(unsub)

  onMount(() => {
    vscode.postMessage({ type: "requestGitRemoteUrl" })
  })

  const failureText = (failure: CloudSessionFailure) => language.t(failureKey[failure])

  function request(intent: "reset" | "continue") {
    const url = repoOnly() ? gitUrl() : null
    const next = startCloudSessionPage(untrack(state), crypto.randomUUID(), intent)
    if (!next) return
    setState(next)
    vscode.postMessage({
      type: "requestCloudSessions",
      requestID: next.requestID,
      cursor: next.cursor ?? undefined,
      limit: 50,
      gitUrl: url ?? undefined,
    })
  }

  createEffect(() => {
    if (initialized()) request("reset")
  })

  function announce(s: DisplaySession | undefined) {
    const id = ++seq
    setNotice("")
    if (!s) return
    queueMicrotask(() => {
      if (id !== seq) return
      setNotice(s.title)
    })
  }

  return (
    <div class="cloud-session-list">
      <List<DisplaySession>
        items={state().rows.map(toDisplay)}
        key={(s) => s.id}
        filterKeys={["title"]}
        onMove={announce}
        onSelect={(s) => {
          if (s) props.onSelectSession?.(s.id)
        }}
        search={{
          placeholder: language.t("session.search.placeholder"),
          autofocus: true,
          action:
            gitUrl() !== null ? (
              <div class="cloud-session-repo-filter">
                <Checkbox checked={repoOnly()} onChange={setRepoOnly}>
                  {language.t("session.cloud.repoOnly") ?? "Only this repository"}
                </Checkbox>
              </div>
            ) : undefined,
        }}
        emptyMessage={(() => {
          const page = state()
          if (page.kind === "loading") return language.t("common.loading")
          if (page.kind === "failed") return failureText(page.failure)
          return language.t("session.empty")
        })()}
        groupBy={(s) => language.t(dateGroupKey(s.updatedAt))}
        sortGroupsBy={(a, b) => {
          const rank = Object.fromEntries(DATE_GROUP_KEYS.map((k, i) => [language.t(k), i]))
          return (rank[a.category] ?? 99) - (rank[b.category] ?? 99)
        }}
      >
        {(s) => (
          <>
            <span data-slot="list-item-title" dir="auto">
              {s.title}
            </span>
            <span data-slot="list-item-description">{formatRelativeDate(s.updatedAt)}</span>
          </>
        )}
      </List>
      <div data-slot="session-list-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {notice()}
      </div>
      <Show
        when={(() => {
          const page = state()
          return page.kind === "failed" ? page : undefined
        })()}
      >
        {(failed) => (
          <div class="cloud-session-load-more">
            <Show when={failed().rows.length > 0}>
              <p>{failureText(failed().failure)}</p>
            </Show>
            <Show when={failed().failure === "retryable"}>
              <button class="cloud-session-load-more-btn" onClick={() => request("continue")}>
                {language.t("common.retry")}
              </button>
            </Show>
          </div>
        )}
      </Show>
      <Show when={state().kind === "ready" && state().cursor}>
        <div class="cloud-session-load-more">
          <button class="cloud-session-load-more-btn" onClick={() => request("continue")}>
            {language.t("common.loadMore") ?? "Load more"}
          </button>
        </div>
      </Show>
    </div>
  )
}

export default CloudSessionList
