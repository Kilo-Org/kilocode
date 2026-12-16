import { createEffect, createMemo, createSignal, type Component } from "solid-js"
import type { ModelRef } from "@opencode/client"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { TooltipKeybind } from "@kilocode/kilo-ui/tooltip"
import type {
  AgentManagerSidebarTarget,
  AgentManagerStateMessage,
  AgentProjectSnapshot,
  LocalGitStats,
  PRStatus,
  ProjectSessionInfo,
  RunStatus,
  WorktreeGitStats,
} from "../src/types/messages/agent-manager"
import type { LanguageContextValue } from "../src/context/language"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { useBridge } from "./v2/vscode"
import { ProjectsSection } from "./ProjectsSection"
import { ProjectSidebarBody } from "./ProjectSidebarBody"
import { SidebarSearchMenu, type SidebarSearchMenuRef } from "./SidebarSearchMenu"
import type { SidebarSearchItem } from "./sidebar-search"
import { label, type Activity } from "./v2/activity"
import { families } from "./coordination/children"
import type { ProjectNav } from "./project-nav"
import { openSubagent } from "../src/v2/open-subagent"
import { LOCAL } from "./navigate"
import { NewProjectDialog } from "./NewProjectDialog"
import { CloneProjectDialog } from "./CloneProjectDialog"
import { randomColor } from "./section-colors"
import { createProjectStore, type ProjectStore } from "./project/store"
import { createWorktreeDelete, type WorktreeDelete } from "./worktree-delete"
import type { ModeRouter } from "./mode-router"
import { CaffeinationButton } from "./CaffeinationButton"

const place = (worktree: AgentManagerStateMessage["worktrees"][number] | undefined, local: string) =>
  worktree?.label || worktree?.branch || local

const activeRun = (status: RunStatus | undefined) => status?.state === "running" || status?.state === "stopping"
const operationBusy = (store: ProjectStore | undefined, id: string) =>
  store?.busy().has(id) || activeRun(store?.runStatuses()[id])

interface Props {
  projects: AgentProjectSnapshot[]
  states: Record<string, AgentManagerStateMessage>
  store?: (projectId: string) => ProjectStore
  stats: Record<string, Record<string, WorktreeGitStats>>
  local: Record<string, LocalGitStats>
  prs: Record<string, Record<string, PRStatus | null>>
  sessions: Record<string, ProjectSessionInfo[]>
  selectedProject?: string
  selection?: string
  currentSessionID?: () => string | undefined
  draftModel?: (sessionID: string) => ModelRef | undefined
  mode: ModeRouter
  /** Open the New Worktree dialog for a project; the app owns the catalogs it needs. */
  onNewWorktree?: (projectId: string) => void
  defaultBase?: (projectId: string) => string | undefined
  onCreate?: (projectId: string) => void
  onSelect?: (target: AgentManagerSidebarTarget, restore?: boolean) => void
  onOpenComments?: (projectId: string, worktreeId: string) => void
  resetReview: (worktreeId: string, projectId: string) => void
  onOpenPR?: (projectId: string, worktreeId: string) => void
  busy: (projectId: string, id: string) => boolean
  blocked: (projectId: string, id: string) => boolean
  activityFor: (projectId: string, worktreeId: string | null) => Activity
  sessionActivity: (id: string, info?: Pick<ProjectSessionInfo, "outcome" | "time" | "revert">) => Activity
  bindings: Record<string, string>
  t: LanguageContextValue["t"]
  onSearchRef: (ref: SidebarSearchMenuRef) => void
  onDeleteRef?: (deletion: WorktreeDelete) => void
  onDelete?: (projectId: string, worktreeId: string) => void
  onShortcuts: () => void
  onHistory: (projectId: string) => void
  nav: ProjectNav
}

