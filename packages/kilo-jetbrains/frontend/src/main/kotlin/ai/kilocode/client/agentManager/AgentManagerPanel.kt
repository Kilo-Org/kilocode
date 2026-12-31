package ai.kilocode.client.agentManager

import ai.kilocode.client.KiloNotifications
import ai.kilocode.client.actions.CopySessionPrRefAction
import ai.kilocode.client.actions.openHostedWorkspaceInBrowser
import ai.kilocode.client.agentManager.worktree.CreateFailure
import ai.kilocode.client.agentManager.worktree.CreateKind
import ai.kilocode.client.agentManager.worktree.NewWorktreeDialog
import ai.kilocode.client.agentManager.worktree.NewWorktreeHandle
import ai.kilocode.client.agentManager.worktree.NewWorktreePlan
import ai.kilocode.client.agentManager.worktree.GhBanner
import ai.kilocode.client.agentManager.orphans.OrphanBanner
import ai.kilocode.client.agentManager.worktree.PendingPrompt
import ai.kilocode.client.agentManager.worktree.PendingWorktreePrompt
import ai.kilocode.client.agentManager.worktree.WorktreeBaseUpdatePrompts
import ai.kilocode.client.agentManager.worktree.WorktreeController
import ai.kilocode.client.agentManager.worktree.WorktreeDataKeys
import ai.kilocode.client.agentManager.worktree.WorktreeIcons
import ai.kilocode.client.agentManager.worktree.WorktreeRunBinding
import ai.kilocode.client.agentManager.worktree.WorktreeStatusBinding
import ai.kilocode.client.agentManager.worktree.WorktreeStatusService
import ai.kilocode.client.agentManager.worktree.WorktreeNameCache
import ai.kilocode.client.agentManager.worktree.worktreeBaseUpdatePrompt
import ai.kilocode.client.agentManager.worktree.runWorktreeSetupScript
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloHostedService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.agentManager.worktree.WorktreeEditorMatchers
import ai.kilocode.client.agentManager.worktree.WorktreeSessionEditorMatcher
import ai.kilocode.client.agentManager.worktree.WorktreeSessionEditorKind
import ai.kilocode.client.agentManager.worktree.WorktreeRowPopupBody
import ai.kilocode.client.agentManager.worktree.WorktreeTitle
import ai.kilocode.client.agentManager.worktree.openWorktreeSession
import ai.kilocode.client.agentManager.hosted.HostedManagementService
import ai.kilocode.client.agentManager.hosted.HostedPullRequestService
import ai.kilocode.client.agentManager.hosted.titled
import ai.kilocode.client.agentManager.hosted.HostedWorkspaceCache
import ai.kilocode.client.agentManager.hosted.HostedCreatePlan
import ai.kilocode.client.agentManager.hosted.HostedWorkspaceDialog
import ai.kilocode.client.agentManager.hosted.HostedWorkspaceEditorKind
import ai.kilocode.client.agentManager.hosted.HostedWorkspaceEditorMatcher
import ai.kilocode.client.agentManager.hosted.hostedMessageID
import ai.kilocode.client.agentManager.hosted.hostedWorkspaceParams
import ai.kilocode.client.agentManager.hosted.HostedWorkspaceRemoval
import ai.kilocode.client.agentManager.hosted.HostedWorkspaceStatus
import ai.kilocode.client.agentManager.hosted.HostedWorkspaceTitle
import ai.kilocode.client.agentManager.hosted.HostedWorkspaceRowData
import ai.kilocode.client.agentManager.hosted.hostedWorkspaceRow
import ai.kilocode.client.agentManager.hosted.HostedWorkspaceDataKeys
import ai.kilocode.client.agentManager.hosted.openHostedWorkspace
import ai.kilocode.client.agentManager.hosted.reloadHostedWorkspace
import ai.kilocode.client.app.KiloSessionService
import ai.kilocode.client.agentManager.worktree.aggregateSessionActivity
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedIDs
import ai.kilocode.rpc.dto.HostedWorkspaceDto
import ai.kilocode.rpc.dto.HostedWorkspaceRefDto
import ai.kilocode.client.agentManager.worktree.normalizeWorktreePath
import ai.kilocode.client.agentManager.worktree.worktreeSessionParams
import ai.kilocode.client.session.ui.popup.HeaderPopupBody
import ai.kilocode.client.ui.popup.SidePopupContent
import ai.kilocode.client.ui.popup.SidePopupController
import ai.kilocode.client.ui.popup.SidePopupFit
import ai.kilocode.client.ui.popup.SidePopupGeometry
import ai.kilocode.client.ui.popup.SidePopupRequest
import ai.kilocode.client.ui.popup.SidePopupSpot
import ai.kilocode.client.diff.KiloDiffComparison
import ai.kilocode.client.diff.HostedDiffComparison
import ai.kilocode.client.diff.openHostedDiff
import ai.kilocode.client.diff.openKiloDiff
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.ui.checksUrl
import ai.kilocode.client.session.SessionActivityKind
import ai.kilocode.client.telemetry.Telemetry
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.client.ui.tree.ActiveTree
import ai.kilocode.client.ui.tree.ActiveTreeColors
import ai.kilocode.client.ui.active.ActiveConfig
import ai.kilocode.client.ui.active.ActiveDeleteOptions
import ai.kilocode.client.ui.active.ActiveItem
import ai.kilocode.client.ui.active.ActiveMenu
import ai.kilocode.client.ui.active.ActiveReorder
import ai.kilocode.client.ui.active.ActiveSelection
import ai.kilocode.client.ui.active.ActiveSurface
import ai.kilocode.client.ui.active.ActiveWeight
import ai.kilocode.client.ui.active.activeToolWindowBackground
import ai.kilocode.client.vfs.KiloPath
import ai.kilocode.client.vfs.KiloVirtualFile
import ai.kilocode.client.vfs.KiloVfsManager
import ai.kilocode.rpc.dto.RemoveWorktreeResultDto
import ai.kilocode.rpc.dto.WorktreeDirtyDto
import ai.kilocode.rpc.dto.WorktreeDto
import ai.kilocode.rpc.dto.WorktreePrDto
import ai.kilocode.rpc.dto.WorktreeStatsDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.ProfileStatusDto
import com.intellij.icons.AllIcons
import com.intellij.ide.BrowserUtil
import com.intellij.ide.DeleteProvider
import com.intellij.ide.IdeTooltipManager
import com.intellij.ide.actions.RevealFileAction
import com.intellij.ide.util.PropertiesComponent
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionGroup
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.actionSystem.DataKey
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.actionSystem.DataSink
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.actionSystem.PlatformDataKeys
import com.intellij.openapi.actionSystem.Separator
import com.intellij.openapi.actionSystem.UiDataProvider
import com.intellij.openapi.components.service
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.FileEditorManagerEvent
import com.intellij.openapi.fileEditor.FileEditorManagerListener
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.components.BorderLayoutPanel
import ai.kilocode.client.util.UiTimers
import ai.kilocode.client.util.edt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.awt.Color
import java.awt.Component
import java.awt.Point
import java.awt.Rectangle
import java.awt.datatransfer.StringSelection
import java.awt.event.HierarchyEvent
import javax.swing.event.ListDataEvent
import javax.swing.event.ListDataListener
import javax.swing.JComponent
import javax.swing.SwingUtilities

internal const val HOSTED_MISS_LIMIT = 20
internal const val WORKTREE_MISS_LIMIT = 20

private data class Stamps(val editor: Long, val selection: Long)

/**
 * A unified local and Cloud workspace tree with project-local sections and ordering.
 */
