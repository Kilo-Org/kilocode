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
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.rpc.dto.HostedWorkspaceProfileDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto
import ai.kilocode.rpc.dto.HostedRepositoryCatalogDto
import ai.kilocode.rpc.dto.HostedAgentDto
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import com.intellij.ide.BrowserUtil
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.ui.ValidationInfo
import com.intellij.ui.HyperlinkLabel
import com.intellij.ui.SimpleListCellRenderer
import com.intellij.ui.components.JBTextField
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.FormBuilder
import com.intellij.util.ui.components.BorderLayoutPanel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import java.awt.Component
import java.awt.GridBagConstraints
import javax.swing.DefaultComboBoxModel
import javax.swing.JComponent

internal data class HostedCreatePlan(
    val prompt: String,
    val branch: String?,
    val profileID: String?,
    val agent: String,
    val model: String,
    val variant: String?,
    val section: String? = null,
    val additional: HostedRepositorySelection? = null,
    val scope: HostedScope? = null,
    val repository: HostedWorkspaceRepositoryDto? = null,
) {
    fun request(remote: String?, operation: String, message: String): HostedCreateWorkspaceDto? {
        val primary = repository?.let { HostedRepositoryDto("github", repo = it.fullName, branch = branch) }
            ?: remote?.let { hostedRepository(it, branch) } ?: return null
        return HostedCreateWorkspaceDto(
            organizationID = scope?.organizationID,
            repository = primary,
            profileID = profileID,
            prompt = prompt,
            agent = HostedAgentDto(agent, model, variant),
            operationKey = operation,
            messageID = message,
            additionalRepositoryIDs = additional?.repositories?.map { it.id }.orEmpty(),
            integrationID = additional?.integrationID,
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
    private val loadCatalog: suspend (HostedScope) -> HostedRepositoryCatalogDto =
        { project.service<KiloHostedService>().repositoryCatalog(it) },
) : AgentManagerDialog(parent, project, directory, false, app, workspaces) {
    private object None
    private object Loading
    private object Failed

    // An empty prompt creates an empty workspace; sessions are created from the editor instead.
    override val allowEmptyPrompt: Boolean get() = true

    private val fallbackBranch = branch
    private val branch = JBTextField(if (draft != null) draft.branch.orEmpty() else fallbackBranch).apply {
        emptyText.text = KiloBundle.message("hosted.workspace.dialog.branch.placeholder")
    }
    private val primary = repositoryUrl?.let { hostedRepository(it, null).repo }
    private val picker = HostedPrimaryRepositoryPicker(
        remote = primary ?: repositoryUrl?.let(::hostedRepositoryName),
        changed = ::pick,
        reload = ::requestCatalog,
    )
    private var active: HostedScope? = null
    private var picked = draft?.repository
    private var catalog: HostedRepositoryCatalogDto? = null
    private var job: Job? = null
    private var generation = 0
    private val repositories = HostedRepositoryPicker(
        current = {
            val scope = app.state.value.hostedScope()
            val org = scope?.organizationID
            val repo = picked?.fullName ?: primary
            if (scope == null || scope != active || org == null || repo.isNullOrBlank()) null
            else HostedWorkspaceRepositoryRequestDto(scope.account, org, repo)
        },
        load = list,
        jobs = scope,
        ui = ::ui,
        changed = ::syncValidation,
        draft = draft?.additional,
    )
    private var profiles = HostedWorkspaceProfileListDto()
    private var loading = true
    private var loadedFor: Pair<String, String?>? = null
    override val ready: Boolean get() = super.ready && profilesReady() && !repositories.blocked && hasRepository()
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
    private val manage = HyperlinkLabel(KiloBundle.message("hosted.workspace.dialog.profile.manage")).apply {
        addHyperlinkListener { browse("https://app.kilo.ai/cloud?settings=profiles") }
    }
    private var result: HostedCreatePlan? = null

    init {
        title = KiloBundle.message("hosted.workspace.dialog.create.title")
        init()
        initValidation()
        profile.addActionListener {
            syncValidation()
            syncUseDefault()
        }
        syncUseDefault()
        syncValidation()
        setOKButtonText(KiloBundle.message("hosted.workspace.dialog.create"))
        syncScope()
        scope.launch {
            app.state.map { it.hostedScope() }.distinctUntilChanged().collect {
                ui { syncScope() }
            }
        }
        scope.launch {
            app.state.map { it.profile?.let { profile -> profile.email to profile.currentOrgId } }
                .distinctUntilChanged().collectLatest { requested ->
                    ui {
                        if (requested != identity()) return@ui
                        loading = true
                        profiles = HostedWorkspaceProfileListDto()
                        profile.model = DefaultComboBoxModel(arrayOf(Loading))
                        profile.isEnabled = false
                        syncUseDefault()
                        syncValidation()
                    }
                    val loaded = load()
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
                    ui {
                        if (requested != identity()) return@ui
                        profiles = loaded
                        loading = false
                        loadedFor = requested
                        val items = if (loaded.error == null) listOf(None) + loaded.items else listOf(Failed)
                        profile.model = DefaultComboBoxModel(items.toTypedArray())
                        val original = draft?.additional?.scope
                        val own = draft?.scope
                        profile.selectedItem = when {
                            loaded.error != null -> Failed
                            draft != null && (original != null && requested == (original.account to original.organizationID) ||
                                own != null && requested == (own.account to own.organizationID)) ->
                                draft.profileID?.let(::profileByID) ?: None
                            remembered != null -> profileByID(remembered) ?: defaultProfile() ?: None
                            else -> defaultProfile() ?: None
                        }
                        profile.isEnabled = loaded.error == null
                        syncUseDefault()
                        syncValidation()
                    }
                }
        }
    }

    private fun identity() = app.state.value.profile?.let { it.email to it.currentOrgId }

    @RequiresEdt
    private fun syncScope(): Boolean {
        val now = app.state.value.hostedScope()
        if (generation != 0 && now == active) {
            return true
        }
        val restore = generation == 0 && (draft?.scope == now || draft?.scope == null && draft?.repository == null)
        generation++
        job?.cancel()
        job = null
        picker.close()
        if (!restore) {
            picked = null
            branch.text = fallbackBranch
        }
        active = now
        catalog = null
        picker.update(now != null, picked, catalog)
        repositories.checkScope()
        if (now != null) requestCatalog()
        syncValidation()
        return false
    }

    @RequiresEdt
    private fun requestCatalog() {
        val scope = active ?: return
        if (scope != app.state.value.hostedScope()) return
        if (job != null) return
        val run = generation
        catalog = null
        picker.update(true, picked, catalog)
        job = this.scope.launch {
            val list = loadCatalog(scope)
            ui {
                if (run != generation || scope != app.state.value.hostedScope()) return@ui
                job = null
                catalog = list
                picker.update(true, picked, catalog)
                syncValidation()
            }
        }
    }

    @RequiresEdt
    private fun pick(row: HostedWorkspaceRepositoryDto?) {
        val scope = active ?: return
        if (app.state.value.hostedScope() != scope) return
        if (row == null && repositoryUrl == null || row != null && row !in catalog?.repositories.orEmpty()) return
        if (picked != row) branch.text = if (row == null) fallbackBranch else ""
        picked = row
        picker.update(true, row, catalog)
        repositories.checkScope()
        syncValidation()
    }

    @RequiresEdt
    private fun hasRepository() = repositoryUrl != null || picked != null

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
        loading || loadedFor != identity() -> ValidationInfo("")
        profiles.error != null -> ValidationInfo(
            profiles.error?.message ?: KiloBundle.message("hosted.workspace.profiles.failed"),
        )
        !hasRepository() -> ValidationInfo(KiloBundle.message("hosted.workspace.repository.required"), picker)
        repositories.blocked -> ValidationInfo(KiloBundle.message("hosted.workspace.repositories.unverified"))
        pending()?.let { it.agent == null || it.model == null || it.provider != "kilo" } ?: true ->
            ValidationInfo(KiloBundle.message("hosted.workspace.create.noModel"), prompt)
        profile.selectedItem !== None && profile.selectedItem as? HostedWorkspaceProfileDto !in profiles.items ->
            ValidationInfo(KiloBundle.message("hosted.workspace.dialog.profile.invalid"), profile)
        else -> null
    }

    @RequiresEdt
    override fun createCenterPanel(): JComponent {
        val fields = object : FormBuilder() {
            override fun getFill(component: JComponent) = GridBagConstraints.HORIZONTAL
        }.apply {
            addLabeledComponent(KiloBundle.message("hosted.workspace.dialog.repository"), picker)
            addLabeledComponent(KiloBundle.message("hosted.workspace.dialog.branch"), branch)
            addComponent(repositories.component)
            addLabeledComponent(
                KiloBundle.message("hosted.workspace.dialog.profile"),
                BorderLayoutPanel().addToCenter(profile).addToRight(
                    Stack.horizontal(gap = UiStyle.Gap.pad()).next(useDefault).next(manage),
                ),
            )
        }.panel
        val prompt = draft?.let {
            PendingPrompt(it.prompt, it.agent, it.model.substringBefore('/'), it.model.substringAfter('/'), it.variant)
        }
        return sectioned(content(null, fields, prompt), sections, draft?.section ?: section)
    }

    override fun getPreferredFocusedComponent(): JComponent = prompt.defaultFocusedComponent

    override fun getDimensionServiceKey(): String = "ai.kilocode.HostedWorkspaceDialog.v2"

    override fun doOKAction() = submitCreate(prompt.text())

    @RequiresEdt
    override fun dispose() {
        picker.close()
        super.dispose()
    }

    @RequiresEdt
    override fun submitCreate(text: String) {
        if (!syncScope() || !repositories.checkScope() || repositories.blocked || prompt.isSpeechActive ||
            !profilesReady() || !hasRepository()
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
        result = HostedCreatePlan(
            prompt = picked.text,
            branch = branch.text.trim().takeIf { it.isNotBlank() },
            profileID = selected?.id,
            agent = mode,
            model = "${picked.provider}/$model",
            variant = picked.variant,
            section = selectedSection,
            additional = repositories.selection(),
            scope = active,
            repository = this.picked,
        )
        repositoryUrl?.let { selection.remember(it, selected?.id, defaultProfile()?.id) }
        close(OK_EXIT_CODE)
    }

    fun plan(): HostedCreatePlan? = result

    internal fun validationForTest(): ValidationInfo? = doValidate()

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