export const ProjectList: Component<Props> = (props) => {
  const vscode = useBridge()
  const dialog = useDialog()
  const [conversation, setConversation] = createSignal<{
    projectId: string
    sessionID: string
    parentSessionID: string
    title: string
  }>()
  const select = (target: AgentManagerSidebarTarget, restore?: boolean) => {
    setConversation(undefined)
    if (props.onSelect) return props.onSelect(target, restore)
    vscode.postMessage({ type: "agentManager.activateSelection", target, restore })
  }
  // Switching projects is asynchronous. The inspector accepts the event only once it owns the parent session.
  createEffect(() => {
    const target = conversation()
    if (!target || target.projectId !== props.selectedProject || target.parentSessionID !== props.currentSessionID?.())
      return
    setConversation(undefined)
    openSubagent({ ...target, surface: "inspector", post: vscode.postMessage })
  })
  const stores = new Map<string, ProjectStore>()
  const store = (id: string) => {
    if (!props.projects.some((project) => project.id === id)) return
    if (props.store) return props.store(id)
    const existing = stores.get(id)
    if (existing) return existing
    const value = createProjectStore(id)
    stores.set(id, value)
    return value
  }
  createEffect(() => {
    if (props.store) return
    for (const [id, state] of Object.entries(props.states)) store(id)?.applyState(state)
  })
  const childBlocked = (projectId: string, id: string) => {
    const current = store(projectId)
    if (!current) return false
    const family = families(current.managedSessions(), current.worktrees(), [], current.pending())
    if (family.grouped.has(id)) {
      const owner = family.owner.get(id)
      return owner === undefined || (owner !== null && current.busy().has(owner))
    }
    const children = family.rows.get(id) ?? []
    // The host stops owned workers and checks for other sessions before removing their checkouts.
    return children.some((childId) => props.busy(projectId, childId) || operationBusy(current, childId))
  }
  const blocked = (projectId: string, id: string) => props.blocked(projectId, id) || childBlocked(projectId, id)
  const deletion = createWorktreeDelete({
    store,
    project: () => props.selectedProject,
    selection: () => props.selection,
    busy: (projectId, id) => props.busy(projectId, id) || store(projectId)?.busy().has(id) === true,
    blocked,
    select,
    remove: (projectId, worktreeId) => {
      props.onDelete?.(projectId, worktreeId)
      vscode.postMessage({ type: "agentManager.deleteWorktree", projectId, worktreeId })
    },
    reveal: (projectId, worktreeId, parent) => {
      if (!props.projects.find((project) => project.id === projectId)?.expanded)
        vscode.postMessage({ type: "agentManager.setProjectExpanded", projectId, expanded: true })
      const state = store(projectId)
      if (parent !== undefined) {
        const key = `${projectId}:${parent ?? "local"}`
        if (!props.nav.expanded.has(key)) props.nav.expanded.toggle(key)
      }
      const section = state?.worktrees().find((wt) => wt.id === (parent ?? worktreeId))?.sectionId
      if (section && state?.sections().find((item) => item.id === section)?.collapsed)
        vscode.postMessage({ type: "agentManager.toggleSectionCollapsed", projectId, sectionId: section })
    },
  })
  props.onDeleteRef?.(deletion)
  // Group the project sessions once per catalog change; the search rows below read the groups instead of filtering
  // every project list per worktree and per session.
  const catalogs = createMemo(() => {
    const result = new Map<
      string,
      {
        local: ProjectSessionInfo[]
        worktrees: Map<string, ProjectSessionInfo[]>
        byId: Map<string, AgentManagerStateMessage["worktrees"][number]>
      }
    >()
    for (const project of props.projects) {
      const state = props.states[project.id]
      if (!state) continue
      const local: ProjectSessionInfo[] = []
      const worktrees = new Map<string, ProjectSessionInfo[]>()
      for (const session of props.sessions[project.id] ?? []) {
        if (session.worktreeId === null) {
          local.push(session)
          continue
        }
        const list = worktrees.get(session.worktreeId)
        if (list) list.push(session)
        else worktrees.set(session.worktreeId, [session])
      }
      result.set(project.id, {
        local,
        worktrees,
        byId: new Map(state.worktrees.map((worktree) => [worktree.id, worktree])),
      })
    }
    return result
  })
  createEffect(() => {
    const projects = new Set(props.projects.map((project) => project.id))
    // The catalog can be empty during a refresh, and collapsed projects may not have sent their worktrees yet.
    if (!projects.size) return
    const loaded = catalogs()
    props.nav.expanded.prune(
      (project, row) => projects.has(project) && (row === "local" || (loaded.get(project)?.byId.has(row) ?? true)),
    )
  })
  const search = createMemo(() => {
    const items: SidebarSearchItem[] = []
    for (const project of props.projects) {
      const state = props.states[project.id]
      const catalog = catalogs().get(project.id)
      if (!state || !catalog) continue
      const store = props.store?.(project.id)
      const local = catalog.local
      items.push({
        key: `${project.id}:local`,
        projectId: project.id,
        kind: "local",
        group: "contexts",
        title: `${project.label} · ${props.t("agentManager.local")}`,
        meta: props.local[project.id]?.branch ? [props.local[project.id]!.branch] : [],
        search: [project.label, props.t("agentManager.local"), props.local[project.id]?.branch]
          .filter(Boolean)
          .join(" "),
        updatedAt: new Date(local.reduce((latest, session) => Math.max(latest, session.time.updated), 0)).toISOString(),
        state: props.activityFor(project.id, null),
        visible: project.expanded,
        count: local.length,
      })
      for (const worktree of state.worktrees) {
        const sessions = catalog.worktrees.get(worktree.id) ?? []
        items.push({
          key: `${project.id}:worktree:${worktree.id}`,
          projectId: project.id,
          kind: "worktree",
          group: "contexts",
          title: worktree.label || worktree.branch,
          meta: [project.label, worktree.branch],
          search: [project.label, worktree.label, worktree.branch, worktree.id].filter(Boolean).join(" "),
          updatedAt: worktree.createdAt,
          state: props.activityFor(project.id, worktree.id),
          visible: project.expanded,
          worktreeId: worktree.id,
          count: sessions.length,
          busy: props.busy(project.id, worktree.id) || operationBusy(store, worktree.id),
        })
      }
      for (const session of props.sessions[project.id] ?? []) {
        const wt = catalog.byId.get(session.worktreeId ?? "")
        const where = place(wt, props.t("agentManager.local"))
        items.push({
          key: `${project.id}:session:${session.id}`,
          projectId: project.id,
          kind: "session",
          group: "sessions",
          title: session.title || props.t("agentManager.session.untitled"),
          meta: [project.label, where],
          search: [project.label, where, wt?.branch, session.title, session.id].filter(Boolean).join(" "),
          updatedAt: new Date(session.time.updated).toISOString(),
          state: props.sessionActivity(session.id, session),
          visible: project.expanded,
          sessionId: session.id,
          location: session.worktreeId ? "worktree" : "local",
          worktreeId: session.worktreeId ?? undefined,
        })
      }
    }
    return items
  })
  const current = createMemo(() => {
    const projectId = props.selectedProject
    if (!projectId) return
    const worktree = search().find(
      (item) => item.projectId === projectId && item.kind === "worktree" && item.worktreeId === props.selection,
    )
    if (worktree) return worktree
    // On LOCAL, an open session tab is the active item when there is one, so the
    // menu highlights the same row the sidebar does.
    const session = props.currentSessionID?.()
    if (session) {
      const match = search().find(
        (item) => item.projectId === projectId && item.kind === "session" && item.sessionId === session,
      )
      if (match) return match
    }
    if (props.selection === LOCAL) return search().find((item) => item.key === `${projectId}:local`)
    return undefined
  })
  const selectSearch = (item: SidebarSearchItem) => {
    if (!item.projectId) return
    if (item.kind === "local") return select({ projectId: item.projectId, kind: "local" })
    if (item.kind === "worktree")
      return select({ projectId: item.projectId, kind: "worktree", worktreeId: item.worktreeId })
    return select({ projectId: item.projectId, kind: "session", sessionId: item.sessionId })
  }
  const newWorktree = (projectId: string) => props.onNewWorktree?.(projectId)
  const newProject = () => {
    dialog.show(() => <NewProjectDialog onClose={() => dialog.close()} />)
  }
  const cloneProject = () => {
    dialog.show(() => (
      <CloneProjectDialog roots={props.projects.map((project) => project.root)} onClose={() => dialog.close()} />
    ))
  }
  const [pendingSection, setPendingSection] = createSignal<{ project: string; ids: Set<string> }>()
  const [renamingSection, setRenamingSection] = createSignal<string>()
  createEffect(() => {
    const previous = pendingSection()
    if (!previous) return
    const created = (props.states[previous.project]?.sections ?? []).find((section) => !previous.ids.has(section.id))
    if (!created) return
    setPendingSection(undefined)
    setRenamingSection(created.id)
  })
  const newSection = (projectId: string, worktreeIds?: string[]) => {
    setPendingSection({
      project: projectId,
      ids: new Set((props.states[projectId]?.sections ?? []).map((section) => section.id)),
    })
    vscode.postMessage({
      type: "agentManager.createSection",
      projectId,
      name: props.t("agentManager.section.defaultName"),
      color: randomColor(),
      worktreeIds,
    })
  }
  return (
    <ProjectsSection
      projects={props.projects}
      t={props.t}
      tools={
        <>
          <SidebarSearchMenu
            ref={props.onSearchRef}
            items={search}
            current={current}
            keybind={props.bindings.search ?? ""}
            portal
            labels={{
              search: props.t("agentManager.sidebarSearch.label"),
              scope: props.t("agentManager.sidebarSearch.scope"),
              sessions: props.t("agentManager.section.sessions"),
              contexts: props.t("agentManager.sidebarSearch.contexts"),
              state: (value) => props.t(label(value)),
            }}
            onSelect={selectSearch}
          />
          <CaffeinationButton t={props.t} />
          <TooltipKeybind
            title={props.t("agentManager.shortcuts.title")}
            keybind={props.bindings.showShortcuts ?? ""}
            placement="bottom"
          >
            <IconButton
              icon="keyboard"
              size="small"
              variant="ghost"
              label={props.t("agentManager.shortcuts.title")}
              onClick={props.onShortcuts}
            />
          </TooltipKeybind>
        </>
      }
      onAdd={() => vscode.postMessage({ type: "agentManager.addProject" })}
      onCreateProject={newProject}
      onClone={cloneProject}
      onSelect={(projectId) =>
        // Selecting the project itself returns to where the user left off in it;
        // the extension resolves its persisted target authoritatively.
        select({ projectId, kind: "local" }, true)
      }
      onRemove={(projectId) => vscode.postMessage({ type: "agentManager.removeProject", projectId })}
      onHistory={props.onHistory}
      onNew={newWorktree}
      onCreate={(projectId) => props.onCreate?.(projectId)}
      onSection={(projectId) => newSection(projectId)}
      onSettings={(projectId) => vscode.postMessage({ type: "openSettingsPanel", tab: "agentManager", projectId })}
      bindings={props.bindings}
      baseBranch={(projectId) =>
        props.states[projectId]?.defaultBaseBranch ?? props.local[projectId]?.branch ?? props.t("common.default")
      }
      onExpand={(projectId, expanded) =>
        vscode.postMessage({ type: "agentManager.setProjectExpanded", projectId, expanded })
      }
      onReorder={(order) => vscode.postMessage({ type: "agentManager.setProjectOrder", order })}
      count={(projectId) => {
        const current = store(projectId)
        if (!props.states[projectId] || !current) return undefined
        const ids = new Set(current.worktrees().map((wt) => wt.id))
        return ids.size + current.pending().filter((item) => !item.worktreeId || !ids.has(item.worktreeId)).length + 1
      }}
      body={(project) => (
        <ProjectSidebarBody
          project={project}
          nav={props.nav}
          state={props.states[project.id]}
          store={store(project.id)!}
          deletion={deletion}
          busy={(id) => props.busy(project.id, id)}
          blocked={(id) => blocked(project.id, id)}
          activityFor={(id) => props.activityFor(project.id, id)}
          sessionActivity={props.sessionActivity}
          stats={props.stats[project.id]}
          local={props.local[project.id]}
          prs={props.prs[project.id]}
          sessions={props.sessions[project.id]}
          selectedProject={props.selectedProject}
          selection={props.selection}
          currentSessionID={props.currentSessionID}
          draftModel={props.draftModel}
          bindings={props.bindings}
          t={props.t}
          onSelectLocal={(projectId) => select({ projectId, kind: "local" })}
          onSelectWorktree={(projectId, worktreeId) => select({ projectId, kind: "worktree", worktreeId })}
          onViewChild={(child) => {
            if (!child.sessionId) return
            if (child.worktree) return select({ projectId: project.id, kind: "session", sessionId: child.sessionId })
            if (!child.parentSessionId) return
            select({ projectId: project.id, kind: "session", sessionId: child.parentSessionId })
            setConversation({
              projectId: project.id,
              sessionID: child.sessionId,
              parentSessionID: child.parentSessionId,
              title: child.title,
            })
          }}
          onOpenComments={props.onOpenComments}
          resetReview={props.resetReview}
          onOpenPR={props.onOpenPR}
          onCreateSection={(worktreeIds) => newSection(project.id, worktreeIds)}
          renamingSection={renamingSection}
          onRenameEnd={() => setRenamingSection(undefined)}
        />
      )}
    />
  )
}
