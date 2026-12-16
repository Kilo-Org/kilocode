// Only owned worktrees appear here. Pending and released agents have no live checkout to inspect.
import { Index, Show, createEffect, createMemo, createSignal, createUniqueId, onCleanup, type Component } from "solid-js"
import { DragDropProvider, DragDropSensors, DragOverlay, createDraggable } from "@thisbeyond/solid-dnd"
import { AgentAvatar } from "@kilocode/kilo-ui/agent-avatar"
import { ContextMenu } from "@kilocode/kilo-ui/context-menu"
import { HoverCard } from "@kilocode/kilo-ui/hover-card"
import { Icon } from "@kilocode/kilo-ui/icon"
import { useBridge } from "../v2/vscode"
import type { RunStatus, WorktreeGitStats, WorktreeState } from "../../src/types/messages/agent-manager"
import { ActivityIcon } from "../../src/components/shared/ActivityIcon"
import { ClearFinished } from "../../src/components/chat/AgentStack"
import { dismissAgents } from "../../src/v2/cleared-agents"
import {
  beginPromptMentionDrop,
  cancelPromptMentionDrop,
  endPromptMentionDrop,
  type PromptMentionDrop,
} from "../../src/utils/prompt-mention-drop"
import { label, running } from "../v2/activity"
import {
  actionable,
  HealthBadge,
  HealthSection,
  RestartWorkerItem,
  WORKTREE_HOVER_DELAY,
  WorktreeDetails,
  WorktreeMenu,
  WorktreeName,
  WorktreeActions,
  WorktreeSubtitle,
  type WorktreeCommands,
  type WorktreeHealth,
} from "../WorktreeItem"
import type { WorktreeDelete } from "../worktree-delete"
import type { WorktreeRename } from "../worktree-rename"
import { PRBadge } from "./PRBadge"
import { childDrop, summary, type ChildRow } from "./children"
import { partitionPRs } from "./pr-status"
import "./coordination.css"

type Translate = (key: string, params?: Record<string, string | number>) => string

export const FACES = 3

export function hasFace(row: ChildRow) {
  return !!row.sessionId && (running(row.activity) || row.activity === "waiting")
}

/** The single count is the size of the whole group, including pending and released agents. */
export const ChildSummary: Component<{
  rows: ChildRow[]
  expanded: boolean
  onToggle: () => void
  shortcut?: string
  /** How many faces fit beside the PR rail, as measured by the rail. */
  faces?: number
  t: Translate
}> = (props) => {
  const counts = createMemo(() => summary(props.rows))
  const label = () => {
    const action = props.t(props.expanded ? "agentManager.coordination.collapse" : "agentManager.coordination.expand")
    return `${action} (${counts().total})`
  }
  const title = () =>
    [
      label(),
      counts().working && props.t("agentManager.coordination.working", { count: counts().working }),
      counts().attention && `${props.t("agentManager.coordination.needsYou")}: ${counts().attention}`,
      counts().merged && props.t("agentManager.coordination.merged", { count: counts().merged }),
    ]
      .filter(Boolean)
      .join(" · ")
  // Agents that work or wait for the user keep a face on the collapsed card, working first. The PR rail covers the rest.
  const active = createMemo(() =>
    props.rows
      .filter(hasFace)
      .sort((a, b) => Number(running(b.activity)) - Number(running(a.activity))),
  )
  const faces = createMemo(() => active().slice(0, props.faces ?? FACES))
  const more = () => active().length - faces().length
  return (
    <button
      type="button"
      class="am-coord-summary"
      aria-expanded={props.expanded}
      aria-label={label()}
      title={title()}
      on:pointerdown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        props.onToggle()
      }}
    >
      <Icon name="chevron-right" size="small" />
      <Show when={faces().length > 0}>
        <span class="am-coord-faces">
          <Index each={faces()}>
            {(row) => <AgentAvatar id={row().sessionId!} status={running(row().activity) ? "running" : undefined} />}
          </Index>
        </span>
        <Show when={more() > 0}>
          <span class="am-coord-more">+{more()}</span>
        </Show>
      </Show>
      <span class="am-coord-count">{counts().total}</span>
      <Show when={props.shortcut}>{(key) => <kbd class="am-coord-key">{key()}</kbd>}</Show>
    </button>
  )
}

