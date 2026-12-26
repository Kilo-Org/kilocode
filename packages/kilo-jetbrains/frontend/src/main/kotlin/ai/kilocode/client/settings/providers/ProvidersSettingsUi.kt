package ai.kilocode.client.settings.providers

import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloProviderService
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.settings.auth.DeviceOAuthInfo
import ai.kilocode.client.settings.auth.DeviceOAuthPanel
import ai.kilocode.client.settings.auth.DeviceOAuthText
import ai.kilocode.client.settings.base.BaseContentPanel
import ai.kilocode.client.settings.base.SettingsPanel
import ai.kilocode.client.settings.base.SettingsToolbarAction
import ai.kilocode.client.settings.base.problem
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.client.ui.active.ActiveConfig
import ai.kilocode.client.ui.active.ActiveSelection
import ai.kilocode.client.ui.list.ActiveListView
import ai.kilocode.client.ui.picker.PickerListRenderer
import ai.kilocode.client.ui.picker.PickerPopup
import ai.kilocode.log.KiloLog
import ai.kilocode.rpc.dto.CustomModelDto
import ai.kilocode.rpc.dto.CustomModelFetchDto
import ai.kilocode.rpc.dto.CustomModelFetchResultDto
import ai.kilocode.rpc.dto.CustomProviderSaveDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.PolicyDto
import ai.kilocode.rpc.dto.ProviderActionResultDto
import ai.kilocode.rpc.dto.ProviderAuthMethodDto
import ai.kilocode.rpc.dto.ProviderAuthOptionDto
import ai.kilocode.rpc.dto.ProviderConnectDto
import ai.kilocode.rpc.dto.ProviderDisconnectDto
import ai.kilocode.rpc.dto.ProviderEnableDto
import ai.kilocode.rpc.dto.ProviderOAuthAuthorizeDto
import ai.kilocode.rpc.dto.ProviderOAuthCallbackDto
import ai.kilocode.rpc.dto.ProviderOAuthCancelDto
import ai.kilocode.rpc.dto.ProviderSettingsDto
import ai.kilocode.rpc.dto.ProviderSettingsProviderDto
import com.intellij.icons.AllIcons
import com.intellij.ide.BrowserUtil
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionPlaces
import com.intellij.openapi.actionSystem.CommonShortcuts
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.application.asContextElement
import com.intellij.openapi.components.service
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.ui.DialogWrapper
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.ui.ValidationInfo
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.ui.CollectionListModel
import com.intellij.ui.DocumentAdapter
import com.intellij.ui.SearchTextField
import com.intellij.ui.components.ActionLink
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBPasswordField
import com.intellij.ui.components.JBTextField
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.UIUtil
import java.awt.BorderLayout
import java.awt.Component
import java.awt.event.KeyEvent
import javax.swing.DefaultListCellRenderer
import javax.swing.JButton
import javax.swing.JComponent
import javax.swing.JList
import javax.swing.JPanel
import javax.swing.JSeparator
import javax.swing.KeyStroke
import javax.swing.SwingConstants
import javax.swing.Timer
import javax.swing.event.DocumentEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val edt = Dispatchers.EDT + ModalityState.any().asContextElement()

private val OAUTH_CODE_RE = Regex("""code:\s*(\S+)""", RegexOption.IGNORE_CASE)

private fun oauthCode(text: String?): String? = text?.let { OAUTH_CODE_RE.find(it)?.groupValues?.getOrNull(1) }

private const val CUSTOM_MODEL_POPUP_WIDTH = 320
private const val CUSTOM_MODEL_POPUP_MAX_ROWS = 10

private fun customError(error: String?, policy: PolicyDto?): String? = when {
    error != null && error != "policy" -> error
    policy?.credentials == false -> policy.problem() ?: KiloBundle.message("policy.credentials")
    error == "policy" -> KiloBundle.message("policy.unavailable")
    else -> null
}

// Inline error text for a custom-provider save. A blank result with the provider missing from the
// returned list means the CLI dropped it (e.g. no usable models), so surface that instead of closing silently.
internal fun customSaveError(id: String, result: ProviderActionResultDto): String? {
    customError(result.error, result.state.policy)?.let { return it }
    val missing = result.state.providers.none { it.id == id }
    return if (missing) KiloBundle.message("settings.providers.customNotUsable") else null
}

private class CustomModelRenderer(
    model: CollectionListModel<String>,
    selected: () -> Set<String>,
) : PickerListRenderer<String>(
    model = model,
    checked = { it in selected() },
    sectionTitle = { _, _ -> null },
    content = JBLabel(),
) {
    private val label = content as JBLabel

    override fun update(
        value: String,
        index: Int,
        selected: Boolean,
        focused: Boolean,
        foreground: java.awt.Color,
        weak: java.awt.Color,
    ) {
        label.text = value
        label.foreground = foreground
    }
}

