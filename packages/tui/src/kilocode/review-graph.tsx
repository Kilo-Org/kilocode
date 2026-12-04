/** @jsxImportSource @opentui/solid */
// Review change graph `session.panel` + `sidebar.content` plugin: stays in sync with `kilocode.review` RPC
// (`getGraph` + `graphUpdated`), summarizes live parallel review batches in the right-hand sidebar without
// hijacking it, and renders a keyboard-navigable vertical tree/DAG in `/review-graph`.
import type { Plugin } from "@opencode/plugin/tui"
import type { PanelInput } from "@opencode/plugin/tui/context"
import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { MouseButton, TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { createEffect, createMemo, createRoot, createSignal, For, on, Show } from "solid-js"
import { Spinner } from "../component/spinner"
import { useTheme, useThemes } from "../context/theme"
import { usePlugin } from "../plugin/context"
import { getScrollAcceleration } from "../util/scroll"
import { kiloCopy, type KiloCopyKey } from "./copy"
import { openReviewParallelismPicker, openReviewSettingsPicker } from "./review-settings"

export const REVIEW_GRAPH_PANEL = "review-graph"

type Summary = KiloReviewRpc.GraphSummary
type Batch = KiloReviewRpc.BatchSummary
type Status = KiloReviewRpc.ReviewStatus
type Location = { location: { directory: string } } | undefined

const DUMMY_SESSION = "dummy"
const MAX_STORED_SESSIONS = 32
const MAX_SIDEBAR_BATCHES = 8
const CANCEL_ARM_MS = 5_000
const IDLE_STATUS: Status = {
  active: false,
  kind: null,
  phase: null,
  reviewId: null,
  completedBatches: 0,
  totalBatches: 0,
}

function countLabel(one: KiloCopyKey, other: KiloCopyKey, count: number): string {
  return kiloCopy(count === 1 ? one : other, { count })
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

/** Per-session active review status store with version guards so stale RPC reads cannot overwrite newer SSE updates. */
export function createReviewStatusStore(input: {
  stored: (sessionID: string) => string | undefined
  getStatus: (sessionID: string, location: Location) => Promise<Status>
}) {
  const [items, setItems] = createSignal<ReadonlyMap<string, Status>>(new Map())
  const versions = new Map<string, number>()

  const location = (sessionID: string): Location => {
    const directory = input.stored(sessionID)
    return directory ? { location: { directory } } : undefined
  }

  const version = (sessionID: string) => versions.get(sessionID) ?? 0

  const apply = (sessionID: string, status: Status | null | undefined) => {
    setItems((current) => {
      const updated = new Map(current)
      updated.delete(sessionID)
      if (status?.active) {
        updated.set(sessionID, status)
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

  const set = (sessionID: string, status: Status) => {
    const next = version(sessionID) + 1
    versions.delete(sessionID)
    versions.set(sessionID, next)
    if (versions.size > MAX_STORED_SESSIONS) {
      const oldest = versions.keys().next().value
      if (oldest !== undefined && oldest !== sessionID) versions.delete(oldest)
    }
    apply(sessionID, status)
  }

  const load = (sessionID: string) => {
    const start = version(sessionID)
    return input.getStatus(sessionID, location(sessionID)).then(
      (status) => {
        if (version(sessionID) === start) apply(sessionID, status)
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
  const storedDirectory = (sessionID: string) => context.data.session.get(sessionID)?.location.directory
  const sessionLocation = (sessionID: string): Location => {
    const directory = storedDirectory(sessionID)
    return directory ? { location: { directory } } : undefined
  }
  const store = createReviewGraphStore({
    stored: storedDirectory,
    getGraph: (sessionID, location) => rpc.getGraph({ sessionID }, location),
  })
  const statusStore = createReviewStatusStore({
    stored: storedDirectory,
    getStatus: (sessionID, location) =>
      typeof rpc.getStatus === "function" ? rpc.getStatus({ sessionID }, location) : Promise.resolve(IDLE_STATUS),
  })

  const [cancelArmed, setCancelArmed] = createSignal(false)
  let armTimer: ReturnType<typeof setTimeout> | undefined
  const clearArm = () => {
    if (armTimer) {
      clearTimeout(armTimer)
      armTimer = undefined
    }
    setCancelArmed(false)
  }

  const cancelReview = async (sessionID: string) => {
    clearArm()
    if (typeof rpc.cancel !== "function") return
    const result = await rpc.cancel({ sessionID }, sessionLocation(sessionID)).catch(() => undefined)
    if (!result) {
      context.ui.toast.show({ message: kiloCopy("review.graph.cancel.failed"), variant: "error" })
      void statusStore.load(sessionID)
      return
    }
    if (result.cancelled) {
      context.ui.toast.show({ message: kiloCopy("review.graph.cancel.cancelled"), variant: "info" })
      return
    }
    void statusStore.load(sessionID)
  }

  const armOrCancel = (sessionID: string) => {
    if (cancelArmed()) {
      void cancelReview(sessionID)
      return
    }
    setCancelArmed(true)
    if (armTimer) clearTimeout(armTimer)
    armTimer = setTimeout(() => {
      armTimer = undefined
      setCancelArmed(false)
    }, CANCEL_ARM_MS)
  }

  const { activeSession, activeStatus, dispose: disposeRoot } = createRoot((dispose) => {
    const activeSession = createMemo(() => {
      const route = context.ui.router.current()
      if (route.type !== "session" || route.sessionID === DUMMY_SESSION) return undefined
      return route.sessionID
    })
    const activeStatus = createMemo(() => {
      const id = activeSession()
      return id ? statusStore.get(id) : undefined
    })
    createEffect(
      on(activeSession, (id) => {
        clearArm()
        if (id) {
          void store.load(id)
          void statusStore.load(id)
        }
      }),
    )
    createEffect(() => {
      if (!activeStatus()?.active) clearArm()
    })
    return { activeSession, activeStatus, dispose }
  })

  const offEvent = rpc.events.on("graphUpdated", (event) => {
    store.set(event.data.sessionID, event.data.graph)
  })
  const offStatus = rpc.events.on("statusUpdated", (event) => {
    statusStore.set(event.data.sessionID, event.data.status)
  })

  const offConnected = context.data.on("server.connected", () => {
    const id = activeSession()
    if (id) {
      void store.load(id)
      void statusStore.load(id)
    }
  })

  context.ui.slot({
    append: "prompt.footer.status",
    render: (props) => {
      const theme = useTheme()
      const current = () => (props.sessionID ? statusStore.get(props.sessionID) : undefined)
      const label = () => {
        const status = current()
        if (!status?.active) return undefined
        if (status.phase === "running" && status.totalBatches > 0) {
          return kiloCopy("review.graph.status.running", {
            completed: status.completedBatches,
            total: status.totalBatches,
          })
        }
        return kiloCopy("review.graph.status.preparing")
      }
      return (
        <Show when={label()}>
          {(text) => (
            <box
              flexDirection="row"
              gap={1}
              flexShrink={0}
              onMouseUp={(event) => {
                if (event.button === MouseButton.LEFT && props.sessionID) void cancelReview(props.sessionID)
              }}
            >
              <Spinner color={theme.text.feedback.info.base}>{text()}</Spinner>
              <text
                fg={cancelArmed() ? theme.text.feedback.warning.base : theme.text.muted}
                wrapMode="none"
              >
                {cancelArmed() ? kiloCopy("review.graph.status.escConfirm") : kiloCopy("review.graph.status.escCancel")}
              </text>
            </box>
          )}
        </Show>
      )
    },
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
        <ReviewGraphPanel
          context={context}
          panel={panel}
          graph={store.get(panel.sessionID)}
          active={Boolean(statusStore.get(panel.sessionID)?.active)}
          onCancel={() => void cancelReview(panel.sessionID)}
        />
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
            title: kiloCopy("review.graph.toggle"),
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
            title: kiloCopy("review.graph.model.command"),
            group: "Kilo",
            palette: true,
            slash: { name: "review-model", aliases: ["review-settings"] },
            run: () => {
              void openReviewSettingsPicker(context, rpc)
            },
          },
          {
            id: "kilo.review.parallelism",
            title: kiloCopy("review.graph.parallelism.command"),
            group: "Kilo",
            palette: true,
            slash: { name: "review-parallelism" },
            run: () => {
              void openReviewParallelismPicker(context, rpc)
            },
          },
          {
            id: "kilo.review.cancel",
            title: kiloCopy("review.graph.cancel.command"),
            group: "Kilo",
            palette: true,
            enabled: () => Boolean(activeStatus()?.active),
            run: () => {
              const id = activeSession()
              if (id) void cancelReview(id)
            },
          },
        ],
      }))
      context.keymap.layer(() => ({
        enabled: () => {
          const id = activeSession()
          if (!id || !activeStatus()?.active) return false
          if (context.ui.panel.current()) return false
          if (typeof context.data.session.status === "function" && context.data.session.status(id) === "running") {
            return false
          }
          return true
        },
        commands: [
          {
            bind: "escape",
            title: kiloCopy("review.graph.cancel.command"),
            group: "Kilo",
            run: () => {
              const id = activeSession()
              if (id) armOrCancel(id)
            },
          },
        ],
      }))
      return null
    },
  })

  return () => {
    clearArm()
    disposeRoot()
    offEvent()
    offStatus()
    offConnected()
  }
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
    case "cancelled":
      return "×"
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
      case "cancelled":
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
            {kiloCopy("review.graph.sidebar.title", { completed: completed(), total: batches().length })}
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
                {batch.isPureEcho ? ` ${kiloCopy("review.graph.sidebar.echo")}` : ""}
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
              {kiloCopy("review.graph.sidebar.more", { count: overflowCount() })}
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
      case "cancelled":
      case "pending":
        return theme.text.muted
    }
  }
  // Keep inner lists stable while `status` and `findingsCount` stream live updates, while still updating
  // whenever a new review reuses the same batch/hunk IDs or array lengths.
  const hunks = createMemo(() => props.batch()?.hunks ?? [], undefined, {
    equals: (a, b) =>
      a.length === b.length &&
      a.every(
        (item, i) =>
          item.id === b[i]?.id &&
          item.file === b[i]?.file &&
          item.range === b[i]?.range &&
          item.symbol === b[i]?.symbol &&
          item.provenance === b[i]?.provenance &&
          item.echoCount === b[i]?.echoCount,
      ),
  })
  const edges = createMemo(() => props.batch()?.edges ?? [], undefined, {
    equals: (a, b) =>
      a.length === b.length &&
      a.every(
        (item, i) =>
          item.from === b[i]?.from &&
          item.to === b[i]?.to &&
          item.kind === b[i]?.kind &&
          item.symbol === b[i]?.symbol &&
          item.targetBatch === b[i]?.targetBatch &&
          item.targetFile === b[i]?.targetFile,
      ),
  })
  const callers = createMemo(() => props.batch()?.callers ?? [], undefined, {
    equals: (a, b) =>
      a.length === b.length &&
      a.every((item, i) => item.file === b[i]?.file && item.line === b[i]?.line && item.symbol === b[i]?.symbol),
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
            {countLabel("review.graph.batch.files.one", "review.graph.batch.files.other", props.batch()!.files.length)} ·{" "}
            {countLabel("review.graph.batch.hunks.one", "review.graph.batch.hunks.other", props.batch()!.hunks.length)}
            {props.batch()!.totalCallers > 0
              ? ` · ${countLabel("review.graph.batch.callers.one", "review.graph.batch.callers.other", props.batch()!.totalCallers)}`
              : ""}
            {props.batch()!.findingsCount > 0
              ? ` · ${countLabel("review.graph.batch.findings.one", "review.graph.batch.findings.other", props.batch()!.findingsCount)}`
              : ""}
            {props.batch()!.isPureEcho ? ` ${kiloCopy("review.graph.batch.pureEcho")}` : ""}
          </text>
        </box>
        <Show when={props.expanded}>
          <box flexDirection="column" paddingLeft={3}>
            <For each={hunks()}>
              {(hunk) => (
                <text fg={theme.text.base} wrapMode="none" truncate>
                  ├─ {hunk.id} {hunk.file}:{hunk.range}
                  {hunk.symbol ? ` (${hunk.symbol})` : ""} [{hunk.provenance}]
                  {hunk.echoCount !== undefined ? ` ${kiloCopy("review.graph.hunk.echo", { count: hunk.echoCount })}` : ""}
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
                    └─ {kiloCopy("review.graph.caller.entry", { file: caller.file, line: caller.line, symbol: caller.symbol })}
                  </text>
                )}
              </For>
              <Show when={(props.batch()?.totalCallers ?? 0) > callers().length}>
                <text fg={theme.text.muted} wrapMode="none">
                  {"   "}
                  {kiloCopy("review.graph.callers.more", {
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
  active?: boolean
  onCancel?: () => void
}) {
  const theme = useTheme()
  const themes = useThemes()
  const plugins = usePlugin()
  const [hoverClose, setHoverClose] = createSignal(false)
  const [hoverCancel, setHoverCancel] = createSignal(false)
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
        title: kiloCopy("review.graph.close"),
        group: "Kilo",
        bind: "escape,q",
        run: () => props.panel.close(),
      },
      {
        id: "kilo.review.graph.down",
        title: kiloCopy("review.graph.nav.down"),
        group: "Kilo",
        bind: "j,down",
        run: () => moveCursor(1),
      },
      {
        id: "kilo.review.graph.up",
        title: kiloCopy("review.graph.nav.up"),
        group: "Kilo",
        bind: "k,up",
        run: () => moveCursor(-1),
      },
      {
        id: "kilo.review.graph.toggle",
        title: kiloCopy("review.graph.nav.toggle"),
        group: "Kilo",
        bind: "return,space",
        run: () => {
          const id = batchIds()[cursor()]
          if (id) toggleBatch(id)
        },
      },
      {
        id: "kilo.review.graph.toggle-all",
        title: kiloCopy("review.graph.nav.toggleAll"),
        group: "Kilo",
        bind: "a",
        run: () => toggleAll(),
      },
      {
        id: "kilo.review.graph.fullscreen",
        title: kiloCopy("review.graph.nav.fullscreen"),
        group: "Kilo",
        bind: "f",
        run: () => props.panel.toggleFullscreen(),
      },
      {
        id: "kilo.review.graph.cancel",
        title: kiloCopy("review.graph.cancel.command"),
        group: "Kilo",
        bind: "c",
        enabled: () => Boolean(props.active && props.onCancel),
        run: () => props.onCancel?.(),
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
          ◈ {props.graph?.title ?? kiloCopy("review.graph.title")}
        </text>
        <Show when={props.active && props.onCancel}>
          <box
            flexShrink={0}
            onMouseOver={() => setHoverCancel(true)}
            onMouseOut={() => setHoverCancel(false)}
            onMouseUp={(event) => {
              if (event.button !== MouseButton.LEFT) return
              props.onCancel?.()
            }}
          >
            <text
              fg={hoverCancel() ? theme.text.action.secondary.hovered : theme.text.action.secondary.base}
              wrapMode="none"
            >
              ■ {kiloCopy("review.graph.cancel.command")}
            </text>
          </box>
        </Show>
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
            × {kiloCopy("review.graph.close")}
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
                {kiloCopy("review.graph.empty")}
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
          {props.active ? kiloCopy("review.graph.footerActive") : kiloCopy("review.graph.footer")}
        </text>
      </box>
    </box>
  )
}