export interface SidebarChild extends ChildRow {
  createdAt?: string
  worktree?: WorktreeState
  sessions?: number
  stats?: WorktreeGitStats
  runStatus?: RunStatus
  health?: WorktreeHealth
  stale?: boolean
  active: boolean
  navHint?: string
  freedBranch?: string
}

interface RowActions {
  /** The project the rows belong to, which also prefixes their sidebar IDs for keyboard navigation and scrolling. */
  project: string
  deletion: WorktreeDelete
  rename: WorktreeRename
  commands: (worktree: WorktreeState) => WorktreeCommands
  openKeybind: string
  blocked: (id: string) => boolean
  closeKeybind: string
  t: Translate
  onOpenPR: (worktreeId: string) => void
  onOpenComments: (worktreeId: string) => void
  /** Select the worker's own session until release, then inspect it beside its parent. */
  onView: (row: SidebarChild) => void
}

type ChildProps = {
  item: SidebarChild
  drag: (element: HTMLElement, item: () => SidebarChild) => void
}

export const ChildRows: Component<RowActions & {
  rows: SidebarChild[]
  busy: (id: string) => boolean
  showMerged: boolean
  setShowMerged: (open: boolean) => void
}> = (props) => {
  onCleanup(() => props.setShowMerged(false))
  // Cleanup moves workers between host lists. Keep the original order of live rows and merged rows in creation order.
  const partitioned = createMemo(() =>
    partitionPRs(props.rows, (a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "")),
  )
  const live = () => partitioned().live
  const merged = () => partitioned().merged
  // The Local row can group workers from several parent conversations.
  const clearable = createMemo(() => {
    const groups = new Map<string, string[]>()
    for (const row of props.rows) {
      if (!row.clearKey || !row.parentSessionId) continue
      groups.set(row.parentSessionId, [...(groups.get(row.parentSessionId) ?? []), row.clearKey])
    }
    return groups
  })
  const reveal = createMemo(() =>
    merged().find((row) => row.worktree && props.deletion.isPending(props.project, row.worktree.id))?.sessionId ??
    merged().find((row) => row.active || running(row.activity) || row.activity === "waiting")?.sessionId,
  )
  createEffect(() => {
    if (reveal()) props.setShowMerged(true)
  })
  // Keep the worker sensor separate from the sortable parent, including under Local.
  let group!: HTMLDivElement
  let source: { pointer: number; title: string; drop: PromptMentionDrop }
  const [dragging, setDragging] = createSignal<string>()
  const drag = (element: HTMLElement, item: () => SidebarChild) => {
    // Index reuses the element when workers change. Snapshot the current worker on pickup.
    const draggable = createDraggable(createUniqueId())
    draggable.ref(element)
    // Disposing the group also disposes the provider's drag-end effect. Cancel
    // at the row so removing just the active draggable cannot commit a drop either.
    onCleanup(() => {
      if (draggable.isActiveDraggable) cancelPromptMentionDrop(source.drop)
    })
    element.addEventListener("pointerdown", (event) => {
      if (event.target instanceof Element && event.target.closest(".am-pr-badge, .am-wt-actions-cell")) return
      const row = item()
      const drop = childDrop(row, props.busy)
      if (!drop) return
      source = { pointer: event.pointerId, title: row.title, drop }
      draggable.dragActivators.onpointerdown?.(event)
    })
  }
  const start = () => {
    group.setPointerCapture(source.pointer)
    setDragging(source.title)
    beginPromptMentionDrop(source.drop)
  }
  const end = () => {
    endPromptMentionDrop(source.drop)
    setDragging(undefined)
  }
  const vscode = useBridge()
  const restart = (sessionId: string) =>
    vscode.postMessage({ type: "agentManager.restartWorker", sessionId, projectId: props.project })
  // Index can reuse a slot for another worker. Dispose its open menu when the checkout changes.
  const row = (item: () => SidebarChild) => (
    <Show
      keyed
      when={item().worktree?.id}
      fallback={
        <Show
          keyed
          when={item().freedBranch && item().sessionId}
          fallback={<CompactChild {...props} item={item()} drag={drag} />}
        >
          {(id) => (
            <ContextMenu>
              <ContextMenu.Trigger as="div" style={{ display: "contents" }}>
                <CompactChild {...props} item={item()} drag={drag} />
              </ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content class="am-ctx-menu">
                  <RestartWorkerItem onSelect={() => restart(id)} />
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu>
          )}
        </Show>
      }
    >
      <LiveChild {...props} item={item()} drag={drag} worktree={item().worktree!} restart={restart} />
    </Show>
  )
  return (
    <DragDropProvider onDragStart={start} onDragEnd={end}>
      <DragDropSensors />
      <div
        ref={group}
        class="am-coord-children"
        classList={{ "am-wt-dragging-active": !!dragging() }}
        role="group"
        on:pointerdown={(event) => event.stopPropagation()}
      >
        <Index each={live()}>{row}</Index>
        <Show when={merged().length > 0}>
          <button
            type="button"
            class="am-coord-merged"
            aria-expanded={props.showMerged}
            onClick={() => props.setShowMerged(!props.showMerged)}
          >
            <span class="am-wt-icon">
              <Icon name="git-merge" size="small" />
            </span>
            <span class="am-coord-child-title">
              {props.t("agentManager.coordination.merged", { count: merged().length })}
            </span>
          </button>
        </Show>
        <Show when={clearable().size > 0}>
          <ClearFinished onClick={() => clearable().forEach((keys, parent) => dismissAgents(parent, keys))} />
        </Show>
        <Show when={merged().length > 0 && props.showMerged}>
          <div class="am-coord-children-merged">
            <Index each={merged()}>{row}</Index>
          </div>
        </Show>
      </div>
      <DragOverlay>
        <div class="am-wt-overlay">
          <Icon name="speech-bubble" size="small" />
          <span>{dragging()}</span>
        </div>
      </DragOverlay>
    </DragDropProvider>
  )
}

