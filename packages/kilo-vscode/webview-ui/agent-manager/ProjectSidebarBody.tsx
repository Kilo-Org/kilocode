import { For, Show, createEffect, createMemo, createSignal, on, type Component } from "solid-js"
import type { ModelRef } from "@opencode/client"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { CountUp, createCountStart } from "@kilocode/kilo-ui/count-up"
import {
  DragDropProvider,
  DragDropSensors,
  DragOverlay,
  SortableProvider,
  createSortable,
  type DragEvent,
} from "@thisbeyond/solid-dnd"
import type {
  AgentManagerStateMessage,
  AgentProjectSnapshot,
  LocalGitStats,
  PRStatus,
  ProjectSessionInfo,
  WorktreeState,
  WorktreeGitStats,
} from "../src/types/messages/agent-manager"
import type { LanguageContextValue } from "../src/context/language"
import { LocalActivity } from "../src/components/shared/ActivityIcon"
import { label, type Activity } from "./v2/activity"
import { useVSCode } from "../src/context/vscode"
import { clearedAgents } from "../src/v2/cleared-agents"
import { WorktreeBaseDialog } from "./WorktreeBaseDialog"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import SectionHeader from "./SectionHeader"
import { OrphanNotice } from "./orphans/OrphanNotice"
import { OrphanDialog } from "./orphans/OrphanDialog"
import { WorktreeItem, actionable } from "./WorktreeItem"
import { baseUpdateTarget } from "./base-update-target"
import { useBaseUpdate } from "./update-from-base"
import { StatsSkeleton, WorktreeSkeleton } from "./Skeleton"
import { applyTabOrder, firstOrderedTitle, reorderTabs } from "./tab-order"
import {
  sortSections,
  sortWorktrees,
  isGroupEnd,
  isGroupStart,
  isGrouped,
  sidebarRows,
} from "./section-helpers"
import type { WorktreeDelete } from "./worktree-delete"
import { createWorktreeRename } from "./worktree-rename"
import { sectionAwareDetector } from "./section-dnd"
import { ConstrainDragXAxis } from "./constrain-drag-x"
import { sameFields, type PendingWorktree, type ProjectStore } from "./project/store"
import type { ProjectNav } from "./project-nav"
import { rootSessions } from "./project/session-filter"
import { createWorktreeCompletion } from "./worktree-completion"
import { worktreeDropReference } from "./worktree-references"
import { beginPromptMentionDrop, endPromptMentionDrop } from "../src/utils/prompt-mention-drop"
import { childRow, families, freedRow, ownedChildren, worktreePR } from "./coordination/children"
import { ChildRows, ChildSummary, type SidebarChild } from "./coordination/ChildRows"
import { PRRail, PRRailDetails } from "./coordination/PRRail"

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent)

interface Props {
  project: AgentProjectSnapshot
  nav: ProjectNav
  state?: AgentManagerStateMessage
  store: ProjectStore
  deletion: WorktreeDelete
  busy: (id: string) => boolean
  blocked: (id: string) => boolean
  activityFor: (worktreeId: string | null) => Activity
  sessionActivity: (id: string) => Activity
  stats?: Record<string, WorktreeGitStats>
  local?: LocalGitStats
  sessions?: ProjectSessionInfo[]
  selectedProject?: string
  selection?: string
  currentSessionID?: () => string | undefined
  draftModel?: (sessionID: string) => ModelRef | undefined
  bindings: Record<string, string>
  t: LanguageContextValue["t"]
  onSelectLocal: (projectId: string) => void
  onSelectWorktree: (projectId: string, worktreeId: string) => void
  onNewWorker?: (worktreeId: string) => (() => void) | undefined
  onViewChild: (child: SidebarChild) => void
  onOpenComments?: (projectId: string, worktreeId: string) => void
  resetReview: (worktreeId: string, projectId: string) => void
  onOpenPR?: (projectId: string, worktreeId: string) => void
  onCreateSection: (worktreeIds?: string[]) => void
  renamingSection: () => string | undefined
  onRenameEnd: () => void
}

