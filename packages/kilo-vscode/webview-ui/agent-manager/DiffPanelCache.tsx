import {
  For,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  untrack,
  type Accessor,
  type Component,
  type JSX,
} from "solid-js"
import type { WorktreeFileDiff } from "../src/types/messages/agent-manager"
import type { SourceReview } from "../diff-viewer/review-storage"
import type { PRComment } from "./pr/pr-types"
import type { PRDiffSnapshot, PRTarget } from "../../src/shared/pr-comment-actions"
import { DiffPanel } from "./DiffPanel"
import { diffDataKey } from "./worktree-diffs"
import { ViewActiveProvider, blurOnHide, freezeValue, pinHiddenSlot, skipInactiveFocus } from "../src/v2/view-active"

const CACHE_SIZE = 24
/** Number of MRU diff panels kept warm in place (no content-visibility: hidden) for instant switching. */
const HOT_DIFF_SLOTS = 15

interface Entry {
  key: string
  cacheKey: string
  project?: string
  ctx: string
  used: number
  size?: { width: number; height: number }
}

interface Props {
  current: Accessor<string | undefined>
  context: Accessor<string | undefined>
  project: Accessor<string | undefined>
  active: Accessor<boolean>
  contexts: Accessor<Set<string>>
  data: Accessor<Record<string, WorktreeFileDiff[]>>
  loading: (key: string) => boolean
  loadingFiles: (key: string) => Set<string>
  notice: (key: string) => string | undefined
  remoteComments?: (ctx: string) => PRComment[]
  remoteTarget?: (ctx: string, comment: PRComment) => PRTarget | undefined
  prTarget?: (ctx: string) => PRTarget | undefined
  prSnapshot?: (ctx: string) => PRDiffSnapshot | undefined
  prLoading?: (ctx: string) => boolean
  prError?: (ctx: string) => string | undefined
  focusedComment?: (key: string) => { id: string; file: string } | undefined
  review: (key: string) => SourceReview
  lead: (active: Accessor<boolean>) => JSX.Element
  canRevert: boolean
  diffStyle: "unified" | "split"
  onDiffStyleChange: (style: "unified" | "split") => void
  markdownRender: boolean
  onMarkdownRenderChange: (render: boolean) => void
  onSendClick: () => void
  onClose: () => void
  onExpand?: () => void
  onRequestDiff: (key: string, file: string) => void
  onOpenFile: (ctx: string, file: string, line?: number) => void
  onOpenDocument?: (file: string) => void
  onRevertFile: (key: string, ctx: string, file: string) => void
  revertingFiles: (key: string) => Set<string>
  activeTerminalId?: string
}

function sameKeySet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const key of a) if (!b.has(key)) return false
  return true
}

