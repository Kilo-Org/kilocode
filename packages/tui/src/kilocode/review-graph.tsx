/** @jsxImportSource @opentui/solid */
// Review change graph `session.panel` + `sidebar.content` plugin: stays in sync with `kilocode.review` RPC
// (`getGraph` + `graphUpdated`), summarizes live parallel review batches in the right-hand sidebar without
// hijacking it, and renders a keyboard-navigable vertical tree/DAG in `/review-graph`.
import { dict } from "@kilocode/kilo-i18n/en"
import type { Plugin } from "@opencode/plugin/tui"
import type { DialogSelectOption, PanelInput } from "@opencode/plugin/tui/context"
import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { MouseButton, TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { createEffect, createMemo, createRoot, createSignal, For, on, Show } from "solid-js"
import { useTheme, useThemes } from "../context/theme"
import { usePlugin } from "../plugin/context"
import { getScrollAcceleration } from "../util/scroll"

export const REVIEW_GRAPH_PANEL = "review-graph"

type Summary = KiloReviewRpc.GraphSummary
type Batch = KiloReviewRpc.BatchSummary
type Location = { location: { directory: string } } | undefined

const DUMMY_SESSION = "dummy"
const MAX_STORED_SESSIONS = 32
const MAX_SIDEBAR_BATCHES = 8

type ReviewCopyKey = keyof typeof dict

function copy(key: ReviewCopyKey, params: Record<string, string | number> = {}): string {
  return Object.entries(params).reduce<string>(
    (text, [name, value]) => text.replaceAll(`{{${name}}}`, () => String(value)),
    dict[key],
  )
}

/** Per-session review graph store with version guards and LRU eviction so stale RPC reads cannot overwrite newer SSE updates. */
export function createReviewGraphStore(input: {
  stored: (sessionID: string) => string | undefined
  getGraph: (sessionID: string, location: Location) => Promise<Summary | null>
}) {
  const [items, setItems] = createSignal<ReadonlyMap<string, Summary>>(new Map())
  const versions = new Map<string, number>()

  const location = (sessionID: string): Location => {
    const directory = input.stored(sessionID)
    return directory ? { location: { directory } } : undefined
  }

  const version = (sessionID: string) => versions.get(sessionID) ?? 0

  const apply = (sessionID: string, graph: Summary | null | undefined) => {
    setItems((current) => {
      const existing = current.get(sessionID)
      if (!graph && !existing) return current
      const updated = new Map(current)
      updated.delete(sessionID)
      if (graph) {
        updated.set(sessionID, graph)
        if (updated.size > MAX_STORED_SESSIONS) {
          const oldest = updated.keys().next().value
          if (oldest !== undefined) {
            updated.delete(oldest)
            versions.delete(oldest)
          }
        }
      }
      return updated
    })
  }

  const set = (sessionID: string, graph: Summary | null | undefined) => {
    const next = version(sessionID) + 1
    versions.delete(sessionID)
    versions.set(sessionID, next)
    if (versions.size > MAX_STORED_SESSIONS) {
      const oldest = versions.keys().next().value
      if (oldest !== undefined && oldest !== sessionID) versions.delete(oldest)
    }
    apply(sessionID, graph)
  }

  const load = (sessionID: string) => {
    const start = version(sessionID)
    return input.getGraph(sessionID, location(sessionID)).then(
      (graph) => {
        if (version(sessionID) === start) apply(sessionID, graph)
      },
      () => undefined,
    )
  }

  return {
    get: (sessionID: string) => items().get(sessionID),
    set,
    load,
  }
}

export function reviewGraph(context: Plugin.Context) {
  const rpc = context.client.rpc(KiloReviewRpc.Definition)
  const store = createReviewGraphStore({
    stored: (sessionID) => context.data.session.get(sessionID)?.location.directory,
    getGraph: (sessionID, location) => rpc.getGraph({ sessionID }, location),
  })

  const { activeSession, dispose: disposeRoot } = createRoot((dispose) => {
    const activeSession = createMemo(() => {
      const route = context.ui.router.current()
      if (route.type !== "session" || route.sessionID === DUMMY_SESSION) return undefined
      return route.sessionID
    })
    createEffect(
      on(activeSession, (id) => {
        if (id) void store.load(id)
      }),
    )
    return { activeSession, dispose }
  })

  const offEvent = rpc.events.on("graphUpdated", (event) => {
    store.set(event.data.sessionID, event.data.graph)
  })

  const offConnected = context.data.on("server.connected", () => {
    const id = activeSession()
    if (id) void store.load(id)
  })

  context.ui.slot({
    append: "sidebar.content",
    render: (props) => (
      <SidebarReviewBatches
        graph={store.get(props.sessionID)}
        onOpen={() => context.ui.panel.open(REVIEW_GRAPH_PANEL, { presentation: "panel" })}
      />
    ),
  })

  context.ui.slot({
    append: "session.panel",
    render: (panel) => (
      <Show when={panel.name === REVIEW_GRAPH_PANEL}>
        <ReviewGraphPanel context={context} panel={panel} graph={store.get(panel.sessionID)} />
      </Show>
    ),
  })

  context.ui.slot({
    append: "app",
    render() {
      context.keymap.layer(() => ({
        mode: "global",
        commands: [
          {
            id: "kilo.review.graph",
            title: dict["review.graph.toggle"],
            group: "Kilo",
            palette: true,
            slash: { name: "review-graph" },
            enabled: () => activeSession() !== undefined,
            run: () => {
              const id = activeSession()
              if (!id) return
              const current = context.ui.panel.current()
              if (current?.sessionID === id && current.name === REVIEW_GRAPH_PANEL) {
                context.ui.panel.close()
                return
              }
              if (!store.get(id)) void store.load(id)
              context.ui.panel.open(REVIEW_GRAPH_PANEL, { presentation: "panel" })
            },
          },
          {
            id: "kilo.review.model",
            title: copy("review.graph.model.command"),
            group: "Kilo",
            palette: true,
            slash: { name: "review-model" },
            run: () => {
              void openReviewModelPicker(context, rpc)
            },
          },
        ],
      }))
      return null
    },
  })

  return () => {
    disposeRoot()
    offEvent()
    offConnected()
  }
}

function formatModelLabel(ref: Model.Ref | null, fallback: string): string {
  return ref ? `${ref.providerID}/${ref.id}` : fallback
}

async function openReviewModelPicker(
  context: Plugin.Context,
  rpc: {
    getSettings: (input: KiloReviewRpc.GetSettingsInput) => Promise<KiloReviewRpc.ReviewSettings>
    setSettings: (input: KiloReviewRpc.SetSettingsInput) => Promise<KiloReviewRpc.ReviewSettings>
  },
) {
  const settings = await rpc.getSettings({}).catch(() => undefined)
  if (!settings) {
    context.ui.toast.show({ message: copy("review.graph.settings.loadFailed"), variant: "error" })
    return
  }

  const target = await context.ui.dialog.select<"review" | "autoreview" | "toggle">({
    title: copy("review.graph.settings.title"),
    options: [
      {
        value: "autoreview",
        title: copy("settings.review.autoModel.title"),
        description: formatModelLabel(settings.autoReviewModel, copy("settings.review.autoModel.default")),
      },
      {
        value: "review",
        title: copy("settings.review.model.title"),
        description: formatModelLabel(settings.reviewModel, copy("settings.review.model.default")),
      },
      {
        value: "toggle",
        title: settings.autoReviewEnabled
          ? copy("review.graph.settings.disableAuto")
          : copy("review.graph.settings.enableAuto"),
        description: settings.autoReviewEnabled
          ? copy("review.graph.settings.enabled")
          : copy("review.graph.settings.disabled"),
      },
    ],
  })
  if (!target) return

  if (target === "toggle") {
    const updated = await rpc.setSettings({ autoReviewEnabled: !settings.autoReviewEnabled }).catch(() => undefined)
    if (!updated) {
      context.ui.toast.show({ message: copy("review.graph.settings.saveFailed"), variant: "error" })
      return
    }
    context.ui.toast.show({
      message: updated.autoReviewEnabled
        ? copy("review.graph.settings.autoEnabled")
        : copy("review.graph.settings.autoDisabled"),
      variant: "info",
    })
    return
  }

  const fallback =
    target === "autoreview" ? copy("settings.review.autoModel.default") : copy("settings.review.model.default")
  const available = (context.data.location.model.list() ?? []).filter((m) => m.enabled)
  const options: DialogSelectOption<string>[] = [
    {
      value: "__default__",
      title: copy("review.graph.settings.defaultOption", { fallback }),
      category: copy("review.graph.settings.defaultCategory"),
    },
    ...available.map((m) => ({
      value: `${m.providerID}\u0000${m.id}`,
      title: m.name || m.id,
      description: `${m.providerID}/${m.id}`,
      category: m.providerID,
    })),
  ]
  const currentRef = target === "autoreview" ? settings.autoReviewModel : settings.reviewModel
  const chosen = await context.ui.dialog.select<string>({
    title:
      target === "autoreview"
        ? copy("review.graph.settings.selectAuto")
        : copy("review.graph.settings.selectReview"),
    options,
    current: currentRef ? `${currentRef.providerID}\u0000${currentRef.id}` : "__default__",
  })
  if (!chosen) return

  const nextRef =
    chosen === "__default__"
      ? null
      : (() => {
          const [providerID, id] = chosen.split("\u0000")
          return Model.Ref.make({ providerID: Provider.ID.make(providerID!), id: Model.ID.make(id!) })
        })()

  const patch = target === "autoreview" ? { autoReviewModel: nextRef } : { reviewModel: nextRef }
  const updated = await rpc.setSettings(patch).catch(() => undefined)
  if (!updated) {
    context.ui.toast.show({ message: copy("settings.review.saveFailed"), variant: "error" })
    return
  }
  const label = formatModelLabel(nextRef, fallback)
  context.ui.toast.show({
    message: copy(
      target === "autoreview" ? "review.graph.settings.autoModelSet" : "review.graph.settings.reviewModelSet",
      { label },
    ),
    variant: "info",
  })
}

function statusGlyph(status: KiloReviewRpc.BatchStatus): string {
  switch (status) {
    case "done":
      return "✓"
    case "running":
      return "●"
    case "timeout":
    case "error":
      return "!"
    case "pending":
      return "○"
  }
}

export function SidebarReviewBatches(props: { graph: Summary | undefined; onOpen: () => void }) {
  const theme = useTheme()
  const batches = createMemo(() => props.graph?.batches ?? [])
  const visibleBatches = createMemo(() => batches().slice(0, MAX_SIDEBAR_BATCHES))
  const overflowCount = createMemo(() => Math.max(0, batches().length - MAX_SIDEBAR_BATCHES))
  const completed = createMemo(() => batches().filter((b) => b.status === "done").length)

  const glyphColor = (status: KiloReviewRpc.BatchStatus) => {
    switch (status) {
      case "done":
        return theme.text.feedback.success.base
      case "running":
        return theme.text.feedback.info.base
      case "timeout":
      case "error":
        return theme.text.feedback.warning.base
      case "pending":
        return theme.text.muted
    }
  }

  return (
    <Show when={batches().length > 0}>
      <box flexDirection="column" gap={0}>
        <box
          flexDirection="row"
          gap={1}
          onMouseUp={(event) => {
            if (event.button === MouseButton.LEFT) props.onOpen()
          }}
        >
          <text fg={theme.text.base} attributes={TextAttributes.BOLD} flexGrow={1} wrapMode="none" truncate>
            {copy("review.graph.sidebar.title", { completed: completed(), total: batches().length })}
          </text>
          <text fg={theme.text.muted} wrapMode="none">
            /review-graph
          </text>
        </box>
        <For each={visibleBatches()}>
          {(batch) => (
            <box
              flexDirection="row"
              gap={1}
              onMouseUp={(event) => {
                if (event.button === MouseButton.LEFT) props.onOpen()
              }}
            >
              <text fg={glyphColor(batch.status)} wrapMode="none">
                {statusGlyph(batch.status)}
              </text>
              <text fg={theme.text.base} wrapMode="none">
                {batch.id}
              </text>
              <text fg={theme.text.muted} flexGrow={1} minWidth={0} wrapMode="none" truncate>
                {batch.files.length}f · {batch.hunks.length}h
                {batch.findingsCount > 0 ? ` · ${batch.findingsCount}!` : ""}
                {batch.isPureEcho ? " echo" : ""}
              </text>
            </box>
          )}
        </For>
        <Show when={overflowCount() > 0}>
          <box
            onMouseUp={(event) => {
              if (event.button === MouseButton.LEFT) props.onOpen()
            }}
          >
            <text fg={theme.text.muted} wrapMode="none">
              {copy("review.graph.sidebar.more", { count: overflowCount() })}
            </text>
          </box>
        </Show>
      </box>
    </Show>
  )
}

function formatEdgeLine(edge: KiloReviewRpc.EdgeSummary): string {
  const label = edge.symbol ? `${edge.kind}:${edge.symbol}` : edge.kind
  const target = edge.targetBatch
    ? `${edge.targetBatch}:${edge.targetFile ?? edge.to} (${edge.to})`
    : edge.to
  return `${edge.from} ──${label}──▶ ${target}`
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

type NavState = {
  cursor: number
  expanded: ReadonlySet<string>
}

const navByReview = new Map<string, NavState>()

function readNavState(reviewId: string, firstBatchId: string | undefined): NavState {
  const existing = navByReview.get(reviewId)
  if (existing) return existing
  const initial: NavState = {
    cursor: 0,
    expanded: firstBatchId ? new Set<string>([firstBatchId]) : new Set<string>(),
  }
  navByReview.set(reviewId, initial)
  if (navByReview.size > 16) {
    const oldest = navByReview.keys().next().value
    if (oldest !== undefined) navByReview.delete(oldest)
  }
  return initial
}

function BatchTreeNode(props: {
  batch: () => Batch | undefined
  selected: boolean
  expanded: boolean
  onSelect: () => void
}) {
  const theme = useTheme()
  const glyphColor = () => {
    const status = props.batch()?.status ?? "pending"
    switch (status) {
      case "done":
        return theme.text.feedback.success.base
      case "running":
        return theme.text.feedback.info.base
      case "timeout":
      case "error":
        return theme.text.feedback.warning.base
      case "pending":
        return theme.text.muted
    }
  }
  // Hunks, edges, and callers are immutable per reviewId; reading them once via untrack/memo keeps inner lists
  // completely stable while `status` and `findingsCount` stream live updates.
  const hunks = createMemo(() => props.batch()?.hunks ?? [], undefined, {
    equals: (a, b) => a.length === b.length && a.every((item, i) => item.id === b[i]?.id),
  })
  const edges = createMemo(() => props.batch()?.edges ?? [], undefined, {
    equals: (a, b) => a.length === b.length,
  })
  const callers = createMemo(() => props.batch()?.callers ?? [], undefined, {
    equals: (a, b) => a.length === b.length,
  })

  return (
    <Show when={props.batch() !== undefined}>
      <box flexDirection="column" marginBottom={1}>
        <box
          flexDirection="row"
          gap={1}
          backgroundColor={props.selected ? theme.background.raised.base : undefined}
          onMouseUp={(event) => {
            if (event.button === MouseButton.LEFT) props.onSelect()
          }}
        >
          <text fg={props.selected ? theme.text.base : theme.text.muted} wrapMode="none">
            {props.expanded ? "▾" : "▸"}
          </text>
          <text fg={glyphColor()} wrapMode="none">
            {statusGlyph(props.batch()!.status)}
          </text>
          <text fg={theme.text.base} attributes={TextAttributes.BOLD} wrapMode="none">
            {props.batch()!.id}
          </text>
          <text fg={theme.text.muted} flexGrow={1} minWidth={0} wrapMode="none" truncate>
            {props.batch()!.files.length} file{props.batch()!.files.length === 1 ? "" : "s"} · {props.batch()!.hunks.length} hunk
            {props.batch()!.hunks.length === 1 ? "" : "s"}
            {props.batch()!.totalCallers > 0 ? ` · ${props.batch()!.totalCallers} caller${props.batch()!.totalCallers === 1 ? "" : "s"}` : ""}
            {props.batch()!.findingsCount > 0 ? ` · ${props.batch()!.findingsCount} finding${props.batch()!.findingsCount === 1 ? "" : "s"}` : ""}
            {props.batch()!.isPureEcho ? " [PURE-ECHO]" : ""}
          </text>
        </box>
        <Show when={props.expanded}>
          <box flexDirection="column" paddingLeft={3}>
            <For each={hunks()}>
              {(hunk) => (
                <text fg={theme.text.base} wrapMode="none" truncate>
                  ├─ {hunk.id} {hunk.file}:{hunk.range}
                  {hunk.symbol ? ` (${hunk.symbol})` : ""} [{hunk.provenance}]
                  {hunk.echoCount !== undefined ? ` [echo x${hunk.echoCount}]` : ""}
                </text>
              )}
            </For>
            <For each={edges()}>
              {(edge) => (
                <text fg={theme.text.muted} wrapMode="none" truncate>
                  ├─ {formatEdgeLine(edge)}
                </text>
              )}
            </For>
            <Show when={callers().length > 0}>
              <For each={callers()}>
                {(caller) => (
                  <text fg={theme.text.muted} wrapMode="none" truncate>
                    └─ caller {caller.file}:{caller.line} [{caller.symbol}]
                  </text>
                )}
              </For>
              <Show when={(props.batch()?.totalCallers ?? 0) > callers().length}>
                <text fg={theme.text.muted} wrapMode="none">
                  {"   "}
                  {copy("review.graph.callers.more", {
                    count: (props.batch()?.totalCallers ?? 0) - callers().length,
                  })}
                </text>
              </Show>
            </Show>
          </box>
        </Show>
      </box>
    </Show>
  )
}

export function ReviewGraphPanel(props: {
  context: Plugin.Context
  panel: PanelInput
  graph: Summary | undefined
}) {
  const theme = useTheme()
  const themes = useThemes()
  const plugins = usePlugin()
  const [hoverClose, setHoverClose] = createSignal(false)
  const [cursor, setCursor] = createSignal(0)
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())
  let scroll: ScrollBoxRenderable | undefined

  const docked = () => props.panel.presentation === "panel"
  const batches = createMemo(() => props.graph?.batches ?? [])
  const batchById = createMemo(() => new Map(batches().map((b) => [b.id, b])))
  const batchIds = createMemo(() => batches().map((b) => b.id), undefined, { equals: sameStringArray })

  const persistNav = (nextCursor: number, nextExpanded: ReadonlySet<string>) => {
    const id = props.graph?.reviewId
    if (id) navByReview.set(id, { cursor: nextCursor, expanded: nextExpanded })
  }

  // Restore (or initialize once) cursor & expanded state per reviewId; live status updates on the same reviewId
  // never trigger this effect, so navigation and scroll position stay rock-solid while batches complete.
  createEffect(
    on(
      () => props.graph?.reviewId,
      (reviewId) => {
        if (!reviewId) return
        const ids = batchIds()
        const saved = readNavState(reviewId, ids[0])
        setCursor(Math.min(saved.cursor, Math.max(0, ids.length - 1)))
        setExpanded(saved.expanded)
      },
    ),
  )

  const toggleBatch = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      persistNav(cursor(), next)
      return next
    })
  }

  const toggleAll = () => {
    const ids = batchIds()
    if (ids.length === 0) return
    setExpanded((prev) => {
      const next = prev.size === ids.length ? new Set<string>() : new Set<string>(ids)
      persistNav(cursor(), next)
      return next
    })
  }

  const moveCursor = (delta: number) => {
    const ids = batchIds()
    if (ids.length === 0) {
      scroll?.scrollBy(delta)
      return
    }
    setCursor((prev) => {
      const next = Math.max(0, Math.min(ids.length - 1, prev + delta))
      persistNav(next, expanded())
      return next
    })
  }

  props.context.keymap.layer(() => ({
    commands: [
      {
        id: "kilo.review.graph.close",
        title: dict["review.graph.close"],
        group: "Kilo",
        bind: "escape,q",
        run: () => props.panel.close(),
      },
      {
        id: "kilo.review.graph.down",
        title: copy("review.graph.nav.down"),
        group: "Kilo",
        bind: "j,down",
        run: () => moveCursor(1),
      },
      {
        id: "kilo.review.graph.up",
        title: copy("review.graph.nav.up"),
        group: "Kilo",
        bind: "k,up",
        run: () => moveCursor(-1),
      },
      {
        id: "kilo.review.graph.toggle",
        title: copy("review.graph.nav.toggle"),
        group: "Kilo",
        bind: "return,space",
        run: () => {
          const id = batchIds()[cursor()]
          if (id) toggleBatch(id)
        },
      },
      {
        id: "kilo.review.graph.toggle-all",
        title: copy("review.graph.nav.toggleAll"),
        group: "Kilo",
        bind: "a",
        run: () => toggleAll(),
      },
      {
        id: "kilo.review.graph.fullscreen",
        title: copy("review.graph.nav.fullscreen"),
        group: "Kilo",
        bind: "f",
        run: () => props.panel.toggleFullscreen(),
      },
    ],
  }))

  return (
    <box
      id="review-graph-panel"
      width="100%"
      height="100%"
      flexDirection="column"
      backgroundColor={theme.background.base}
    >
      <box
        paddingLeft={2}
        paddingRight={2}
        paddingTop={docked() ? 1 : 0}
        paddingBottom={1}
        flexShrink={0}
        flexDirection="row"
        gap={2}
        backgroundColor={theme.background.raised.base}
      >
        <text fg={theme.text.base} flexGrow={1} minWidth={0} wrapMode="none" truncate>
          ◈ {props.graph?.title ?? dict["review.graph.title"]}
        </text>
        <box
          flexShrink={0}
          onMouseOver={() => setHoverClose(true)}
          onMouseOut={() => setHoverClose(false)}
          onMouseUp={(event) => {
            if (event.button !== MouseButton.LEFT) return
            props.panel.close()
          }}
        >
          <text
            fg={hoverClose() ? theme.text.action.secondary.hovered : theme.text.action.secondary.base}
            wrapMode="none"
          >
            × {dict["review.graph.close"]}
          </text>
        </box>
      </box>
      <scrollbox
        ref={(node) => {
          scroll = node
        }}
        flexGrow={1}
        minHeight={0}
        scrollAcceleration={getScrollAcceleration()}
        viewportOptions={{ paddingRight: 1 }}
      >
        <box paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1} flexDirection="column">
          <Show
            when={props.graph !== undefined}
            fallback={
              <text fg={theme.text.muted} wrapMode="word">
                {dict["review.graph.empty"]}
              </text>
            }
          >
            <Show
              when={batchIds().length > 0}
              fallback={
                <markdown
                  width="100%"
                  syntaxStyle={themes.currentSyntax()}
                  content={props.graph?.markdown ?? ""}
                  internalBlockMode="top-level"
                  tableOptions={{ style: "grid", cellPaddingX: 1 }}
                  conceal={true}
                  fg={theme.markdown.text}
                  bg={theme.background.base}
                  renderNode={plugins.markdown()}
                />
              }
            >
              <For each={batchIds()}>
                {(id, idx) => (
                  <BatchTreeNode
                    batch={() => batchById().get(id)}
                    selected={cursor() === idx()}
                    expanded={expanded().has(id)}
                    onSelect={() => {
                      const next = idx()
                      setCursor(next)
                      toggleBatch(id)
                    }}
                  />
                )}
              </For>
            </Show>
          </Show>
        </box>
      </scrollbox>
      <box paddingLeft={2} paddingRight={2} paddingTop={0} paddingBottom={1} flexShrink={0}>
        <text fg={theme.text.muted} wrapMode="none" truncate>
          {copy("review.graph.footer")}
        </text>
      </box>
    </box>
  )
}
