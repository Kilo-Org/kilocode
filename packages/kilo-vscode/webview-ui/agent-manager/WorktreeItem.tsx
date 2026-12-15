/**
 * Sidebar worktree item with inline delete confirmation, HoverCard, rename, and stats.
 * Extracted from AgentManagerApp for reuse and visual-regression testing via Storybook.
 */
import { Component, For, Show, createEffect, createSignal, onCleanup, type JSX, type ParentProps } from "solid-js"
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
import { formatRelativeDate } from "../src/utils/date"

import { parseBindingTokens } from "../src/utils/keybind-tokens"
import { PRBadge, reviews } from "./coordination/PRBadge"
import "./coordination/coordination.css"

export { prBadgeIndicator, prChecksRunning, type PRBadgeIndicator } from "./coordination/PRBadge"

// Let pointerleave cancel the card before mounting and positioning it on rows crossed in transit.
export const WORKTREE_HOVER_DELAY = 180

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

export function HealthBadge(props: { health?: WorktreeHealth; branch: string }) {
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
export const HealthSection: Component<{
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

interface WorktreeItemProps {
  preview?: boolean
  worktree: WorktreeState
  /** Stable composite ID used by multi-project sidebar bodies. */
  sidebarId?: string
  /** Display label (resolved from label, first session title, or branch). */
  label: string
  /** Branch name shown as subtitle when it differs from the label. */
  subtitle?: string
  active: boolean
  pendingDelete: boolean
  completed?: boolean
  onCompletionEnd?: () => void
  busy: boolean
  activity: Activity
  blocked?: boolean
  /**
   * The worktree has a problem the user can act on. Drives the stale styling and hides actions that
   * need a live directory, so an indeterminate `unavailable` health must not set it — see
   * {@link actionable}.
   */
  stale: boolean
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
  grouped: boolean
  /** Whether this is the first item in a group. */
  groupStart: boolean
  /** Whether this is the last item in a group. */
  groupEnd: boolean
  /** Group size (only used when groupStart is true). */
  groupSize: number
  /** Whether renaming is active on this item. */
  renaming: boolean
  /** Current rename input value. */
  renameValue: string
  /** Keybinding string for the close/delete action. */
  closeKeybind: string
  /** Keybinding string for the open-in-vscode action. */
  openKeybind: string
  /** PR status for this worktree's branch, or null if no PR. */
  pr?: PRStatus
  runStatus?: RunStatus
  /** Callback when the PR badge is clicked. */
  onOpenPR?: () => void
  onOpenComments?: () => void
  /** Available sections for the "Move to Section" submenu. */
  sections?: SectionState[]
  /** ID of the section this worktree currently belongs to (for disabling current item). */
  currentSectionId?: string
  /** Move this worktree to a section (or null for ungrouped). */
  onMoveToSection?: (sectionId: string | null) => void
  /** Move this worktree to a new section. */
  onMoveToNewSection?: () => void
  /** Pinned worktrees lead the sidebar and hide the hover delete button. */
  pinned?: boolean
  /** Toggle the pin. Shift+click on the row calls it too. */
  onTogglePin?: () => void
  /** The summary of the agents a session in this worktree coordinates, on the second line. */
  summary?: JSX.Element
  /** The PRs of those agents, in the hover card. */
  agents?: JSX.Element

  onClick: () => void
  onDelete: (e: MouseEvent) => void
  onCancelDelete?: () => void
  onStartRename: (current: string) => void
  onRenameInput: (value: string) => void
  onCommitRename: () => void
  onCancelRename: () => void
  onRemoveStale: () => void
  onCopyPath: () => void
  onOpen: () => void
  onUpdateBase?: () => void
  onChangeBase?: () => void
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

export function WorktreeSubtitle(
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
export function WorktreeDetails(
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

export const WorktreeItem: Component<WorktreeItemProps> = (props) => {
  const { t } = useLanguage()
  const [hovered, setHovered] = createSignal(false)
  const [overAction, setOverAction] = createSignal(false)
  const [overRail, setOverRail] = createSignal(false)
  let card: HTMLDivElement | undefined
  let trash: HTMLButtonElement | undefined
  const state = () =>
    strongest([
      props.activity,
      !props.completed && (props.busy || props.runStatus?.state === "running") ? "busy" : "idle",
    ])
  /** Any health problem worth surfacing on the row, actionable or merely indeterminate. */
  const problem = () => props.stale || props.health !== undefined
  const pinnable = () => props.onTogglePin !== undefined
  const pin = () => (props.pinned ? "true" : undefined)
  const unpinnable = () => pinnable() && props.pinned === true && !props.pendingDelete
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
    props.completed ||
    props.busy ||
    props.blocked ||
    running(state()) ||
    props.runStatus?.state === "running" ||
    props.runStatus?.state === "stopping"

  const deletable = () => !blocked() && !props.pendingDelete && !props.pinned

  createEffect(() => {
    if (!props.pendingDelete) return
    if (blocked()) {
      props.onCancelDelete?.()
      return
    }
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
    <Completion completed={props.completed} onEnd={props.onCompletionEnd}>
      <Show when={props.groupStart}>
        <div class="am-wt-group-header">
          <Icon name="layers" size="small" />
          <span class="am-wt-group-label">{t("agentManager.worktree.versions", { count: props.groupSize })}</span>
        </div>
      </Show>
      <ContextMenu>
        <HoverCard
          class="am-worktree-hover-card"
          openDelay={WORKTREE_HOVER_DELAY}
          closeDelay={0}
          placement="right-start"
          gutter={8}
          open={hovered() && !overAction() && !overRail() && !props.pendingDelete && !props.completed}
          onOpenChange={(open) => setHovered(open)}
          trigger={
            <ContextMenu.Trigger as="div" style={{ display: "contents" }}>
              <div
                ref={card}
                inert={props.completed}
                class="am-worktree-item"
                classList={{
                  "am-worktree-item-active": props.active,
                  "am-worktree-pending-delete": props.pendingDelete,
                  "am-wt-grouped": props.grouped,
                  "am-wt-group-end": props.groupEnd,
                }}
                data-sidebar-id={props.preview || props.completed ? undefined : (props.sidebarId ?? props.worktree.id)}
                data-pinned={pin()}
                // The PR rail has its own tooltips, so the card's details step aside while the pointer is on it.
                on:pointerover={(e) => setOverRail(e.target instanceof Element && !!e.target.closest(".am-coord-prs"))}
                onMouseDown={(e) => {
                  // Shift+mousedown extends the text selection. Stop it so Shift+click only pins.
                  if (e.shiftKey && pinnable()) e.preventDefault()
                }}
                onClick={select}
              >
                <div class="am-wt-icon" data-activity={state()} aria-label={t(label(state()))}>
                  <ActivityIcon state={state()} idle={<Icon name="branch" size="small" />} />
                </div>
                <div class="am-wt-content">
                  <div class="am-wt-row1">
                    <Show when={problem()}>
                      <HealthBadge health={props.health} branch={props.worktree.branch} />
                    </Show>
                    <Show
                      when={props.renaming}
                      fallback={
                        <span
                          class="am-worktree-branch"
                          onDblClick={(e) => {
                            e.stopPropagation()
                            props.onStartRename(props.label)
                          }}
                          title={t("agentManager.worktree.doubleClickRename")}
                        >
                          {/* Inner span keeps the finish strikethrough tight to the text. */}
                          <span class="am-wt-name">{props.label}</span>
                        </span>
                      }
                    >
                      <input
                        class="am-worktree-rename-input"
                        value={props.renameValue}
                        onInput={(e) => props.onRenameInput(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault()
                            props.onCommitRename()
                          }
                          if (e.key === "Escape") {
                            e.preventDefault()
                            props.onCancelRename()
                          }
                        }}
                        onBlur={() => props.onCommitRename()}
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
                    </Show>
                    <div class="am-wt-actions-cell">
                      <WorktreeStats stats={props.stats} />
                      <Show when={props.pendingDelete && !blocked()}>
                        <Button
                          class="am-worktree-delete-hint"
                          size="small"
                          variant="ghost"
                          onClick={(e: MouseEvent) => {
                            e.stopPropagation()
                            if (!blocked()) props.onDelete(e)
                          }}
                        >
                          {t("agentManager.worktree.confirmDelete")}
                        </Button>
                      </Show>
                      <div class="am-wt-hover-actions">
                        <Show
                          when={props.shortcut !== undefined && props.shortcut >= 2 && props.shortcut <= MAX_SHORTCUT}
                        >
                          <span class="am-shortcut-badge">
                            {isMac ? "⌘" : "Ctrl+"}
                            {props.shortcut}
                          </span>
                        </Show>
                        <UnpinButton t={t} show={unpinnable()} onToggle={props.onTogglePin} onOver={setOverAction} />
                        {/* A pinned worktree has no hover delete button, so a click meant for
                            the unpin button cannot delete it. Delete stays on the context menu. */}
                        <Show when={deletable()}>
                          <div
                            class="am-worktree-close"
                            onMouseEnter={() => setOverAction(true)}
                            onMouseLeave={() => setOverAction(false)}
                          >
                            <TooltipKeybind
                              title={t("agentManager.worktree.delete")}
                              keybind={props.closeKeybind}
                              placement="top"
                            >
                              <IconButton
                                ref={trash}
                                icon="trash"
                                size="small"
                                variant="ghost"
                                aria-label={t("agentManager.worktree.delete")}
                                onClick={(e: MouseEvent) => {
                                  e.stopPropagation()
                                  if (blocked()) return
                                  props.onCancelDelete?.()
                                  props.onDelete(e)
                                }}
                              />
                            </TooltipKeybind>
                          </div>
                        </Show>
                      </div>
                    </div>
                  </div>
                  <WorktreeSubtitle
                    {...props}
                    onOverComments={setOverAction}
                    onOpenComments={() => {
                      setHovered(false)
                      props.onOpenComments?.()
                    }}
                  />
                </div>
              </div>
            </ContextMenu.Trigger>
          }
        >
          <div class="am-hover-card">
            <WorktreeDetails {...props} activity={state()}>
              <HomeSection t={t} pinned={props.pinned} id={props.currentSectionId} sections={props.sections} />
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
          </div>
        </HoverCard>
        <ContextMenu.Portal>
          <ContextMenu.Content class="am-ctx-menu">
            <PinItem t={t} pinned={props.pinned} onToggle={props.onTogglePin} />
            <ContextMenu.Item onSelect={() => props.onStartRename(props.label)}>
              <Icon name="edit" size="small" />
              <ContextMenu.ItemLabel>{t("agentManager.worktree.rename")}</ContextMenu.ItemLabel>
            </ContextMenu.Item>
            <Show when={!blocked()}>
              <ContextMenu.Item
                onSelect={() => {
                  if (blocked()) return
                  props.onCancelDelete?.()
                  props.onDelete(new MouseEvent("click"))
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
            <ContextMenu.Separator />
            <ContextMenu.Item onSelect={() => props.onMoveToNewSection?.()}>
              <Icon name="plus" size="small" />
              <ContextMenu.ItemLabel>{t("agentManager.worktree.newSection")}</ContextMenu.ItemLabel>
            </ContextMenu.Item>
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
      <Show when={props.completed}>
        <span class="am-worktree-completion-status" role="status">
          {props.label}: {t("ui.patch.action.deleted")}
        </span>
      </Show>
    </Completion>
  )
}