internal class ProvidersSettingsUi(
    private val cs: CoroutineScope,
    private val directory: String,
) : SettingsPanel(), Disposable {
    companion object {
        val LOG = KiloLog.create(ProvidersSettingsUi::class.java)
    }

    private val add = SettingsToolbarAction(
        KiloBundle.message("settings.providers.addCustom"),
        KiloBundle.message("settings.providers.addCustom.description"),
        AllIcons.General.Add,
        { !disposed && (!busy || reloading) },
        visible = { state.policy.credentials },
    ) { custom() }
    private val refresh = SettingsToolbarAction(
        KiloBundle.message("settings.providers.refresh"),
        KiloBundle.message("settings.providers.refresh.description"),
        AllIcons.Actions.Refresh,
        { !disposed && !busy },
    ) { reload() }
    private val view = ProvidersContent(::connect, ::oauth, ::disconnect, ::enable, ::edit)
    private val search = SearchTextField(false).apply {
        textEditor.emptyText.text = KiloBundle.message("settings.providers.search")
    }
    private var state = ProviderSettingsDto()
    private var job: Job? = null
    private var request = 0
    private var disposed = false
    private var busy = false
    private var reloading = false
    private var timer: Timer? = null
    private var oauth: DeviceOAuthPanel? = null
    private var oauthCancel: ProviderOAuthCancelDto? = null

    init {
        setHeader(header())
        setContent(view)
        cs.launch(start = CoroutineStart.UNDISPATCHED) {
            service<KiloAppService>().state.filter { it.status == KiloAppStatusDto.READY }
                .map { it.policy to it.profile?.currentOrgId }.distinctUntilChanged().drop(1).collect {
                    withContext(edt) {
                        if (disposed) return@withContext
                        // Supersede a pending load or consent operation from the previous scope.
                        if (busy) cancelOAuth(request)
                        reload()
                    }
                }
        }
        reload()
    }

    @RequiresEdt
    fun reload() {
        checkEdt()
        LOG.info("provider settings ui reload: start dir=$directory")
        if (!launch("reload", reload = true) { id ->
            val next = service<KiloProviderService>().state(directory)
            LOG.info("provider settings ui reload: state providers=${next.providers.size} errors=${next.errors.size}")
            apply(id, next, null)
        }) return
        syncLoading()
    }

    @RequiresEdt
    private fun syncLoading() {
        checkEdt()
        showProgress(KiloBundle.message("settings.providers.loading"))
    }

    @RequiresEdt
    private fun connect(provider: ProviderSettingsProviderDto) {
        checkEdt()
        val methods = state.auth[provider.id].orEmpty().filter { it.type == "api" }
        val dialog = ApiKeyDialog(provider.name, methods.firstOrNull())
        if (!dialog.showAndGet()) return
        val key = dialog.key()
        val metadata = dialog.metadata()
        if (!launch("connect provider=${provider.id}") { id ->
            val result = service<KiloProviderService>().connect(ProviderConnectDto(directory, provider.id, key, metadata))
            apply(id, result.state, result.error)
        }) return
        syncLoading()
    }

    @RequiresEdt
    private fun oauth(provider: ProviderSettingsProviderDto) {
        checkEdt()
        val method = providerOAuthMethodIndex(state.auth[provider.id].orEmpty()) ?: return
        if (!launch("authorize provider=${provider.id}") { id ->
            val ready = service<KiloProviderService>().authorize(ProviderOAuthAuthorizeDto(directory, provider.id, method))
            if (ready.error != null) {
                apply(id, service<KiloProviderService>().state(directory), ready.error)
                return@launch
            }
            val code = withContext(edt) {
                if (!active(id)) {
                    // The authorize finished after cancel/supersede: end exactly the attempt it
                    // returned instead of showing or completing it.
                    ready.attemptID?.let { attempt ->
                        cs.launch { runCatching { service<KiloProviderService>().cancelOAuth(ProviderOAuthCancelDto(directory, attempt)) } }
                    }
                    return@withContext null
                }
                oauthCancel = ready.attemptID?.let { ProviderOAuthCancelDto(directory, it) }
                ready.url?.let(BrowserUtil::browse)
                if (ready.method == "code") {
                    val input = Messages.showInputDialog(this@ProvidersSettingsUi, ready.instructions ?: "Enter OAuth code", provider.name, null)
                    if (input.isNullOrBlank()) {
                        cancelOAuth(id)
                        return@withContext null
                    }
                    input
                } else {
                    val url = ready.url
                    if (ready.method == "auto" && url != null) {
                        showOAuthDevice(
                            id,
                            provider,
                            DeviceOAuthInfo(
                                url = url,
                                code = oauthCode(ready.instructions),
                                expiresIn = (KiloProviderService.OAUTH_RPC_TIMEOUT_MS / 1000).toInt(),
                                started = System.currentTimeMillis(),
                                attemptID = ready.attemptID,
                            ),
                        )
                    }
                    null
                }
            }
            val current = withContext(edt) { active(id) }
            if (!current) return@launch
            withContext(edt) {
                if (oauth == null) syncOAuthWaiting(id)
            }
            val result = try {
                service<KiloProviderService>().callback(ProviderOAuthCallbackDto(directory, provider.id, method, code, ready.attemptID))
            } catch (e: CancellationException) {
                cancelProviderAttempt(directory, ready.attemptID)
                throw e
            } catch (e: Exception) {
                // Any give-up after authorize ends the exact server attempt.
                cancelProviderAttempt(directory, ready.attemptID)
                throw e
            }
            if (result.error != null) {
                // The callback action reports typed refusal as an error result; end the exact
                // attempt here too so a failed completion never leaves it pending.
                cancelProviderAttempt(directory, ready.attemptID)
            }
            apply(id, result.state, result.error)
        }) return
        showProgress(
            KiloBundle.message("settings.providers.oauth.starting", provider.name),
            KiloBundle.message("settings.providers.oauth.cancel"),
        ) { cancelOAuth(request) }
    }

    @RequiresEdt
    private fun disconnect(provider: ProviderSettingsProviderDto) {
        checkEdt()
        if (!launch("disconnect provider=${provider.id}") { id ->
            val result = service<KiloProviderService>().disconnect(ProviderDisconnectDto(directory, provider.id))
            apply(id, result.state, result.error)
        }) return
        syncLoading()
    }

    @RequiresEdt
    private fun enable(provider: ProviderSettingsProviderDto) {
        checkEdt()
        if (!launch("enable provider=${provider.id}") { id ->
            val result = service<KiloProviderService>().enable(ProviderEnableDto(directory, provider.id))
            apply(id, result.state, result.error)
        }) return
        syncLoading()
    }

    @RequiresEdt
    private fun custom() {
        checkEdt()
        openCustomDialog(null)
    }

    @RequiresEdt
    private fun edit(provider: ProviderSettingsProviderDto) {
        checkEdt()
        val cfg = state.config[provider.id] ?: return
        openCustomDialog(
            CustomProviderEdit(
                id = provider.id,
                name = cfg.name ?: provider.name,
                baseUrl = cfg.options["baseURL"].orEmpty(),
                envVar = cfg.env.firstOrNull(),
                models = cfg.models.values.map { it.id },
                headers = cfg.headers,
            ),
        )
    }

    // The dialog performs the save itself so failures can be shown inline and the user can
    // correct their input without re-typing. It only closes on a verified success.
    @RequiresEdt
    private fun openCustomDialog(existing: CustomProviderEdit?) {
        checkEdt()
        val dialog = CustomProviderDialog(
            cs,
            directory,
            { service<KiloProviderService>().fetchCustomModels(it) },
            { service<KiloProviderService>().saveCustom(it) },
            existing,
        )
        if (!dialog.showAndGet()) return
        val next = dialog.outcome ?: return
        applyCustom(next, dialog.savedId)
    }

    @RequiresEdt
    private fun applyCustom(next: ProviderSettingsDto, savedId: String?) {
        checkEdt()
        if (disposed) return
        if (reloading) {
            request++
            job?.cancel()
            job = null
            setBusy(false)
        }
        state = next
        view.update(next, savedId)
        clearProgress()
    }

    private fun toolbar(): JComponent {
        add.registerCustomShortcutSet(CommonShortcuts.getNewForDialogs(), this)
        ActionManager.getInstance().getAction("Refresh")?.shortcutSet?.let { refresh.registerCustomShortcutSet(it, this) }
        val toolbar = ActionManager.getInstance().createActionToolbar(ActionPlaces.TOOLBAR, DefaultActionGroup(add, refresh), true)
        toolbar.targetComponent = this
        return toolbar.component
    }

    private fun header(): JComponent {
        search.textEditor.registerKeyboardAction(
            { view.primary() },
            KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, 0),
            JComponent.WHEN_FOCUSED,
        )
        search.textEditor.registerKeyboardAction(
            { view.move(-1) },
            KeyStroke.getKeyStroke(KeyEvent.VK_UP, 0),
            JComponent.WHEN_FOCUSED,
        )
        search.textEditor.registerKeyboardAction(
            { view.move(1) },
            KeyStroke.getKeyStroke(KeyEvent.VK_DOWN, 0),
            JComponent.WHEN_FOCUSED,
        )
        search.textEditor.document.addDocumentListener(object : DocumentAdapter() {
            override fun textChanged(e: DocumentEvent) {
                view.filter(search.text)
            }
        })
        return Stack.vertical(UiStyle.Gap.sm())
            .next(toolbar())
            .next(search)
    }

    @RequiresEdt
    private fun launch(name: String, reload: Boolean = false, block: suspend (Int) -> Unit): Boolean {
        checkEdt()
        if (busy || disposed) return false
        val id = ++request
        reloading = reload
        setBusy(true)
        job = cs.launch {
            val start = System.currentTimeMillis()
            LOG.info("provider settings ui $name: coroutine start dir=$directory")
            try {
                block(id)
                LOG.info("provider settings ui $name: coroutine completed durationMs=${System.currentTimeMillis() - start}")
            } catch (e: TimeoutCancellationException) {
                LOG.warn("provider settings ui $name: coroutine timed out durationMs=${System.currentTimeMillis() - start}", e)
                withContext(edt) {
                    if (!active(id)) return@withContext
                    setBusy(false)
                    clearOAuthDevice()
                    clearProgress()
                }
            } catch (e: CancellationException) {
                LOG.info("provider settings ui $name: coroutine cancelled durationMs=${System.currentTimeMillis() - start}")
                throw e
            } catch (e: Exception) {
                LOG.warn("provider settings ui $name: coroutine failed durationMs=${System.currentTimeMillis() - start}", e)
                withContext(edt) {
                    if (!active(id)) return@withContext
                    setBusy(false)
                    clearOAuthDevice()
                    showError("${e::class.simpleName}: ${e.message}")
                }
            }
        }
        return true
    }

    private suspend fun apply(id: Int, next: ProviderSettingsDto, error: String?) {
        withContext(edt) {
            if (!active(id)) return@withContext
            LOG.info("provider settings ui apply: start providers=${next.providers.size} errors=${next.errors.size} message=${error != null}")
            state = next
            oauthCancel = null
            top.restriction(next.policy, KiloBundle.message("policy.credentials").takeIf { next.policy.disableClientByok })
            setBusy(false)
            clearOAuthDevice()
            view.update(next)
            view.isVisible = true
            val text = error?.takeUnless { it == "policy" }
                ?: next.errors.joinToString("; ") { it.detail ?: it.resource }.takeIf { it.isNotBlank() }
            if (text != null) showError(text) else clearProgress()
            LOG.info("provider settings ui apply: completed providers=${next.providers.size}")
        }
    }

    @RequiresEdt
    private fun syncOAuthWaiting(id: Int) {
        checkEdt()
        if (!active(id)) return
        val expiry = System.currentTimeMillis() + KiloProviderService.OAUTH_RPC_TIMEOUT_MS
        fun text(): String {
            val ms = (expiry - System.currentTimeMillis()).coerceAtLeast(0)
            val remain = ((ms + 999) / 1000).toInt()
            val min = remain / 60
            val sec = remain % 60
            return KiloBundle.message("settings.providers.oauth.waitingTimed", "$min:${sec.toString().padStart(2, '0')}")
        }
        stopTimer()
        showProgress(text(), KiloBundle.message("settings.providers.oauth.cancel")) { cancelOAuth(id) }
        timer = Timer(1000) {
            if (!active(id)) {
                stopTimer()
                return@Timer
            }
            updateProgress(text())
        }.also { it.start() }
    }

    @RequiresEdt
    private fun cancelOAuth(id: Int) {
        checkEdt()
        if (!active(id)) return
        cancelManagedOAuth()
        request++
        job?.cancel()
        job = null
        stopTimer()
        clearOAuthDevice()
        setBusy(false)
        clearProgress()
    }

    @RequiresEdt
    private fun showOAuthDevice(id: Int, provider: ProviderSettingsProviderDto, info: DeviceOAuthInfo) {
        checkEdt()
        if (!active(id)) return
        clearProgress()
        val panel = DeviceOAuthPanel(
            DeviceOAuthText(
                title = KiloBundle.message("settings.providers.oauth.starting", provider.name),
                qrDescription = KiloBundle.message("profile.login.qr.description"),
            ),
            cancel = { cancelOAuth(id) },
            browse = { BrowserUtil.browse(it) },
            prefix = "kilo.provider.oauth",
        )
        oauth?.dispose()
        oauth = panel
        panel.update(info)
        setModalContent(panel)
    }

    @RequiresEdt
    private fun clearOAuthDevice() {
        checkEdt()
        oauth?.dispose()
        oauth = null
        setModalContent(null)
    }

    /** Best-effort exact cancellation that survives this coroutine's own cancellation. */
    private suspend fun cancelProviderAttempt(directory: String, attemptID: String?) {
        if (attemptID == null) return
        withContext(NonCancellable) {
            runCatching { service<KiloProviderService>().cancelOAuth(ProviderOAuthCancelDto(directory, attemptID)) }
        }
    }

    /** Cancel the exact managed attempt this panel started; legacy flows carry no attempt. */
    private fun cancelManagedOAuth() {
        val cancel = oauthCancel ?: return
        oauthCancel = null
        cs.launch { runCatching { service<KiloProviderService>().cancelOAuth(cancel) } }
    }

    @RequiresEdt
    private fun stopTimer() {
        checkEdt()
        timer?.stop()
        timer = null
    }

    @RequiresEdt
    private fun setBusy(next: Boolean) {
        checkEdt()
        if (busy == next) return
        busy = next
        if (!next) {
            reloading = false
            stopTimer()
        }
        search.isEnabled = !next
        search.textEditor.isEnabled = search.isEnabled
        view.setBusy(next)
    }

    @RequiresEdt
    override fun dispose() {
        checkEdt()
        cancelManagedOAuth()
        disposed = true
        request++
        stopTimer()
        job?.cancel()
        job = null
        setBusy(false)
    }

    @RequiresEdt
    private fun active(id: Int): Boolean {
        checkEdt()
        return !disposed && id == request
    }

    private fun checkEdt() {
        check(ApplicationManager.getApplication().isDispatchThread) { "Provider settings UI updates must run on EDT" }
    }
}

