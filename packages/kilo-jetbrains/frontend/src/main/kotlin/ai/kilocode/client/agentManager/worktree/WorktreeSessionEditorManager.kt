package ai.kilocode.client.agentManager.worktree

import ai.kilocode.client.KiloNotifications
import ai.kilocode.client.agentManager.AgentManagerHost
import ai.kilocode.client.agentManager.WorkspaceSessionEditorManager
import ai.kilocode.client.app.KiloSessionService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.app.Workspace
import ai.kilocode.client.onboarding.providers.v5migration.KiloMigrationService
import ai.kilocode.client.onboarding.providers.v5migration.MigrationUiController
import ai.kilocode.client.onboarding.providers.v5migration.MigrationUiState
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.SessionActivityKind
import ai.kilocode.client.session.SessionManager
import ai.kilocode.client.session.SessionRef
import ai.kilocode.client.session.SessionUi
import ai.kilocode.client.session.SessionUiFactory
import ai.kilocode.client.session.controller.PromptSelection
import ai.kilocode.client.session.controller.SessionController
import ai.kilocode.client.session.history.HistoryTime
import ai.kilocode.client.session.history.LocalHistoryItem
import ai.kilocode.client.session.ui.empty.EmptySessionPanel
import ai.kilocode.client.telemetry.Telemetry
import ai.kilocode.client.util.UiTimerSource
import ai.kilocode.client.util.UiTimers
import ai.kilocode.client.util.edt
import ai.kilocode.client.vfs.KiloVfsManager
import ai.kilocode.rpc.dto.RenameWorktreeResultDto
import ai.kilocode.rpc.dto.SessionDto
import ai.kilocode.rpc.dto.WorktreeDto
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.wm.IdeFocusManager
import com.intellij.util.concurrency.annotations.RequiresEdt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import javax.swing.JComponent

