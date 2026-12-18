/**
 * Sidebar worktree item with inline delete confirmation, HoverCard, rename, and stats.
 * Extracted from AgentManagerApp for reuse and visual-regression testing via Storybook.
 */
import { Component, For, Show, createEffect, createSignal, onCleanup, type JSX, type ParentProps } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Icon } from "@kilocode/kilo-ui/icon"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Tooltip, TooltipKeybind } from "@kilocode/kilo-ui/tooltip"
import { HoverCard } from "@kilocode/kilo-ui/hover-card"
import { ContextMenu } from "@kilocode/kilo-ui/context-menu"
import { Button } from "@kilocode/kilo-ui/button"
import { CountUp, createCountStart } from "@kilocode/kilo-ui/count-up"
import type { WorktreeState, WorktreeGitStats, SectionState, RunStatus } from "../src/types/messages/agent-manager"
import type { PRStatus } from "../src/types/messages/agent-manager"
import { ActivityIcon } from "../src/components/shared/ActivityIcon"
import { description, label, running, strongest, type Activity } from "./v2/activity"
import { colorCss } from "./section-colors"
import { useLanguage } from "../src/context/language"
import { comparisonBase } from "../../src/agent-manager/worktree-base"
import type { WorktreeRename } from "./worktree-rename"
import { formatRelativeDate } from "../src/utils/date"

import { parseBindingTokens } from "../src/utils/keybind-tokens"
import { PRBadge, reviews } from "./coordination/PRBadge"
import "./coordination/coordination.css"

// Let pointerleave cancel the card before mounting and positioning it on rows crossed in transit.
const WORKTREE_HOVER_DELAY = 180

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent)

export type WorktreeHealth = "absent-restorable" | "absent-gone" | "unregistered" | "unavailable"
type Translate = (key: string, params?: Record<string, string | number>) => string

/**
 * True for the health states the user can actually act on.
 *
 * `unavailable` means the reconcile could not determine health — one failed `git worktree list`
 * marks every row that way — so it must not render as a warning, must not hide "Update from base",
 * and above all must not offer the entry-dropping removal actions.
 */
export function actionable(health?: WorktreeHealth): boolean {
  return health !== undefined && health !== "unavailable"
}

/** Short badge text for an unhealthy worktree. */
function healthLabel(t: Translate, health: WorktreeHealth): string {
  return t(`agentManager.worktree.health.${health}`)
}

/** One sentence explaining the state and what can be done about it. */
function healthNote(t: Translate, health: WorktreeHealth, branch: string): string {
  return t(`agentManager.worktree.health.${health}Note`, { branch })
}

function HealthBadge(props: { health?: WorktreeHealth; branch: string }) {
  const { t } = useLanguage()
  return (
    <Tooltip
      value={props.health ? healthNote(t, props.health, props.branch) : t("agentManager.worktree.staleTooltip")}
      placement="top"
      contentClass="am-tooltip-wrap"
    >
      <span class="am-worktree-stale-badge" data-health={props.health}>
        <Icon name={props.health === "unavailable" ? "help" : "warning"} size="small" />
      </span>
    </Tooltip>
  )
}

/**
 * Health details and recovery actions inside the hover card.
 *
 * Its own component so the reasons and the actions can grow without pushing the row component past
 * its complexity budget.
 */
