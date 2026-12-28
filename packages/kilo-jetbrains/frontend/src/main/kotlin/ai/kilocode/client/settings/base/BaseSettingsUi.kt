package ai.kilocode.client.settings.base

import ai.kilocode.client.KiloNotifications
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.settings.profile.UserProfileConfigurable
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.ModelStateDto
import com.intellij.ide.DataManager
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.asContextElement
import com.intellij.openapi.components.service
import com.intellij.openapi.options.Configurable
import com.intellij.openapi.options.ConfigurableWithId
import com.intellij.openapi.options.ShowSettingsUtil
import com.intellij.openapi.options.ex.Settings
import com.intellij.openapi.project.ProjectManager
import com.intellij.platform.project.ProjectId
import com.intellij.util.concurrency.annotations.RequiresBackgroundThread
import com.intellij.util.concurrency.annotations.RequiresEdt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.function.Predicate
import javax.swing.JComponent

internal abstract class BaseSettingsUi<C : BaseContentPanel, D, P, R, W>(
    protected val scope: CoroutineScope,
    initial: D,
    private val app: KiloAppService = service(),
    private val workspaces: KiloWorkspaceService = service(),
    private val hint: String? = null,
    private val loginBanner: Boolean = true,
    scroll: Boolean = true,
    pad: Boolean = true,
) : SettingsPanel(scroll, pad), SettingsDraftPage, Disposable {
    protected lateinit var form: C
        private set
    protected val jobs = mutableListOf<Job>()
    private val state = SettingsDraftState(initial) { base, draft -> saved(base, draft) }
    protected var draft: D
        get() = state.draft
        set(value) {
            state.draft = value
        }
    protected val baseline: D get() = state.baseline
    protected val saving get() = state.saving
    protected val saveError get() = state.error
    protected var appState: KiloAppStateDto = app.state.value
        private set
    protected var modelState: ModelStateDto = app.models.value
        private set
    protected var projectDirectory: String? = null
        private set
    private var projectLoading = false
    protected val hasProjectDirectory get() = projectDirectory != null || hint != null || projectLoading
    protected var workspaceLoading = false
        private set
    protected var workspaceLoaded = false
        private set

    private var disposed = false
    protected val isDisposed get() = disposed

    @RequiresEdt
    protected fun startSettings(content: C) {
        form = content
        setContent(content)
        syncContent()
        start()
    }

    private fun start() {
        jobs += scope.launch {
            app.state.collect { state -> withContext(edt) { updateApp(state) } }
        }
        jobs += scope.launch {
            app.models.collect { state -> withContext(edt) { updateModels(state) } }
        }
        jobs += scope.launch { app.connect() }
        val path = hint ?: return
        jobs += scope.launch {
            val dir = workspaces.resolveProjectDirectory(null, path)
            withContext(edt) {
                projectDirectory = dir
                workspaceLoaded = false
                syncContent()
                load()
            }
        }
    }

    /** Resolve an exact frontend project before loading its workspace-backed settings. */
    @RequiresEdt
    protected fun loadProject(projectId: ProjectId?, hint: String) {
        if (hint.isBlank() || projectLoading || projectDirectory != null) return
        projectLoading = true
        syncContent()
        jobs += scope.launch {
            val dir = workspaces.resolveProjectDirectory(projectId, hint)
            withContext(edt) {
                projectDirectory = dir
                projectLoading = false
                workspaceLoaded = false
                syncContent()
                load()
            }
        }
    }

    @RequiresEdt
    private fun updateApp(state: KiloAppStateDto) {
        if (state.policy != appState.policy || state.profile?.currentOrgId != appState.profile?.currentOrgId) {
            workspaceLoaded = false
        }
        appState = state
        if (state.status != KiloAppStatusDto.READY) {
            workspaceLoading = false
            unavailable(state)
            syncContent()
            return
        }
        acceptBase(draft(state))
        syncContent()
        load()
    }

    @RequiresEdt
    private fun updateModels(state: ModelStateDto) {
        modelState = state
        models(state)
        syncContent()
    }

    @RequiresEdt
    private fun load() {
        val root = projectDirectory ?: return
        if (appState.status != KiloAppStatusDto.READY || workspaceLoading || workspaceLoaded) return
        workspaceLoading = true
        val policy = appState.policy
        val org = appState.profile?.currentOrgId
        clearWorkspaceError()
        syncContent()
        jobs += scope.launch {
            val state = loadWorkspace(root)
            withContext(edt) {
                if (policy != appState.policy || org != appState.profile?.currentOrgId) {
                    workspaceLoading = false
                    load()
                    return@withContext
                }
                applyWorkspace(state)
                workspaceLoaded = true
                workspaceLoading = false
                acceptBase(draft(appState))
                syncContent()
            }
        }
    }

    @RequiresEdt
    override fun modified(): Boolean {
        checkEdt()
        return state.modified()
    }

    @RequiresEdt
    override fun resetDraft() {
        checkEdt()
        state.reset()
        restoreFields()
        if (!saving) clearProgress()
        syncContent()
    }

    @RequiresEdt
    override fun applyDraft() {
        checkEdt()
        val change = change(state.baseline, draft) ?: return
        val token = state.start(force = true) ?: return
        logSaveStarted(change)
        showProgress(pendingText())
        syncContent()
        save(change) { result ->
            ApplicationManager.getApplication().invokeLater({
                if (disposed) {
                    if (result == null) {
                        logSaveFailedAfterDispose(change)
                        onSaveFailedAfterDispose(change)
                    } else {
                        logSaveCompletedAfterDispose(change)
                    }
                    return@invokeLater
                }
                if (result != null) {
                    logSaveCompleted(change)
                    val base = base(result)
                    state.complete(token, base)
                    restoreFields()
                    clearProgress()
                    syncContent()
                    return@invokeLater
                }
                state.fail(token, failedText())
                logSaveFailed(change)
                syncContent()
            }, ModalityState.any())
        }
    }

    @RequiresEdt
    override fun dispose() {
        checkEdt()
        disposed = true
        jobs.forEach { it.cancel() }
        jobs.clear()
        scope.cancel()
    }

    @RequiresEdt
    protected fun updateDraft(fn: D.() -> D) {
        checkEdt()
        state.update(fn)
        syncContent()
    }

    @RequiresEdt
    protected fun acceptBase(base: D) {
        checkEdt()
        state.accept(base)
    }

    @RequiresEdt
    protected fun syncLoginBanner(login: Boolean, fallback: () -> Unit) {
        checkEdt()
        if (loginBanner && login) {
            top.showNotLoggedIn { openProfile(it) }
            return
        }
        fallback()
    }

    private fun checkEdt() {
        check(ApplicationManager.getApplication().isDispatchThread) { "Settings UI updates must run on EDT" }
    }

    @RequiresEdt
    protected abstract fun change(from: D, to: D): P?

    @RequiresEdt
    protected abstract fun save(change: P, done: (R?) -> Unit)

    @RequiresEdt
    protected abstract fun base(result: R): D

    @RequiresEdt
    protected abstract fun syncContent()

    @RequiresEdt
    protected abstract fun pendingText(): String

    @RequiresEdt
    protected abstract fun failedText(): String

    @RequiresEdt
    protected abstract fun draft(state: KiloAppStateDto): D

    @RequiresBackgroundThread
    protected abstract suspend fun loadWorkspace(root: String): W

    @RequiresEdt
    protected abstract fun applyWorkspace(result: W)

    @RequiresEdt
    protected open fun saved(base: D, draft: D): Boolean = base == draft

    @RequiresEdt
    protected open fun onSaveFailedAfterDispose(change: P) = KiloNotifications.error(failedText())

    @RequiresEdt
    protected open fun logSaveStarted(change: P) = Unit

    @RequiresEdt
    protected open fun logSaveCompleted(change: P) = Unit

    @RequiresEdt
    protected open fun logSaveFailed(change: P) = Unit

    @RequiresEdt
    protected open fun logSaveFailedAfterDispose(change: P) = Unit

    @RequiresEdt
    protected open fun logSaveCompletedAfterDispose(change: P) = Unit

    @RequiresEdt
    protected open fun unavailable(state: KiloAppStateDto) = Unit

    @RequiresEdt
    protected open fun models(state: ModelStateDto) = Unit

    @RequiresEdt
    protected open fun clearWorkspaceError() = Unit

    @RequiresEdt
    protected open fun restoreFields() = Unit

    private fun openProfile(src: JComponent) {
        val settings = Settings.KEY.getData(DataManager.getInstance().getDataContext(src))
        if (settings != null) {
            val cfg = settings.find(UserProfileConfigurable.ID)
            if (cfg != null) {
                settings.select(cfg)
                return
            }
        }

        val project = ProjectManager.getInstance().openProjects.firstOrNull { !it.isDefault }
        ShowSettingsUtil.getInstance().showSettingsDialog(
            project,
            Predicate { cfg: Configurable ->
                cfg is ConfigurableWithId && cfg.getId() == UserProfileConfigurable.ID
            },
            { cfg: Configurable -> cfg.focusOn(UserProfileConfigurable.FOCUS_ACCOUNT_COMBO) },
        )
    }

    private companion object {
        val edt = Dispatchers.EDT + ModalityState.any().asContextElement()
    }
}
