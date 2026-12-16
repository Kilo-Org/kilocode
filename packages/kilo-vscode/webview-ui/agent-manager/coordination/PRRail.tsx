// The PR rail on a parent's card: one cell per agent in the group, so every child PR is visible without expanding.
// When the cells no longer fit at full size, merged PRs fold into one count like the expanded rows do. People who never
// clear finished agents would otherwise squeeze the PRs that still need attention.
import {
  Index,
  Show,
  Switch,
  Match,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Component,
} from "solid-js"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import type { PRStatus } from "../../src/types/messages/agent-manager"
import { FACES, hasFace, type SidebarChild } from "./ChildRows"
import { prTitle } from "./PRBadge"
import { partitionPRs, prDisplay, prMeta, type PRCell } from "./pr-status"

type Translate = (key: string, params?: Record<string, string | number>) => string

interface Actions {
  t: Translate
  onOpenPR: (row: SidebarChild, pr: PRStatus) => void
  onView: (row: SidebarChild) => void
  /** Expand the group with its merged agents shown. */
  onShowMerged: () => void
}

/** A 12px cell in coordination.css, allowing for subpixel rounding. */
const MIN_CELL = 11.5
/** The hover list folds merged agents once the whole group would need to scroll. */
const LIST = 8

/** A child with a PR opens it; one without opens its conversation. */
function open(actions: Actions, row: SidebarChild) {
  if (row.pr) return actions.onOpenPR(row, row.pr)
  actions.onView(row)
}

const accents: Record<PRCell, string | undefined> = {
  none: undefined,
  merged: "am-pr-accent-merged",
  closed: "am-pr-accent-closed",
  draft: undefined,
  failing: "am-pr-accent-closed",
  changes: undefined,
  running: "am-pr-accent-pending",
  approved: "am-pr-accent-open",
  open: "am-pr-accent-open",
}

function cellClass(status: PRCell) {
  const accent = accents[status]
  return accent ? `am-coord-cell ${accent}` : "am-coord-cell"
}

export const PRRail: Component<Actions & { rows: SidebarChild[]; onFaces?: (count?: number) => void }> = (props) => {
  const groups = createMemo(() => partitionPRs(props.rows))
  const [fold, setFold] = createSignal(false)
  const [ref, setRef] = createSignal<HTMLElement>()
  const cells = () => (fold() && groups().merged.length > 1 ? groups().live : props.rows)
  createEffect(() => props.rows.some((row) => row.pr) || props.onFaces?.(undefined))
  createEffect(() => {
    const el = ref()
    const row = el?.parentElement
    if (!el || !row || typeof ResizeObserver === "undefined") return
    // Trials resize the rail, so skip deliveries that end where the last layout did.
    let settled = ""
    const measure = () => {
      if (`${row.clientWidth}:${el.clientWidth}` === settled || row.clientWidth === 0) return
      layout(el, row, untrack(groups), (folded, faces) => {
        setFold(folded)
        props.onFaces?.(faces)
      })
      settled = `${row.clientWidth}:${el.clientWidth}`
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    observer.observe(row)
    let frame = 0
    onCleanup(() => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    })
    // A status refresh replaces the rows, but only these counts affect the fit. Retrying
    // every layout would unfold the merged button and lose its focus even on a check update.
    const shape = createMemo(() => `${props.rows.length}:${groups().merged.length}:${props.rows.filter(hasFace).length}`)
    createEffect(
      on(
        shape,
        () => {
          settled = ""
          cancelAnimationFrame(frame)
          frame = requestAnimationFrame(measure)
        },
        { defer: true },
      ),
    )
  })
  return (
    <Show when={props.rows.some((row) => row.pr)}>
      <span
        ref={setRef}
        class="am-coord-prs"
        role="group"
        aria-label={props.t("agentManager.coordination.prs")}
        on:pointerdown={(event) => event.stopPropagation()}
      >
        <Show when={cells().length > 0}>
          <span class="am-coord-rail">
            <Index each={cells()}>{(row) => <Cell {...props} row={row()} />}</Index>
          </span>
        </Show>
        <Show when={fold() && groups().merged.length > 1}>
          <Merged {...props} rows={groups().merged} />
        </Show>
      </span>
    </Show>
  )
}

/**
 * Apply the first layout where every cell keeps its full size and no face wraps: everything, then merged cells folded
 * (one merged cell is narrower than its count), then one face fewer at a time. Otherwise the cells shrink.
 */