const HealthSection: Component<{
  t: Translate
  health?: WorktreeHealth
  branch: string
  sessions: number
  onRestore?: () => void
  onRemoveStale?: () => void
  onRemoveKeepSessions?: () => void
}> = (props) => {
  const label = () => (props.health ? healthLabel(props.t, props.health) : props.t("agentManager.worktree.stale"))
  const note = () =>
    props.health ? healthNote(props.t, props.health, props.branch) : props.t("agentManager.worktree.staleTooltip")
  // Keeping the conversations is only meaningful while there are any to keep.
  const keep = () => props.sessions > 0 && props.onRemoveKeepSessions !== undefined
  const badge = () => (props.health === "unavailable" ? "help" : "warning")
  const click = (action?: () => void) => (event: MouseEvent) => {
    event.stopPropagation()
    action?.()
  }
  return (
    <>
      <div class="am-hover-card-divider" />
      <div class="am-hover-card-row am-hover-card-row-stale">
        <span class="am-hover-card-row-label">{props.t("agentManager.worktree.stale")}</span>
        <span class="am-hover-card-row-value am-hover-card-stale-pill" data-health={props.health}>
          <Icon name={badge()} size="small" />
          {label()}
        </span>
      </div>
      <div class="am-hover-card-note">{note()}</div>
      {/* No actions for `unavailable`: nothing is known to be wrong, so there is nothing to fix. */}
      <Show when={props.onRemoveStale && (actionable(props.health) || props.health === undefined)}>
        <div class="am-hover-card-actions">
          <Show when={props.health === "absent-restorable" && props.onRestore}>
            <Button variant="ghost" size="small" onClick={click(props.onRestore)}>
              {props.t("agentManager.worktree.restore")}
            </Button>
          </Show>
          <Show
            when={keep()}
            fallback={
              <Button variant="ghost" size="small" onClick={click(props.onRemoveStale)}>
                {props.t("agentManager.worktree.removeStale")}
              </Button>
            }
          >
            <Button variant="ghost" size="small" onClick={click(props.onRemoveKeepSessions)}>
              {props.t("agentManager.worktree.removeKeepSessions")}
            </Button>
          </Show>
        </div>
      </Show>
    </>
  )
}

export interface WorktreeCommands {
  onCopyPath: () => void
  onOpen: () => void
  onUpdateBase?: () => void
  onChangeBase?: () => void
}

interface MenuProps extends WorktreeCommands {
  onRestart?: () => void
  onNewWorker?: () => void
  worktree: WorktreeState
  /** Display label (resolved from label, first session title, or branch). */
  label: string
  rename?: WorktreeRename
  blocked?: boolean
  onDelete: () => void
  onCancelDelete?: () => void
  closeKeybind: string
  openKeybind: string
  /**
   * Hide actions that need a live directory only for actionable problems.
   * An indeterminate `unavailable` health must not set this, see {@link actionable}.
   */
  stale: boolean
  /** Only standalone worktrees can be pinned or moved between sections. */
  pinned?: boolean
  onTogglePin?: () => void
  sections?: SectionState[]
  currentSectionId?: string
  onMoveToSection?: (sectionId: string | null) => void
  onMoveToNewSection?: () => void
}

interface RowProps extends MenuProps {
  preview?: boolean
  /** Stable composite ID used by multi-project sidebar bodies. */
  sidebarId?: string
  /** Branch name shown as subtitle when it differs from the label. */
  subtitle?: string
  active: boolean
  pendingDelete: boolean
  completed?: boolean
  activity: Activity
  /**
   * Why this worktree is unhealthy, when the health reconcile knows. Refines the generic "stale"
   * badge into something actionable, and decides which recovery actions are offered.
   */
  health?: WorktreeHealth
  /** Re-create the worktree folder from its surviving branch. */
  onRestore?: () => void
  /** Drop the entry but keep its sessions, moving them to Local. */
  onRemoveKeepSessions?: () => void
  /** 1-indexed shortcut number shown as ⌘2, ⌘3, etc. Pass 0, >9, or undefined to hide. */
  shortcut?: number
  stats?: WorktreeGitStats
  /** Navigation hint text shown in the hover card (e.g. "⌘⌥↑"). */
  navHint?: string
  /** Number of sessions attached to this worktree. */
  sessions: number
  /** Whether this worktree is part of a multi-version group. */
  grouped?: boolean
  /** Whether this is the last item in a group. */
  groupEnd?: boolean
  /** PR status for this worktree's branch, or null if no PR. */
  pr?: PRStatus
  runStatus?: RunStatus
  /** Callback when the PR badge is clicked. */
  onOpenPR?: () => void
  onOpenComments?: () => void
  /** The summary of the agents a session in this worktree coordinates, on the second line. */
  summary?: JSX.Element
  /** The PRs of those agents, in the hover card. */
  agents?: JSX.Element

  onClick: () => void
  onRemoveStale?: () => void
}

interface WorktreeItemProps extends RowProps {
  busy: boolean
  onCompletionEnd?: () => void
  grouped: boolean
  groupStart: boolean
  groupEnd: boolean
  groupSize: number
  onRemoveStale: () => void
}

const MAX_SHORTCUT = 9

const hasStats = (s: WorktreeGitStats | undefined): s is WorktreeGitStats =>
  !!s && (s.files > 0 || s.additions > 0 || s.deletions > 0 || s.ahead > 0 || s.behind > 0)

