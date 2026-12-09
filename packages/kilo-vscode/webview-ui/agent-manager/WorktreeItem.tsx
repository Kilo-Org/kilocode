/**
 * Sidebar worktree item with inline delete confirmation, HoverCard, rename, and stats.
 * Extracted from AgentManagerApp for reuse and visual-regression testing via Storybook.
 */
import { Component, For, Match, Show, Switch, createEffect, createSignal, onCleanup, type ParentProps } from "solid-js"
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

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent)

type WorktreeHealth = "absent-restorable" | "absent-gone" | "unregistered" | "unavailable"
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
  onRemoveStale: () => void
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
      <Show when={actionable(props.health) || props.health === undefined}>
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
  health?: "absent-restorable" | "absent-gone" | "unregistered" | "unavailable"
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

/**
 * Accent color for a PR badge, derived from the PR's lifecycle state
 * (open/draft/merged/closed). The one exception is an open PR with checks still
 * running, which uses amber and pulses its background (see prChecksRunning) — a
 * transient, unambiguous signal since no lifecycle state uses amber. Terminal CI
 * and review results are conveyed by a separate status icon (see prBadgeIndicator)
 * so a failing check is not mistaken for a closed PR.
 */
/** True while an open PR's checks are still running — drives the pulsing amber badge. */
export function prChecksRunning(pr: PRStatus): boolean {
  return pr.state === "open" && pr.checks.status === "pending"
}

export type PRBadgeIndicator = "failure" | "changes" | "approved" | "none"

/**
 * Terminal CI/review status shown as an icon overlaid on the PR badge, independent
 * of the badge's state-based accent color. Running checks are not represented here —
 * they are shown by the pulsing amber background instead. Terminal PRs (merged/closed)
 * show no indicator since their checks are no longer actionable.
 */
export function prBadgeIndicator(pr: PRStatus): PRBadgeIndicator {
  if (pr.state === "merged" || pr.state === "closed") return "none"
  if (pr.checks.status === "failure") return "failure"
  if (pr.review === "changes_requested") return "changes"
  if (pr.review === "approved") return "approved"
  return "none"
}

function prStateLabel(state: PRStatus["state"]): string {
  if (state === "draft") return "Draft"
  if (state === "merged") return "Merged"
  if (state === "closed") return "Closed"
  return "Open"
}