internal class ProvidersContent(
    private val connect: (ProviderSettingsProviderDto) -> Unit,
    private val oauth: (ProviderSettingsProviderDto) -> Unit,
    private val disconnect: (ProviderSettingsProviderDto) -> Unit,
    private val enable: (ProviderSettingsProviderDto) -> Unit,
    private val edit: (ProviderSettingsProviderDto) -> Unit,
) : BaseContentPanel() {
    private val view = ActiveListView(KiloBundle.message("settings.providers.noMatches"), ActiveConfig.Preferred) { key, id ->
        activate(key, id)
    }
    private var state = ProviderSettingsDto()
    private var busy = false

    init {
        next(view)
    }

    @RequiresEdt
    fun update(state: ProviderSettingsDto, select: String? = null) {
        checkEdt()
        val notes = state.providers.count { providerDescription(it).isNotBlank() }
        ProvidersSettingsUi.LOG.info("provider settings content update: start providers=${state.providers.size} connected=${state.connected.size} disabled=${state.disabled.size} descriptions=$notes")
        this.state = state
        val rows = providerListRows(state, "", disabledRows = busy)
        view.update(rows, select?.let { ActiveSelection.Key(it) } ?: ActiveSelection.Preserve)
        ProvidersSettingsUi.LOG.info("provider settings content update: completed rows=${rows.size}")
    }

    @RequiresEdt
    fun setBusy(next: Boolean) {
        checkEdt()
        if (busy == next) return
        busy = next
        view.setBusy(next)
        view.update(providerListRows(state, "", disabledRows = busy))
    }

    @RequiresEdt
    fun filter(text: String) {
        checkEdt()
        view.filter(text)
    }

    @RequiresEdt
    fun move(step: Int) {
        checkEdt()
        view.move(step)
    }

    @RequiresEdt
    fun primary() {
        checkEdt()
        view.primary()
    }

    @RequiresEdt
    private fun activate(key: String, id: String) {
        checkEdt()
        val row = providerListRows(state, "", disabledRows = busy).firstOrNull { it.key == key } ?: return
        val action = ProviderListAction.entries.firstOrNull { it.name == id } ?: return
        if (!row.enabled(action)) return
        when (action) {
            ProviderListAction.CONNECT -> connect(row.provider)
            ProviderListAction.OAUTH -> oauth(row.provider)
            ProviderListAction.DISCONNECT -> disconnect(row.provider)
            ProviderListAction.DELETE -> disconnect(row.provider)
            ProviderListAction.ENABLE -> enable(row.provider)
            ProviderListAction.EDIT -> edit(row.provider)
        }
    }

    private fun checkEdt() {
        check(ApplicationManager.getApplication().isDispatchThread) { "Provider settings content updates must run on EDT" }
    }
}

