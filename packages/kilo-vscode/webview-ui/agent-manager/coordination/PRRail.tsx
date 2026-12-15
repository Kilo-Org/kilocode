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
import type { SidebarChild } from "./ChildRows"
import { prTitle, reviews } from "./PRBadge"
import { prCell, type PRCell } from "./children"

type Translate = (key: string, params?: Record<string, string | number>) => string

interface Actions {
  t: Translate
  onOpenPR: (row: SidebarChild, pr: PRStatus) => void
  onView: (row: SidebarChild) => void
  /** Expand the group with its merged agents shown. */
  onShowMerged: () => void
}

/** Full cell width and the gap between cells, as in coordination.css. */
const CELL = 12
const GAP = 2
/** The hover list folds merged agents once the whole group would need to scroll. */
const LIST = 8

/** A child with a PR opens it; one without opens its conversation. */
function open(actions: Actions, row: SidebarChild) {
  if (row.pr) return actions.onOpenPR(row, row.pr)
  actions.onView(row)
}

function split(rows: SidebarChild[]) {
  return {
    live: rows.filter((row) => row.pr?.state !== "merged"),
    merged: rows.filter((row) => row.pr?.state === "merged"),
  }
}

export const PRRail: Component<Actions & { rows: SidebarChild[] }> = (props) => {
  const groups = createMemo(() => split(props.rows))
  const [fold, setFold] = createSignal(false)
  const [ref, setRef] = createSignal<HTMLElement>()
  const cells = () => (fold() && groups().merged.length > 1 ? groups().live : props.rows)
  createEffect(() => {
    const el = ref()
    if (!el?.parentElement || typeof ResizeObserver === "undefined") return
    const measure = () => setFold(folded(el, untrack(fold), untrack(groups).merged.length))
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    observer.observe(el.parentElement)
    let frame = 0
    onCleanup(() => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    })
    // A PR change alters the cells, and a face leaving the summary frees room, without always resizing the rail.
    createEffect(
      on(
        () => props.rows.map((row) => `${row.pr?.state ?? ""}:${row.activity}`).join(),
        () => {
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
 * Fold once full cells no longer fit: a cell shrinks, or the working agents' faces get squeezed out. Unfold only when
 * the row's free space covers the merged cells again, so the decision does not flip back and forth.
 */
function folded(el: HTMLElement, current: boolean, merged: number) {
  const row = el.parentElement
  // One merged cell is narrower than the count that would replace it. Without layout, there is nothing to measure.
  if (merged < 2 || !row || row.clientWidth === 0) return false
  if (!current) {
    const cell = el.querySelector(".am-coord-cell")
    const faces = row.querySelector<HTMLElement>(".am-coord-faces")
    const shrunk = !!cell && cell.getBoundingClientRect().width < CELL - 0.5
    return shrunk || (!!faces && faces.scrollHeight > faces.clientHeight + 1)
  }
  const gap = parseFloat(getComputedStyle(row).columnGap) || 0
  const items = [...row.children]
  const used = items.reduce((sum, item) => sum + item.getBoundingClientRect().width, 0) + gap * (items.length - 1)
  const count = el.querySelector(".am-coord-merged-count")?.getBoundingClientRect().width ?? 0
  const inner = parseFloat(getComputedStyle(el).columnGap) || 0
  return row.clientWidth - used < merged * (CELL + GAP) - count - inner + 1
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
        <span class="am-coord-cell">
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
    return split(props.rows)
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
              <Square status={prCell(row().pr)} />
              <span class="am-coord-pr-name">{row().title}</span>
              <span class="am-coord-pr-meta">{meta(row().pr, props.t)}</span>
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
    <span class="am-coord-cell">
      <span data-status={props.status}>
        <Glyph status={props.status} />
      </span>
    </span>
  )
}

/** The number and what the PR waits on. Open state and passing checks are implied, so only exceptions are named. */
function meta(pr: PRStatus | undefined, t: Translate) {
  if (!pr) return t("agentManager.coordination.noPR")
  if (pr.state === "merged" || pr.state === "closed") return `#${pr.number} · ${pr.state}`
  return [
    `#${pr.number}`,
    pr.state === "draft" && pr.state,
    pr.review && t(reviews[pr.review]),
    (pr.checks.status === "pending" || pr.checks.status === "failure") &&
      t(`agentManager.pr.checks.status.${pr.checks.status}`),
  ]
    .filter(Boolean)
    .join(" · ")
}

const Cell: Component<Actions & { row: SidebarChild }> = (props) => {
  const status = () => prCell(props.row.pr)
  const label = () => {
    const pr = props.row.pr
    return `${props.row.title} · ${pr ? prTitle(pr, props.t) : props.t("agentManager.coordination.noPR")}`
  }
  return (
    <Tooltip value={label()} placement="top" class="am-coord-cell">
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