const counts = {
  behind: { class: "am-worktree-behind", prefix: "↓" },
  ahead: { class: "am-worktree-commits", prefix: "↑" },
  additions: { class: "am-stat-additions", prefix: "+" },
  deletions: { class: "am-stat-deletions", prefix: "−" },
}

function GitCount(props: { stats: WorktreeGitStats; field: keyof typeof counts; from?: number }) {
  const value = () => props.stats[props.field]
  return (
    <Show when={value() > 0}>
      <span class={counts[props.field].class}>
        {counts[props.field].prefix}<CountUp value={value()} from={props.from} />
      </span>
    </Show>
  )
}

export function WorktreeStats(props: { stats?: WorktreeGitStats }) {
  const start = createCountStart(() => props.stats !== undefined)
  return (
    <Show
      when={props.stats}
      fallback={
        <div class="am-worktree-stats-skeleton">
          <div class="am-worktree-stats-skeleton-row" />
        </div>
      }
    >
      {(stats) => (
        <Show when={hasStats(stats())}>
          <div class="am-worktree-stats">
            <GitCount stats={stats()} field="behind" from={start()} />
            <GitCount stats={stats()} field="ahead" from={start()} />
            <GitCount stats={stats()} field="additions" from={start()} />
            <GitCount stats={stats()} field="deletions" from={start()} />
            <Show when={stats().files > 0 && !stats().additions && !stats().deletions}>
              <span class="am-stat-files">
                <CountUp value={stats().files} from={start()} />f
              </span>
            </Show>
          </div>
        </Show>
      )}
    </Show>
  )
}

function prStateLabel(state: PRStatus["state"]): string {
  if (state === "draft") return "Draft"
  if (state === "merged") return "Merged"
  if (state === "closed") return "Closed"
  return "Open"
}

function runAccent(status: RunStatus | undefined): "running" | "stopping" | "success" | "error" | undefined {
  if (status?.state === "running") return "running"
  if (status?.state === "stopping") return "stopping"
  if (status?.exitCode === undefined && !status?.error) return undefined
  if (status.exitCode === 0 && !status.error) return "success"
  return "error"
}

function RunBadge(props: { status?: RunStatus }) {
  const kind = () => runAccent(props.status)
  return (
    <Show when={kind()}>
      <span class="am-run-badge" data-run-state={kind()}>
        <Icon name={kind() === "success" ? "check-small" : kind() === "error" ? "warning" : "play"} size="small" />
        <Show when={props.status?.state === "running" || props.status?.state === "stopping"}>
          <span class="am-run-badge-label">{props.status?.state === "stopping" ? "Stopping" : "Running"}</span>
        </Show>
      </span>
    </Show>
  )
}

function WorktreeSubtitle(
  props: Pick<
    WorktreeItemProps,
    "subtitle" | "summary" | "stats" | "pr" | "runStatus" | "onOpenPR" | "onOpenComments"
  > & {
    onOverComments: (over: boolean) => void
  },
) {
  return (
    <div class="am-wt-row2">
      {props.summary ?? (
        <Show when={props.subtitle}>
          <span class="am-worktree-subtitle">{props.subtitle}</span>
        </Show>
      )}
      <RunBadge status={props.runStatus} />
      <Show when={props.pr} fallback={props.stats === undefined && <div class="am-pr-badge-skeleton" />}>
        {(pr) => (
          <PRBadge
            pr={pr()}
            onOpenPR={() => props.onOpenPR?.()}
            onOverComments={props.onOverComments}
            onOpenComments={props.onOpenComments}
          />
        )}
      </Show>
    </div>
  )
}

/** Context menu item that pins or unpins the worktree. */
function PinItem(props: { t: Translate; pinned?: boolean; onToggle?: () => void }) {
  return (
    <Show when={props.onToggle}>
      <ContextMenu.Item onSelect={() => props.onToggle?.()}>
        <Icon name={props.pinned ? "pin-filled" : "pin"} size="small" />
        <ContextMenu.ItemLabel>
          {props.t(props.pinned ? "agentManager.worktree.unpin" : "agentManager.worktree.pin")}
        </ContextMenu.ItemLabel>
        <span class="session-tab-menu-hint">{props.t("session.tabs.pinHint")}</span>
      </ContextMenu.Item>
      <ContextMenu.Separator />
    </Show>
  )
}

