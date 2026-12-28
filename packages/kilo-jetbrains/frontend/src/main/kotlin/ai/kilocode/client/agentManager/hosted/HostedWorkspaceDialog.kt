package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.agentManager.AgentManagerDialog
import ai.kilocode.client.agentManager.AgentManagerLayout
import ai.kilocode.client.agentManager.worktree.PendingPrompt
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloHostedService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.app.HostedScope
import ai.kilocode.client.app.hostedScope
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.controller.SessionControllerEvent
import ai.kilocode.client.session.ui.ConnectionPanel
import ai.kilocode.client.session.ui.account.SessionAccountOverlay
import ai.kilocode.client.settings.profile.UserProfileConfigurable
import ai.kilocode.client.ui.ToolbarButtonAction
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.hoverIconButton
import ai.kilocode.client.ui.layout.Align
import ai.kilocode.client.ui.layout.HAlign
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.client.ui.layout.VAlign
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto
import ai.kilocode.rpc.dto.HostedAgentDto
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentSelectionDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.KiloCliExit
import com.intellij.icons.AllIcons
import com.intellij.ide.BrowserUtil
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.options.Configurable
import com.intellij.openapi.options.ConfigurableWithId
import com.intellij.openapi.options.ShowSettingsUtil
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.ui.ValidationInfo
import com.intellij.ui.EditorNotificationPanel
import com.intellij.ui.HyperlinkLabel
import com.intellij.ui.SimpleListCellRenderer
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBTextField
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.components.BorderLayoutPanel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import java.awt.Component
import java.awt.event.WindowAdapter
import java.awt.event.WindowEvent
import java.net.URLEncoder
import javax.swing.DefaultComboBoxModel
import java.util.function.Predicate
import javax.swing.JComponent

internal fun hostedProfilesUrl(organizationID: String?): String = if (organizationID.isNullOrBlank()) {
    "https://app.kilo.ai/cloud?settings=profiles"
} else {
    "https://app.kilo.ai/organizations/${URLEncoder.encode(organizationID, Charsets.UTF_8)}/cloud?settings=profiles"
}

internal fun hostedEnvironmentsUrl(organizationID: String?): String = if (organizationID.isNullOrBlank()) {
    "https://app.kilo.ai/cloud?settings=environments"
} else {
    "https://app.kilo.ai/organizations/${URLEncoder.encode(organizationID, Charsets.UTF_8)}/cloud?settings=environments"
}

internal data class HostedCreatePlan(
    val prompt: String,
    val branch: String?,
    val profileID: String?,
    val agent: String,
    val model: String,
    val variant: String?,
    val section: String? = null,
    val additional: HostedRepositorySelection? = null,
    val environment: HostedWorkspaceEnvironmentSelectionDto? = null,
    val scope: HostedScope? = null,
) {
    fun request(remote: String?, operation: String, message: String): HostedCreateWorkspaceDto? {
        val primary = remote?.let { hostedRepository(it, branch) } ?: return null
        val chosen = environment
        val extra = if (chosen == null) additional else null
        return HostedCreateWorkspaceDto(
            organizationID = scope?.organizationID,
            repository = primary,
            profileID = profileID,
            prompt = prompt,
            agent = HostedAgentDto(agent, model, variant),
            operationKey = operation,
            messageID = message,
            additionalRepositoryIDs = extra?.repositories?.map { it.id }.orEmpty(),
            integrationID = extra?.integrationID,
            environment = chosen,
            account = scope?.account,
            personal = scope != null && scope.organizationID == null,
        )
    }
}