function layout(
  el: HTMLElement,
  row: HTMLElement,
  groups: ReturnType<typeof partitionPRs>,
  apply: (fold: boolean, faces: number) => void,
) {
  const foldable = groups.merged.length > 1
  // Don't remount every merged cell on resize if even the entire row couldn't hold them without gaps.
  const width = (groups.live.length + groups.merged.length) * MIN_CELL
  const first = foldable && width <= row.getBoundingClientRect().width ? FACES + 1 : FACES
  const candidates = Array.from({ length: first + 1 }, (_, i) => first - i)
  candidates.find((count) => {
    apply(foldable && count <= FACES, Math.min(count, FACES))
    const wrapped = row.querySelector<HTMLElement>(".am-coord-faces")
    if (wrapped && wrapped.scrollHeight > wrapped.clientHeight + 1) return false
    const cells = [...el.querySelectorAll(".am-coord-rail .am-coord-cell")]
    return cells.every((cell) => cell.getBoundingClientRect().width >= MIN_CELL)
  })
}

const Merged: Component<Actions & { rows: SidebarChild[] }> = (props) => {
  const label = () => props.t("agentManager.coordination.merged", { count: props.rows.length })
  return (
    <Tooltip value={label()} placement="top" class="am-coord-merged-count">
      <button
        type="button"
        aria-label={label()}
        onClick={(event) => {
          event.stopPropagation()
          if (props.rows.length === 1) return open(props, props.rows[0]!)
          props.onShowMerged()
        }}
      >
        <span class={cellClass("merged")}>
          <span data-status="merged">
            <Glyph status="merged" />
          </span>
        </span>
        {props.rows.length}
      </button>
    </Tooltip>
  )
}

/** The agents in the card's hover details. A long list scrolls, and merged agents fold into one line. */
export const PRRailDetails: Component<Actions & { rows: SidebarChild[] }> = (props) => {
  const groups = createMemo(() => {
    if (props.rows.length <= LIST) return { live: props.rows, merged: [] }
    return partitionPRs(props.rows)
  })
  return (
    <Show when={props.rows.some((row) => row.pr)}>
      <div class="am-hover-card-divider" />
      <div class="am-hover-card-label">{props.t("agentManager.coordination.prs")}</div>
      <div class="am-coord-pr-list">
        <Index each={groups().live}>
          {(row) => (
            <button
              type="button"
              class="am-coord-pr-line"
              disabled={!row().pr && !row().sessionId}
              onClick={() => open(props, row())}
            >
              <Square status={prDisplay(row().pr).cell} />
              <span class="am-coord-pr-name">{row().title}</span>
              <span class="am-coord-pr-meta">{prMeta(row().pr, props.t)}</span>
            </button>
          )}
        </Index>
      </div>
      <Show when={groups().merged.length > 0}>
        <button type="button" class="am-coord-pr-line" onClick={() => props.onShowMerged()}>
          <Square status="merged" />
          <span class="am-coord-pr-name">
            {props.t("agentManager.coordination.merged", { count: groups().merged.length })}
          </span>
        </button>
      </Show>
    </Show>
  )
}

function Square(props: { status: PRCell }) {
  return (
    <span class={cellClass(props.status)}>
      <span data-status={props.status}>
        <Glyph status={props.status} />
      </span>
    </span>
  )
}

const Cell: Component<Actions & { row: SidebarChild }> = (props) => {
  const status = () => prDisplay(props.row.pr).cell
  const label = () => {
    const pr = props.row.pr
    return `${props.row.title} · ${pr ? prTitle(pr, props.t) : props.t("agentManager.coordination.noPR")}`
  }
  return (
    <Tooltip value={label()} placement="top" class={cellClass(status())}>
      <button
        type="button"
        data-status={status()}
        aria-label={label()}
        disabled={!props.row.pr && !props.row.sessionId}
        onClick={(event) => {
          event.stopPropagation()
          open(props, props.row)
        }}
      >
        <Glyph status={status()} />
      </button>
    </Tooltip>
  )
}

/** Heavy strokes on a 10-unit grid stay legible inside a 12px cell. */
function Glyph(props: { status: PRCell }) {
  return (
    <Switch>
      <Match when={props.status === "approved"}>
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2.2 5.3 4.2 7.2 7.8 3" />
        </svg>
      </Match>
      <Match when={props.status === "failing"}>
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M3 3 7 7M7 3 3 7" />
        </svg>
      </Match>
      <Match when={props.status === "changes"}>
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M5 2.4v3.2M5 7.6v.01" />
        </svg>
      </Match>
      <Match when={props.status === "running"}>
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <circle cx="5" cy="5" r="4" />
          <path d="M5 2.8V5l1.6 1" />
        </svg>
      </Match>
      <Match when={props.status === "merged"}>
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M3.4 8V2.4M3.4 3.4a3.6 3.6 0 0 0 3.6 3.6" />
        </svg>
      </Match>
      <Match when={props.status === "draft"}>
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2.6 5h.01M5 5h.01M7.4 5h.01" />
        </svg>
      </Match>
      <Match when={props.status === "open"}>
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <circle cx="5" cy="5" r="1.9" />
        </svg>
      </Match>
      <Match when={props.status === "closed"}>
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2.8 5h4.4" />
        </svg>
      </Match>
    </Switch>
  )
}