/** Hover button that unpins a pinned worktree. It takes the place of the delete button. */
function UnpinButton(props: { t: Translate; show: boolean; onToggle?: () => void; onOver: (over: boolean) => void }) {
  return (
    <Show when={props.show}>
      <div class="am-worktree-unpin" onMouseEnter={() => props.onOver(true)} onMouseLeave={() => props.onOver(false)}>
        <Tooltip value={props.t("agentManager.worktree.unpin")} placement="top">
          <IconButton
            icon="pin-filled"
            size="small"
            variant="ghost"
            aria-label={props.t("agentManager.worktree.unpin")}
            onClick={(e: MouseEvent) => {
              e.stopPropagation()
              props.onToggle?.()
            }}
          />
        </Tooltip>
      </div>
    </Show>
  )
}

/** Hover card row that names the section a pinned worktree returns to when unpinned. */
function HomeSection(props: { t: Translate; pinned?: boolean; id?: string; sections?: SectionState[] }) {
  const section = () => (props.pinned && props.id ? props.sections?.find((item) => item.id === props.id) : undefined)
  return (
    <Show when={section()}>
      {(sec) => (
        <>
          <div class="am-hover-card-divider" />
          <div class="am-hover-card-row">
            <span class="am-hover-card-row-label">{props.t("agentManager.hoverCard.section")}</span>
            <span class="am-hover-card-row-value">
              <span
                class="am-color-swatch am-color-swatch-sm"
                style={{ background: colorCss(sec().color) ?? "var(--vscode-panel-border)" }}
              />
              {sec().name}
            </span>
          </div>
        </>
      )}
    </Show>
  )
}

function Completion(props: ParentProps<{ completed?: boolean; onEnd?: () => void }>) {
  return (
    <div
      class="am-worktree-exit"
      classList={{ "am-worktree-completed": props.completed }}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && props.completed) props.onEnd?.()
      }}
    >
      <div class="am-worktree-exit-content">{props.children}</div>
    </div>
  )
}

function Detail(props: ParentProps<{ label: string; diff?: boolean }>) {
  return (
    <div class="am-hover-card-row">
      <span class="am-hover-card-row-label">{props.label}</span>
      <span class="am-hover-card-row-value" classList={{ "am-hover-card-diff-stats": props.diff }}>
        {props.children}
      </span>
    </div>
  )
}

/** Both kinds of worktree show the same details. Only a standalone worktree supplies management actions. */
function WorktreeDetails(
  props: ParentProps<
    Pick<WorktreeItemProps, "worktree" | "sessions" | "activity" | "stats" | "pr" | "onOpenPR" | "navHint">
  >,
) {
  const { t } = useLanguage()
  const name = () =>
    props.worktree.path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1)
  return (
    <>
      <div class="am-hover-card-header">
        <div>
          <div class="am-hover-card-label">{t("agentManager.hoverCard.branch")}</div>
          <div class="am-hover-card-branch">{props.worktree.branch}</div>
          <div class="am-hover-card-meta">{formatRelativeDate(props.worktree.createdAt)}</div>
        </div>
        <Show when={props.navHint}>
          <span class="am-hover-card-keybind">{props.navHint}</span>
        </Show>
      </div>
      <Show when={props.activity !== "idle"}>
        <div class="am-hover-card-divider" />
        <div class="am-hover-card-label">{t(label(props.activity))}</div>
        <div class="am-hover-card-note">{t(description(props.activity))}</div>
      </Show>
      <div class="am-hover-card-divider" />
      <Detail label={t("agentManager.hoverCard.worktree")}>{name()}</Detail>
      <Show when={props.worktree.parentBranch}>
        <div class="am-hover-card-divider" />
        <Detail label={t("agentManager.hoverCard.base")}>{comparisonBase(props.worktree)}</Detail>
      </Show>
      <div class="am-hover-card-divider" />
      <Detail label={t("agentManager.hoverCard.sessions")}>{props.sessions}</Detail>
      {props.children}
      <Show when={hasStats(props.stats) && props.stats}>
        {(stats) => (
          <>
            <div class="am-hover-card-divider" />
            <Show when={stats().files > 0}>
              <Detail label={t("agentManager.hoverCard.files")}>
                <CountUp value={stats().files} />
              </Detail>
            </Show>
            <Show when={stats().additions > 0 || stats().deletions > 0}>
              <Detail label={t("agentManager.hoverCard.changes")} diff>
                <GitCount stats={stats()} field="additions" />
                <GitCount stats={stats()} field="deletions" />
              </Detail>
            </Show>
            <Show when={stats().ahead > 0 || stats().behind > 0}>
              <Detail label={t("agentManager.hoverCard.commits")} diff>
                <GitCount stats={stats()} field="ahead" />
                <GitCount stats={stats()} field="behind" />
              </Detail>
            </Show>
          </>
        )}
      </Show>
      <Show when={props.pr}>
        {(pr) => (
          <>
            <div class="am-hover-card-divider" />
            <Detail label={`#${pr().number}`}>
              <span class="am-pr-link" onClick={() => props.onOpenPR?.()}>
                <Icon name="link" size="small" />
              </span>
              {prStateLabel(pr().state)}
            </Detail>
            <Show when={pr().review}>
              {(review) => <Detail label={t("common.review")}>{t(reviews[review()])}</Detail>}
            </Show>
            <Show when={pr().checks.status !== "none"}>
              <Detail label={t("agentManager.pr.checks.title")}>
                {t("agentManager.pr.summary.checksPassed", { passed: pr().checks.passed, total: pr().checks.total })}
              </Detail>
            </Show>
          </>
        )}
      </Show>
    </>
  )
}