/** In-place sidebar row matching WorktreeItem geometry while git creates the worktree. */
const PendingWorktreeRow: Component<{
  item: PendingWorktree
  grouped: boolean
  groupStart: boolean
  groupEnd: boolean
  groupSize: number
  t: LanguageContextValue["t"]
}> = (props) => {
  const creating = () => props.t("sidebar.session.progress.creating")
  const named = () => props.item.label || props.item.branch
  return (
    <div class="am-worktree-exit am-wt-pending" data-pending-worktree={props.item.id}>
      <div class="am-worktree-exit-content">
        <Show when={props.groupStart}>
          <div class="am-wt-group-header">
            <Icon name="layers" size="small" />
            <span class="am-wt-group-label">{props.t("agentManager.worktree.versions", { count: props.groupSize })}</span>
          </div>
        </Show>
        <div
          class="am-worktree-item am-worktree-pending"
          classList={{
            "am-wt-grouped": props.grouped,
            "am-wt-group-end": props.groupEnd,
          }}
          role="status"
        >
          <div class="am-wt-icon" data-activity="busy" aria-label={creating()}>
            <Spinner class="am-worktree-spinner" />
          </div>
          <div class="am-wt-content">
            <div class="am-wt-row1">
              <span class="am-worktree-branch">
                <span class="am-wt-name">{named() || creating()}</span>
              </span>
            </div>
            <div class="am-wt-row2">
              <Show when={named()}>
                <span class="am-worktree-subtitle">{creating()}</span>
              </Show>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Permanent real sidebar body for one expanded project. */
export const ProjectSidebarBody: Component<Props> = (props) => {
  const vscode = useVSCode()
  const dialog = useDialog()
  const updateBase = useBaseUpdate()
  const store = props.store
  const [dragging, setDragging] = createSignal<string>()
  const [dragOrigin, setDragOrigin] = createSignal<string[]>()
  let list!: HTMLDivElement
  let pointer: number
  let x: number
  const state = () => props.state
  const sessions = (worktreeId: string | null) => rootSessions(props.sessions ?? [], worktreeId)
  const active = () => props.selectedProject === props.project.id
  const runs = () => store.runStatuses()
  const sections = () => store.sections()
  // The worktrees of a coordinating session's children render under its row, so they leave the normal list.
  const family = createMemo(() => families(store.managedSessions(), store.worktrees(), store.freed(), store.pending()))
  const pending = createMemo(() => store.pending().filter((item) => !item.parentSessionId))
  const worktrees = () => store.worktrees().filter((wt) => !family().grouped.has(wt.id))
  const expanded = props.nav.expanded
  const worktreeIds = createMemo(() => new Set(worktrees().map((wt) => wt.id)))
  const order = () => store.worktreeOrder()
  const completion = createWorktreeCompletion(
    () => sortWorktrees(worktrees(), order()),
    () => props.project.id,
    (wt) => wt.label || firstOrderedTitle(sessions(wt.id), store.tabOrder()[wt.id], wt.branch),
  )
  const sorted = completion.rows
  const rows = createMemo(() => sidebarRows(sorted(), pending(), worktreeIds()))
  // Membership keeps pinned members: pinning does not remove a worktree from its section.
  const memberCount = (sectionId: string) => sorted().filter((wt) => wt.sectionId === sectionId).length
  const orderedSections = createMemo(() => sortSections(sections(), order()))
  const groupSize = (groupId?: string) => {
    if (!groupId) return 0
    const ids = worktreeIds()
    return (
      sorted().filter((item) => item.groupId === groupId).length +
      pending().filter((item) => item.groupId === groupId && (!item.worktreeId || !ids.has(item.worktreeId)))
        .length
    )
  }
  const post = (message: Record<string, unknown>) =>
    vscode.postMessage({ ...message, projectId: props.project.id } as never)
  const openOrphanDialog = () =>
    dialog.show(() => (
      <OrphanDialog
        orphans={store.orphanDirectories()}
        onReveal={(path) => post({ type: "agentManager.revealPath", path })}
        onDelete={(paths) => {
          post({ type: "agentManager.cleanOrphanDirectories", paths })
          dialog.close()
        }}
        onClose={() => dialog.close()}
      />
    ))
  const localState = () => props.activityFor(null)
  const localStart = createCountStart(() => props.local !== undefined)

  const scope = (kind: "section" | "worktree", id: string) => `${props.project.id}:${kind}:${id}`
  const parse = (kind: "section" | "worktree", value: unknown) => {
    if (typeof value !== "string") return
    const prefix = `${props.project.id}:${kind}:`
    return value.startsWith(prefix) ? value.slice(prefix.length) : undefined
  }

  const sectionIds = createMemo(() => new Set(sections().map((section) => scope("section", section.id))))
  const home = createMemo(
    () =>
      new Map(
        worktrees().map(
          (wt) => [scope("worktree", wt.id), wt.sectionId ? scope("section", wt.sectionId) : undefined] as const,
        ),
      ),
  )
  const detector = sectionAwareDetector(sectionIds, home)
  const dragIds = createMemo(() => sorted().map((wt) => scope("worktree", wt.id)))

  const onDragStart = (event: DragEvent) => {
    const id = parse("worktree", event.draggable?.id)
    if (!id || !worktreeIds().has(id)) return
    // Capture only after activation so ordinary clicks still reach the card.
    // The list stays mounted as cards move, and releases capture on pointerup.
    list.setPointerCapture(pointer)
    setDragging(id)
    setDragOrigin(order())
    const wt = worktrees().find((item) => item.id === id)
    if (wt) {
      beginPromptMentionDrop({
        kind: "worktree",
        worktree: worktreeDropReference(
          wt,
          wt.label || firstOrderedTitle(sessions(wt.id), store.tabOrder()[wt.id], wt.branch),
          sessions(wt.id).map((session) => ({ id: session.id })),
          wt.id === props.selection || store.staleWorktreeIds().has(wt.id) || store.busy().has(wt.id),
        ),
      })
    }
  }

  // With a drag overlay the source card stays in place. Use the captured
  // pointer, not the card's transform, to stop sorting on the way to the prompt.
  const outsideSidebar = (event: DragEvent) => x > event.draggable.layout.right

  const onDragOver = (event: DragEvent) => {
    if (outsideSidebar(event)) return
    const from = parse("worktree", event.draggable?.id)
    const to = parse("worktree", event.droppable?.id)
    if (!from || !to || !worktreeIds().has(from) || !worktreeIds().has(to)) return
    // Pinned and unpinned worktrees render in separate blocks, so only reorder inside one block.
    const pin = (id: string) => worktrees().find((wt) => wt.id === id)?.pinned === true
    if (pin(from) !== pin(to)) return
    store.setWorktreeOrder((previous) => {
      const current = applyTabOrder(
        sorted().map((wt) => ({ id: wt.id })),
        previous,
      ).map((item) => item.id)
      return reorderTabs(current, from, to) ?? previous
    })
  }

  const onDragEnd = (event: DragEvent) => {
    const handled = endPromptMentionDrop()
    const from = parse("worktree", event.draggable?.id)
    const section = parse("section", event.droppable?.id)
    const to = parse("worktree", event.droppable?.id)
    setDragging(undefined)
    const origin = dragOrigin()
    setDragOrigin(undefined)
    // A drop on the prompt inserts a mention. Do not also move the worktree to
    // whatever section happens to be under the pointer. Both this path and an
    // outside release undo the reorder applied while passing over sibling rows.
    if (handled || outsideSidebar(event)) {
      if (origin) store.setWorktreeOrder(origin)
      return
    }
    if (!from || !worktreeIds().has(from)) {
      if (origin) store.setWorktreeOrder(origin)
      return
    }
    if (section && sections().some((item) => item.id === section)) {
      post({ type: "agentManager.moveToSection", worktreeIds: [from], sectionId: section })
      const wt = worktrees().find((item) => item.id === from)
      if (wt) unpinForMove(wt, section)
      return
    }
    if (!to || !worktreeIds().has(to)) {
      if (origin) store.setWorktreeOrder(origin)
      return
    }
    post({ type: "agentManager.setWorktreeOrder", order: order() })
  }

  const rename = createWorktreeRename((worktreeId, label) =>
    post({ type: "agentManager.renameWorktree", worktreeId, label }),
  )
  const commands = (worktree: WorktreeState) => ({
    onUpdateBase: () => {
      const sessionId = active() ? props.currentSessionID?.() : undefined
      updateBase(
        worktree.id,
        props.project.id,
        baseUpdateTarget({
          worktreeId: worktree.id,
          session: sessionId ? props.sessions?.find((item) => item.id === sessionId) : undefined,
          managedSessions: store.managedSessions(),
          draft: sessionId ? props.draftModel?.(sessionId) : undefined,
        }),
      )
    },
    onChangeBase: () =>
      dialog.show(() => (
        <WorktreeBaseDialog
          project={props.project.id}
          worktree={worktree}
          resetReview={() => props.resetReview(worktree.id, props.project.id)}
          close={() => dialog.close()}
        />
      )),
    onCopyPath: () => navigator.clipboard.writeText(worktree.path),
    onOpen: () => post({ type: "agentManager.openWorktree", worktreeId: worktree.id }),
  })

  // Pinning keeps the section, so an explicit move into a different section must unpin to be
  // visible. A no-op move (the current section, or Ungrouped when already ungrouped) leaves the pin.
  const unpinForMove = (wt: WorktreeState, sectionId: string | null) => {
    if (!wt.pinned) return
    if ((sectionId ?? null) === (wt.sectionId ?? null)) return
    post({ type: "agentManager.setWorktreePinned", worktreeId: wt.id, pinned: false })
  }
  // Creating a section always moves the worktree, so it always clears the pin.
  const unpin = (wt: WorktreeState) => {
    if (wt.pinned) post({ type: "agentManager.setWorktreePinned", worktreeId: wt.id, pinned: false })
  }

  const counts = createMemo(() => {
    const counts = new Map<string, number>()
    for (const { worktreeId } of store.managedSessions()) {
      if (worktreeId) counts.set(worktreeId, (counts.get(worktreeId) ?? 0) + 1)
    }
    return counts
  })
  const sessionCount = (id: string) => counts().get(id) ?? 0
  const titles = createMemo(() => new Map(props.sessions?.map((item) => [item.id, item.title])))
  const title = (id: string) => titles().get(id)
  const owned = createMemo(
    () => new Map(ownedChildren(store.managedSessions(), store.worktrees()).map((child) => [child.worktree.id, child])),
  )
  const children = (row: string | null): SidebarChild[] => [
    ...(family().rows.get(row) ?? []).flatMap((id) => {
      const child = owned().get(id)
      if (!child) return []
      return [
        {
          ...childRow(child, title, (worktreeId) => props.activityFor(worktreeId), store.prStatuses()),
          worktree: child.worktree,
          sessions: sessionCount(id),
          createdAt: child.session.createdAt,
          stats: props.stats?.[id],
          runStatus: runs()[id],
          stale: state()?.staleWorktreeIds?.includes(id),
          health: state()?.worktreeHealth?.[id],
          active: active() && props.selection === id,
          navHint: props.nav.hint(`${props.project.id}:${id}`),
        },
      ]
    }),
    ...(family().starting.get(row) ?? []).map((item) => ({
      title: item.label || item.branch || props.t("sidebar.session.progress.creating"),
      activity: "busy" as const,
      active: false,
    })),
    ...(family().freed.get(row) ?? []).flatMap((child) => {
      const item = freedRow(child, title(child.id), props.sessionActivity(child.id))
      if (item.clearKey && clearedAgents(child.parentSessionId).includes(item.clearKey)) return []
      return [{ ...item, createdAt: child.createdAt, active: false }]
    }),
  ]
  const openChildPR = (child: SidebarChild, pr: PRStatus) => {
    if (child.worktree) return props.onOpenPR?.(props.project.id, child.worktree.id)
    post({ type: "agentManager.openExternal", url: pr.url })
  }
  const childGroup = (row: string | null) => {
    const key = `${props.project.id}:${row ?? "local"}`
    // ChildRows renders by index. Keep unrelated cards out of updates to a single worker.
    const items = createMemo<SidebarChild[]>(
      (prev) => children(row).map((child, i) => (prev[i] && sameFields(prev[i], child) ? prev[i] : child)),
      [],
    )
    const present = createMemo(() => items().length > 0)
    // Reveal a newly selected worker, but let the user collapse it without leaving its chat.
    const selected = createMemo(() => items().find((child) => child.active)?.sessionId)
    const open = () => expanded.has(key)
    const [faces, setFaces] = createSignal<number>()
    const shortcut = () => {
      if (props.nav.group() !== key) return
      return open() ? props.bindings.collapseWorkers : props.bindings.expandWorkers
    }
    createEffect(
      on(selected, (id) => {
        if (id && !open()) expanded.toggle(key)
      }),
    )
    const actions = {
      t: props.t,
      onOpenPR: openChildPR,
      onView: props.onViewChild,
      onShowMerged: () => {
        if (!open()) expanded.toggle(key)
        expanded.setMerged(key, true)
      },
    }
    return {
      present,
      summary: () =>
        present() ? (
          <>
            <ChildSummary
              rows={items()}
              expanded={open()}
              onToggle={() => expanded.toggle(key)}
              shortcut={shortcut()}
              faces={faces()}
              t={props.t}
            />
            <PRRail rows={items()} onFaces={setFaces} {...actions} />
          </>
        ) : undefined,
      details: () => <PRRailDetails rows={items()} {...actions} />,
      rows: () => (
        <Show when={present() && open()}>
          <ChildRows
            rows={items()}
            rename={rename}
            commands={commands}
            openKeybind={props.bindings.openWorktree ?? ""}
            showMerged={expanded.merged(key)}
            setShowMerged={(open) => expanded.setMerged(key, open)}
            project={props.project.id}
            deletion={props.deletion}
            busy={props.busy}
            blocked={(id) => props.busy(id) || props.blocked(id)}
            closeKeybind={props.bindings.closeWorktree ?? ""}
            t={props.t}
            onOpenPR={(id) => props.onOpenPR?.(props.project.id, id)}
            onOpenComments={(id) => props.onOpenComments?.(props.project.id, id)}
            onView={props.onViewChild}
          />
        </Show>
      ),
    }
  }
  const localGroup = childGroup(null)

  const renderWorktree = (worktree: WorktreeState, idx: () => number, list: () => { groupId?: string }[]) => {
    const label = () => firstOrderedTitle(sessions(worktree.id), store.tabOrder()[worktree.id], worktree.branch)
    const subtitle = () => (label() !== worktree.branch ? worktree.branch : undefined)
    const sidebarId = `${props.project.id}:${worktree.id}`
    const group = childGroup(worktree.id)
    const sortable = createSortable(scope("worktree", worktree.id))
    void sortable
    return (
      <div use:sortable class={`am-wt-sortable ${sortable.isActiveDraggable ? "am-wt-dragging" : ""}`}>
        <WorktreeItem
          summary={group.summary()}
          agents={group.details()}
          completed={completion.completed(worktree.id)}
          onCompletionEnd={() => completion.release(worktree.id)}
          worktree={worktree}
          sidebarId={sidebarId}
          label={worktree.label || label()}
          subtitle={worktree.label ? (worktree.label !== worktree.branch ? worktree.branch : undefined) : subtitle()}
          active={active() && props.selection === worktree.id}
          pendingDelete={props.deletion.isPending(props.project.id, worktree.id)}
          busy={props.busy(worktree.id)}
          activity={props.activityFor(worktree.id)}
          blocked={props.blocked(worktree.id)}
          stale={
            state()?.staleWorktreeIds?.includes(worktree.id) === true ||
            actionable(state()?.worktreeHealth?.[worktree.id])
          }
          health={state()?.worktreeHealth?.[worktree.id]}
          stats={props.stats?.[worktree.id]}
          shortcut={props.nav.shortcuts().get(sidebarId)}
          navHint={props.nav.hint(sidebarId)}
          sessions={sessionCount(worktree.id)}
          grouped={isGrouped(worktree)}
          groupStart={isGroupStart(worktree, idx(), list())}
          groupEnd={isGroupEnd(worktree, idx(), list())}
          groupSize={groupSize(worktree.groupId)}
          rename={rename}
          closeKeybind={props.bindings.closeWorktree ?? ""}
          openKeybind={props.bindings.openWorktree ?? ""}
          pr={worktreePR(worktree, store.prStatuses()[worktree.id])}
          runStatus={runs()[worktree.id]}
          sections={sections()}
          currentSectionId={worktree.sectionId}
          onMoveToSection={(sectionId) => {
            post({ type: "agentManager.moveToSection", worktreeIds: [worktree.id], sectionId })
            unpinForMove(worktree, sectionId)
          }}
          onMoveToNewSection={() => {
            unpin(worktree)
            props.onCreateSection([worktree.id])
          }}
          pinned={worktree.pinned}
          onTogglePin={() =>
            post({ type: "agentManager.setWorktreePinned", worktreeId: worktree.id, pinned: !worktree.pinned })
          }
          onClick={() => props.onSelectWorktree(props.project.id, worktree.id)}
          onNewWorker={props.onNewWorker?.(worktree.id)}
          onCancelDelete={props.deletion.cancel}
          onDelete={() => props.deletion.confirm(props.project.id, worktree.id)}
          onRemoveStale={() => {
            post({ type: "agentManager.removeStaleWorktree", worktreeId: worktree.id })
            props.deletion.select(props.project.id, worktree.id)
          }}
          onRemoveKeepSessions={() => {
            post({ type: "agentManager.removeStaleWorktree", worktreeId: worktree.id, keepSessions: true })
            props.deletion.select(props.project.id, worktree.id)
          }}
          onRestore={() => post({ type: "agentManager.restoreWorktree", worktreeId: worktree.id })}
          {...commands(worktree)}
          onOpenComments={() => props.onOpenComments?.(props.project.id, worktree.id)}
          onOpenPR={() => props.onOpenPR?.(props.project.id, worktree.id)}
        />
        {group.rows()}
      </div>
    )
  }

  const renderRows = (list: () => (WorktreeState | PendingWorktree)[]) => (
    <For each={list()}>{(item, idx) => "path" in item ? renderWorktree(item, idx, list) : (
      <PendingWorktreeRow
        item={item}
        grouped={isGrouped(item)}
        groupStart={isGroupStart(item, idx(), list())}
        groupEnd={isGroupEnd(item, idx(), list())}
        groupSize={groupSize(item.groupId)}
        t={props.t}
      />
    )}</For>
  )

  return (
    <div class="am-project-body" data-project-body={props.project.id}>
      <div
        class="am-local-item"
        classList={{ "am-local-item-active": active() && props.selection === "local" }}
        data-sidebar-id={`${props.project.id}:local`}
        onClick={() => props.onSelectLocal(props.project.id)}
      >
        <LocalActivity state={localState()} label={props.t(label(localState()))} />
        <div class="am-local-text">
          <button type="button" class="am-local-label" title={props.local?.branch}>
            {props.t("agentManager.local")}
          </button>
          <Show when={!localGroup.present()} fallback={<div class="am-wt-row2">{localGroup.summary()}</div>}>
            <Show when={props.local === undefined}>
              <span class="am-local-branch-skeleton" />
            </Show>
            <Show when={props.local?.branch}>
              <span class="am-local-branch">{props.local!.branch}</span>
            </Show>
          </Show>
        </div>
        <div class="am-wt-actions-cell">
          <Show when={props.local === undefined}>
            <StatsSkeleton />
          </Show>
          <Show
            when={
              props.local && (props.local.additions || props.local.deletions || props.local.ahead || props.local.behind)
            }
          >
            <div class="am-worktree-stats">
              <Show when={props.local!.behind}>
                <span class="am-worktree-behind">
                  ↓<CountUp value={props.local!.behind} from={localStart()} />
                </span>
              </Show>
              <Show when={props.local!.ahead}>
                <span class="am-worktree-commits">
                  ↑<CountUp value={props.local!.ahead} from={localStart()} />
                </span>
              </Show>
              <Show when={props.local!.additions}>
                <span class="am-stat-additions">
                  +<CountUp value={props.local!.additions} from={localStart()} />
                </span>
              </Show>
              <Show when={props.local!.deletions}>
                <span class="am-stat-deletions">
                  −<CountUp value={props.local!.deletions} from={localStart()} />
                </span>
              </Show>
            </div>
          </Show>
          <div class="am-wt-hover-actions">
            <Show when={props.nav.shortcuts().get(`${props.project.id}:local`)}>
              {(shortcut) => (
                <span class="am-shortcut-badge">
                  {isMac ? "⌘" : "Ctrl+"}
                  {shortcut()}
                </span>
              )}
            </Show>
          </div>
        </div>
      </div>
      {localGroup.rows()}

      <div class="am-section">
        <div
          ref={list}
          class="am-worktree-list"
          classList={{ "am-wt-dragging-active": !!dragging() }}
          on:pointerdown={(event) => {
            pointer = event.pointerId
            x = event.clientX
          }}
          on:pointermove={(event) => (x = event.clientX)}
          on:pointerup={(event) => (x = event.clientX)}
        >
          <OrphanNotice orphans={store.orphanDirectories()} onResolve={openOrphanDialog} />
          <Show when={state()} fallback={<WorktreeSkeleton />}>
            <DragDropProvider
              onDragStart={onDragStart}
              onDragOver={onDragOver}
              onDragEnd={onDragEnd}
              collisionDetector={detector}
            >
              <DragDropSensors />
              <ConstrainDragXAxis />
              <SortableProvider ids={dragIds()}>
                <Show when={rows().pinned.length > 0}>
                  <div class="am-pinned-group" data-pinned-group={props.project.id}>
                    <div class="am-pinned-header">
                      <span class="am-pinned-icon">
                        <Icon name="pin-filled" size="small" />
                      </span>
                      <span class="am-pinned-label">{props.t("agentManager.worktree.pinned")}</span>
                    </div>
                    {renderRows(() => rows().pinned)}
                  </div>
                </Show>
                {renderRows(() => rows().top)}
                <For each={orderedSections()}>
                  {(section, index) => {
                    const list = () => rows().sections.get(section.id) ?? []
                    return (
                      <SectionHeader
                        section={section}
                        dropId={scope("section", section.id)}
                        count={memberCount(section.id)}
                        autoRename={props.renamingSection() === section.id}
                        onRenameEnd={() => {
                          if (props.renamingSection() === section.id) props.onRenameEnd()
                        }}
                        onToggle={() => post({ type: "agentManager.toggleSectionCollapsed", sectionId: section.id })}
                        onRename={(value: string) =>
                          post({ type: "agentManager.renameSection", sectionId: section.id, name: value })
                        }
                        onDelete={() => post({ type: "agentManager.deleteSection", sectionId: section.id })}
                        onSetColor={(color: string | null) =>
                          post({ type: "agentManager.setSectionColor", sectionId: section.id, color })
                        }
                        isFirst={index() === 0 && !rows().top.length}
                        isLast={index() === orderedSections().length - 1}
                        onMoveUp={() => post({ type: "agentManager.moveSection", sectionId: section.id, dir: -1 })}
                        onMoveDown={() => post({ type: "agentManager.moveSection", sectionId: section.id, dir: 1 })}
                      >
                        <Show when={!section.collapsed}>
                          <div class="am-section-group-body">
                            {renderRows(list)}
                          </div>
                        </Show>
                      </SectionHeader>
                    )
                  }}
                </For>
              </SortableProvider>
              <DragOverlay>
                {(() => {
                  const wt = sorted().find((item) => item.id === dragging())
                  if (!wt) return null
                  return (
                    <div class="am-wt-overlay">
                      <Icon name="branch" size="small" />
                      <span>{wt.label || firstOrderedTitle(sessions(wt.id), store.tabOrder()[wt.id], wt.branch)}</span>
                    </div>
                  )
                })()}
              </DragOverlay>
            </DragDropProvider>
          </Show>
        </div>
      </div>
    </div>
  )
}