function reviewLabel(review: string): string {
  if (review === "approved") return "Approved"
  if (review === "changes_requested") return "Changes Requested"
  return "Pending"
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

export const WorktreeItem: Component<WorktreeItemProps> = (props) => {
  const { t } = useLanguage()
  const [hovered, setHovered] = createSignal(false)
  const [overAction, setOverAction] = createSignal(false)
  let card: HTMLDivElement | undefined
  let trash: HTMLButtonElement | undefined
  const start = createCountStart(() => props.stats !== undefined)
  const state = () =>
    strongest([
      props.activity,
      !props.completed && (props.busy || props.runStatus?.state === "running") ? "busy" : "idle",
    ])
  /** Any health problem worth surfacing on the row, actionable or merely indeterminate. */
  const problem = () => props.stale || props.health !== undefined
  /** `unavailable` is "not checked", so it gets a question mark rather than a warning triangle. */
  const badge = () => (props.health === "unavailable" ? "help" : "warning")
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

  const handleOpenPR = (e: MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    props.onOpenPR?.()
  }

  /** Worktree directory basename shown in the hover card (e.g. "decorous-taker"). */
  const name = () => {
    const p = props.worktree.path.replace(/[\\/]+$/, "")
    const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"))
    return i >= 0 ? p.slice(i + 1) : p
  }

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
          openDelay={0}
          closeDelay={0}
          placement="right-start"
          gutter={8}
          open={hovered() && !overAction() && !props.pendingDelete && !props.completed}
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
                  {/* Row 1: label + stale badge + stats/hover-actions overlay */}
                  <div class="am-wt-row1">
                    <Show when={problem()}>
                      <Tooltip
                        value={
                          props.health
                            ? healthNote(t, props.health, props.worktree.branch)
                            : t("agentManager.worktree.staleTooltip")
                        }
                        placement="top"
                        contentClass="am-tooltip-wrap"
                      >
                        <span class="am-worktree-stale-badge" data-health={props.health}>
                          <Icon name={badge()} size="small" />
                        </span>
                      </Tooltip>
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
                    {/* Grid cell: stats visible by default, hover actions on top */}
                    <div class="am-wt-actions-cell">
                      <Show when={props.stats === undefined}>
                        <div class="am-worktree-stats-skeleton">
                          <div class="am-worktree-stats-skeleton-row" />
                        </div>
                      </Show>
                      <Show when={hasStats(props.stats)}>
                        <div class="am-worktree-stats">
                          <Show when={props.stats!.behind > 0}>
                            <span class="am-worktree-behind">
                              ↓<CountUp value={props.stats!.behind} from={start()} />
                            </span>
                          </Show>
                          <Show when={props.stats!.ahead > 0}>
                            <span class="am-worktree-commits">
                              ↑<CountUp value={props.stats!.ahead} from={start()} />
                            </span>
                          </Show>
                          <Show
                            when={props.stats!.additions > 0 || props.stats!.deletions > 0}
                            fallback={
                              <Show when={props.stats!.files > 0}>
                                <span class="am-stat-files">
                                  <CountUp value={props.stats!.files} from={start()} />f
                                </span>
                              </Show>
                            }
                          >
                            <Show when={props.stats!.additions > 0}>
                              <span class="am-stat-additions">
                                +<CountUp value={props.stats!.additions} from={start()} />
                              </span>
                            </Show>
                            <Show when={props.stats!.deletions > 0}>
                              <span class="am-stat-deletions">
                                −<CountUp value={props.stats!.deletions} from={start()} />
                              </span>
                            </Show>
                          </Show>
                        </div>
                      </Show>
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
                  {/* Row 2: branch subtitle + PR badge */}
                  <div class="am-wt-row2">
                    <Show when={props.subtitle}>
                      <span class="am-worktree-subtitle">{props.subtitle}</span>
                    </Show>
                    <RunBadge status={props.runStatus} />
                    <Show
                      when={props.pr}
                      fallback={
                        <Show when={props.stats === undefined}>
                          <div class="am-pr-badge-skeleton" />
                        </Show>
                      }
                    >
                      {(pr) => {
                        const indicator = () => prBadgeIndicator(pr())
                        const count = () => pr().unresolvedThreads ?? pr().comments?.unresolved ?? 0
                        const tooltip = () =>
                          t(
                            count() === 1
                              ? "agentManager.pr.comment.unresolvedThread"
                              : "agentManager.pr.comment.unresolvedThreads",
                            { count: count() },
                          )
                        return (
                          <span
                            class="am-pr-badge"
                            classList={{
                              "am-pr-accent-draft": pr().state === "draft",
                              "am-pr-accent-merged": pr().state === "merged",
                              "am-pr-accent-closed": pr().state === "closed",
                              "am-pr-accent-pending": pr().state === "open" && pr().checks.status === "pending",
                              "am-pr-accent-open": pr().state === "open" && pr().checks.status !== "pending",
                              "am-pr-badge-pending": prChecksRunning(pr()),
                            }}
                            onClick={handleOpenPR}
                          >
                            <Icon name="pull-request" size="small" />
                            <span class="am-pr-badge-number">#{pr().number}</span>
                            <Switch>
                              <Match when={indicator() === "failure"}>
                                <Icon
                                  name="circle-x-outline"
                                  size="small"
                                  class="am-pr-badge-status"
                                  data-status="failure"
                                />
                              </Match>
                              <Match when={indicator() === "changes"}>
                                <Icon name="warning" size="small" class="am-pr-badge-status" data-status="changes" />
                              </Match>
                              <Match when={indicator() === "approved"}>
                                <Icon
                                  name="circle-check"
                                  size="small"
                                  class="am-pr-badge-status"
                                  data-status="approved"
                                />
                              </Match>
                            </Switch>
                            <Show when={count() > 0}>
                              <Tooltip value={tooltip()} placement="top">
                                <Button
                                  class="am-pr-badge-comments"
                                  variant="ghost"
                                  size="small"
                                  aria-label={tooltip()}
                                  onMouseEnter={() => setOverAction(true)}
                                  onMouseLeave={() => setOverAction(false)}
                                  onClick={(e: MouseEvent) => {
                                    e.stopPropagation()
                                    e.preventDefault()
                                    setHovered(false)
                                    props.onOpenComments?.()
                                  }}
                                >
                                  <Icon name="speech-bubble" size="small" />
                                  <span>{count()}</span>
                                </Button>
                              </Tooltip>
                            </Show>
                          </span>
                        )
                      }}
                    </Show>
                  </div>
                </div>
              </div>
            </ContextMenu.Trigger>
          }
        >
          <div class="am-hover-card">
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
            <Show when={state() !== "idle"}>
              <div class="am-hover-card-divider" />
              <div class="am-hover-card-label">{t(label(state()))}</div>
              <div class="am-hover-card-note">{t(description(state()))}</div>
            </Show>
            <div class="am-hover-card-divider" />
            <div class="am-hover-card-row">
              <span class="am-hover-card-row-label">{t("agentManager.hoverCard.worktree")}</span>
              <span class="am-hover-card-row-value">{name()}</span>
            </div>
            <Show when={props.worktree.parentBranch}>
              <div class="am-hover-card-divider" />
              <div class="am-hover-card-row">
                <span class="am-hover-card-row-label">{t("agentManager.hoverCard.base")}</span>
                <span class="am-hover-card-row-value">{comparisonBase(props.worktree)}</span>
              </div>
            </Show>
            <div class="am-hover-card-divider" />
            <div class="am-hover-card-row">
              <span class="am-hover-card-row-label">{t("agentManager.hoverCard.sessions")}</span>
              <span class="am-hover-card-row-value">{props.sessions}</span>
            </div>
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
            <Show when={hasStats(props.stats)}>
              <div class="am-hover-card-divider" />
              <Show when={props.stats!.files > 0}>
                <div class="am-hover-card-row">
                  <span class="am-hover-card-row-label">{t("agentManager.hoverCard.files")}</span>
                  <span class="am-hover-card-row-value">
                    <CountUp value={props.stats!.files} />
                  </span>
                </div>
              </Show>
              <Show when={props.stats!.additions > 0 || props.stats!.deletions > 0}>
                <div class="am-hover-card-row">
                  <span class="am-hover-card-row-label">{t("agentManager.hoverCard.changes")}</span>
                  <span class="am-hover-card-row-value am-hover-card-diff-stats">
                    <Show when={props.stats!.additions > 0}>
                      <span class="am-stat-additions">
                        +<CountUp value={props.stats!.additions} />
                      </span>
                    </Show>
                    <Show when={props.stats!.deletions > 0}>
                      <span class="am-stat-deletions">
                        −<CountUp value={props.stats!.deletions} />
                      </span>
                    </Show>
                  </span>
                </div>
              </Show>
              <Show when={props.stats!.ahead > 0 || props.stats!.behind > 0}>
                <div class="am-hover-card-row">
                  <span class="am-hover-card-row-label">{t("agentManager.hoverCard.commits")}</span>
                  <span class="am-hover-card-row-value am-hover-card-diff-stats">
                    <Show when={props.stats!.ahead > 0}>
                      <span class="am-worktree-commits">
                        ↑<CountUp value={props.stats!.ahead} />
                      </span>
                    </Show>
                    <Show when={props.stats!.behind > 0}>
                      <span class="am-worktree-behind">
                        ↓<CountUp value={props.stats!.behind} />
                      </span>
                    </Show>
                  </span>
                </div>
              </Show>
            </Show>
            <Show when={props.pr}>
              {(pr) => (
                <>
                  <div class="am-hover-card-divider" />
                  <div class="am-hover-card-row">
                    <span class="am-hover-card-row-label">PR #{pr().number}</span>
                    <span class="am-hover-card-row-value">
                      <span class="am-pr-link" onClick={handleOpenPR}>
                        <Icon name="link" size="small" />
                      </span>
                      {prStateLabel(pr().state)}
                    </span>
                  </div>
                  <Show when={pr().review}>
                    <div class="am-hover-card-row">
                      <span class="am-hover-card-row-label">Review</span>
                      <span class="am-hover-card-row-value">{reviewLabel(pr().review!)}</span>
                    </div>
                  </Show>
                  <div class="am-hover-card-row">
                    <span class="am-hover-card-row-label">Checks</span>
                    <span class="am-hover-card-row-value">
                      {pr().checks.passed}/{pr().checks.total} passed
                    </span>
                  </div>
                </>
              )}
            </Show>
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