type ActionProps = Pick<
  WorktreeItemProps,
  "pendingDelete" | "pinned" | "stats" | "closeKeybind" | "onDelete" | "onCancelDelete" | "shortcut" | "onTogglePin"
> & {
  blocked: boolean
  onOver: (over: boolean) => void
}

/** Both top-level and nested worktrees use the same two-step delete interaction. */
const WorktreeActions: Component<ActionProps> = (props) => {
  const { t } = useLanguage()
  let cell: HTMLDivElement | undefined
  let trash: HTMLButtonElement | undefined
  createEffect(() => {
    if (!props.pendingDelete) return
    if (props.blocked) {
      props.onCancelDelete?.()
      return
    }
    const card = cell?.closest(".am-worktree-item")
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !card?.contains(event.target)) props.onCancelDelete?.()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      props.onCancelDelete?.()
      trash?.focus()
    }
    document.addEventListener("pointerdown", dismiss, true)
    document.addEventListener("keydown", escape, true)
    onCleanup(() => {
      document.removeEventListener("pointerdown", dismiss, true)
      document.removeEventListener("keydown", escape, true)
    })
  })

  return (
    <div class="am-wt-actions-cell" ref={cell}>
      <WorktreeStats stats={props.stats} />
      <Show when={props.pendingDelete && !props.blocked}>
        <Button
          class="am-worktree-delete-hint"
          size="small"
          variant="ghost"
          onClick={(e: MouseEvent) => {
            e.stopPropagation()
            if (!props.blocked) props.onDelete()
          }}
        >
          {t("agentManager.worktree.confirmDelete")}
        </Button>
      </Show>
      <div class="am-wt-hover-actions">
        <Show when={props.shortcut !== undefined && props.shortcut >= 2 && props.shortcut <= MAX_SHORTCUT}>
          <span class="am-shortcut-badge">
            {isMac ? "⌘" : "Ctrl+"}
            {props.shortcut}
          </span>
        </Show>
        <UnpinButton
          t={t}
          show={!!props.onTogglePin && !!props.pinned && !props.pendingDelete}
          onToggle={props.onTogglePin}
          onOver={props.onOver}
        />
        {/* A click meant for unpin must never delete a pinned worktree. */}
        <Show when={!props.blocked && !props.pendingDelete && !props.pinned}>
          <div class="am-worktree-close" onMouseEnter={() => props.onOver(true)} onMouseLeave={() => props.onOver(false)}>
            <TooltipKeybind title={t("agentManager.worktree.delete")} keybind={props.closeKeybind} placement="top">
              <IconButton
                ref={trash}
                icon="trash"
                size="small"
                variant="ghost"
                aria-label={t("agentManager.worktree.delete")}
                onClick={(e: MouseEvent) => {
                  e.stopPropagation()
                  if (props.blocked) return
                  props.onCancelDelete?.()
                  props.onDelete()
                }}
              />
            </TooltipKeybind>
          </div>
        </Show>
      </div>
    </div>
  )
}