open class WorktreeSessionEditorManager(
    parent: Disposable,
    project: Project,
    private val worktree: Workspace,
    private val list: WorktreeSessionListController,
    private var session: String? = null,
    private val del: (String, (Boolean, String?) -> Unit) -> Unit = list::delete,
    create: (Project, Workspace, SessionManager, SessionRef?, UiTimerSource) -> SessionUi =
        { project, workspace, manager, ref, timers ->
            service<SessionUiFactory>().create(project, workspace, manager, ref, timers)
        },
    resolve: (String) -> Workspace = { dir -> service<KiloWorkspaceService>().workspace(dir) },
    status: () -> Map<String, SessionActivityKind> = { project.service<KiloSessionService>().activitySnapshot() },
    timers: UiTimerSource = UiTimers,
    request: (JComponent) -> Unit = { focus ->
        ApplicationManager.getApplication().invokeLater({
            IdeFocusManager.getInstance(project).requestFocusInProject(focus, project)
        }, ModalityState.defaultModalityState())
    },
    private val notify: (String, String?) -> Unit = { title, content -> KiloNotifications.error(project, title, content) },
    private val cs: CoroutineScope = service<SessionUiFactory>().scope(),
    private val migration: MigrationUiController = service<KiloMigrationService>(),
    private val adopt: suspend (String, String, String) -> RenameWorktreeResultDto = { dir, path, name ->
        service<KiloWorktreeService>().adopt(dir, path, name)
    },
    private val onAdopted: (WorktreeDto) -> Unit = { updated ->
        service<WorktreeNameCache>().put(updated)
        if (!project.isDisposed) {
            project.service<KiloVfsManager>().updatePresentation(WorktreeSessionEditorKind.ID, worktreeSessionParams(updated))
        }
    },
    // Whether this tab's directory is the repo's main working tree rather than a linked worktree.
    // `git worktree list` answers this from any of the repo's worktrees, so no separate "repo root"
    // is needed -- just the tab's own directory.
    private val resolveBase: suspend (String) -> Boolean = { dir ->
        service<KiloWorktreeService>().list(dir).worktrees
            .firstOrNull { normalizeWorktreePath(it.path) == normalizeWorktreePath(dir) }
            ?.main == true
    },
    private val moveHost: (String?, String, String) -> Unit = { id, dir, surface ->
        project.service<AgentManagerHost>().move(id, dir, surface)
    },
    private val newWorktreeHost: () -> Unit = {
        project.service<AgentManagerHost>().newWorktree()
    },
) : WorkspaceSessionEditorManager(project, worktree, create, resolve, status, timers, request) {
    // Both the branch dock and the New Worktree / Move to Worktree flows only make sense from the
    // base checkout -- a linked worktree's own editor tab keeps today's plain session view. Resolved
    // once in start(), before the first session opens; see resolveBase().
    private var resolvedBase = false
    private var baseResolved = false
    // The answer lands on the EDT after the lookup coroutine has already finished, so a second start()
    // in between must not launch a second lookup and open the first session twice. This spans the whole
    // gap; the job's own lifetime does not.
    override val showsBranchDock: Boolean get() = base()
    override val supportsNewWorktree: Boolean get() = base()
    override val supportsMoveToWorktree: Boolean get() = base()
    // Unlike the worktree flows above, forking is a plain session copy: it works from a linked
    // worktree's own tab as well as the base checkout's.
    override val supportsFork: Boolean get() = true
    private val deleting = linkedSetOf<String>()
    private var last: String? = null
    private var pending = false
    private var queuedPrompt: String? = null
    private var queuedTitle: String? = null
    // Fork requests in flight, keyed by source session. A hover icon or menu item is easy to hit twice
    // before the RPC answers, and each answer opens its session over the last one.
    private val forking = linkedSetOf<String>()
    private var adopted = false
    private var adopting = false
    private var startedOnce = false
    private var starting = false
    private var retryPending = false
    private val refresh: () -> Unit = {
        if (startedOnce && baseResolved && currentUi()?.replaceable() != false) restoreSessions(true)
    }
    private var migrationActive = false
    private var migrationJob: Job? = null
    init {
        Disposer.register(parent, this)
        project.service<WorktreeBaseUpdatePrompts>().register(worktree.directory, this)
        list.onReload = refresh
        bindMigration()
    }

    /** Whether this tab's directory is the repo's main working tree; see [resolveBase]. */
    @RequiresEdt
    open fun base(): Boolean = resolvedBase

    @RequiresEdt
    override fun newWorktree() {
        if (base()) newWorktreeHost()
    }

    @RequiresEdt
    override fun moveToWorktree(sessionId: String?, directory: String) {
        if (base()) moveHost(sessionId, directory, "worktree_editor")
    }

    @RequiresEdt
    open fun start() {
        startedOnce = true
        if (starting || pending) {
            retryPending = true
            return
        }
        if (baseResolved) {
            startSessions()
            return
        }
        // A start() that arrives mid-lookup is deferred until it settles: a successful lookup already
        // opens the first session, while a failure reruns start() from settle().
        starting = true
        cs.launch {
            val resolved = runCatching { resolveBase(worktree.directory) }.getOrDefault(false)
            edt({ !Disposer.isDisposed(this@WorktreeSessionEditorManager) }) {
                resolvedBase = resolved
                baseResolved = true
                startSessions()
            }
        }
    }

    /**
     * Retries a startup that failed while the editor was still in the background. A live session
     * means startup succeeded (or the user already opened another one). A retry requested while a
     * reload, lookup, or creation is in flight is deferred and runs only if that attempt leaves the
     * panel without a session.
     */
    @RequiresEdt
    open fun retryStartIfNeeded() {
        if (!startedOnce) return
        if (currentUi()?.id != null) return
        if (starting || pending) {
            retryPending = true
            return
        }
        start()
    }

    @RequiresEdt
    private fun settle() {
        if (Disposer.isDisposed(this)) return
        if (starting || pending) return
        if (currentUi()?.id != null) {
            retryPending = false
            return
        }
        if (!retryPending) return
        retryPending = false
        start()
    }

    @RequiresEdt
    private fun startSessions() {
        starting = true
        val ui = currentUi()
        val id = ui?.id
        val restore: (Boolean) -> Unit = { listed ->
            starting = false
            if (accepts(ui, id)) restoreSessions(listed)
            settle()
        }
        list.reload(failed = { restore(false) }) { restore(true) }
    }

    @RequiresEdt
    private fun restoreSessions(listed: Boolean) {
        if (Disposer.isDisposed(this)) return
        val store = service<PendingWorktreePrompt>()
        val entry = store.peek(worktree.directory)
        val saved = entry?.session
        if (saved == null || (listed && list.session(saved) != null)) {
            openStartup(session ?: saved, listed)
            return
        }
        session?.takeUnless { it == saved || it in deleting }?.let { openSession(SessionRef.Local(it), false) }
        val ui = currentUi()
        val id = ui?.id
        // Root-only lists can omit a live session. Verify it before trusting the persisted binding.
        starting = true
        list.get(saved) { result ->
            starting = false
            if (!accepts(ui, id)) {
                settle()
                return@get
            }
            val dto = result.getOrElse {
                if (currentUi() == null) showBlank()
                onListChanged?.invoke()
                settle()
                return@get
            }
            restoreBound(entry.id, saved, dto, listed)
            settle()
        }
    }

    /** Delayed startup responses must not replace a session opened in the meantime. */
    @RequiresEdt
    private fun accepts(ui: SessionUi?, id: String?): Boolean {
        if (Disposer.isDisposed(this)) return false
        val current = currentUi()
        val blank = current?.id == null && current?.replaceable() != false
        val same = id != null && current === ui && current?.id == id
        return blank || same
    }

    @RequiresEdt
    private fun restoreBound(id: String, saved: String, dto: SessionDto?, listed: Boolean) {
        val store = service<PendingWorktreePrompt>()
        if (store.peek(worktree.directory)?.id != id) return
        if (dto == null) {
            store.release(worktree.directory, saved)
            forceSession(saved)
            if (session == saved) session = null
        }
        val target = dto?.id?.takeIf { store.peek(worktree.directory)?.session == it }
        openStartup(session ?: target, listed)
    }

    @RequiresEdt
    private fun openStartup(target: String?, listed: Boolean) {
        val ref = target?.takeUnless { it in deleting }?.let { SessionRef.Local(it) }
            ?: latest()?.takeIf { listed }?.let { SessionRef.Local(it) }
        if (ref != null) {
            openSession(ref, false)
            consumeStartupPrompts()
            return
        }
        if (listed) {
            newSession(false)
            return
        }
        if (currentUi() == null) showBlank()
        onListChanged?.invoke()
    }

    /**
     * While the backend is paused for legacy migration, list/create fail and the editor can only
     * show the empty session panel. Once migration finishes the backend is ready, so re-run [start]
     * to create/open the real session — but only for an editor the user has actually opened
     * ([startedOnce]), never for background worktree editor tabs.
     */
    private fun bindMigration() {
        migrationJob = cs.launch {
            migration.state.collect { state ->
                edt {
                    when (state) {
                        is MigrationUiState.Needed -> migrationActive = true
                        is MigrationUiState.Hidden -> {
                            if (migrationActive && startedOnce) start()
                            migrationActive = false
                        }
                    }
                }
            }
        }
    }

    @RequiresEdt
    override fun dispose() {
        if (list.onReload === refresh) list.onReload = null
        project.service<WorktreeBaseUpdatePrompts>().unregister(worktree.directory, this)
        migrationJob?.cancel()
        super.dispose()
    }

    @RequiresEdt
    override fun hasPendingNew(): Boolean = pending

    @RequiresEdt
    override fun deleting(): Set<String> = deleting

    @RequiresEdt
    override fun emptyPanel(parent: Disposable, controller: SessionController): EmptySessionPanel = EmptySessionPanel(
        parent,
        controller,
        recents = emptyList(),
        history = { showHistory() },
        timers = timers,
        minimal = true,
    )

    @RequiresEdt
    override fun newSession() {
        newSession(focus = true)
    }

    @RequiresEdt
    open fun newSession(focus: Boolean) {
        if (pending) return
        pending = true
        onListChanged?.invoke()
        list.create { session ->
            if (Disposer.isDisposed(this)) return@create
            pending = false
            if (session != null) {
                openSession(SessionRef.Local(session), focus)
                consumeStartupPrompts()
            } else {
                // The backend could not create a session yet (e.g. it is paused for legacy
                // migration). Show the empty session panel so the worktree editor mirrors the tool
                // window instead of a blank panel; WorktreeSessionEditorPanel re-runs start() once
                // migration finishes to create the real session.
                if (currentUi() == null) showBlank()
                onListChanged?.invoke()
            }
            settle()
        }
    }

    /**
     * Copies [id]'s history into a new session in this worktree and opens it.
     *
     * Nothing here touches the session list's visibility: the forked row goes into the same list
     * model every other creation path writes to, and [WorktreeSessionEditorPanel] never changes
     * visibility on its own -- it stays exactly as the user last left it (or hidden, if never chosen).
     */
    @RequiresEdt
    override fun forkSession(id: String, messageId: String?, surface: String) {
        if (id.isBlank() || id == NEW || id in deleting || !forking.add(id)) return
        val name = title(id)
        list.fork(id, messageId) { forked, err ->
            forking.remove(id)
            onListChanged?.invoke()
            // One event per attempt, sent once the outcome is known: the surface and whether a message
            // was targeted only exist here, and a failed fork must not read as a completed one.
            Telemetry.send(
                "Session Forked",
                mapOf(
                    "surface" to surface,
                    "message" to (messageId != null).toString(),
                    "success" to (forked != null).toString(),
                ),
            )
            if (forked == null) {
                notify(KiloBundle.message("worktree.session.fork.failed.title", name), err)
                return@fork
            }
            openSession(SessionRef.Local(forked))
        }
    }

    /**
     * Sends a prompt queued by the worktree row action. When this editor is already open, the action
     * calls this directly; otherwise the action opens the editor and [consumeQueuedPrompt] sends it.
     */
    @RequiresEdt
    fun submitPrompt(text: String, title: String) {
        val ui = currentUi()
        if (ui != null) {
            ui.submitPrompt(text, clearDraft = false, injectedTitle = title)
        } else {
            queuedPrompt = text
            queuedTitle = title
        }
    }

    /** Sends anything queued for this worktree once its session is on screen. */
    @RequiresEdt
    private fun consumeStartupPrompts() {
        consumePendingPrompt()
        consumeQueuedPrompt()
    }

    /** Sends the New Worktree dialog's queued prompt into this worktree's first session, once. */
    @RequiresEdt
    private fun consumePendingPrompt() {
        val ui = currentUi() ?: return
        val id = ui.id ?: return
        val store = service<PendingWorktreePrompt>()
        store.claim(worktree.directory, id, ui)?.let { entry ->
            val prompt = entry.prompt
            ui.handoffPrompt(
                prompt.text,
                PromptSelection(prompt.agent, prompt.provider, prompt.model, prompt.variant),
                message = entry.id,
                automatic = !entry.attempted,
                injectedTitle = prompt.injectedTitle,
                started = { text -> store.attempted(entry.id, text) },
                confirmed = { store.acknowledge(worktree.directory, entry.id, id) },
            )
        }
    }

    @RequiresEdt
    private fun consumeQueuedPrompt() {
        val text = queuedPrompt ?: return
        val title = queuedTitle
        queuedPrompt = null
        queuedTitle = null
        currentUi()?.submitPrompt(text, clearDraft = false, injectedTitle = title)
    }

    @RequiresEdt
    override fun showHistory(back: (() -> Unit)?) {
        list.reload()
        onListChanged?.invoke()
    }

    @RequiresEdt
    override fun activityChanged() {
        super.activityChanged()
        val id = currentUi()?.id
        if (last == null && id != null) {
            last = id
            list.reload { onListChanged?.invoke(); maybeAdoptName() }
            return
        }
        last = id
        onListChanged?.invoke()
        maybeAdoptName()
    }

    /**
     * When the first session in this worktree receives an agent-generated title, hand that title to
     * the worktree so its header stops showing the default branch name. The backend only applies it
     * while the worktree is still default, so a name the user chose is never overwritten. Runs at
     * most once per manager — a resolved adopt (applied or skipped) latches [adopted].
     */
    @RequiresEdt
    private fun maybeAdoptName() {
        if (adopted || adopting) return
        val title = adoptTitle() ?: return
        adopting = true
        val path = worktree.directory
        cs.launch {
            val result = adopt(path, path, title)
            edt {
                adopting = false
                val updated = result.worktree
                when {
                    updated != null -> {
                        adopted = true
                        onAdopted(updated)
                    }
                    result.error == null -> adopted = true // already has a custom name; stop trying
                }
            }
        }
    }

    /**
     * Title of the earliest-created session that already has an agent-generated name, preferring
     * live open sessions over the last listed snapshot. Sessions start with a "New session - <ISO>"
     * placeholder ([isDefaultSessionTitle]); those are skipped so the worktree adopts the real title
     * the agent produces, not the placeholder.
     */
    @RequiresEdt
    private fun adoptTitle(): String? {
        val live = titles()
        return list.sessions()
            .sortedBy { it.time.created }
            .firstNotNullOfOrNull { s ->
                (live[s.id]?.takeIf { it.isNotBlank() } ?: s.title.takeIf { it.isNotBlank() })
                    ?.takeUnless(::isDefaultSessionTitle)
            }
    }

    @RequiresEdt
    open fun deleteSessions(ids: List<String>) {
        val active = ids.filter { it != NEW && it !in deleting }.distinct()
        if (active.isEmpty()) return
        val key = currentKey()
        val names = active.associateWith(::title)
        deleting.addAll(active)
        val target = if (key in active) next(key) else null
        onListChanged?.invoke()
        active.forEach { id ->
            val name = names[id] ?: title(id)
            del(id) { ok, err ->
                val store = service<PendingWorktreePrompt>()
                if (ok && session == id) session = null
                if (ok && store.peek(worktree.directory)?.session == id) {
                    store.release(worktree.directory, id)
                    if (currentUi()?.id !in active) consumePendingPrompt()
                }
                deleting.remove(id)
                onListChanged?.invoke()
                if (!ok) notify(KiloBundle.message("worktree.session.delete.failed.title", name), err)
            }
        }
        active.forEach(::forceSession)
        if (key in active) {
            if (target != null) {
                openSession(SessionRef.Local(target))
                consumePendingPrompt()
            } else newSession()
        }
    }

    @RequiresEdt
    open fun renameSession(id: String, title: String) {
        val name = title.trim()
        if (id == NEW || name.isBlank()) return
        list.rename(id, name) { ok, err ->
            onListChanged?.invoke()
            if (ok) return@rename
            notify(KiloBundle.message("worktree.session.rename.failed.title", name), err)
        }
        onListChanged?.invoke()
    }

    @RequiresEdt
    override fun present(ui: SessionUi?) {
        last = ui?.id
        super.present(ui)
    }

    @RequiresEdt
    override fun onSessionsChanged() {
        list.reload { onListChanged?.invoke(); maybeAdoptName() }
    }

    @RequiresEdt
    private fun latest(): SessionDto? {
        return list.sessions()
            .filter { it.id !in deleting }
            .maxByOrNull { it.time.updated }
    }

    @RequiresEdt
    private fun next(key: String?): SessionDto? {
        val rows = HistoryTime.sorted(list.sessions().map { LocalHistoryItem(it) })
            .map { it.session }
        val idx = rows.indexOfFirst { it.id == key }
        if (idx < 0) return rows.firstOrNull { it.id !in deleting }
        return rows.drop(idx + 1).firstOrNull { it.id !in deleting }
            ?: rows.take(idx).asReversed().firstOrNull { it.id !in deleting }
    }

    @RequiresEdt
    private fun title(id: String): String {
        return list.session(id)
            ?.title
            ?.takeIf { it.isNotBlank() }
            ?: KiloBundle.message("worktree.session.untitled")
    }
}

// Mirrors the CLI's Session.isDefaultTitle (packages/opencode/src/session/session.ts): a session
// keeps a "New session - <ISO>" / "Child session - <ISO>" placeholder until the agent names it.
private val DEFAULT_SESSION_TITLE =
    Regex("^(New session - |Child session - )\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$")

internal fun isDefaultSessionTitle(title: String): Boolean = DEFAULT_SESSION_TITLE.matches(title)
