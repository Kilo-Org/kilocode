import { Button } from "@kilocode/kilo-ui/button"
import { List } from "@kilocode/kilo-ui/list"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { KiloSessionHistoryRpc } from "@opencode/schema/kilocode/session-history"
import { createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { readListed } from "../../../src/shared/plugin-inventory"
import { useLanguage } from "../context/language"
import { formatRelativeDate } from "../utils/date"
import type { V2 } from "./client"
import { readableMessage } from "./error"

type Props = { scope: V2; onOpen: (id: string) => void }
type Summary = typeof KiloSessionHistoryRpc.Summary.Type
type Page = typeof KiloSessionHistoryRpc.Page.Type

export function CloudSessionList(props: Props) {
  const language = useLanguage()
  const [generation, setGeneration] = createSignal(1)
  const reset = () => {
    setGeneration((current) => current + 1)
  }
  const v2 = props.scope
  onCleanup(v2.api.rpc(KiloGatewayRpc.Definition).events.on("organization", reset))
  onCleanup(v2.data.on("credential.switched", (event) => event.data.integrationID === "kilo" && reset()))
  onCleanup(v2.data.on("credential.updated", (event) => event.data.integrationID === "kilo" && reset()))
  // Managed login and logout refresh the provider catalog without switching a legacy credential.
  onCleanup(v2.data.on("provider.updated", (event) => event.location?.directory === v2.directory && reset()))
  return (
    <Show
      when={v2.connection.status() === "connected" && generation()}
      keyed
      fallback={<p>{language.t("common.loading")}</p>}
    >
      <CloudHistoryPage {...props} />
    </Show>
  )
}

function CloudHistoryPage(props: Props) {
  const language = useLanguage()
  const v2 = props.scope
  const rpc = v2.api.rpc(KiloSessionHistoryRpc.Definition)
  const directory = v2.directory
  const [page, setPage] = createSignal<Page>()
  const [selection, select] = createSignal<Summary>()
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal("")
  let active = true
  onCleanup(() => {
    active = false
  })
  const [retry, setRetry] = createSignal<() => void>(() => load())
  // A changed account invalidates every loaded row; any other failure keeps the rows already shown.
  const fail = (reason: unknown, again: () => void = load) => {
    select(undefined)
    if (!page() || accountChanged(reason)) setPage(undefined)
    setRetry(() => again)
    setError(readableMessage(reason, language.t))
  }

  async function load() {
    if (loading()) return
    setLoading(true)
    setError("")
    const previous = page()
    try {
      const next = await readListed({
        api: v2.api,
        directory,
        active: () => active,
        read: () =>
          rpc.list({ directory, cursor: previous?.nextCursor, scope: previous?.scope }, { location: { directory } }),
      })
      if (!active) return
      const unique = new Map(previous?.scope === next.scope ? previous.sessions.map((row) => [row.sessionID, row]) : [])
      next.sessions.forEach((row) => unique.set(row.sessionID, row))
      setPage({ ...next, sessions: [...unique.values()] })
    } catch (reason) {
      if (active) fail(reason)
    } finally {
      if (active) setLoading(false)
    }
  }
  onMount(load)
  return (
    <div class="cloud-session-list">
      <Show
        when={selection()}
        keyed
        fallback={
          <>
            <Show when={error()}>
              {(reason) => (
                <div class="cloud-session-error" role="alert">
                  <span dir="auto">{reason()}</span>
                  <Button size="small" variant="secondary" onClick={() => retry()()}>
                    {language.t("common.retry")}
                  </Button>
                </div>
              )}
            </Show>
            <Show when={!error() || page()}>
              <List<Summary>
                items={[...(page()?.sessions ?? [])]}
                key={(row) => row.sessionID}
                filterKeys={["title"]}
                onSelect={(row) => row && select(row)}
                search={{ placeholder: language.t("session.search.placeholder"), autofocus: true }}
                emptyMessage={language.t(loading() ? "common.loading" : "chat.search.noResults")}
              >
                {(row) => (
                  <>
                    <span data-slot="list-item-title" dir="auto">
                      {row.title || language.t("session.untitled")}
                    </span>
                    <span data-slot="list-item-description">
                      {Number.isFinite(new Date(row.updatedAt).getTime())
                        ? formatRelativeDate(new Date(row.updatedAt).toISOString())
                        : ""}
                    </span>
                  </>
                )}
              </List>
            </Show>
            <Show when={page()?.nextCursor}>
              <Button disabled={loading()} onClick={load}>
                {language.t("common.loadMore")}
              </Button>
            </Show>
          </>
        }
      >
        {(row) => (
          <CloudPreview
            {...props}
            row={row}
            account={page()!.scope}
            back={() => select(undefined)}
            fail={(reason) => fail(reason, () => (accountChanged(reason) ? load() : select(row)))}
          />
        )}
      </Show>
    </div>
  )
}

function CloudPreview(
  props: Props & { row: Summary; account: string; back: () => void; fail: (reason: unknown) => void },
) {
  const language = useLanguage()
  const v2 = props.scope
  const rpc = v2.api.rpc(KiloSessionHistoryRpc.Definition)
  const directory = v2.directory
  const input = { directory, scope: props.account, sessionID: props.row.sessionID }
  const options = { location: { directory } }
  const [preview, setPreview] = createSignal<typeof KiloSessionHistoryRpc.Preview.Type>()
  const [busy, setBusy] = createSignal(false)
  let active = true
  onCleanup(() => {
    active = false
  })

  async function run(action: "read" | "continue") {
    if (busy()) return
    setBusy(true)
    try {
      if (action === "read") {
        const result = await rpc.preview(input, options)
        if (active) setPreview(result)
        return
      }
      const result = await rpc.continueLocal(input, options)
      if (active) props.onOpen(result.sessionID)
    } catch (reason) {
      if (active) props.fail(reason)
    } finally {
      if (active) setBusy(false)
    }
  }
  onMount(() => run("read"))
  return (
    <>
      <div class="history-view-header">
        <Button size="small" variant="ghost" icon="arrow-left" disabled={busy() && !!preview()} onClick={props.back}>
          {language.t("common.goBack")}
        </Button>
        <Button size="small" variant="primary" disabled={!preview() || busy()} onClick={() => run("continue")}>
          {language.t("session.cloud.continueLocal")}
        </Button>
      </div>
      <section class="cloud-session-preview" aria-busy={busy()}>
        <h3 dir="auto">{props.row.title || language.t("session.untitled")}</h3>
        <Show when={busy() && !preview()}>{language.t("common.loading")}</Show>
        <For each={preview()?.messages}>
          {(item) => (
            <article data-role={item.role}>
              <strong>{language.t(item.role === "user" ? "session.cloud.user" : "session.cloud.assistant")}</strong>
              <p dir="auto">{item.text}</p>
            </article>
          )}
        </For>
      </section>
    </>
  )
}

function accountChanged(reason: unknown) {
  if (typeof reason !== "object" || reason === null || !("data" in reason)) return false
  const data = reason.data
  return typeof data === "object" && data !== null && "code" in data && data.code === "account_changed"
}