const WorktreeName: Component<{
  as: "button" | "span"
  worktreeId: string
  label: string
  rename?: WorktreeRename
}> = (props) => {
  const { t } = useLanguage()
  return (
    <Show
      keyed
      when={props.rename?.draft(props.worktreeId)}
      fallback={
        <Dynamic
          component={props.as}
          type={props.as === "button" ? "button" : undefined}
          class="am-worktree-branch"
          onDblClick={(e: MouseEvent) => {
            e.stopPropagation()
            props.rename?.start(props.worktreeId, props.label)
          }}
          title={t("agentManager.worktree.doubleClickRename")}
        >
          <span class="am-wt-name">{props.label}</span>
        </Dynamic>
      }
    >
      {(draft) => (
        <input
          class="am-worktree-rename-input"
          aria-label={t("agentManager.worktree.rename")}
          value={draft.label}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== "Escape") return
            e.preventDefault()
            props.rename?.finish(draft, e.key === "Enter" ? e.currentTarget.value : undefined)
          }}
          onBlur={(e) => props.rename?.finish(draft, e.currentTarget.value)}
          on:pointerdown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          ref={(el) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                el.focus()
                el.select()
              }),
            )
          }
        />
      )}
    </Show>
  )
}

export const WorktreeItem: Component<WorktreeItemProps> = (props) => {
  const { t } = useLanguage()
  const state = () =>
    strongest([
      props.activity,
      !props.completed && (props.busy || props.runStatus?.state === "running") ? "busy" : "idle",
    ])
  return (
    <Completion completed={props.completed} onEnd={props.onCompletionEnd}>
      <Show when={props.groupStart}>
        <div class="am-wt-group-header">
          <Icon name="layers" size="small" />
          <span class="am-wt-group-label">{t("agentManager.worktree.versions", { count: props.groupSize })}</span>
        </div>
      </Show>
      <WorktreeRow {...props} activity={state()} blocked={props.completed || props.busy || props.blocked} />
      <Show when={props.completed}>
        <span class="am-worktree-completion-status" role="status">
          {props.label}: {t("ui.patch.action.deleted")}
        </span>
      </Show>
    </Completion>
  )
}

interface Worker {
  icon: JSX.Element
  drag: (el: HTMLDivElement) => void
  arm: () => void
}