/** Only children with their own checkout have worktree actions. */
const LiveChild: Component<RowActions & ChildProps & { worktree: WorktreeState; restart: (id: string) => void }> = (props) => {
  const [hovered, setHovered] = createSignal(false)
  const [dismissed, setDismissed] = createSignal(false)
  const id = () => props.worktree.id
  const pending = () => props.deletion.isPending(props.project, id())
  const blocked = () =>
    props.blocked(id()) ||
    running(props.item.activity) ||
    props.item.activity === "waiting" ||
    props.item.runStatus?.state === "running" ||
    props.item.runStatus?.state === "stopping"
  const problem = () => props.item.stale || props.item.health !== undefined
  const openPR = () => props.onOpenPR(id())
  return (
    <WorktreeMenu
      {...props.commands(props.worktree)}
      worktree={props.worktree}
      label={props.item.title}
      rename={props.rename}
      openKeybind={props.openKeybind}
      closeKeybind={props.closeKeybind}
      stale={!!props.item.stale || actionable(props.item.health)}
      blocked={blocked() || !!props.worktree.pinned}
      onRestart={!blocked() && !problem() && props.item.sessionId ? () => props.restart(props.item.sessionId!) : undefined}
      onDelete={() => props.deletion.arm(props.project, id())}
    >
      <HoverCard
        class="am-worktree-hover-card"
        openDelay={WORKTREE_HOVER_DELAY}
        closeDelay={0}
        placement="right-start"
        gutter={8}
        open={hovered() && !dismissed() && !pending() && !props.rename.draft(id())}
        onOpenChange={setHovered}
        trigger={
          <ContextMenu.Trigger as="div" style={{ display: "contents" }}>
            <div
              ref={(el) => props.drag(el, () => props.item)}
              class="am-worktree-item am-coord-child"
              classList={{ "am-worktree-item-active": props.item.active, "am-worktree-pending-delete": pending() }}
              data-sidebar-id={`${props.project}:${id()}`}
              on:pointerenter={() => setDismissed(false)}
              on:pointerdown={() => setDismissed(true)}
              onClick={() => {
                props.deletion.cancel()
                props.onView(props.item)
              }}
            >
              <div
                class="am-wt-icon"
                data-activity={props.item.activity}
                aria-label={props.t(label(props.item.activity))}
              >
                <AgentAvatar
                  id={props.item.sessionId ?? id()}
                  status={running(props.item.activity) ? "running" : undefined}
                />
                <Show when={props.item.activity !== "idle" && !running(props.item.activity)}>
                  <ActivityIcon state={props.item.activity} />
                </Show>
              </div>
              <div class="am-wt-content">
                <div class="am-wt-row1">
                  <Show when={problem()}>
                    <HealthBadge health={props.item.health} branch={props.worktree.branch} />
                  </Show>
                  <WorktreeName as="button" worktreeId={id()} label={props.item.title} rename={props.rename} />
                  <WorktreeActions
                    stats={props.item.stats}
                    blocked={blocked()}
                    pinned={props.worktree.pinned}
                    pendingDelete={pending()}
                    closeKeybind={props.closeKeybind}
                    onOver={setDismissed}
                    onCancelDelete={props.deletion.cancel}
                    onDelete={() => props.deletion.confirm(props.project, id())}
                  />
                </div>
                <WorktreeSubtitle
                  subtitle={props.worktree.branch}
                  stats={props.item.stats}
                  runStatus={props.item.runStatus}
                  pr={props.item.pr}
                  onOpenPR={openPR}
                  onOverComments={setDismissed}
                  onOpenComments={() => props.onOpenComments(id())}
                />
              </div>
            </div>
          </ContextMenu.Trigger>
        }
      >
        <div class="am-hover-card">
          <WorktreeDetails
            worktree={props.worktree}
            navHint={props.item.navHint}
            activity={props.item.activity}
            sessions={props.item.sessions ?? 1}
            stats={props.item.stats}
            pr={props.item.pr}
            onOpenPR={openPR}
          >
            <Show when={problem()}>
              <HealthSection
                t={props.t}
                health={props.item.health}
                branch={props.worktree.branch}
                sessions={props.item.sessions ?? 1}
              />
            </Show>
          </WorktreeDetails>
        </div>
      </HoverCard>
    </WorktreeMenu>
  )
}

