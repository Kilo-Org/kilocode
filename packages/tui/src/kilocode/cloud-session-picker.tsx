import { dict } from "@kilocode/kilo-i18n/en"
import type { Plugin } from "@opencode/plugin/tui"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { KiloSessionHistoryRpc } from "@opencode/schema/kilocode/session-history"
import { useTerminalDimensions } from "@opentui/solid"
import { createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { useLocation } from "../context/location"
import { DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { errorMessage } from "../util/error"
import { isRecord } from "../util/record"

const t = (key: keyof typeof dict) => dict[key]
type Page = typeof KiloSessionHistoryRpc.Page.Type
type Summary = typeof KiloSessionHistoryRpc.Summary.Type
type BrowserProps = { context: Plugin.Context; directory: string; back: () => void }

export function cloudSessionPicker(context: Plugin.Context) {
  context.ui.slot({
    append: "session.list",
    render() {
      const dialog = useDialog()
      const location = useLocation()
      function open() {
        const picker = dialog.stack.at(-1)
        if (!picker) return
        const route = context.ui.router.current()
        const active = route.type === "session" ? context.data.session.get(route.sessionID)?.location : undefined
        const directory = (active ?? location.ref ?? context.data.location.default()).directory
        const back = () => dialog.replace(picker.element)
        dialog.replace(() => <CloudSessions context={context} directory={directory} back={back} />, undefined, {
          size: "large",
        })
      }
      context.keymap.layer(() => ({
        mode: "modal",
        commands: [{ bind: "ctrl+g", title: t("session.history.cloud"), run: open }],
      }))
      return (
        <box paddingLeft={3} paddingBottom={1}>
          <text fg={context.theme.text.action.primary.base} onMouseUp={open}>
            {t("session.history.cloud")} ctrl+g
          </text>
        </box>
      )
    },
  })
}

function CloudSessions(props: BrowserProps) {
  const rpc = props.context.client.rpc(KiloSessionHistoryRpc.Definition)
  const gateway = props.context.client.rpc(KiloGatewayRpc.Definition)
  const [page, setPage] = createSignal<Page>()
  const [selected, select] = createSignal<Summary>()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  const controller = new AbortController()
  let waitingForPlugin = false
  const options = { location: { directory: props.directory }, signal: controller.signal }
  onCleanup(() => controller.abort())
  // Closing drops the entire page, its cursor and any preview together. Reopening resolves the new scope.
  onCleanup(gateway.events.on("organization", props.back))
  onCleanup(props.context.data.on("credential.updated", props.back))
  onCleanup(props.context.data.on("credential.switched", props.back))
  onCleanup(
    props.context.data.on("provider.updated", (event) => {
      if (event.location?.directory === props.directory) props.back()
    }),
  )
  onCleanup(props.context.data.on("plugin.updated", (event) => {
    if (waitingForPlugin && event.location?.directory === props.directory) void load()
  }))
  onCleanup(props.context.data.on("server.connected", props.back))

  // A changed account invalidates every loaded row; any other failure keeps the rows already shown.
  function failed(cause: unknown) {
    select(undefined)
    const changed = isRecord(cause) && isRecord(cause.data) && cause.data.code === "account_changed"
    if (page() && !changed) {
      props.context.ui.toast.show({ variant: "error", message: errorMessage(cause) })
      return
    }
    setPage(undefined)
    setError(errorMessage(cause))
  }
  async function load() {
    if (busy()) return
    waitingForPlugin = false
    const previous = page()
    setBusy(true)
    setError("")
    try {
      const next = await rpc.list(
        { directory: props.directory, cursor: previous?.nextCursor, scope: previous?.scope },
        options,
      )
      if (controller.signal.aborted) return
      const sessions = new Map((previous?.scope === next.scope ? previous.sessions : []).map((s) => [s.sessionID, s]))
      for (const session of next.sessions) sessions.set(session.sessionID, session)
      setPage({ ...next, sessions: [...sessions.values()] })
    } catch (cause) {
      waitingForPlugin = isRecord(cause) && cause.type === "rpc.unavailable"
      if (!controller.signal.aborted) failed(cause)
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  onMount(load)
  return (
    <Show
      keyed
      when={selected()}
      fallback={
        <DialogSelect
          title={t("session.history.cloud")}
          options={(page()?.sessions ?? []).map((session) => ({
            title: session.title || session.sessionID,
            value: session,
            footer: new Date(session.updatedAt).toLocaleDateString(),
          }))}
          onSelect={(option) => select(option.value)}
          onCancel={props.back}
          emptyView={<text>{error() || (busy() ? t("session.history.loading") : t("marketplace.empty"))}</text>}
          actions={[
            {
              command: "kilo.cloud-sessions.more",
              title: error() ? t("session.history.retry") : t("session.history.more"),
              bind: "ctrl+r",
              selection: "none",
              hidden: !page()?.nextCursor && !error(),
              disabled: busy(),
              onTrigger: load,
            },
          ]}
        />
      }
    >
      {(session) => (
        <CloudPreview
          context={props.context}
          directory={props.directory}
          scope={page()!.scope}
          session={session}
          back={() => select(undefined)}
          failed={failed}
        />
      )}
    </Show>
  )
}

function CloudPreview(props: BrowserProps & { session: Summary; scope: string; failed: (error: unknown) => void }) {
  const dimensions = useTerminalDimensions()
  const rpc = props.context.client.rpc(KiloSessionHistoryRpc.Definition)
  const input = { sessionID: props.session.sessionID, directory: props.directory, scope: props.scope }
  const controller = new AbortController()
  const options = { location: { directory: props.directory }, signal: controller.signal }
  const [preview, setPreview] = createSignal<typeof KiloSessionHistoryRpc.Preview.Type>()
  const [continuing, setContinuing] = createSignal(false)
  onCleanup(() => controller.abort())
  onMount(async () => {
    try {
      const response = await rpc.preview(input, options)
      if (!controller.signal.aborted) setPreview(response)
    } catch (error) {
      if (!controller.signal.aborted) props.failed(error)
    }
  })
  async function resume() {
    if (!preview() || continuing()) return
    setContinuing(true)
    try {
      const result = await rpc.continueLocal(input, options)
      if (controller.signal.aborted) return
      props.context.ui.router.navigate({ type: "session", sessionID: result.sessionID })
      props.context.ui.dialog.clear()
    } catch (error) {
      if (!controller.signal.aborted) props.failed(error)
    }
  }
  props.context.keymap.layer(() => ({
    mode: "modal",
    priority: 1,
    commands: [
      { bind: "escape", title: t("session.history.back"), run: props.back },
      { bind: "return", title: t("session.history.continueLocal"), run: resume },
    ],
  }))
  return (
    <DialogLayout
      header={
        <DialogHeader
          title={`${t("session.history.preview")} · ${props.session.title || input.sessionID}`}
          onClose={props.back}
        />
      }
      footer={{
        actions: {
          primary: [
            { title: t("session.history.back"), key: "esc", onTrigger: props.back },
            {
              title: continuing() ? t("session.history.loading") : t("session.history.continueLocal"),
              key: "enter",
              onTrigger: resume,
            },
          ],
        },
      }}
    >
      <scrollbox focused maxHeight={Math.max(1, Math.floor(dimensions().height * 0.75) - 8)}>
        <For
          each={preview()?.messages}
          fallback={<text>{preview() ? t("session.history.emptyPreview") : t("session.history.loading")}</text>}
        >
          {(message) => (
            <box marginBottom={1}>
              <text fg={props.context.theme.text.muted}>{t(`session.history.${message.role}`)}</text>
              <text wrapMode="word">{message.text}</text>
            </box>
          )}
        </For>
      </scrollbox>
    </DialogLayout>
  )
}