export const WorktreeRow: Component<RowProps & { worker?: Worker }> = (props) => {
  const { t } = useLanguage()
  const [hovered, setHovered] = createSignal(false)
  const [overAction, setOverAction] = createSignal(false)
  const [overRail, setOverRail] = createSignal(false)
  const open = () =>
    hovered() &&
    !overAction() &&
    !overRail() &&
    !props.pendingDelete &&
    !props.completed &&
    !(props.worker && props.rename?.draft(props.worktree.id))
  const problem = () => props.stale || props.health !== undefined
  const pinnable = () => props.onTogglePin !== undefined
  const select = (e: MouseEvent) => {
    props.onCancelDelete?.()
    if (e.shiftKey && props.onTogglePin) {
      e.preventDefault()
      props.onTogglePin()
      return
    }
    props.onClick()
  }
  const blocked = () =>
    !!props.blocked ||
    running(props.activity) ||
    props.runStatus?.state === "running" ||
    props.runStatus?.state === "stopping"

  return (
    <WorktreeMenu
      {...props}
      blocked={blocked() || (!!props.worker && !!props.pinned)}
      onRestart={props.worker && !blocked() && !props.stale ? props.onRestart : undefined}
      onDelete={props.worker?.arm ?? props.onDelete}
      onCancelDelete={props.worker ? undefined : props.onCancelDelete}
    >
      <HoverCard
        class="am-worktree-hover-card"
        openDelay={WORKTREE_HOVER_DELAY}
        closeDelay={0}
        placement="right-start"
        gutter={8}
        open={open()}
        onOpenChange={setHovered}
        trigger={
          <ContextMenu.Trigger as="div" style={{ display: "contents" }}>
            <div
              ref={(el) => props.worker?.drag(el)}
              inert={props.completed}
              class="am-worktree-item"
              classList={{
                "am-coord-child": !!props.worker,
                "am-worktree-item-active": props.active,
                "am-worktree-pending-delete": props.pendingDelete,
                "am-wt-grouped": props.grouped,
                "am-wt-group-end": props.groupEnd,
              }}
              data-sidebar-id={props.preview || props.completed ? undefined : (props.sidebarId ?? props.worktree.id)}
              data-pinned={!props.worker && props.pinned ? "true" : undefined}
              on:pointerenter={() => props.worker && setOverAction(false)}
              on:pointerdown={() => props.worker && setOverAction(true)}
              // The PR rail has its own tooltips, so the card's details step aside while the pointer is on it.
              on:pointerover={(e) => setOverRail(e.target instanceof Element && !!e.target.closest(".am-coord-prs"))}
              onMouseDown={(e) => {
                // Shift+mousedown extends the text selection. Stop it so Shift+click only pins.
                if (e.shiftKey && pinnable()) e.preventDefault()
              }}
              onClick={select}
            >
              <div class="am-wt-icon" data-activity={props.activity} aria-label={t(label(props.activity))}>
                {props.worker?.icon ?? (
                  <ActivityIcon state={props.activity} idle={<Icon name="branch" size="small" />} />
                )}
              </div>
              <div class="am-wt-content">
                <div class="am-wt-row1">
                  <Show when={problem()}>
                    <HealthBadge health={props.health} branch={props.worktree.branch} />
                  </Show>
                  <WorktreeName
                    as={props.worker ? "button" : "span"}
                    worktreeId={props.worktree.id}
                    label={props.label}
                    rename={props.rename}
                  />
                  <WorktreeActions {...props} blocked={blocked()} onOver={setOverAction} />
                </div>
                <WorktreeSubtitle
                  {...props}
                  onOverComments={setOverAction}
                  onOpenComments={() => {
                    if (!props.worker) setHovered(false)
                    props.onOpenComments?.()
                  }}
                />
              </div>
            </div>
          </ContextMenu.Trigger>
        }
      >
        <div class="am-hover-card">
          <WorktreeDetails {...props}>
            <Show when={!props.worker}>
              <HomeSection t={t} pinned={props.pinned} id={props.currentSectionId} sections={props.sections} />
            </Show>
            <Show when={problem()}>
              <HealthSection
                t={t}
                health={props.health}
                branch={props.worktree.branch}
                sessions={props.sessions}
                onRestore={props.onRestore}
                onRemoveStale={props.onRemoveStale}
                onRemoveKeepSessions={props.onRemoveKeepSessions}
              />
            </Show>
          </WorktreeDetails>
          <Show when={!props.worker}>
            {props.agents}
            <div class="am-hover-card-divider" />
            <div class="am-hover-card-hint">
              <Icon name="edit" size="small" />
              <span>{t("agentManager.worktree.doubleClickRename")}</span>
            </div>
            <Show when={pinnable()}>
              <div class="am-hover-card-hint">
                <Icon name="pin" size="small" />
                <span>{t("session.tabs.pinHint")}</span>
              </div>
            </Show>
          </Show>
        </div>
      </HoverCard>
    </WorktreeMenu>
  )
}

export function RestartWorkerItem(props: { onSelect: () => void }) {
  const { t } = useLanguage()
  return (
    <ContextMenu.Item onSelect={props.onSelect}>
      <Icon name="branch" size="small" />
      <ContextMenu.ItemLabel>{t("agentManager.coordination.continueInNewWorktree")}</ContextMenu.ItemLabel>
    </ContextMenu.Item>
  )
}