const CompactChild: Component<Pick<RowActions, "t" | "onView"> & ChildProps> = (props) => {
  const vscode = useBridge()
  return (
    <div
      class="am-coord-child am-coord-compact"
      classList={{ "am-coord-child-freed": !!props.item.freedBranch, "am-worktree-item-active": props.item.active }}
    >
      <button
        ref={(el) => props.drag(el, () => props.item)}
        type="button"
        class="am-coord-conversation"
        disabled={!props.item.sessionId}
        title={
          props.item.freedBranch
            ? `${props.item.freedBranch} · ${props.t("agentManager.coordination.freed")}`
            : props.item.title
        }
        onClick={() => props.onView(props.item)}
      >
        <span class="am-wt-icon" data-activity={props.item.activity} aria-label={props.t(label(props.item.activity))}>
          <Show
            when={props.item.activity !== "waiting" && props.item.activity !== "error" && props.item.sessionId}
            fallback={<ActivityIcon state={props.item.activity} />}
          >
            {(id) => <AgentAvatar id={id()} status={running(props.item.activity) ? "running" : undefined} />}
          </Show>
        </span>
        <span class="am-coord-child-title">{props.item.title}</span>
      </button>
      <Show when={props.item.pr}>
        {(pr) => (
          <PRBadge
            pr={pr()}
            compact
            onOpenPR={() => vscode.postMessage({ type: "agentManager.openExternal", url: pr().url })}
          />
        )}
      </Show>
    </div>
  )
}