private class ApiKeyDialog(title: String, method: ProviderAuthMethodDto?) : DialogWrapper(true) {
    private val key = JBPasswordField().apply { columns = 50 }
    private val fields = method?.prompts.orEmpty().associateWith { prompt ->
        if (prompt.options.isNotEmpty()) optionBox(prompt.options) as JComponent else JBTextField()
    }

    init {
        this.title = title
        init()
        initValidation()
    }

    @RequiresEdt
    fun key(): String = String(key.password)

    @RequiresEdt
    fun metadata(): Map<String, String> = fields.mapValues { (_, field) ->
        when (field) {
            is ComboBox<*> -> (field.selectedItem as? ProviderAuthOptionDto)?.value ?: field.selectedItem?.toString().orEmpty()
            is JBTextField -> field.text
            else -> ""
        }
    }.mapKeys { it.key.key }.filterValues { it.isNotBlank() }

    override fun createCenterPanel(): JComponent {
        val panel = Stack.vertical(UiStyle.Gap.sm())
        panel.next(JBLabel(KiloBundle.message("settings.providers.apiKey")))
        panel.next(key)
        fields.forEach { (prompt, field) ->
            panel.next(JBLabel(prompt.label))
            panel.next(field)
        }
        return panel
    }

    override fun doValidate(): ValidationInfo? {
        if (key().isBlank()) return ValidationInfo(KiloBundle.message("settings.providers.apiKeyRequired"), key)
        return null
    }