function WorktreeMenu(props: ParentProps<MenuProps>) {
  const { t } = useLanguage()
  // The closing menu would otherwise take focus back from the inline editor.
  let rename = false
  onCleanup(() => (rename = false))
  return (
    <ContextMenu>
      {props.children}
      <ContextMenu.Portal>
        <ContextMenu.Content
          class="am-ctx-menu"
          onCloseAutoFocus={(event) => {
            if (!rename) return
            rename = false
            event.preventDefault()
            props.rename?.start(props.worktree.id, props.label)
          }}
        >
          <Show when={props.onNewWorker && !props.stale}>
            <ContextMenu.Item onSelect={() => props.onNewWorker?.()}>
              <Icon name="plus" size="small" />
              <ContextMenu.ItemLabel>{t("agentManager.worker.add")}</ContextMenu.ItemLabel>
            </ContextMenu.Item>
            <ContextMenu.Separator />
          </Show>
          <PinItem t={t} pinned={props.pinned} onToggle={props.onTogglePin} />
          <ContextMenu.Item onSelect={() => (rename = true)}>
            <Icon name="edit" size="small" />
            <ContextMenu.ItemLabel>{t("agentManager.worktree.rename")}</ContextMenu.ItemLabel>
          </ContextMenu.Item>
          <Show when={props.onRestart}>{(restart) => <RestartWorkerItem onSelect={restart()} />}</Show>
          <Show when={!props.blocked}>
            <ContextMenu.Item
              onSelect={() => {
                if (props.blocked) return
                props.onCancelDelete?.()
                props.onDelete()
              }}
            >
              <Icon name="trash" size="small" />
              <ContextMenu.ItemLabel>{t("agentManager.worktree.delete")}</ContextMenu.ItemLabel>
              <Show when={props.closeKeybind}>
                <span class="am-menu-shortcut">
                  {parseBindingTokens(props.closeKeybind).map((token) => (
                    <kbd class="am-menu-key">{token}</kbd>
                  ))}
                </span>
              </Show>
            </ContextMenu.Item>
          </Show>
          <ContextMenu.Separator />
          <ContextMenu.Item onSelect={() => props.onOpen()}>
            <Icon name="open-file" size="small" />
            <ContextMenu.ItemLabel>{t("agentManager.worktree.openInVscode")}</ContextMenu.ItemLabel>
            <Show when={props.openKeybind}>
              <span class="am-menu-shortcut">
                {parseBindingTokens(props.openKeybind).map((token) => (
                  <kbd class="am-menu-key">{token}</kbd>
                ))}
              </span>
            </Show>
          </ContextMenu.Item>
          <Show when={props.onUpdateBase && !props.stale}>
            <ContextMenu.Item onSelect={() => props.onUpdateBase?.()}>
              <Icon name="branch" size="small" />
              <ContextMenu.ItemLabel>{t("agentManager.updateBase.title")}</ContextMenu.ItemLabel>
            </ContextMenu.Item>
          </Show>
          <Show when={props.onChangeBase && !props.stale}>
            <ContextMenu.Item onSelect={() => props.onChangeBase?.()}>
              <Icon name="branch" size="small" />
              <ContextMenu.ItemLabel>{t("agentManager.dialog.baseBranch")}…</ContextMenu.ItemLabel>
            </ContextMenu.Item>
          </Show>
          <ContextMenu.Item onSelect={() => props.onCopyPath()}>
            <Icon name="copy" size="small" />
            <ContextMenu.ItemLabel>{t("agentManager.worktree.copyPath")}</ContextMenu.ItemLabel>
          </ContextMenu.Item>
          <Show when={props.onMoveToNewSection}>
            <ContextMenu.Separator />
            <ContextMenu.Item onSelect={() => props.onMoveToNewSection?.()}>
              <Icon name="plus" size="small" />
              <ContextMenu.ItemLabel>{t("agentManager.worktree.newSection")}</ContextMenu.ItemLabel>
            </ContextMenu.Item>
          </Show>
          <Show when={props.sections && props.sections.length > 0}>
            <ContextMenu.Separator />
            <ContextMenu.Item onSelect={() => props.onMoveToSection?.(null)}>
              <Show when={!props.currentSectionId}>
                <Icon name="check" size="small" />
              </Show>
              <ContextMenu.ItemLabel>{t("agentManager.worktree.ungrouped")}</ContextMenu.ItemLabel>
            </ContextMenu.Item>
            <For each={props.sections}>
              {(sec) => (
                <ContextMenu.Item onSelect={() => props.onMoveToSection?.(sec.id)}>
                  <Show
                    when={props.currentSectionId === sec.id}
                    fallback={
                      <span
                        class="am-color-swatch am-color-swatch-sm"
                        style={{ background: colorCss(sec.color) ?? "var(--vscode-panel-border)" }}
                      />
                    }
                  >
                    <Icon name="check" size="small" />
                  </Show>
                  <ContextMenu.ItemLabel>{sec.name}</ContextMenu.ItemLabel>
                </ContextMenu.Item>
              )}
            </For>
          </Show>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  )
}