class AgentManagerPanel(
    parent: Disposable,
    private val controller: WorktreeController,
    private val project: Project? = null,
    private val dialog: ((Component, Project) -> NewWorktreeHandle)? = null,
) : BorderLayoutPanel(), Disposable, UiDataProvider, AgentManagerFacade {
    private val provider = RowDeleteProvider()
    private val edit = RenameAction()
    private val ordering = AgentManagerLayout(project?.let(PropertiesComponent::getInstance))

    init {
        project?.service<AgentManagerPanelRegistry>()?.register(this)
    }
    private val missed = mutableMapOf<String, Int>()
    private val rows = ActionManager.getInstance().getAction("Kilo.Worktree.RowMenu") as? DefaultActionGroup ?: DefaultActionGroup()
    private val manager get() = ActionManager.getInstance()
    private val sections: Array<AnAction> = arrayOf(
        object : DumbAwareAction(KiloBundle.message("agentManager.section.rename")) {
            override fun getActionUpdateThread() = ActionUpdateThread.EDT

            @RequiresEdt
            override fun actionPerformed(e: AnActionEvent) {
                e.getData(SECTION)?.let(::renameSection)
            }
        },
        Separator.getInstance(),
        ActiveTreeColors.group(SECTION, { ordering.section(it)?.color }) { key, color ->
            ordering.color(key, color)
            sync()
        },
        Separator.getInstance(),
        object : DumbAwareAction(KiloBundle.message("agentManager.section.delete")) {
            override fun getActionUpdateThread() = ActionUpdateThread.EDT

            @RequiresEdt
            override fun actionPerformed(e: AnActionEvent) {
                e.getData(SECTION)?.let { key -> ordering.delete(key); sync() }
            }
        },
    )
    private val group = object : ActionGroup(), DumbAware {
        override fun getChildren(e: AnActionEvent?) =
            if (e?.getData(SECTION) != null) sections else rows.getChildren(manager)
    }
    private val pendingHosted = linkedMapOf<String, HostedWorkspaceDto>()
    private val createdHosted = linkedMapOf<String, HostedWorkspaceDto>()
    private val missedHosted = mutableMapOf<String, Int>()
    private val removedHosted = mutableSetOf<String>()
    private var hostedRun = -1L
    private var deletingHosted: Set<String> = emptySet()
    private val tree: ActiveTree = ActiveTree(
        KiloBundle.message("worktree.empty"),
        cfg = ActiveConfig(
            hoverActions = true,
            title = ActiveWeight.PLAIN,
            // The review and CI glyphs are read as a column down the list, so they line up with the
            // changes summary and PR pill below them rather than following each title's own width.
            badgesRight = true,
        ),
        surface = ActiveSurface.ToolWindow,
        actions = ai.kilocode.client.ui.tree.ActiveTreeActions(
            open = { row, focus ->
                editorStamp++
                when (val element = (row as? AgentManagerWorkspaceRow<*>)?.element) {
                    is AgentManagerElement.Local -> open(element.dto, focus)
                    is AgentManagerElement.Cloud -> project?.let {
                        it.service<HostedPullRequestService>().refresh(element.dto.ref)
                        openHosted(it, element.dto, focus)
                    }
                    else -> Unit
                }
            },
            select = ::selectionChanged,
            hover = { row -> hover(row) },
        ),
        menu = ActiveMenu(
            SECTION, group, element = { row -> (row as? AgentManagerLayout.Header)?.key },
            alternate = ActiveMenu(
                AgentManagerKeys.ELEMENT, group, element = { row -> (row as? AgentManagerRow)?.element },
            ),
        ),
        reorder = ActiveReorder(
            movable = { row -> row.progress == null },
            pinned = { row -> ((row as? AgentManagerWorkspaceRow<*>)?.element as? AgentManagerElement.Local)?.dto?.main == true },
            onMove = { move ->
                touch()
                ordering.move(move)
                sync()
                tree.select(move.key)
            },
            reparent = { row, parent ->
                parent == null || parent is AgentManagerLayout.Header && row !is AgentManagerLayout.Header
            },
        ),
    )
    // Rows are dense and neighbours are only ever passed over on the way somewhere else, so the dwell is
    // longer here than for a transcript card the pointer goes to on purpose.
    private val popup = SidePopupController(dwell = SidePopupController.LIST_MS)
    private var stats: Map<String, WorktreeStatsDto> = emptyMap()
    private var prs: Map<String, WorktreePrDto> = emptyMap()
    private var dirty: Map<String, WorktreeDirtyDto> = emptyMap()
    private var running: Set<String> = emptySet()
    private var hostedState = KiloHostedService.HostedState()
    private var hostedIdentity: String? = null
    private var hostedEpoch = 0L
    private val hostedCs = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var hostedRefresh: Job? = null
    private var activity = emptyMap<String, SessionActivityKind>()
    private var observed = emptySet<String>()
    private var hovered: String? = null
    private var orphanBanner: OrphanBanner? = null
    private var editorStamp = 0L
    private val expectedEditors = ArrayDeque<String>()
    private val closedEditors = ArrayDeque<String>()
    private val creationStamps = mutableMapOf<String, Stamps>()
    private val branchPoll = UiTimers.timer(BRANCH_POLL) { if (isShowing) controller.refreshBranches() }

    init {
        Disposer.register(parent, this)
        Disposer.register(this, popup)
        Disposer.register(this) { branchPoll.stop() }
        addHierarchyListener { event ->
            if (event.changeFlags and HierarchyEvent.SHOWING_CHANGED.toLong() == 0L) return@addHierarchyListener
            if (isShowing) {
                // A branch switched while this tab was hidden has no other observer: the tab-switch
                // listener only fires on the way in, and no poll runs while the panel is not showing.
                controller.refreshBranches()
                branchPoll.start()
            } else {
                branchPoll.stop()
            }
        }
        // A row that scrolls or gets selected is no longer under the balloon that points at it, and a
        // busy list or a rebuilt model has already dropped the hover the popup was opened from.
        tree.onScroll = { dismissTransient() }
        tree.onExpand = { project?.service<WorktreeStatusService>()?.visibilityChanged() }
        // Drag gestures move the pointer across rows without the normal hover path, and any transient
        // window that stays up can cache the tree's accessibility view against a window that is about
        // to be disposed. Clear both ends of the drag, then let the next real pointer move restore it.
        tree.onDragStart = { dismissTransient() }
        tree.onDragEnd = { dismissTransient() }
        isOpaque = true
        project?.let {
            val orphan = OrphanBanner(it, controller, this)
            orphanBanner = orphan
            addToTop(Stack.vertical().next(GhBanner(it, this)).next(orphan))
        }
        addToCenter(body())
        tree.installPopup(group)
        project?.let { target ->
            target.service<WorktreeEditorMatchers>().register(HostedWorkspaceEditorMatcher)
            val management = target.service<HostedManagementService>()
            val removal = target.service<HostedWorkspaceRemoval>()
            val pulls = target.service<HostedPullRequestService>()
            target.service<KiloHostedService>().let { hosted ->
                hosted.observe(this) { state ->
                    edt({ !target.isDisposed && !Disposer.isDisposed(this) }) {
                        if (state.signedOut) {
                            hostedRun = -1L
                            if (!hostedState.signedOut) clearHostedOverlays(target)
                        } else if (!state.loading && state.error == null) {
                            val run = hosted.refreshes.value
                            if (run != hostedRun) {
                                hostedRun = run
                                val keys = state.items.mapTo(HashSet()) { it.ref.key }
                                removedHosted.retainAll(keys)
                                createdHosted.keys.filter(keys::contains).forEach {
                                    createdHosted.remove(it)
                                    missedHosted.remove(it)
                                }
                                // A stale discovery or eventual consistency may omit a new workspace briefly.
                                createdHosted.keys.toList().forEach { key ->
                                    val missed = (missedHosted[key] ?: 0) + 1
                                    if (missed < HOSTED_MISS_LIMIT) {
                                        missedHosted[key] = missed
                                        return@forEach
                                    }
                                    val workspace = createdHosted.remove(key)
                                    missedHosted.remove(key)
                                    if (workspace != null) closeHostedPending(target, workspace)
                                }
                                // Discovery and reconnect are the initial load for rows. A passive
                                // read is enough; Cloud and the core cache keep the rest.
                                pulls.refreshAll(management.visible(state.items).map { it.ref })
                            }
                        }
                        hostedState = state
                        sync()
                    }
                }
                hosted.refresh(controller.directory)
                hostedCs.launch {
                    pulls.pulls.collect {
                        edt({ !target.isDisposed && !Disposer.isDisposed(this@AgentManagerPanel) }) {
                            sync()
                        }
                    }
                }
                hostedCs.launch {
                    service<KiloAppService>().state.collect { app ->
                        val key = "${app.profile?.email}\u0000${app.profile?.currentOrgId}"
                        edt({ !target.isDisposed && !Disposer.isDisposed(this@AgentManagerPanel) }) {
                            val previous = hostedIdentity
                            hostedIdentity = key
                            if (previous != null && previous != key) clearHostedOverlays(target)
                            sync()
                        }
                    }
                }
                hostedCs.launch {
                    management.preferences.collect {
                        edt({ !target.isDisposed && !Disposer.isDisposed(this@AgentManagerPanel) }) { sync() }
                    }
                }
                hostedCs.launch {
                    removal.deleting.collect { keys ->
                        edt({ !target.isDisposed && !Disposer.isDisposed(this@AgentManagerPanel) }) {
                            deletingHosted = keys
                            sync()
                        }
                    }
                }
                hostedCs.launch {
                    removal.removed.collect { ref ->
                        edt({ !target.isDisposed && !Disposer.isDisposed(this@AgentManagerPanel) }) {
                            createdHosted.remove(ref.key)
                            missedHosted.remove(ref.key)
                            removedHosted.add(ref.key)
                            ordering.prune { it != ref.key }
                            sync()
                        }
                    }
                }
            }
        }
        sync()
        bindModel()
        controller.onSelect = { key, previous ->
            if (previous != null) {
                val baseline = creationStamps.remove(previous)
                val focus = baseline == null || baseline == stamps()
                if (focus) {
                    if (tree.select(key)) tree.focus()
                    item(key)?.takeIf { controller.progress(it.id) == null }?.let { open(it, focus = true) }
                } else {
                    item(key)?.takeIf { controller.progress(it.id) == null }?.let {
                        open(it, focus = false, selectAsCurrent = false)
                    }
                }
            } else {
                creationStamps.keys.removeIf { !controller.isPending(it) }
                creationStamps[key] = stamps()
                // Focus the list so the freshly created worktree renders as an active selection rather
                // than the inactive highlight it would get while focus stays on the toolbar.
                if (tree.select(key)) tree.focus()
                item(key)?.takeIf { controller.progress(it.id) == null }?.let { open(it, focus = false) }
            }
        }
        // A fresh worktree changes what git reports, so bypass both the refresh throttle and the
        // backend's PR cache — that cache was populated before this worktree existed, so serving it
        // would leave the new row without its badge until the entry aged out.
        controller.onCreated = { created ->
            project?.service<WorktreeStatusService>()?.refreshStats()
            project?.service<WorktreeStatusService>()?.refreshPr(force = true, maxAge = 0)
            autoRunSetupScript(created)
        }
        controller.onReload = {
            // Failed listings have no main checkout; only reconcile a usable local snapshot.
            controller.current?.let { current ->
                val keys = (0 until controller.model.size).mapTo(HashSet()) { controller.model.getElementAt(it).id }
                keys.add(current.id)
                ordering.prune { key ->
                    if (HostedIDs.isWorkspace(key) || key in keys || controller.progress(key) != null) {
                        missed.remove(key)
                        return@prune true
                    }
                    // A temporary filesystem gap can omit a worktree from a usable listing.
                    val count = (missed[key] ?: 0) + 1
                    if (count < WORKTREE_MISS_LIMIT) {
                        missed[key] = count
                        return@prune true
                    }
                    missed.remove(key)
                    false
                }
            }
            sync()
            orphanBanner?.refresh()
        }
        controller.onCreateFailure = { err -> notifyCreateFailed(err) }
        controller.onMoveFailure = { err -> notifyMoveFailed(err) }
        controller.onRemoveSuccess = { item, _ -> onRemoved(item) }
        controller.onActivityChanged = {
            sync()
            project?.service<WorktreeStatusService>()?.refreshStats()
        }
        // A checkout that moved to another branch invalidates the PR resolved against the old one.
        // Drop that badge at once and reload; waiting for the scheduled poll would leave the previous
        // branch's pull request sitting beside the new branch name.
        controller.onBranchChanged = { paths ->
            project?.service<WorktreeStatusService>()?.branchChanged(paths)
            project?.service<WorktreeStatusService>()?.refreshStats()
        }
        bindStatus()
        bindActivity()
        bindEditorSelection()
        // Reflect names adopted or renamed in a worktree session editor tab in the list live.
        service<WorktreeNameCache>().addListener(this) { path, name ->
            controller.applyName(path, name)
            project?.service<KiloVfsManager>()?.updatePresentation(WorktreeSessionEditorKind.ID, mapOf("path" to path))
        }
        ActionManager.getInstance().getAction("RenameElement")?.shortcutSet?.let { set ->
            edit.registerCustomShortcutSet(set, tree, this)
        }
    }

    val component: JComponent get() = this

    override fun getBackground(): Color = activeToolWindowBackground()

    private fun body(): JComponent {
        return object : BorderLayoutPanel() {
            override fun getBackground(): Color = activeToolWindowBackground()
        }.apply {
            border = JBUI.Borders.empty(UiStyle.Gap.XS, UiStyle.Gap.XS, 0, UiStyle.Gap.XS)
            addToCenter(tree)
        }
    }

    fun refresh() {
        if (tree.selectedKeys().isEmpty()) currentEditorWorktree()?.let { tree.select(it, scroll = false, expand = false) }
        controller.reload()
        project?.service<WorktreeStatusService>()?.refreshStats()
        project?.service<WorktreeStatusService>()?.refreshPr()
        project?.let { target -> target.service<KiloHostedService>().refresh(controller.directory) }
    }

    /**
     * Opens the New Worktree dialog anchored at [anchor]. The worktree is created only after the
     * dialog closes, so [onCreate] — e.g. the chat dock switching the tool window to this panel —
     * never competes with the modal dialog for focus.
     */
    @RequiresEdt
    fun configure(anchor: Component = this, onCreate: () -> Unit = {}) {
        val target = project ?: return
        val handle = dialog?.invoke(anchor, target) ?: NewWorktreeDialog(
            anchor,
            target,
            controller.directory,
            controller.suggestName(),
            controller.defaultBranch,
            controller.branches,
            controller.origin,
            sections = sections(),
            section = section(),
        )
        if (!handle.showAndGet()) return
        val plan = handle.result() ?: return
        onCreate()
        val place = fun(key: String, previous: String?) {
            if (previous != null) return ordering.replace(previous, key)
            ordering.insert(key, plan.section?.takeIf { ordering.section(it) != null })
        }
        when (plan) {
            is NewWorktreePlan.Create -> controller.create(
                plan.branch, plan.base, prompt = plan.prompt, fetchBase = plan.fetchBase, place = place,
            )
            is NewWorktreePlan.Branch -> {
                Telemetry.send("Worktree Import Submitted", mapOf("kind" to "branch"))
                controller.importBranch(plan.branch, place = place)
            }
            is NewWorktreePlan.Pr -> {
                Telemetry.send("Worktree Import Submitted", mapOf("kind" to "pr"))
                controller.importPr(plan.url, place = place)
            }
        }
    }

    internal fun move(sessionId: String?, directory: String, surface: String = "sidebar") =
        controller.move(sessionId, directory, surface)

    @RequiresEdt
    internal fun sections(): List<AgentManagerLayout.Section> = ordering.sections()

    @RequiresEdt
    internal fun section(key: String? = tree.selected()?.key): String? = key?.let {
        ordering.section(it)?.key ?: ordering.parent(it)
    }

    @RequiresEdt
    internal fun canMove(key: String?): Boolean {
        if (key == null) return false
        val local = item(key)?.let { !it.main && controller.progress(key) == null }
        return local ?: (key !in pendingHosted && key !in deletingHosted &&
            (key in createdHosted || hostedState.items.any { it.ref.key == key }))
    }

    @RequiresEdt
    internal fun relocate(key: String, section: String) {
        if (!canMove(key) || ordering.section(section) == null) return
        ordering.move(key, section)
        sync()
        tree.select(key)
        touch()
    }

    internal fun automationSections(): List<AgentManagerLayout.Section> = ordering.sections()

    /** Places a row created through automation in the requested section key or title. */
    @RequiresEdt
    internal fun automationPlace(key: String, section: String?): String? {
        val resolved = resolveAutomationSection(section)
        ordering.insert(key, resolved)
        sync()
        return resolved
    }

    @RequiresEdt
    internal fun resolveAutomationSection(section: String?): String? {
        if (section.isNullOrBlank()) return null
        val match = ordering.sections().firstOrNull { it.key == section }
            ?: ordering.sections().firstOrNull { it.title.equals(section.trim(), ignoreCase = true) }
            ?: throw IllegalArgumentException(
                "Unknown Agent Manager section '$section'. Available sections: " +
                    ordering.sections().joinToString { "${it.title} (${it.key})" }.ifEmpty { "none" },
            )
        return match.key
    }

    @RequiresEdt
    internal fun createSection() {
        val section = ordering.create(KiloBundle.message("agentManager.section.new"))
        sync()
        renameSection(section.key)
    }

    @RequiresEdt
    private fun renameSection(key: String) {
        tree.rename(
            key,
            current = { ordering.section(it)?.title },
            commit = { id, name -> ordering.rename(id, name); sync() },
        )
    }

    @RequiresEdt
    internal fun createHosted(anchor: Component) = createHosted(anchor, null)

    @RequiresEdt
    private fun createHosted(anchor: Component, draft: HostedCreatePlan?) {
        val target = project ?: return
        val hosted = target.service<KiloHostedService>()
        if (!hosted.enabled()) {
            KiloNotifications.info(target, KiloBundle.message("hosted.workspace.disabled"))
            return
        }
        val repo = hostedState.repositoryUrl
        if (repo.isNullOrBlank()) {
            KiloNotifications.error(target, KiloBundle.message("hosted.workspace.create.noRepo"))
            return
        }
        val dialog = HostedWorkspaceDialog(
            anchor,
            target,
            controller.directory,
            repo,
            sections = sections(),
            section = section(),
            draft = draft,
        )
        if (!dialog.showAndGet()) return
        val plan = dialog.plan() ?: return
        val request = plan.request(repo, java.util.UUID.randomUUID().toString(), hostedMessageID()) ?: return
        createHosted(request, plan.section) {
            if (hostedState.repositoryUrl == repo) createHosted(anchor, plan)
        }
    }

    @RequiresEdt
    internal fun createHosted(request: HostedCreateWorkspaceDto, section: String? = null) =
        createHosted(request, section, null)

    @RequiresEdt
    private fun createHosted(request: HostedCreateWorkspaceDto, section: String?, edit: (() -> Unit)?) {
        val target = project ?: return
        if (hostedState.signedOut) {
            KiloNotifications.info(target, KiloBundle.message("hosted.workspace.signInRequired"))
            return
        }
        val epoch = hostedEpoch
        val hosted = target.service<KiloHostedService>()
        val selected = request.additionalRepositoryIDs.isNotEmpty() || request.environment != null
        val scoped = selected || request.personal || request.account != null
        fun sameScope() = !target.isDisposed && epoch == hostedEpoch &&
            (if (request.personal) hosted.inPersonal(request.account) else hosted.inOrganization(request.account, request.organizationID))
        if (scoped && !sameScope()) {
            KiloNotifications.error(target, KiloBundle.message("hosted.workspace.create.scopeChanged"))
            return
        }
        val pending = HostedWorkspaceDto(
            ref = HostedWorkspaceRefDto("cloud", HostedWorkspaceEditorKind.PENDING_PREFIX + request.operationKey),
            name = KiloBundle.message("hosted.workspace.progress.creating"),
            repositoryUrl = request.repository.repo ?: request.repository.url,
            branch = request.repository.branch,
            profileID = request.profileID,
        )
        val baseline = stamps()
        pendingHosted[pending.ref.key] = pending
        ordering.insert(pending.ref.key, section?.takeIf { ordering.section(it) != null })
        sync()
        tree.select(pending.ref.key)
        tree.focus()
        openHosted(target, pending)
        hostedCs.launch {
            val result = hosted.create(request)
            edt({ !target.isDisposed && !Disposer.isDisposed(this@AgentManagerPanel) }) {
                pendingHosted.remove(pending.ref.key)
                if (epoch != hostedEpoch || scoped && !sameScope()) {
                    closeHostedPending(target, pending)
                    sync()
                    return@edt
                }
                val focus = baseline == stamps()
                val workspace = result.workspace
                val session = result.session
                if (result.failure != null || workspace == null || session == null) {
                    closeHostedPending(target, pending)
                    sync()
                    val failure = result.failure
                    val scopeChanged = failure?.code in setOf("scope_changed", "account_mismatch", "organization_mismatch", "signed_out")
                    val actions = when {
                        !scoped || failure?.retryable != false -> listOf(KiloBundle.message("common.retry") to {
                            if (!scoped || sameScope()) createHosted(request, section, edit)
                        })
                        edit != null && !scopeChanged -> listOf(
                            KiloBundle.message("hosted.workspace.create.editDraft") to { if (sameScope()) edit() },
                        )
                        else -> emptyList()
                    }
                    val detail = if (!scoped) failure?.message else when (failure?.code) {
                        "hosted_workspace_repository_unsupported" -> KiloBundle.message("hosted.workspace.repositories.unsupported")
                        "hosted_workspace_repository_catalog_unavailable" -> KiloBundle.message("hosted.workspace.repositories.failed")
                        "hosted_workspace_repository_access_denied", "hosted_workspace_repository_unavailable" ->
                            KiloBundle.message("hosted.workspace.repositories.noAccess")
                        "hosted_workspace_repository_scope_required", "hosted_workspace_repository_integration_ambiguous" ->
                            KiloBundle.message("hosted.workspace.repositories.invalidIntegration")
                        "hosted_workspace_repository_duplicate", "hosted_workspace_repository_path_conflict" ->
                            KiloBundle.message("hosted.workspace.repositories.conflict")
                        "hosted_workspace_environment_unsupported" -> KiloBundle.message("hosted.workspace.environments.unsupported")
                        "hosted_workspace_environment_catalog_unavailable" -> KiloBundle.message("hosted.workspace.environments.failed")
                        "hosted_workspace_environment_incompatible" -> KiloBundle.message("hosted.workspace.environments.incompatible")
                        "hosted_workspace_environment_repository_conflict" -> KiloBundle.message("hosted.workspace.environments.conflict")
                        "hosted_workspace_environment_foreign", "hosted_workspace_environment_revoked" ->
                            KiloBundle.message("hosted.workspace.environments.noAccess")
                        "hosted_workspace_environment_stale" -> KiloBundle.message("hosted.workspace.environments.stale")
                        "hosted_workspace_environment_draft", "hosted_workspace_environment_scope_required" ->
                            KiloBundle.message("hosted.workspace.environments.invalid")
                        else -> if (scopeChanged) KiloBundle.message("hosted.workspace.create.scopeChanged") else failure?.message
                    }
                    KiloNotifications.error(target, KiloBundle.message("hosted.workspace.create.failed"), detail, actions)
                    return@edt
                }
                createdHosted[workspace.ref.key] = workspace
                missedHosted.remove(workspace.ref.key)
                ordering.replace(pending.ref.key, workspace.ref.key)
                sync()
                target.service<HostedManagementService>().select(workspace.ref, session.id)
                if (focus) {
                    tree.select(workspace.ref.key)
                    tree.focus()
                    openHosted(target, workspace)
                    closeHostedPending(target, pending)
                } else {
                    closeHostedPending(target, pending)
                    openHosted(target, workspace, focus = false, selectAsCurrent = false)
                }
                hosted.refresh(controller.directory)
            }
        }
    }

    @RequiresEdt
    private fun clearHostedOverlays(target: Project) {
        hostedEpoch++
        pendingHosted.values.forEach { closeHostedPending(target, it) }
        pendingHosted.clear()
        createdHosted.clear()
        missedHosted.clear()
        removedHosted.clear()
        hostedRun = -1L
    }

    @RequiresEdt
    private fun closeHostedPending(target: Project, pending: HostedWorkspaceDto) {
        ordering.prune { it != pending.ref.key }
        service<HostedWorkspaceCache>().remove(pending.ref)
        val key = editorKey(HostedWorkspaceEditorKind.ID, hostedWorkspaceParams(pending))
        if (FileEditorManager.getInstance(target).selectedFiles.any { editorKey(it) == key }) remember(closedEditors, key)
        target.service<KiloVfsManager>().close(HostedWorkspaceEditorKind.ID, hostedWorkspaceParams(pending))
    }

    @RequiresEdt
    internal fun dismissHosted(item: HostedWorkspaceDto) {
        val target = project ?: return
        ordering.prune { it != item.ref.key }
        target.service<HostedManagementService>().dismiss(item.ref)
        service<HostedWorkspaceCache>().remove(item.ref)
        target.service<KiloVfsManager>().close(HostedWorkspaceEditorKind.ID, hostedWorkspaceParams(item))
        sync()
    }

    @RequiresEdt
    internal fun deleteHosted(item: HostedWorkspaceDto) {
        val target = project ?: return
        val removal = target.service<HostedWorkspaceRemoval>()
        tree.reveal(item.ref.key)
        val anchor = tree.point(item.ref.key) ?: return
        removal.confirm(anchor, item.ref, controller.directory)
    }

    private fun remove(item: WorktreeDto, force: Boolean) {
        controller.remove(item, force, onFailure = { result -> notifyFailed(item, result, force) })
    }

    internal fun rename(item: WorktreeDto) = beginRename(item)

    internal fun canRename(item: WorktreeDto?): Boolean = renameable(item)

    internal fun canShowRename(item: WorktreeDto?): Boolean = renameVisible(item)

    private fun beginRename(item: WorktreeDto, cell: String? = null) {
        tree.rename(
            item.id,
            cell,
            current = { key -> item(key)?.takeIf(::renameable)?.name },
            commit = { key, name -> item(key)?.takeIf(::renameable)?.let { renameWorktree(it, name) } },
        )
    }

    private fun renameWorktree(item: WorktreeDto, name: String) {
        controller.rename(
            item,
            name,
            onSuccess = { updated ->
                project?.service<KiloVfsManager>()?.updatePresentation(WorktreeSessionEditorKind.ID, worktreeSessionParams(updated))
            },
            onFailure = { err ->
                KiloNotifications.error(project, KiloBundle.message("worktree.rename.failed.title", name), err)
            },
        )
    }

    private fun open(item: WorktreeDto, focus: Boolean, selectAsCurrent: Boolean = true) {
        val target = project ?: return
        if (controller.progress(item.id) != null) return
        val key = editorKey(WorktreeSessionEditorKind.ID, worktreeSessionParams(item))
        val keys = if (selectAsCurrent) emptyList() else existingEditorKeys(target)
        val hadSelected = FileEditorManager.getInstance(target).selectedFiles.any { editorKey(it) == key }
        expectEditor(key)
        keys.forEach(::expectEditor)
        val opened = openWorktreeSession(target, item, focus, selectAsCurrent)
        if (!opened || !selectAsCurrent || hadSelected) {
            forgetEditor(key)
            keys.forEach(::forgetEditor)
        }
    }

    private fun openHosted(target: Project, dto: HostedWorkspaceDto, focus: Boolean = true, selectAsCurrent: Boolean = true) {
        val key = editorKey(HostedWorkspaceEditorKind.ID, hostedWorkspaceParams(dto))
        val keys = if (selectAsCurrent) emptyList() else existingEditorKeys(target)
        val hadSelected = FileEditorManager.getInstance(target).selectedFiles.any { editorKey(it) == key }
        expectEditor(key)
        keys.forEach(::expectEditor)
        val opened = openHostedWorkspace(target, dto, focus, selectAsCurrent)
        if (!opened || !selectAsCurrent || hadSelected) {
            forgetEditor(key)
            keys.forEach(::forgetEditor)
        }
    }

    private fun stamps(): Stamps = Stamps(editorStamp, tree.selectionStamp())

    private fun touch() {
        editorStamp++
        tree.noteUserSelection()
    }

    private fun editorKey(file: VirtualFile?): String? = when (val target = file) {
        null -> null
        is KiloVirtualFile -> "kilo:${target.path.canonical()}"
        else -> "file:${target.path}"
    }

    private fun editorKey(kind: String, params: Map<String, String>): String =
        "kilo:${KiloPath(kind, params).canonical()}"

    private fun existingEditorKeys(target: Project): List<String> =
        FileEditorManager.getInstance(target).openFiles.mapNotNull(::editorKey)

    private fun expectEditor(key: String) = remember(expectedEditors, key)

    private fun forgetEditor(key: String) {
        expectedEditors.remove(key)
    }

    private fun remember(queue: ArrayDeque<String>, key: String) {
        if (key !in queue) queue.addLast(key)
    }

    private fun consume(queue: ArrayDeque<String>, key: String?): Boolean {
        val index = if (key == null) -1 else queue.indexOf(key)
        if (index < 0) queue.clear() else repeat(index + 1) { queue.removeFirst() }
        return index >= 0
    }

    @RequiresEdt
    private fun resolve(element: AgentManagerElement): AgentManagerElement? = when (element) {
        is AgentManagerElement.Local -> (controller.current?.takeIf { it.id == element.key } ?: item(element.key))
            ?.let(AgentManagerElement::Local)
        is AgentManagerElement.Cloud -> {
            val dto = pendingHosted[element.key] ?: createdHosted[element.key] ?:
                hostedState.items.firstOrNull { it.ref.key == element.key }
            dto?.takeUnless {
                it.ref.key in removedHosted || project?.service<HostedManagementService>()?.excluded(it.ref) == true
            }?.let(AgentManagerElement::Cloud)
        }
    }

    @RequiresEdt
    override fun availability(element: AgentManagerElement, command: AgentManagerCommand): AgentManagerAvailability =
        resolve(element)?.let { policy(it, command) } ?: AgentManagerAvailability.HIDDEN

    @RequiresEdt
    private fun policy(element: AgentManagerElement, command: AgentManagerCommand): AgentManagerAvailability {
        if (element is AgentManagerElement.Local) {
            val dto = element.dto
            if (command == AgentManagerCommand.RELOAD) return AgentManagerAvailability.HIDDEN
            if (dto.main && command in setOf(AgentManagerCommand.BASE_DIFF, AgentManagerCommand.UNCOMMITTED_DIFF,
                    AgentManagerCommand.UPDATE_BASE, AgentManagerCommand.SHOW_SETUP, AgentManagerCommand.RUN_SETUP,
                    AgentManagerCommand.MOVE, AgentManagerCommand.DELETE)) return AgentManagerAvailability.HIDDEN
            return AgentManagerAvailability.of(when (command) {
                AgentManagerCommand.BROWSER, AgentManagerCommand.PR, AgentManagerCommand.REVIEW,
                AgentManagerCommand.CHECKS, AgentManagerCommand.COMMENTS, AgentManagerCommand.COPY_PR -> canOpenPr(dto)
                AgentManagerCommand.BASE_DIFF -> canOpenDiff(dto)
                AgentManagerCommand.UNCOMMITTED_DIFF -> canOpenLocalDiff(dto)
                AgentManagerCommand.UPDATE_BASE -> project != null && canUpdateFromBase(dto)
                AgentManagerCommand.COPY_BRANCH -> dto.branch.isNotBlank() && dto.branch != "(detached)"
                AgentManagerCommand.COPY_PATH -> canCopyBranch(dto)
                AgentManagerCommand.SHOW_SETUP -> project != null && canOpenSetupScript(dto)
                AgentManagerCommand.RUN_SETUP -> project != null && canRunSetup(dto)
                AgentManagerCommand.MOVE -> canMove(dto.id) && sections().any { it.key != section(dto.id) }
                AgentManagerCommand.DELETE -> canDelete(dto)
                AgentManagerCommand.RELOAD -> false
            })
        }
        val dto = (element as AgentManagerElement.Cloud).dto
        val target = project ?: return AgentManagerAvailability.HIDDEN
        val hosted = target.service<KiloHostedService>()
        if (!hosted.enabled() || !hostedState.enabled || dto.ref.workspaceID.startsWith(HostedWorkspaceEditorKind.PENDING_PREFIX)) {
            return AgentManagerAvailability.HIDDEN
        }
        if (command in setOf(AgentManagerCommand.UPDATE_BASE, AgentManagerCommand.COPY_PATH,
                AgentManagerCommand.SHOW_SETUP, AgentManagerCommand.RUN_SETUP)) {
            return AgentManagerAvailability.HIDDEN
        }
        val deleted = dto.deletionState == "deleted"
        val deleting = dto.ref.key in deletingHosted || dto.deletionState == "deleting"
        val signedOut = hostedState.signedOut || hosted.state.value.signedOut
        val app = service<KiloAppService>().state.value
        val ready = app.status == KiloAppStatusDto.READY && !app.profile?.email.isNullOrBlank() &&
            app.progress?.profile != ProfileStatusDto.NOT_LOGGED_IN
        return AgentManagerAvailability.of(when (command) {
            AgentManagerCommand.BROWSER -> !deleted && !signedOut
            AgentManagerCommand.RELOAD -> !deleted && !deleting && !signedOut && !hosted.reloading(dto.ref)
            AgentManagerCommand.BASE_DIFF, AgentManagerCommand.UNCOMMITTED_DIFF -> !deleted && !deleting && !signedOut && ready
            AgentManagerCommand.UPDATE_BASE -> false
            AgentManagerCommand.COPY_BRANCH -> !deleted && !signedOut && !dto.branch.isNullOrBlank() && dto.branch != "(detached)"
            AgentManagerCommand.COPY_PR, AgentManagerCommand.PR, AgentManagerCommand.REVIEW,
            AgentManagerCommand.CHECKS, AgentManagerCommand.COMMENTS -> !deleted && !deleting && !signedOut && pull(element) != null
            AgentManagerCommand.MOVE -> canMove(dto.ref.key) && sections().any { it.key != section(dto.ref.key) }
            AgentManagerCommand.DELETE -> !deleting && (deleted || !signedOut)
            AgentManagerCommand.COPY_PATH, AgentManagerCommand.SHOW_SETUP, AgentManagerCommand.RUN_SETUP -> false
        })
    }

    @RequiresEdt
    private fun pull(element: AgentManagerElement): WorktreePrDto? = when (element) {
        is AgentManagerElement.Local -> prs[normalizeWorktreePath(element.dto.path)]
        is AgentManagerElement.Cloud -> project?.service<HostedPullRequestService>()?.pulls?.value?.get(element.key)
    }

    @RequiresEdt
    override fun destinations(element: AgentManagerElement): List<AgentManagerDestination> {
        val current = resolve(element) ?: return emptyList()
        if (!policy(current, AgentManagerCommand.MOVE).visible) return emptyList()
        return sections().map {
            AgentManagerDestination(it.key, it.title, it.color,
                policy(current, AgentManagerCommand.MOVE).enabled && section(current.key) != it.key)
        }
    }

    @RequiresEdt
    override fun badges(element: AgentManagerElement): AgentManagerBadgeState {
        val current = resolve(element) ?: return AgentManagerBadgeState()
        val enabled = setOf(AgentManagerCommand.PR, AgentManagerCommand.REVIEW, AgentManagerCommand.CHECKS,
            AgentManagerCommand.COMMENTS, AgentManagerCommand.BASE_DIFF, AgentManagerCommand.UNCOMMITTED_DIFF)
            .filterTo(mutableSetOf()) { policy(current, it).enabled }
        return when (current) {
            is AgentManagerElement.Local -> {
                val key = normalizeWorktreePath(current.dto.path)
                AgentManagerBadgeState(pull(current), stats[key].takeUnless { current.dto.main },
                    dirty[key].takeUnless { current.dto.main }, controller.progress(current.key) != null, enabled)
            }
            is AgentManagerElement.Cloud -> AgentManagerBadgeState(pull(current),
                busy = current.key in pendingHosted || current.key in deletingHosted, enabled = enabled)
        }
    }

    @RequiresEdt
    override fun perform(element: AgentManagerElement, command: AgentManagerCommand, target: String?) {
        val current = resolve(element) ?: return
        if (!policy(current, command).enabled) return
        when (command) {
            AgentManagerCommand.MOVE -> {
                val destination = destinations(current).firstOrNull { it.key == target && it.enabled } ?: return
                relocate(current.key, destination.key)
                return
            }
            AgentManagerCommand.PR, AgentManagerCommand.REVIEW, AgentManagerCommand.COMMENTS -> {
                pull(current)?.let { BrowserUtil.browse(it.url) }
                return
            }
            AgentManagerCommand.CHECKS -> {
                pull(current)?.let { BrowserUtil.browse(checksUrl(it)) }
                return
            }
            AgentManagerCommand.COPY_PR -> {
                val pr = pull(current) ?: return
                copy(CopySessionPrRefAction.reference(pr), "copy_pr_ref")
                return
            }
            else -> Unit
        }
        when (current) {
            is AgentManagerElement.Local -> when (command) {
                AgentManagerCommand.BROWSER -> openPr(current.dto)
                AgentManagerCommand.BASE_DIFF -> openDiff(current.dto)
                AgentManagerCommand.UNCOMMITTED_DIFF -> openLocalDiff(current.dto)
                AgentManagerCommand.UPDATE_BASE -> updateFromBase(current.dto)
                AgentManagerCommand.COPY_BRANCH -> copy(current.dto.branch, "copy_branch_name")
                AgentManagerCommand.COPY_PATH -> copy(current.dto.path, "copy_branch_path")
                AgentManagerCommand.SHOW_SETUP -> {
                    Telemetry.send("Worktree Setup Script Opened", mapOf("surface" to "worktree_row"))
                    service<KiloWorkspaceService>().openSetupScript(controller.directory) { ok ->
                        if (!ok) KiloNotifications.error(KiloBundle.message("action.Kilo.OpenConfig.failed"))
                    }
                }
                AgentManagerCommand.RUN_SETUP -> runSetup(current.dto)
                AgentManagerCommand.DELETE -> delete(current.dto)
                else -> Unit
            }
            is AgentManagerElement.Cloud -> {
                val project = project ?: return
                when (command) {
                    AgentManagerCommand.BROWSER -> {
                        val org = service<KiloAppService>().state.value.profile?.currentOrgId
                        openHostedWorkspaceInBrowser(current.dto, org, "workspace_row")
                    }
                    AgentManagerCommand.RELOAD -> {
                        Telemetry.send("Cloud Workspace Reloaded", mapOf("surface" to "workspace_row"))
                        reloadHostedWorkspace(project, current.dto)
                        project.service<HostedPullRequestService>().refresh(current.dto.ref, revalidate = true)
                    }
                    AgentManagerCommand.BASE_DIFF, AgentManagerCommand.UNCOMMITTED_DIFF -> {
                        val comparison = if (command == AgentManagerCommand.BASE_DIFF) HostedDiffComparison.COMMITTED else HostedDiffComparison.UNCOMMITTED
                        Telemetry.send("Cloud Diff Opened", mapOf("comparison" to comparison.name.lowercase()))
                        service<HostedWorkspaceCache>().put(current.dto, HostedWorkspaceTitle.text(current.dto))
                        openHostedDiff(project, current.dto.ref, comparison)
                    }
                    AgentManagerCommand.COPY_BRANCH -> current.dto.branch?.let { copy(it, "copy_branch_name") }
                    AgentManagerCommand.DELETE -> if (current.dto.deletionState == "deleted") dismissHosted(current.dto) else deleteHosted(current.dto)
                    else -> Unit
                }
            }
        }
    }

    @RequiresEdt
    private fun copy(value: String, action: String) {
        Telemetry.send("Worktree Action", mapOf("action" to action))
        CopyPasteManager.getInstance().setContents(StringSelection(value))
    }

    internal fun canUpdateFromBase(item: WorktreeDto?): Boolean {
        if (item == null || item.main || controller.progress(item.id) != null) return false
        return !item.parentBranch.isNullOrBlank()
    }

    internal fun updateFromBase(item: WorktreeDto) {
        val target = project ?: return
        if (!canUpdateFromBase(item)) return
        val parent = item.parentBranch?.takeIf { it.isNotBlank() } ?: return
        Telemetry.send("Worktree Action", mapOf("action" to "update_from_base"))
        val title = "Update from $parent"
        val text = worktreeBaseUpdatePrompt(item.path, parent, item.remote, item.parentBranchRecorded)
        if (!target.service<WorktreeBaseUpdatePrompts>().submit(item.path, text, title)) {
            service<PendingWorktreePrompt>().put(
                controller.directory, item.path, PendingPrompt(text, injectedTitle = title),
            )
        }
        editorStamp++
        open(item, focus = true)
    }

    private fun close(item: WorktreeDto) {
        val target = project ?: return
        target.service<KiloVfsManager>().close(WorktreeSessionEditorKind.ID, worktreeSessionParams(item))
    }

    internal fun delete(item: WorktreeDto) = showDeletePopup(item)

    internal fun canDelete(item: WorktreeDto?): Boolean = deletable(item)

    internal fun canOpenPr(item: WorktreeDto?): Boolean = prDto(item) != null

    internal fun openPr(item: WorktreeDto) = prDto(item)?.let { BrowserUtil.browse(it.url) }

    internal fun copyPrRef(item: WorktreeDto) {
        val pr = prDto(item) ?: return
        copy(CopySessionPrRefAction.reference(pr), "copy_pr_ref")
    }

    /** The PR for [item], or null when it has none or is not in a stable, openable state. */
    private fun prDto(item: WorktreeDto?): WorktreePrDto? {
        if (item == null) return null
        if (controller.progress(item.id) != null) return null
        return prs[normalizeWorktreePath(item.path)]
    }

    internal fun canOpenDiff(item: WorktreeDto?): Boolean {
        if (item == null || item.main || project == null) return false
        return controller.progress(item.id) == null
    }

    @RequiresEdt
    internal fun openDiff(item: WorktreeDto) {
        val target = project ?: return
        if (!canOpenDiff(item)) return
        openKiloDiff(target, item.path, KiloDiffComparison.BASE, item.branch.takeUnless { it == "(detached)" })
    }

    internal fun canOpenLocalDiff(item: WorktreeDto?): Boolean {
        if (item == null || item.main || project == null) return false
        return controller.progress(item.id) == null
    }

    @RequiresEdt
    internal fun openLocalDiff(item: WorktreeDto) {
        val target = project ?: return
        if (!canOpenLocalDiff(item)) return
        openKiloDiff(target, item.path, KiloDiffComparison.LOCAL)
    }

    /** Copying the branch name/path works for any worktree row, including the main one. */
    internal fun canCopyBranch(item: WorktreeDto?): Boolean = item != null

    /** The Open/Create setup-script action is repo-scoped, so it never targets the main worktree row. */
    internal fun canOpenSetupScript(item: WorktreeDto?): Boolean = item != null && !item.main

    internal fun canRunSetup(item: WorktreeDto?): Boolean {
        if (item == null || item.main) return false
        if (controller.progress(item.id) != null) return false
        val service = service<KiloWorkspaceService>()
        val target = service.setupScript[controller.directory] ?: run {
            service.refreshSetupScriptTarget(controller.directory)
            return false
        }
        return target.exists
    }

    @RequiresEdt
    internal fun runSetup(item: WorktreeDto) {
        val target = project ?: return
        if (!canRunSetup(item)) return
        val script = service<KiloWorkspaceService>().setupScript[controller.directory] ?: return
        Telemetry.send("Worktree Setup Script Run", mapOf("surface" to "worktree_row"))
        runWorktreeSetupScript(target, script, item.path, controller.directory)
    }

    /**
     * Fires the setup script right after worktree creation, mirroring VS Code's trigger point but not
     * its blocking semantics: this does not await the script or gate session creation. Silently does
     * nothing when [created] is the main worktree or no script is configured, matching VS Code.
     */
    @RequiresEdt
    private fun autoRunSetupScript(created: WorktreeDto) {
        if (created.main) return
        val target = project ?: return
        service<KiloWorkspaceService>().ifSetupScriptExists(controller.directory) { script ->
            Telemetry.send("Worktree Setup Script Run", mapOf("surface" to "auto"))
            runWorktreeSetupScript(target, script, created.path, controller.directory)
        }
    }

    private fun showDeletePopup(item: WorktreeDto, cell: String? = null) {
        val opts = ActiveDeleteOptions(
            message = KiloBundle.message("worktree.delete.confirm.message", item.name),
            detail = KiloBundle.message("worktree.delete.confirm.detail"),
            gate = if (item.locked) KiloBundle.message("worktree.delete.locked.confirm") else null,
        )
        tree.reveal(item.id)
        val anchor = tree.point(item.id, cell) ?: return
        tree.confirmDelete(anchor, opts) { force ->
            controller.remove(
                item,
                force,
                onFailure = { result -> notifyFailed(item, result, force) },
            )
        }
    }

    private fun deletable(item: WorktreeDto?): Boolean {
        return worktreeDeletable(item, item?.id?.let(controller::progress) != null)
    }

    private fun renameable(item: WorktreeDto?): Boolean {
        if (!renameVisible(item)) return false
        return prDto(item) == null
    }

    private fun renameVisible(item: WorktreeDto?): Boolean {
        if (item == null || item.main) return false
        return controller.progress(item.id) == null
    }

    /**
     * Reacts to a confirmed deletion. When the removed worktree is the one on screen, advances the
     * selection to the next worktree in display order (or the previous one when it was last) and
     * opens it before closing the deleted tab so the neighbour becomes the active editor.
     * Deleting a background row leaves the selection untouched.
     *
     * The active editor is read before close(item) as the ground-truth "shown" signal.
     */
    @RequiresEdt
    private fun onRemoved(item: WorktreeDto) {
        if (currentEditorWorktree() == item.id) advance(ordering.neighbors(item.id).firstNotNullOfOrNull(this::item))
        missed.remove(item.id)
        ordering.prune { it != item.id }
        close(item)
    }

    /**
     * Moves the selection to [next] after the shown worktree was deleted, opening it before the
     * deleted tab closes so it becomes the active editor. Clears the selection when nothing
     * remains. Opening first stops the closing tab's incidental editor activation from dragging
     * the selection somewhere unpredictable.
     */
    private fun advance(next: WorktreeDto?) {
        touch()
        if (next == null) {
            tree.clearSelection()
            return
        }
        if (tree.select(next.id, expand = false)) tree.focus()
        open(next, focus = false)
    }

    private fun notifyCreateFailed(failure: CreateFailure) {
        val title = when (failure.kind) {
            CreateKind.CREATE -> KiloBundle.message("worktree.create.failed.title")
            CreateKind.BRANCH -> KiloBundle.message("worktree.import.branch.failed.title", failure.branch)
            CreateKind.PR -> KiloBundle.message("worktree.import.pr.failed.title")
        }
        KiloNotifications.error(project, title, failure.error)
    }

    private fun notifyMoveFailed(err: String?) {
        KiloNotifications.error(project, KiloBundle.message("worktree.move.failed.title"), err)
    }

    /**
     * Surfaces a failed removal; offers a force-delete retry when git reported a lock, or
     * copy-path/reveal actions for the blocking worktree(s) when a nested worktree is in the way.
     */
    private fun notifyFailed(item: WorktreeDto, result: RemoveWorktreeResultDto, forced: Boolean) {
        val title = KiloBundle.message("worktree.delete.failed.title", item.name)
        if (result.locked && !forced) {
            KiloNotifications.error(
                project,
                title,
                result.error,
                KiloBundle.message("worktree.delete.force"),
            ) { remove(item, force = true) }
            return
        }
        if (result.nestedPaths.isNotEmpty()) {
            KiloNotifications.error(project, title, result.error, nestedPathActions(result.nestedPaths))
            return
        }
        KiloNotifications.error(project, title, result.error)
    }

    /**
     * Copy/reveal actions for the worktree(s) blocking a delete, using the same primitives as the
     * row context menu (copy) and the orphan-cleanup dialog (reveal, routed through the backend RPC
     * since split mode runs the frontend on the client machine while the folder lives on the host).
     * Copy captures every blocking path; reveal opens only the first — the common (and only tested)
     * case is exactly one nested worktree. `revealPath` answers `false` instead of throwing when the
     * host can't reveal it (unsupported platform, or the directory is already gone), so that failure
     * is surfaced as a warning rather than silently doing nothing.
     */
    private fun nestedPathActions(paths: List<String>): List<Pair<String, () -> Unit>> = listOf(
        KiloBundle.message("worktree.delete.nested.copyPath") to {
            CopyPasteManager.getInstance().setContents(StringSelection(paths.joinToString("\n")))
        },
        RevealFileAction.getActionName() to {
            controller.reveal(paths.first()) {
                KiloNotifications.warning(
                    project,
                    KiloBundle.message("worktree.delete.nested.reveal.failed.title"),
                    KiloBundle.message("worktree.delete.nested.reveal.failed.detail"),
                )
            }
        },
    )

    private fun bindEditorSelection() {
        val target = project ?: return
        target.service<WorktreeEditorMatchers>().register(WorktreeSessionEditorMatcher)
        val bus = target.messageBus.connect(this)
        bus.subscribe(FileEditorManagerListener.FILE_EDITOR_MANAGER, object : FileEditorManagerListener {
            override fun selectionChanged(event: FileEditorManagerEvent) {
                val old = editorKey(event.oldFile)
                val new = editorKey(event.newFile)
                val expected = consume(expectedEditors, new)
                val closed = consume(closedEditors, old)
                if (expected) {
                    if (new != null) closedEditors.remove(new)
                    return
                }
                if (closed) return
                editorStamp++
                track(event.newFile)
            }
        })
        track(FileEditorManager.getInstance(target).selectedFiles.firstOrNull())
    }

    private fun bindModel() {
        val listener = object : ListDataListener {
            override fun intervalAdded(e: ListDataEvent) = sync()

            override fun intervalRemoved(e: ListDataEvent) = sync()

            override fun contentsChanged(e: ListDataEvent) = sync()
        }
        controller.model.addListDataListener(listener)
        Disposer.register(this) { controller.model.removeListDataListener(listener) }
    }

    @RequiresEdt
    private fun sync() {
        ordering.prune { key ->
            when {
                key.startsWith("pending:") -> controller.isPending(key)
                HostedIDs.parseWorkspace(key)?.second?.startsWith(HostedWorkspaceEditorKind.PENDING_PREFIX) == true ->
                    key in pendingHosted
                else -> true
            }
        }
        val current = controller.current?.let { item ->
            localRow(item, null, controller.kind(item.path), current = true,
                running = running.contains(normalizeWorktreePath(item.path)))
        }
        val local = (0 until controller.model.size).map {
            val item = controller.model.getElementAt(it)
            val key = normalizeWorktreePath(item.path)
            val pull = prs[key]
            service<WorktreeNameCache>().putPr(item.path, pull)
            localRow(item, controller.progress(item.id), controller.kind(item.path), running = running.contains(key))
        }
        val hosted: List<ActiveItem> = if (hostedState.enabled) {
            val management = project?.service<HostedManagementService>()
            val visible = (management?.visible(hostedState.items) ?: hostedState.items)
                .filterNot { it.ref.key in removedHosted }
            val keys = visible.mapTo(mutableSetOf()) { it.ref.key }
            val pending = if (hostedState.signedOut) emptyList() else pendingHosted.values.map {
                HostedWorkspaceRowData(it, activity = KiloBundle.message("hosted.workspace.progress.creating.short"))
            }
            val created = if (hostedState.signedOut) emptyList() else createdHosted.values
                .filterNot { it.ref.key in keys || management?.excluded(it.ref) == true }
            (pending + (created + visible).map { dto ->
                val kinds = activity.filterKeys { id ->
                    HostedIDs.parseSession(id)?.let {
                        it.first == dto.ref.providerID && it.second == dto.ref.workspaceID
                    } == true
                }.values
                val status = hostedState.presentation(dto.ref)
                val state = HostedWorkspaceStatus.of(status)
                val known = dto.sessionCursor == null && dto.sessions.isNotEmpty() &&
                    dto.sessions.all { it.id in observed }
                val kind = aggregateSessionActivity(kinds) ?: SessionActivityKind.RUNNING.takeIf {
                    state.starting || (!known && status?.hasActiveTurn == true)
                }
                val progress = if (dto.ref.key in deletingHosted) KiloBundle.message("common.deleting") else null
                HostedWorkspaceRowData(dto, status, kind, progress)
            }).distinctBy { it.dto.ref.key }.map { hostedWorkspaceRow(it, this) }
        } else {
            emptyList()
        }
        // The tree is keyed by row key, so the primary checkout wins over any stale model row that
        // spells the same key (a listing that flagged it as linked), and nothing here can hand the
        // tree two entries for one key.
        val items = (listOfNotNull(current) + local + hosted).distinctBy { it.key }
        tree.update(
            ordering.nodes(items, current?.key),
            ActiveSelection.Preserve,
        )
    }

    @RequiresEdt
    private fun track(file: VirtualFile?) {
        val key = project?.service<WorktreeEditorMatchers>()?.match(file)
        if (key != null) {
            tree.select(key, scroll = false, expand = false)
            return
        }
        // A null active editor is a transient state (e.g. a tab closing during a delete); keep the
        // current selection. Only a real, non-worktree editor clears the worktree row selection.
        if (file == null) return
        tree.clearSelection()
    }

    @RequiresEdt
    private fun currentEditorWorktree(): String? {
        val target = project ?: return null
        val file = FileEditorManager.getInstance(target).selectedFiles.firstOrNull()
        return target.service<WorktreeEditorMatchers>().match(file)
    }

    private fun item(key: String): WorktreeDto? {
        return (0 until controller.model.size)
            .map { controller.model.getElementAt(it) }
            .firstOrNull { it.id == key }
    }

    /**
     * Tears down every transient window anchored to the tree rows. Both are dismissed before a drag and
     * once it ends so focus returns to the tree without a popup or tooltip window owning the pointer.
     */
    private fun dismissTransient() {
        popup.hideAll()
        IdeTooltipManager.getInstance().hideCurrentNow(false)
    }

    /**
     * Opens the row detail popup on hover, or begins hiding it when the pointer leaves the list. Keyed by
     * worktree path so a model rebuild that replaces row objects does not read as a different row.
     */
    @RequiresEdt
    private fun hover(row: ActiveItem?) {
        val workspace = row as? AgentManagerWorkspaceRow<*>
        if (workspace == null) {
            popup.notifyExit(hovered ?: return)
            hovered = null
            return
        }
        val key = workspace.identity.toString()
        hovered = key
        popup.show(key, this) { request(workspace) }
    }

    /**
     * The same hover detail a worktree row uses, with the workspace PR and no changes (I2F owns diffs).
     * The shared body already names the merge verdict, conversation and inspection counts, and every
     * line opens the page it describes.
     */
    @RequiresEdt
    private fun request(row: AgentManagerWorkspaceRow<*>): SidePopupRequest? {
        if (project == null) return null
        val badges = AgentManagerBadges(this, row.element)
        if (badges.state.busy) return null
        val pull = badges.state.pr?.let {
            if (row.element is AgentManagerElement.Cloud) it.titled(row.title) else it
        } ?: return null
        val title = when (val element = row.element) {
            is AgentManagerElement.Local -> WorktreeTitle.fallback(element.dto.path)
            is AgentManagerElement.Cloud -> row.title
        }
        return SidePopupRequest(
            build = {
                val disposable = Disposer.newDisposable("Agent Manager row popup")
                val body = WorktreeRowPopupBody(
                    openDiff = badges.action(AgentManagerCommand.BASE_DIFF),
                    onLocal = badges.action(AgentManagerCommand.UNCOMMITTED_DIFF),
                    actions = badges.actions,
                )
                body.update(badges.state.stats, pull, title, badges.state.dirty)
                // A PR title is as long as its author made it, and the popup exists to show the whole
                // thing: past the width cap it scrolls sideways rather than losing the end of the line.
                HeaderPopupBody(body, disposable, UiStyle.Balloon.bg(), maxWidth = POPUP_WIDTH, horizontal = true)
            },
            place = { built -> place(built) },
        )
    }

    /**
     * Places the balloon beside the hovered row on whichever side has more room, never above or below it.
     * Height is budgeted against the visible list rather than the window, so a popup cannot run past the
     * tool window into a neighbouring panel.
     */
    @RequiresEdt
    private fun place(built: SidePopupContent): SidePopupSpot? {
        val pane = SwingUtilities.getRootPane(tree)?.layeredPane ?: return null
        val subject = tree.hoveredBounds(pane) ?: return null
        val area = tree.visibleBounds(pane) ?: return null
        val gap = UiStyle.Gap.pad()
        val insets = UiStyle.Balloon.insets()
        // The shadow is reserved on every side, so it counts twice on each axis.
        val shadow = UiStyle.Balloon.shadow()
        val spot = SidePopupGeometry.beside(
            pane = Rectangle(pane.size),
            subject = subject,
            view = area,
            fit = SidePopupFit(
                chromeWidth = insets.left + insets.right + UiStyle.Balloon.pointer().height + shadow * 2,
                chromeHeight = insets.top + insets.bottom + shadow * 2,
                gap = gap,
                maxWidth = JBUI.scale(POPUP_WIDTH),
                maxHeight = JBUI.scale(POPUP_HEIGHT),
            ),
        )
        built.fitWithin(spot.maxWidth, spot.maxHeight)
        val view = Rectangle(area.x, area.y + shadow, area.width, (area.height - shadow * 2).coerceAtLeast(0))
        val height = built.component.preferredSize.height + insets.top + insets.bottom
        val aim = SidePopupGeometry.aim(
            view = view,
            subject = subject,
            y = subject.y + subject.height / 2,
            height = height,
            gap = gap,
            indent = UiStyle.Balloon.arc() + UiStyle.Balloon.pointer().width / 2,
        )
        return SidePopupSpot(pane, Point(spot.x, aim.y), spot.position, aim.distance)
    }

    private fun bindActivity() {
        val target = project ?: return
        val sessions = target.service<KiloSessionService>()
        val cs = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        Disposer.register(this) { cs.cancel() }
        cs.launch {
            combine(sessions.activity, sessions.statuses) { _, statuses ->
                sessions.activitySnapshot() to statuses.keys
            }.collect { (kinds, known) ->
                edt({ !target.isDisposed && !Disposer.isDisposed(this@AgentManagerPanel) }) {
                    val finished = activity.filter { (id, kind) ->
                        kind == SessionActivityKind.RUNNING && !kinds.containsKey(id)
                    }.keys.mapNotNull { id ->
                        HostedIDs.parseSession(id)?.let { (provider, workspace, _) ->
                            HostedWorkspaceRefDto(provider, workspace)
                        }
                    }.distinct()
                    activity = kinds
                    observed = known
                    sync()
                    if (finished.isNotEmpty()) {
                        // A turn that ran in any session of the workspace can open or update its PR.
                        target.service<HostedPullRequestService>().refreshAll(finished, revalidate = true)
                        scheduleHostedRefresh()
                    }
                }
            }
        }
    }

    private fun scheduleHostedRefresh() {
        hostedRefresh?.cancel()
        hostedRefresh = hostedCs.launch {
            delay(2_000)
            withContext(Dispatchers.Main) {
                if (project?.isDisposed == false) {
                    project.service<KiloHostedService>().refresh(controller.directory)
                }
            }
        }
    }

    private fun bindStatus() {
        val target = project ?: return
        WorktreeStatusBinding(
            target,
            this,
            onStats = { value -> stats = value; sync() },
            onPr = { value -> prs = value; sync() },
            // Rows carry the uncommitted counts too, as the summary a worktree with no commits yet shows,
            // so a poll has to rebuild them. Row equality keeps a poll that found nothing new from churning.
            onDirty = { value -> dirty = value; sync() },
            excluded = { excluded(target) },
        )
        WorktreeRunBinding(target, this) { value -> running = value; sync() }
    }

    @RequiresEdt
    private fun excluded(target: Project): Set<String> {
        val hidden = tree.hidden().filterIsInstance<AgentManagerWorkspaceRow<*>>().mapNotNull { row ->
            ((row.element as? AgentManagerElement.Local)?.dto)?.takeUnless { controller.isPending(it.id) }
        }
        if (hidden.isEmpty()) return emptySet()
        val matchers = target.service<WorktreeEditorMatchers>()
        val editors = FileEditorManager.getInstance(target).selectedFiles.mapNotNullTo(HashSet()) {
            matchers.match(it)?.let(::normalizeWorktreePath)
        }
        return hidden.mapTo(HashSet()) { normalizeWorktreePath(it.path) } - editors
    }

    override fun dispose() {
        project?.service<AgentManagerPanelRegistry>()?.unregister(this)
        hostedRefresh?.cancel()
        hostedCs.cancel()
        controller.onSelect = null
        controller.onCreated = null
        controller.onReload = null
        controller.onCreateFailure = null
        controller.onMoveFailure = null
        controller.onRemoveSuccess = null
        controller.onActivityChanged = null
        controller.onBranchChanged = null
    }

    @RequiresEdt
    override fun uiDataSnapshot(sink: DataSink) {
        project?.let { sink[CommonDataKeys.PROJECT] = it }
        sink[AgentManagerKeys.FACADE] = this
        (tree.selected() as? AgentManagerRow)?.element?.let { sink[AgentManagerKeys.ELEMENT] = it }
        sink[SidePanelKeys.WORKTREE_PANEL] = this
        selectedLocal()?.let { sink[WorktreeDataKeys.WORKTREE] = it }
        selectedCloud()?.let { sink[HostedWorkspaceDataKeys.WORKSPACE] = it }
        (tree.selected() as? AgentManagerLayout.Header)?.let { sink[SECTION] = it.key }
        sink[PlatformDataKeys.DELETE_ELEMENT_PROVIDER] = provider
    }

    private fun selectedLocal(): WorktreeDto? = ((tree.selected() as? AgentManagerWorkspaceRow<*>)?.element as? AgentManagerElement.Local)?.dto

    private fun selectedCloud(): HostedWorkspaceDto? = ((tree.selected() as? AgentManagerWorkspaceRow<*>)?.element as? AgentManagerElement.Cloud)?.dto

    /** Selecting a Cloud row is an activation: read its PR evidence again, throttled by the service. */
    @RequiresEdt
    private fun selectionChanged() {
        val ref = selectedCloud()?.ref ?: return
        project?.service<HostedPullRequestService>()?.refresh(ref)
    }

    /** Local and hosted rows share the platform Delete shortcut and confirmation popup. */
    private inner class RowDeleteProvider : DeleteProvider {
        override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.EDT

        @RequiresEdt
        override fun canDeleteElement(dataContext: DataContext): Boolean {
            if (tree.selected() is AgentManagerLayout.Header) return true
            return (tree.selected() as? AgentManagerRow)?.element?.let {
                availability(it, AgentManagerCommand.DELETE).enabled
            } ?: false
        }

        @RequiresEdt
        override fun deleteElement(dataContext: DataContext) {
            (tree.selected() as? AgentManagerLayout.Header)?.let { section ->
                ordering.delete(section.key)
                sync()
                return
            }
            (tree.selected() as? AgentManagerRow)?.element?.let { perform(it, AgentManagerCommand.DELETE) }
        }
    }

    private inner class RenameAction : DumbAwareAction(
        KiloBundle.message("worktree.rename.action"),
        null,
        AllIcons.Actions.Edit,
    ) {
        override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.EDT

        @RequiresEdt
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = tree.selected() is AgentManagerLayout.Header || renameable(selectedLocal())
        }

        @RequiresEdt
        override fun actionPerformed(e: AnActionEvent) {
            (tree.selected() as? AgentManagerLayout.Header)?.let { renameSection(it.key); return }
            selectedLocal()?.takeIf(::renameable)?.let { beginRename(it) }
        }
    }

    private companion object {
        val SECTION = DataKey.create<String>("kilo.agentManager.section")
        // Wider than a chat card popup: PR titles are conventional commit lines and the summary row puts
        // the committed and uncommitted counts beside each other. This is only a cap — the popup asks for
        // the width its content needs and [SidePopupGeometry.beside] trims it to the room beside the row,
        // so a narrow window gets a narrow popup rather than one re-pointed above the list.
        const val POPUP_WIDTH = 1840
        const val POPUP_HEIGHT = 320
        /** How often a visible Agent Manager checks for a branch switched outside this list. */
        const val BRANCH_POLL = 10_000
    }

    @RequiresEdt
    private fun localRow(
        dto: WorktreeDto,
        progress: String?,
        kind: SessionActivityKind?,
        running: Boolean,
        current: Boolean = false,
    ): AgentManagerWorkspaceRow<LocalWorkspaceRowData> {
        return AgentManagerWorkspaceRow(LocalWorkspaceRowData(
            dto, kind, current, running, progress,
        ), this)
    }
}

internal fun worktreeDeletable(item: WorktreeDto?, busy: Boolean): Boolean = item != null && !item.main && !busy