    private fun optionBox(options: List<ProviderAuthOptionDto>): ComboBox<ProviderAuthOptionDto> {
        val box = ComboBox(options.toTypedArray())
        box.renderer = object : DefaultListCellRenderer() {
            override fun getListCellRendererComponent(list: JList<*>?, value: Any?, index: Int, selected: Boolean, focus: Boolean): java.awt.Component {
                val item = value as? ProviderAuthOptionDto
                return super.getListCellRendererComponent(list, item?.label.orEmpty(), index, selected, focus)
            }
        }
        return box
    }
}

internal data class CustomProviderEdit(
    val id: String,
    val name: String,
    val baseUrl: String,
    val envVar: String?,
    val models: List<String>,
    val headers: Map<String, String> = emptyMap(),
)

internal class CustomProviderDialog(
    private val cs: CoroutineScope,
    private val directory: String,
    private val fetch: suspend (CustomModelFetchDto) -> CustomModelFetchResultDto,
    private val save: suspend (CustomProviderSaveDto) -> ProviderActionResultDto,
    private val existing: CustomProviderEdit? = null,
) : DialogWrapper(true) {
    private val id = JBTextField()
    private val name = JBTextField()
    private val url = JBTextField()
    private val key = JBPasswordField().apply { columns = 50 }
    private val env = JBTextField()
    private val models = JBTextField()
    private val pick = JButton(KiloBundle.message("settings.providers.customSelectModels"))
    private var saving = false
    private var fetching = false
    private var active = true
    private var actionError: String? = null
    private var popup: JBPopup? = null
    private var job: Job? = null
    private var draft: String? = null
    private var token = 0

    // Set once the save succeeds; the panel reads it after the dialog closes to update the list.
    var outcome: ProviderSettingsDto? = null
        private set

    // Id of the provider the save persisted; used to select the row after the dialog closes.
    var savedId: String? = null
        private set

    init {
        title = if (existing != null) {
            KiloBundle.message("settings.providers.customEditTitle")
        } else {
            KiloBundle.message("settings.providers.customTitle")
        }
        setOKButtonText(
            if (existing != null) KiloBundle.message("settings.providers.customSave")
            else KiloBundle.message("settings.providers.customAdd"),
        )
        init()
        initValidation()
        existing?.let { prefill(it) }
        models.document.addDocumentListener(object : DocumentAdapter() {
            override fun textChanged(e: DocumentEvent) {
                syncActions()
            }
        })
        pick.addActionListener {
            if (fetching) cancelFetch()
            else selectModels()
        }
        syncActions()
    }

    @RequiresEdt
    private fun prefill(edit: CustomProviderEdit) {
        checkEdt()
        id.text = edit.id
        id.isEditable = false
        name.text = edit.name
        url.text = edit.baseUrl
        env.text = edit.envVar.orEmpty()
        models.text = edit.models.joinToString(", ")
    }

    @RequiresEdt
    private fun input() = CustomProviderSaveDto(
        directory = directory,
        id = id.text.trim(),
        name = name.text.trim(),
        baseUrl = url.text.trim(),
        apiKey = String(key.password).takeIf { it.isNotBlank() },
        envVar = env.text.trim().takeIf { it.isNotBlank() },
        models = modelIds().map { CustomModelDto(it, it) },
    )

    override fun createCenterPanel(): JComponent {
        val panel = Stack.vertical(UiStyle.Gap.sm())
        listOf(
            KiloBundle.message("settings.providers.customId") to id,
            KiloBundle.message("settings.providers.customName") to name,
            KiloBundle.message("settings.providers.customUrl") to url,
        ).forEach { (label, field) ->
            panel.next(JBLabel(label))
            panel.next(field)
        }
        panel.next(JBLabel(KiloBundle.message("settings.providers.apiKey")))
        panel.next(key)
        if (existing != null) {
            panel.next(
                JBLabel(KiloBundle.message("settings.providers.customKeyStored")).apply {
                    foreground = UIUtil.getContextHelpForeground()
                },
            )
        }
        panel.next(JBLabel(KiloBundle.message("settings.providers.customEnv")))
        panel.next(env)
        panel.next(JBLabel(KiloBundle.message("settings.providers.customModels")))
        panel.next(JPanel(BorderLayout(UiStyle.Gap.sm(), 0)).apply {
            add(models, BorderLayout.CENTER)
            add(pick, BorderLayout.EAST)
        })
        return panel
    }

    override fun doValidate(): ValidationInfo? {
        if (id.text.isBlank()) return ValidationInfo(KiloBundle.message("settings.providers.customIdRequired"), id)
        if (url.text.isBlank()) return ValidationInfo(KiloBundle.message("settings.providers.customUrlRequired"), url)
        actionError?.let { return ValidationInfo(it) }
        if (!fetching && modelIds().isEmpty()) return ValidationInfo(KiloBundle.message("settings.providers.customModelsRequired"), models)
        return null
    }

    override fun doOKAction() {
        checkEdt()
        ProvidersSettingsUi.LOG.info("custom provider add: clicked saving=$saving fetching=$fetching id='${id.text.trim()}' models=${modelIds().size}")
        if (saving) {
            ProvidersSettingsUi.LOG.info("custom provider add: ignored, save already in progress")
            return
        }
        actionError = null
        setErrorText(null)
        val invalid = doValidate()
        if (invalid != null) {
            ProvidersSettingsUi.LOG.info("custom provider add: blocked by validation: ${invalid.message}")
            return
        }
        val input = input()
        ProvidersSettingsUi.LOG.info("custom provider add: saving id='${input.id}' baseUrl='${input.baseUrl}' models=${input.models.size} hasKey=${input.apiKey != null} env='${input.envVar}'")
        saving = true
        syncActions()
        cs.launch {
            val result = try {
                save(input)
            } catch (e: CancellationException) {
                ProvidersSettingsUi.LOG.info("custom provider add: save cancelled id='${input.id}'")
                throw e
            } catch (e: Exception) {
                ProvidersSettingsUi.LOG.warn("custom provider save failed id='${input.id}'", e)
                withContext(edt) { fail("${e::class.simpleName}: ${e.message}") }
                return@launch
            }
            withContext(edt) {
                if (!active) {
                    ProvidersSettingsUi.LOG.info("custom provider add: dialog no longer active, dropping result id='${input.id}'")
                    return@withContext
                }
                val error = customSaveError(input.id, result)
                if (error != null) {
                    ProvidersSettingsUi.LOG.warn("custom provider add: save reported error id='${input.id}': $error")
                    fail(error)
                    return@withContext
                }
                ProvidersSettingsUi.LOG.info("custom provider add: save succeeded id='${input.id}', closing dialog")
                outcome = result.state
                savedId = input.id
                saving = false
                syncActions()
                close(OK_EXIT_CODE)
            }
        }
    }

    @RequiresEdt
    private fun fail(text: String) {
        if (!active) return
        saving = false
        finishFetch()
        actionError = text
        setErrorText(text)
        syncActions()
    }

    @RequiresEdt
    private fun selectModels() {
        checkEdt()
        if (saving || fetching) return
        actionError = null
        setErrorText(null)
        val err = fetchValidationError()
        if (err != null) {
            fail(err)
            return
        }
        startFetch()
        val envName = env.text.trim().takeIf { it.isNotBlank() }
        val input = CustomModelFetchDto(
            baseUrl = url.text.trim(),
            directory = directory,
            providerId = id.text.trim().takeIf { it.isNotBlank() },
            apiKey = String(key.password).takeIf { it.isNotBlank() },
            env = envName,
            headers = existing?.headers ?: emptyMap(),
        )
        val current = token
        job = cs.launch {
            val result = try {
                fetch(input)
            } catch (e: CancellationException) {
                return@launch
            } catch (e: Exception) {
                ProvidersSettingsUi.LOG.warn("custom provider model fetch failed", e)
                withContext(edt) {
                    if (token == current) fail("${e::class.simpleName}: ${e.message}")
                }
                return@launch
            }
            withContext(edt) {
                if (!active || token != current) return@withContext
                finishFetch()
                val error = customError(result.error, result.policy)
                if (error != null) {
                    fail(envHint(error, envName, result.envMissing))
                    return@withContext
                }
                val ids = result.models.mapNotNull { it.trim().takeIf(String::isNotBlank) }.distinct()
                if (ids.isEmpty()) {
                    fail(envHint(KiloBundle.message("settings.providers.customModelsEmpty"), envName, result.envMissing))
                    return@withContext
                }
                showModelPopup(ids)
            }
        }
    }

    // Local-only providers (e.g. Ollama, LM Studio) need no credential, so a missing env var must
    // not block the fetch — only annotate the resulting error with which variable was unresolved.
    private fun envHint(message: String, envName: String?, envMissing: Boolean): String {
        if (!envMissing || envName == null) return message
        return "$message ${KiloBundle.message("settings.providers.customEnvMissing", envName)}"
    }

    @RequiresEdt
    private fun startFetch() {
        draft = models.text
        token++
        fetching = true
        models.isEditable = false
        models.text = KiloBundle.message("settings.providers.customFetchingModels")
        syncActions()
    }

    @RequiresEdt
    private fun cancelFetch() {
        checkEdt()
        job?.cancel()
        token++
        finishFetch()
        setErrorText(null)
    }

    // Restores the field to what it held before the fetch and re-enables editing. The stale-result
    // guard uses `token`, so a late response from a cancelled fetch is ignored and never lands here.
    @RequiresEdt
    private fun finishFetch() {
        if (!fetching && draft == null) return
        job = null
        fetching = false
        models.isEditable = true
        draft?.let { models.text = it }
        draft = null
        syncActions()
    }

    private fun fetchValidationError(): String? {
        if (url.text.isBlank()) return KiloBundle.message("settings.providers.customUrlRequired")
        if (!url.text.trim().let { it.startsWith("http://") || it.startsWith("https://") }) return KiloBundle.message("settings.providers.customUrlInvalid")
        return null
    }

    @RequiresEdt
    private fun showModelPopup(ids: List<String>) {
        checkEdt()
        popup?.cancel()
        val data = CollectionListModel(ids)
        val select = ActionLink(KiloBundle.message("settings.providers.customModelsSelectAll"))
        val clear = ActionLink(KiloBundle.message("settings.providers.customModelsUnselectAll"))
        lateinit var picker: PickerPopup<String>
        fun sync() {
            picker.repaint()
            syncActions()
        }
        select.addActionListener {
            selectAllModels(ids)
            sync()
        }
        clear.addActionListener {
            clearModels()
            sync()
        }
        picker = PickerPopup(
            anchor = pick,
            placement = PickerPopup.Placement.UNDERNEATH,
            rows = { query -> customModelRows(ids, query) },
            model = data,
            renderer = CustomModelRenderer(data) { modelIds().toSet() },
            mode = PickerPopup.Mode.Multi,
            onPrimary = {
                toggleModel(it, ids)
                syncActions()
            },
            search = true,
            toolbar = listOf(select, JSeparator(SwingConstants.VERTICAL), clear),
            minWidth = CUSTOM_MODEL_POPUP_WIDTH,
            maxWidth = CUSTOM_MODEL_POPUP_WIDTH,
            maxVisibleRows = CUSTOM_MODEL_POPUP_MAX_ROWS,
        )
        popup = picker.show()
    }

    private fun modelIds(): List<String> {
        val text = draft.takeIf { fetching } ?: models.text
        return text.split(',').mapNotNull { it.trim().takeIf(String::isNotBlank) }
    }

    private fun setModelIds(ids: Collection<String>) {
        draft = null
        models.text = ids.distinct().joinToString(", ")
    }

    private fun syncActions() {
        isOKActionEnabled = !saving && !fetching && modelIds().isNotEmpty()
        pick.isEnabled = !saving
        pick.text = if (fetching) {
            KiloBundle.message("settings.providers.customCancelModels")
        } else {
            KiloBundle.message("settings.providers.customSelectModels")
        }
    }
    private fun customModelRows(ids: List<String>, query: String): List<String> {
        val text = query.trim()
        if (text.isEmpty()) return ids
        return ids.filter { it.contains(text, ignoreCase = true) }
    }

    @RequiresEdt
    internal fun toggleModel(id: String, order: List<String> = modelIds() + id) {
        checkEdt()
        val selected = modelIds().toMutableSet()
        if (!selected.add(id)) selected.remove(id)
        setModelIds(order.filter { it in selected })
        syncActions()
    }

    @RequiresEdt
    internal fun selectAllModels(ids: Collection<String>) {
        checkEdt()
        setModelIds(ids)
        syncActions()
    }

    @RequiresEdt
    internal fun clearModels() {
        checkEdt()
        setModelIds(emptyList())
        syncActions()
    }


    override fun dispose() {
        active = false
        token++
        job?.cancel()
        popup?.cancel()
        super.dispose()
    }

    private fun checkEdt() {
        check(ApplicationManager.getApplication().isDispatchThread) { "Custom provider dialog updates must run on EDT" }
    }
}