export const DiffPanelCache: Component<Props> = (props) => {
  const [entries, setEntries] = createSignal<Entry[]>([])
  const [coldKeys, setColdKeys] = createSignal<ReadonlySet<string>>(new Set())
  let used = 0
  let idleHandle: number | ReturnType<typeof setTimeout> | undefined
  let hostSize = { width: 0, height: 0 }
  let observedHost: HTMLElement | undefined
  let hostObserver: ResizeObserver | undefined

  const activeKey = createMemo(() => {
    const key = props.current()
    return props.active() && key ? diffDataKey(props.project(), key) : undefined
  })
  const activeEntry = createMemo(() => {
    const key = activeKey()
    return key ? entries().find((item) => item.cacheKey === key) : undefined
  })

  // Track the shared diff wrapper size asynchronously via one ResizeObserver so
  // hidden diff panels pin their last width/height (zero DOM reads on switch,
  // and split-handle drags only reflow the single active diff panel).
  const observeHost = (host: HTMLElement | null) => {
    if (!host || host === observedHost) return
    if (host.clientWidth > 0 && host.clientHeight > 0) {
      hostSize = { width: Math.round(host.clientWidth), height: Math.round(host.clientHeight) }
      const current = untrack(activeEntry)
      if (current && !current.size) current.size = { ...hostSize }
    }
    if (typeof ResizeObserver === "undefined") return
    hostObserver?.disconnect()
    observedHost = host
    hostObserver = new ResizeObserver((list) => {
      const box = list[0]?.contentRect
      if (!box || box.width <= 0 || box.height <= 0) return
      hostSize = { width: Math.round(box.width), height: Math.round(box.height) }
      const current = untrack(activeEntry)
      if (current) current.size = { ...hostSize }
    })
    hostObserver.observe(host)
  }

  const cancelIdle = () => {
    if (idleHandle === undefined) return
    if (typeof cancelIdleCallback === "function") cancelIdleCallback(idleHandle as number)
    else clearTimeout(idleHandle)
    idleHandle = undefined
  }

  const updateColdKeys = (next: ReadonlySet<string>) => {
    if (!sameKeySet(untrack(coldKeys), next)) setColdKeys(next)
  }

  const scheduleColdDemotion = () => {
    cancelIdle()
    const run = () => {
      idleHandle = undefined
      const list = entries()
      if (list.length <= HOT_DIFF_SLOTS) {
        updateColdKeys(new Set<string>())
        return
      }
      const hot = new Set(
        [...list]
          .sort((a, b) => b.used - a.used)
          .slice(0, HOT_DIFF_SLOTS)
          .map((item) => item.cacheKey),
      )
      const next = new Set<string>()
      for (const item of list) if (!hot.has(item.cacheKey)) next.add(item.cacheKey)
      updateColdKeys(next)
    }
    if (typeof requestIdleCallback === "function") idleHandle = requestIdleCallback(run, { timeout: 500 })
    else idleHandle = setTimeout(run, 150)
  }

  onCleanup(() => {
    cancelIdle()
    hostObserver?.disconnect()
    hostObserver = undefined
    observedHost = undefined
  })

  createEffect(() => {
    const contexts = props.contexts()
    let pruned = false
    setEntries((prev) => {
      const next = prev.filter((entry) => entry.ctx === "local" || contexts.has(entry.ctx))
      if (next.length === prev.length) return prev
      pruned = true
      return next
    })
    if (pruned) scheduleColdDemotion()
  })

  createEffect(() => {
    if (!props.active()) return
    const key = props.current()
    const ctx = props.context()
    const project = props.project()
    if (!key || !ctx) return
    const cacheKey = diffDataKey(project, key)
    setEntries((prev) => {
      const scoped = prev.filter((item) => item.project === project)
      const current = scoped.find((item) => item.cacheKey === cacheKey)
      if (current) {
        current.used = ++used
        if (scoped.length === prev.length) return prev
        return scoped
      }
      const next = [
        ...scoped,
        {
          key,
          cacheKey,
          project,
          ctx,
          used: ++used,
          size: hostSize.width > 0 && hostSize.height > 0 ? { ...hostSize } : undefined,
        },
      ]
      if (next.length <= CACHE_SIZE) return next
      const oldest = next.reduce((entry, item) => (item.used < entry.used ? item : entry))
      return next.filter((item) => item !== oldest)
    })
    if (untrack(coldKeys).has(cacheKey)) {
      const next = new Set(untrack(coldKeys))
      next.delete(cacheKey)
      setColdKeys(next)
    }
    scheduleColdDemotion()
  })

  return (
    <For each={entries()}>
      {(entry) => {
        const review = props.review(entry.cacheKey)
        const active = createMemo(() => activeKey() === entry.cacheKey)
        const cold = createMemo(() => !active() && coldKeys().has(entry.cacheKey))
        let slotEl: HTMLDivElement | undefined

        onMount(() => {
          observeHost(slotEl?.parentElement ?? null)
        })

        blurOnHide(active, () => slotEl)
        pinHiddenSlot(
          active,
          () => slotEl,
          () => entry.size ?? (hostSize.width > 0 && hostSize.height > 0 ? hostSize : undefined),
        )

        // Freeze reactive inputs while hidden so switching worktrees or background
        // diff polls never trigger Solid reactive churn inside inactive diff panels.
        const loading = freezeValue(active, () => props.loading(entry.key))
        const loadingFiles = freezeValue(active, () => props.loadingFiles(entry.key))
        const notice = freezeValue(active, () => props.notice(entry.key))
        const canRevert = freezeValue(active, () => props.canRevert)
        const diffStyle = freezeValue(active, () => props.diffStyle)
        const markdownRender = freezeValue(active, () => props.markdownRender)
        const remoteComments = freezeValue(active, () => props.remoteComments?.(entry.ctx))
        const prTarget = freezeValue(active, () => props.prTarget?.(entry.ctx))
        const prSnapshot = freezeValue(active, () => props.prSnapshot?.(entry.ctx))
        const prLoading = freezeValue(active, () => props.prLoading?.(entry.ctx))
        const prError = freezeValue(active, () => props.prError?.(entry.ctx))
        const revertingFiles = freezeValue(active, () => props.revertingFiles(entry.key))
        const activeTerminalId = freezeValue(active, () => props.activeTerminalId)

        // A pending review keeps the revision that supplied its selected text, so a
        // live update below cannot discard an open comment or its draft.
        const reviewDiffs = freezeValue(active, () => review.diffs(props.data()[entry.cacheKey] ?? []))

        return (
          <div
            ref={slotEl}
            class="am-diff-panel-cache"
            classList={{
              "am-diff-panel-cache-active": active(),
              "am-diff-panel-cache-cold": cold(),
            }}
            aria-hidden={cold() || undefined}
            onFocusIn={(event) => {
              if (!active() && slotEl) skipInactiveFocus(event, slotEl)
            }}
          >
            <ViewActiveProvider active={active}>
              <DiffPanel
                diffs={reviewDiffs()}
                loading={loading()}
                active={active()}
                loadingFiles={loadingFiles()}
                sessionKey={entry.cacheKey}
                projectId={entry.project}
                worktreeId={entry.ctx}
                notice={notice()}
                lead={props.lead(active)}
                canRevert={canRevert()}
                canPublish={entry.cacheKey === activeKey()}
                diffStyle={diffStyle()}
                onDiffStyleChange={props.onDiffStyleChange}
                markdownRender={markdownRender()}
                onMarkdownRenderChange={props.onMarkdownRenderChange}
                source={review}
                remoteComments={remoteComments()}
                remoteTarget={(comment) =>
                  entry.project === props.project() ? props.remoteTarget?.(entry.ctx, comment) : undefined
                }
                prTarget={prTarget()}
                prSnapshot={prSnapshot()}
                prLoading={prLoading()}
                prError={prError()}
                focusedComment={active() ? props.focusedComment?.(entry.key) : undefined}
                onSendClick={props.onSendClick}
                onClose={props.onClose}
                onExpand={props.onExpand}
                onRequestDiff={(file) => props.onRequestDiff(entry.key, file)}
                onOpenFile={(file, line) => props.onOpenFile(entry.ctx, file, line)}
                onOpenDocument={props.onOpenDocument}
                onRevertFile={(file) => props.onRevertFile(entry.key, entry.ctx, file)}
                revertingFiles={revertingFiles()}
                activeTerminalId={activeTerminalId()}
              />
            </ViewActiveProvider>
          </div>
        )
      }}
    </For>
  )
}