internal class HostedWorkspaceDialog @RequiresEdt constructor(
    parent: Component,
    project: Project,
    directory: String,
    private val repositoryUrl: String?,
    branch: String = "",
    private val app: KiloAppService = service(),
    workspaces: KiloWorkspaceService = service(),
    private val load: suspend () -> HostedWorkspaceProfileListDto = { project.service<KiloHostedService>().profiles() },
    private val selection: HostedProfileSelectionStore = service<HostedProfileSelectionService>(),
    private val sections: List<AgentManagerLayout.Section> = emptyList(),
    private val section: String? = null,
    private val draft: HostedCreatePlan? = null,
    list: suspend (HostedWorkspaceRepositoryRequestDto) -> HostedWorkspaceRepositoryPageDto =
        { project.service<KiloHostedService>().repositories(it) },
    browse: (String) -> Unit = { BrowserUtil.browse(it) },
    loadEnvironments: suspend (HostedWorkspaceEnvironmentRequestDto) -> HostedWorkspaceEnvironmentPageDto =
        { project.service<KiloHostedService>().environments(it) },
) : AgentManagerDialog(parent, project, directory, false, app, workspaces) {
    private object None
    private object Loading
    private object Failed

    private data class Link(
        val status: KiloAppStatusDto,
        val percent: Int? = null,
        val version: String? = null,
        val platform: String? = null,
        val moved: Boolean = false,
    )

    private data class AccountTarget(val org: String?)

    private data class Refusal(val org: String?, val message: String, val identity: Pair<String, String?>?)

    // An empty prompt creates an empty workspace; sessions are created from the editor instead.
    override val allowEmptyPrompt: Boolean get() = true

    private val fallbackBranch = branch
    private val branch = JBTextField(if (draft != null) draft.branch.orEmpty() else fallbackBranch).apply {
        emptyText.text = KiloBundle.message("hosted.workspace.dialog.branch.placeholder")
    }
    private val primary = repositoryUrl?.let { hostedRepository(it, null).repo }
    private val repository = JBTextField(repositoryUrl?.let(::hostedRepositoryName).orEmpty()).apply {
        isEditable = false
    }
    private var active: HostedScope? = null
    private var initialized = false
    private val repositories = HostedRepositoryPicker(
        current = {
            val scope = app.state.value.hostedScope()
            val org = scope?.organizationID
            val repo = primary
            if (scope == null || scope != active || org == null || repo.isNullOrBlank()) null
            else HostedWorkspaceRepositoryRequestDto(scope.account, org, repo)
        },
        load = list,
        jobs = scope,
        ui = ::ui,
        changed = {
            syncExclusive()
            syncBanners()
            syncValidation()
        },
        draft = draft?.additional,
    )
    private val additional = JBLabel(KiloBundle.message("hosted.workspace.repositories.title")).apply {
        labelFor = repositories.component
        isVisible = false
    }
    private val environments = HostedEnvironmentPicker(
        current = {
            val scope = app.state.value.hostedScope()
            val repo = primary
            if (scope == null || scope != active || repo.isNullOrBlank()) null
            else HostedWorkspaceEnvironmentRequestDto(scope.account, scope.organizationID, repo)
        },
        load = loadEnvironments,
        saved = { request ->
            repositoryUrl?.let { selection.environment(it, request.account, request.organizationID) }
        },
        jobs = scope,
        ui = ::ui,
        changed = {
            syncExclusive()
            syncBanners()
            syncValidation()
        },
        draft = draft?.environment,
        draftScope = draft?.scope,
    )
    private val environmentLabel = JBLabel(KiloBundle.message("hosted.workspace.dialog.environment")).apply {
        labelFor = environments.input
        isVisible = false
    }
    private val manageEnvironment = hoverIconButton(
        ToolbarButtonAction(
            AllIcons.General.GearPlain,
            KiloBundle.message("hosted.workspace.dialog.environment.manage"),
        ) {
            val org = app.state.value.hostedScope()?.organizationID
            browse(hostedEnvironmentsUrl(org))
        },
    )
    private var profiles = HostedWorkspaceProfileListDto()
    private var loading = true
    private var loadedFor: Pair<String, String?>? = null
    private var live = link(app.state.value)
    private var accountTarget: AccountTarget? = null
    private var refusal: Refusal? = null
    private val reloads = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    override val ready: Boolean get() = super.ready && connected() && profilesReady() && !profileBlocked() &&
        !repositories.restoring() && !repositories.blocked && environments.established() && !environments.invalid &&
        hasRepository()
    private val profile = ComboBox<Any>(arrayOf(Loading)).apply {
        renderer = SimpleListCellRenderer.create("") {
            when (it) {
                None -> KiloBundle.message("hosted.workspace.dialog.profile.none")
                Loading -> KiloBundle.message("hosted.workspace.dialog.profile.loading")
                Failed -> KiloBundle.message("hosted.workspace.profiles.failed")
                is HostedWorkspaceProfileDto -> profileLabel(it)
                else -> ""
            }
        }
        isEnabled = false
    }
    private val useDefault = HyperlinkLabel(KiloBundle.message("hosted.workspace.dialog.profile.useDefault")).apply {
        addHyperlinkListener {
            defaultProfile()?.let { profile.selectedItem = it }
        }
    }
    private val manage = hoverIconButton(
        ToolbarButtonAction(
            AllIcons.General.GearPlain,
            KiloBundle.message("hosted.workspace.dialog.profile.manage"),
        ) {
            val org = app.state.value.hostedScope()?.organizationID
            browse(hostedProfilesUrl(org))
        },
    )
    private val failure = EditorNotificationPanel(EditorNotificationPanel.Status.Error).apply {
        isVisible = false
    }
    private val restore = failure.createActionLabel(KiloBundle.message("session.connection.movedToV2.restore")) {
        browse(ConnectionPanel.RESTORE_URL)
    }.apply {
        isVisible = false
    }
    private val retry = failure.createActionLabel(KiloBundle.message("session.connection.retry")) {
        retryConnection()
    }
    private val progress = EditorNotificationPanel(EditorNotificationPanel.Status.Info).apply {
        isVisible = false
    }
    private val authorization = EditorNotificationPanel(EditorNotificationPanel.Status.Warning).apply {
        isVisible = false
    }
    private val account = SessionAccountOverlay(
        select = ::selectAccount,
        profile = ::openProfile,
        verticalPadding = UiStyle.Gap.md(),
    )
    private val accountSlot = Align(account, HAlign.FIT, VAlign.CENTER).apply {
        border = JBUI.Borders.emptyLeft(UiStyle.Gap.MD)
        isVisible = false
    }
    private val banners = BorderLayoutPanel().andTransparent().apply {
        addToCenter(Stack.vertical().next(authorization).next(failure).next(progress))
        addToRight(accountSlot)
        border = JBUI.Borders.emptyBottom(UiStyle.Gap.PAD)
        isVisible = false
    }
    private val authorize = authorization.createActionLabel(KiloBundle.message("hosted.workspace.dialog.profile.authorize")) {
        reauthorize()
    }
    private var result: HostedCreatePlan? = null
    private val focusListener = object : WindowAdapter() {
        override fun windowGainedFocus(event: WindowEvent?) {
            if (!isDisposed) environments.refresh()
        }
    }
    private var focusAttached = false

    init {
        title = KiloBundle.message("hosted.workspace.dialog.create.title")
        init()
        initValidation()
        profile.addActionListener {
            syncValidation()
            syncUseDefault()
        }
        syncUseDefault()
        syncBanners()
        syncValidation()
        setOKButtonText(KiloBundle.message("hosted.workspace.dialog.create"))
        syncScope()
        scope.launch {
            app.state.map { it.hostedScope() }.distinctUntilChanged().collect {
                ui { syncScope() }
            }
        }
        scope.launch {
            app.state.map(::link).distinctUntilChanged().collect { next ->
                ui {
                    val previous = live
                    live = next
                    if (next.status == KiloAppStatusDto.READY && previous.status != KiloAppStatusDto.READY) {
                        recover()
                    }
                    syncBanners()
                    syncValidation()
                }
            }
        }
        scope.launch {
            app.state.map { it.profile }.distinctUntilChanged().collect {
                ui { syncBanners() }
            }
        }
        scope.launch {
            merge(
                app.state.map { it.profile?.let { profile -> profile.email to profile.currentOrgId } }.distinctUntilChanged(),
                reloads.map { identity() },
            ).collectLatest { requested ->
                val current = app.state.value.profile
                val blocked = current?.let { !it.hasPersonalAccount && it.currentOrgId == null } == true &&
                    requested == (current.email to current.currentOrgId)
                if (blocked) {
                    ui {
                        if (requested != identity()) return@ui
                        loading = false
                        profiles = HostedWorkspaceProfileListDto()
                        loadedFor = requested
                        profile.model = DefaultComboBoxModel(arrayOf(None))
                        profile.selectedItem = None
                        syncBanners()
                        syncUseDefault()
                        syncValidation()
                    }
                    return@collectLatest
                }
                ui {
                    if (requested != identity()) return@ui
                    loading = true
                    profiles = HostedWorkspaceProfileListDto()
                    profile.model = DefaultComboBoxModel(arrayOf(Loading))
                    profile.isEnabled = false
                    syncBanners()
                    syncUseDefault()
                    syncValidation()
                }
                val loaded = try {
                    load()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    log.warn("Cloud profile load failed", e)
                    HostedWorkspaceProfileListDto(
                        error = HostedFailureDto(
                            "unavailable",
                            KiloBundle.message("hosted.workspace.profiles.failed"),
                            retryable = true,
                        ),
                    )
                }
                val remembered = if (loaded.error == null && repositoryUrl != null) {
                    try {
                        selection.selected(repositoryUrl)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        log.warn("Cloud profile preference load failed", e)
                        null
                    }
                } else null
                val saved = if (loaded.error == null && repositoryUrl != null) {
                    try {
                        selection.additional(repositoryUrl)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        log.warn("Cloud repository preference load failed", e)
                        null
                    }
                } else null
                ui {
                    if (requested != identity()) return@ui
                    val original = draft?.additional?.scope
                    val own = draft?.scope
                    val ownsDraft = draft != null && (
                        original != null && requested == (original.account to original.organizationID) ||
                            own != null && requested == (own.account to own.organizationID)
                    )
                    profiles = loaded
                    loading = false
                    loadedFor = requested
                    val items = if (loaded.error == null) listOf(None) + loaded.items else listOf(Failed)
                    profile.model = DefaultComboBoxModel(items.toTypedArray())
                    profile.selectedItem = when {
                        loaded.error != null -> Failed
                        ownsDraft -> draft.profileID?.let(::profileByID) ?: None
                        remembered != null -> profileByID(remembered) ?: defaultProfile() ?: None
                        else -> defaultProfile() ?: None
                    }
                    profile.isEnabled = loaded.error == null
                    if (loaded.error == null && !ownsDraft) repositories.restore(saved)
                    syncBanners()
                    syncUseDefault()
                    syncValidation()
                }
            }
        }
    }

    private fun identity() = app.state.value.profile?.let { it.email to it.currentOrgId }

    private fun profileBlocked() = app.state.value.profile?.let { !it.hasPersonalAccount && it.currentOrgId == null } == true

    private fun policyMessage(): String? {
        val prof = app.state.value.profile ?: return null
        if (prof.hasPersonalAccount || prof.currentOrgId != null) return null
        if (prof.requiresSelection) return KiloBundle.message("policy.select")
        val error = profiles.error
        return error?.message?.takeIf { it.isNotBlank() && error.code == "organization_sign_in_required" }
            ?: KiloBundle.message("policy.organization")
    }

    @RequiresEdt
    private fun syncProfileEnabled() {
        profile.isEnabled = !loading && loadedFor == identity() && profiles.error == null && !profileBlocked()
    }

    @RequiresEdt
    private fun selectAccount(org: String?) {
        val next = AccountTarget(org)
        if (accountTarget == next) return
        val requested = identity()
        accountTarget = next
        refusal = null
        syncBanners()
        syncValidation()
        scope.launch {
            val result = try {
                app.setOrganization(org)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log.warn("Cloud account switch failed", e)
                null
            }
            ui {
                val current = accountTarget === next
                if (current) accountTarget = null
                if (!current || identity() != requested) {
                    syncBanners()
                    syncValidation()
                    return@ui
                }
                val refused = result?.error?.takeIf { it.resource == "organization" }
                if (refused != null) {
                    val message = refused.detail?.takeIf { it.isNotBlank() }
                        ?: KiloBundle.message("profile.notice.switchUnavailable")
                    refusal = Refusal(org, message, requested)
                }
                syncBanners()
                syncValidation()
            }
        }
    }

    @RequiresEdt
    private fun openProfile() {
        ShowSettingsUtil.getInstance().showSettingsDialog(
            project,
            Predicate { cfg: Configurable ->
                cfg is ConfigurableWithId && cfg.getId() == UserProfileConfigurable.ID
            },
            { cfg: Configurable -> cfg.focusOn(UserProfileConfigurable.FOCUS_ACCOUNT_COMBO) },
        )
    }

    private fun link(state: KiloAppStateDto) = Link(
        status = state.status,
        percent = state.downloadPercent,
        version = state.downloadVersion,
        platform = state.downloadPlatform,
        moved = state.errors.any { it.resource == "connection" && it.status == KiloCliExit.MOVED_TO_V2 },
    )

    private fun connected() = live.status == KiloAppStatusDto.READY

    @RequiresEdt
    private fun recover() {
        repositories.retryIfFailed()
        environments.retryIfFailed()
        reloadModels()
        reloads.tryEmit(Unit)
    }

    @RequiresEdt
    private fun retryConnection() {
        if (!connected()) {
            app.retryAsync()
            return
        }
        recover()
    }

    @RequiresEdt
    private fun reauthorize() {
        val requested = identity() ?: return
        val active = activeAuth()
        val refused = activeRefusal()
        val org = if (active != null) requested.second else refused?.org
        if (active == null && refused == null) return
        if (active != null && org == null) return
        if (!authorize.isEnabled) return
        authorize.isEnabled = false
        scope.launch {
            val result = try {
                app.setOrganization(org)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log.warn("Cloud organization reauthorization failed", e)
                null
            }
            ui {
                authorize.isEnabled = true
                if (identity() != requested) return@ui
                val orgRefusal = result?.error?.takeIf { it.resource == "organization" }
                if (orgRefusal != null) {
                    val message = orgRefusal.detail?.takeIf { it.isNotBlank() }
                        ?: active?.message?.takeIf { it.isNotBlank() }
                        ?: refused?.message?.takeIf { it.isNotBlank() }
                        ?: if (active != null) KiloBundle.message("hosted.workspace.profiles.failed")
                        else KiloBundle.message("profile.notice.switchUnavailable")
                    if (active != null) {
                        profiles = profiles.copy(error = HostedFailureDto("organization_sign_in_required", message))
                    } else {
                        refusal = Refusal(org, message, requested)
                    }
                    syncBanners()
                    syncValidation()
                    return@ui
                }
                if (result == null || result.superseded) return@ui
                if (active != null) {
                    refusal = null
                    repositories.retry()
                    environments.retry()
                    reloads.tryEmit(Unit)
                    return@ui
                }
                refusal = null
                syncBanners()
                syncValidation()
                if (identity() == requested && org == requested.second) {
                    repositories.retry()
                    environments.retry()
                    reloads.tryEmit(Unit)
                }
            }
        }
    }

    private fun activeAuth() = profiles.error?.takeIf {
        it.code == "organization_sign_in_required" && connected() && !loading &&
            loadedFor == identity() && identity()?.second != null
    }

    private fun activeRefusal() = refusal?.takeIf {
        it.identity == identity() && connected() && !loading && loadedFor == identity()
    }

    @RequiresEdt
    private fun syncBanners() {
        val active = live
        val ready = connected()
        val profile = app.state.value.profile
        if (refusal != null &&
            (profile == null || refusal?.identity != identity() || profile.currentOrgId == refusal?.org)
        ) {
            refusal = null
        }
        if (accountTarget != null && profile?.currentOrgId == accountTarget?.org) accountTarget = null
        val error = when {
            active.status == KiloAppStatusDto.ERROR -> KiloBundle.message(
                if (active.moved) "session.connection.movedToV2" else "session.connection.error.app",
            )
            ready && !loading && loadedFor == identity() && profiles.error != null &&
                profiles.error?.code != "organization_sign_in_required" ->
                KiloBundle.message("hosted.workspace.profiles.failed")
            else -> null
        }
        val auth = activeAuth() ?: activeRefusal()?.let {
            HostedFailureDto("organization_sign_in_required", it.message)
        }
        val moved = active.status == KiloAppStatusDto.ERROR && active.moved
        setFailureActions(moved)
        syncProfileEnabled()
        val accountShown = profile != null
        if (accountShown) {
            account.onEvent(
                SessionControllerEvent.AccountOverlayChanged.Show(
                    SessionControllerEvent.AccountOverlaySnapshot(
                        status = active.status,
                        profile = profile,
                        switching = accountTarget != null,
                        targetOrgId = accountTarget?.org,
                    ),
                ),
            )
        } else {
            account.onEvent(SessionControllerEvent.AccountOverlayChanged.Hide)
        }
        if (accountSlot.isVisible != account.isVisible) {
            accountSlot.isVisible = account.isVisible
            accountSlot.revalidate()
            accountSlot.repaint()
            banners.revalidate()
            banners.repaint()
        }
        val policy = if (ready) policyMessage() else null
        val busy = when {
            error != null || auth != null -> null
            policy != null -> policy
            active.status == KiloAppStatusDto.DOWNLOADING -> {
                val percent = (active.percent ?: 0).coerceIn(0, 100)
                if (active.version != null && active.platform != null) {
                    KiloBundle.message(
                        "session.connection.downloading.version",
                        active.version,
                        active.platform,
                        percent,
                    )
                } else {
                    KiloBundle.message("session.connection.downloading", percent)
                }
            }
            !ready && active.status != KiloAppStatusDto.ERROR ->
                KiloBundle.message("session.connection.connecting")
            ready && (loading || repositories.restoring() || environments.busy) ->
                KiloBundle.message("session.connection.connecting")
            ready -> KiloBundle.message("hosted.workspace.connection.connected")
            else -> null
        }
        setBanner(failure, error)
        setBanner(progress, busy)
        syncAuthorization(auth)
        val shown = authorization.isVisible || failure.isVisible || progress.isVisible || accountSlot.isVisible
        if (banners.isVisible != shown) {
            banners.isVisible = shown
            banners.parent?.revalidate()
            banners.parent?.repaint()
        }
    }

    @RequiresEdt
    private fun setFailureActions(moved: Boolean) {
        if (retry.isVisible != !moved) {
            retry.isVisible = !moved
            restore.isVisible = moved
            failure.revalidate()
            failure.repaint()
        }
    }

    @RequiresEdt
    private fun setBanner(panel: EditorNotificationPanel, message: String?) {
        val changed = message != null && panel.text != message
        if (changed) panel.text = message
        val shown = message != null
        val visible = panel.isVisible != shown
        if (visible) panel.isVisible = shown
        if (changed || visible) {
            panel.revalidate()
            panel.repaint()
            panel.parent?.revalidate()
            panel.parent?.repaint()
        }
    }

    @RequiresEdt
    private fun syncAuthorization(info: HostedFailureDto?) {
        val next = info?.message?.takeIf { it.isNotBlank() }
        val changed = next != null && authorization.text != next
        if (changed) authorization.text = next
        val shown = info != null
        val visible = authorization.isVisible != shown
        if (visible) authorization.isVisible = shown
        if (changed || visible) {
            authorization.revalidate()
            authorization.repaint()
            authorization.parent?.revalidate()
            authorization.parent?.repaint()
        }
    }

    @RequiresEdt
    private fun syncScope(): Boolean {
        val now = app.state.value.hostedScope()
        if (initialized && now == active) return true
        if (initialized || draft?.scope != null && draft.scope != now) branch.text = fallbackBranch
        initialized = true
        active = now
        repositories.checkScope()
        environments.checkScope()
        environmentLabel.isVisible = environments.applicable
        manageEnvironment.isVisible = environments.applicable
        syncExclusive()
        syncValidation()
        return false
    }

    @RequiresEdt
    private fun syncExclusive() {
        val chosen = environments.selection()
        repositories.setLocked(chosen != null)
        if (environments.setBlocked(chosen == null && repositories.hasSelection) && environments.selection() != null) {
            repositories.setLocked(true)
        }
        additional.isVisible = repositories.visible
        additional.isEnabled = repositories.visible
    }

    private fun hasRepository() = !repositoryUrl.isNullOrBlank()

    @RequiresEdt
    private fun profilesReady() = !loading && loadedFor == identity() && profiles.error == null

    @RequiresEdt
    override fun syncValidation() {
        val info = doValidate()
        setErrorInfoAll(listOfNotNull(info))
        setOKActionEnabled(info?.okEnabled != false)
        prompt.setReady(ready)
    }

    @RequiresEdt
    override fun doValidate(): ValidationInfo? = when {
        prompt.isSpeechActive -> ValidationInfo("")
        loading || loadedFor != identity() || !connected() || repositories.restoring() -> ValidationInfo("")
        profileBlocked() -> ValidationInfo(policyMessage() ?: "")
        profiles.error != null -> ValidationInfo("")
        !hasRepository() -> ValidationInfo(KiloBundle.message("hosted.workspace.repository.required"), repository)
        repositories.blocked -> ValidationInfo(KiloBundle.message("hosted.workspace.repositories.unverified"))
        environments.failed -> ValidationInfo(environments.failureMessage.orEmpty(), environments.combo)
        !environments.established() -> ValidationInfo("")
        environments.invalid -> ValidationInfo(KiloBundle.message("hosted.workspace.environments.invalid"), environments.combo)
        pending()?.let { it.agent == null || it.model == null || it.provider != "kilo" } ?: true ->
            ValidationInfo(KiloBundle.message("hosted.workspace.create.noModel"), prompt)
        profile.selectedItem !== None && profile.selectedItem as? HostedWorkspaceProfileDto !in profiles.items ->
            ValidationInfo(KiloBundle.message("hosted.workspace.dialog.profile.invalid"), profile)
        else -> null
    }

    @RequiresEdt
    override fun createCenterPanel(): JComponent {
        val fields = form().apply {
            addLabeledComponent(KiloBundle.message("hosted.workspace.dialog.repository"), repository)
            addLabeledComponent(KiloBundle.message("hosted.workspace.dialog.branch"), branch)
            addLabeledComponent(additional, repositories.component)
            addLabeledComponent(
                KiloBundle.message("hosted.workspace.dialog.profile"),
                BorderLayoutPanel(UiStyle.Gap.xs(), 0).addToCenter(profile).addToRight(
                    Stack.horizontal(gap = UiStyle.Gap.pad()).next(useDefault).next(manage),
                ),
            )
            val environmentRow = BorderLayoutPanel(UiStyle.Gap.xs(), 0)
                .addToCenter(environments.input)
                .addToRight(manageEnvironment)
            environmentLabel.labelFor = environmentRow
            addLabeledComponent(environmentLabel, environmentRow)
            addLabeledComponent(JBLabel().apply { isVisible = false }, environments.message)
            addLabeledComponent(KiloBundle.message("agentManager.section.label"), sectionPicker(sections, draft?.section ?: section))
        }.panel
        val prompt = draft?.let {
            PendingPrompt(it.prompt, it.agent, it.model.substringBefore('/'), it.model.substringAfter('/'), it.variant)
        }
        return content(banners, fields, prompt)
    }

    override fun getPreferredFocusedComponent(): JComponent = prompt.defaultFocusedComponent

    override fun getDimensionServiceKey(): String = "ai.kilocode.HostedWorkspaceDialog.v2"

    override fun doOKAction() = submitCreate(prompt.text())

    @RequiresEdt
    override fun dispose() {
        if (focusAttached) {
            focusAttached = false
            window?.removeWindowFocusListener(focusListener)
        }
        repositories.component.close()
        super.dispose()
    }

    @RequiresEdt
    override fun submitCreate(text: String) {
        if (!syncScope() || !repositories.checkScope() || !environments.checkScope() || repositories.blocked ||
            repositories.restoring() || environments.busy || environments.failed || !environments.established() ||
            environments.invalid || prompt.isSpeechActive || !connected() || !profilesReady() || profileBlocked() ||
            !hasRepository()
        ) {
            syncValidation()
            return
        }
        setErrorText(null)
        val picked = pending(text)
        if (picked == null) {
            setErrorText(KiloBundle.message("hosted.workspace.create.noModel"), prompt)
            return
        }
        val mode = picked.agent
        val model = picked.model
        if (mode == null || model == null || picked.provider != "kilo") {
            setErrorText(KiloBundle.message("hosted.workspace.create.noModel"), prompt)
            return
        }
        val selected = profile.selectedItem as? HostedWorkspaceProfileDto
        if (profile.selectedItem !== None && selected !in profiles.items) {
            setErrorText(KiloBundle.message("hosted.workspace.dialog.profile.invalid"), profile)
            return
        }
        val environment = environments.selection()
        val additional = if (environment == null) repositories.selection() else null
        result = HostedCreatePlan(
            prompt = picked.text,
            branch = branch.text.trim().takeIf { it.isNotBlank() },
            profileID = selected?.id,
            agent = mode,
            model = "${picked.provider}/$model",
            variant = picked.variant,
            section = selectedSection,
            additional = additional,
            environment = environment,
            scope = active,
        )
        repositoryUrl?.let { url ->
            val saved = active?.let { scope ->
                HostedEnvironmentSave(scope.account, scope.organizationID, HostedEnvironmentPreference(environment))
            }
            selection.remember(url, selected?.id, defaultProfile()?.id, additional, saved)
        }
        close(OK_EXIT_CODE)
    }

    fun plan(): HostedCreatePlan? = result

    internal fun validationForTest(): ValidationInfo? = doValidate()

    internal fun focusGainedForTest() = focusListener.windowGainedFocus(null)

    @RequiresEdt
    override fun show() {
        window?.let { peer ->
            if (!focusAttached) {
                focusAttached = true
                peer.addWindowFocusListener(focusListener)
            }
        }
        super.show()
    }

    @RequiresEdt
    private fun syncUseDefault() {
        val selected = profile.selectedItem as? HostedWorkspaceProfileDto
        val default = defaultProfile()
        useDefault.isVisible = default != null && selected?.id != default.id
        useDefault.isEnabled = useDefault.isVisible
        profile.repaint()
    }

    private fun profileLabel(profile: HostedWorkspaceProfileDto): String = when {
        organizationDefault(profile) ->
            KiloBundle.message("hosted.workspace.dialog.profile.organizationDefault", profile.name)
        personalDefault(profile) -> KiloBundle.message("hosted.workspace.dialog.profile.personalDefault", profile.name)
        else -> profile.name
    }

    private fun defaultProfile(): HostedWorkspaceProfileDto? =
        organizationDefault()
            ?: personalDefault()
            ?: profiles.effectiveDefaultProfileID?.let(::profileByID)
            ?: profiles.items.find { it.isDefault }

    private fun organizationDefault(): HostedWorkspaceProfileDto? =
        profiles.organizationDefaultProfileID?.let(::profileByID) ?: profiles.items.find { it.isOrganizationDefault }

    private fun personalDefault(): HostedWorkspaceProfileDto? =
        profiles.personalDefaultProfileID?.let(::profileByID) ?: profiles.items.find { it.isPersonalDefault }

    private fun organizationDefault(profile: HostedWorkspaceProfileDto): Boolean =
        organizationDefault()?.id == profile.id

    private fun personalDefault(profile: HostedWorkspaceProfileDto): Boolean = personalDefault()?.id == profile.id

    private fun profileByID(id: String): HostedWorkspaceProfileDto? = profiles.items.find { it.id == id }

    private companion object {
        val log = logger<HostedWorkspaceDialog>()
    }
}
