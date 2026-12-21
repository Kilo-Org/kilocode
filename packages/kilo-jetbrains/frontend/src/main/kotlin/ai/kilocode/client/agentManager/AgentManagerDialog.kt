package ai.kilocode.client.agentManager

import ai.kilocode.client.actions.reloadCoreSettings
import ai.kilocode.client.agentManager.worktree.PendingPrompt
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.session.controller.key
import ai.kilocode.client.session.controller.resolveSessionAgent
import ai.kilocode.client.session.controller.resolveSessionDefaultModel
import ai.kilocode.client.session.controller.resolveSessionModel
import ai.kilocode.client.session.ui.ReasoningPicker
import ai.kilocode.client.session.ui.mode.modeItems
import ai.kilocode.client.session.ui.model.ModelPicker
import ai.kilocode.client.session.ui.model.modelItems
import ai.kilocode.client.session.ui.prompt.KiloPromptCompletionProvider
import ai.kilocode.client.session.ui.prompt.MentionAction
import ai.kilocode.client.session.ui.prompt.PromptPanel
import ai.kilocode.client.session.ui.prompt.SlashAction
import ai.kilocode.client.speech.SpeechRecorder
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.tree.ActiveTreeColors
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.ModelsWorkspaceDto
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.ui.DialogWrapper
import com.intellij.ui.ColoredListCellRenderer
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.FormBuilder
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.components.BorderLayoutPanel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import java.awt.Component
import java.awt.GridBagConstraints
import javax.swing.DefaultComboBoxModel
import javax.swing.JComponent
import javax.swing.JList

/** Shared prompt and selection lifecycle for Local and Cloud workspace creation. */
internal abstract class AgentManagerDialog @RequiresEdt constructor(
    parent: Component,
    protected val project: Project,
    protected val directory: String,
    private val local: Boolean,
    private val app: KiloAppService,
    private val workspaces: KiloWorkspaceService,
) : DialogWrapper(parent, false) {
    private object None

    protected val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    protected open val allowEmptyPrompt: Boolean get() = false
    protected open val ready: Boolean get() = workspace != null
    private val completion = if (local) KiloPromptCompletionProvider(
        workspace = workspaces.workspace(directory),
        service = workspaces,
        actions = slashActions(),
        mentions = MentionAction.ALL.map { spec ->
            MentionAction(spec.name, KiloBundle.message(spec.descriptionKey), spec.hints, spec.available)
        },
        scope = scope,
    ) else null
    protected val prompt = PromptPanel(
        project = project,
        onSend = { text, _ -> submitCreate(text) },
        onAbort = {},
        completion = completion,
        cs = scope,
        speechCapture = service<SpeechRecorder>(),
        onTranscribe = { data -> app.transcribe(directory.takeIf { local }, data) },
        rounded = false,
        showSubmit = false,
        approve = false,
        showEnhance = false,
        framed = true,
        files = local,
    )
    private var agent: String? = null
    private var model: String? = null
    private var items: List<ModelPicker.Item> = emptyList()
    private var workspace: ModelsWorkspaceDto? = null
    private var fetch: Job? = null
    private var variant: String? = null
    private var restored: PendingPrompt? = null
    @Volatile private var disposed = false
    private val picker = ComboBox<Any>().apply {
        renderer = object : ColoredListCellRenderer<Any>() {
            @RequiresEdt
            override fun customizeCellRenderer(
                list: JList<out Any>,
                value: Any?,
                index: Int,
                selected: Boolean,
                hasFocus: Boolean,
            ) {
                val item = value as? AgentManagerLayout.Section
                icon = ActiveTreeColors.icon(item?.color) ?: ActiveTreeColors.blank()
                append(item?.title ?: KiloBundle.message("agentManager.section.none"))
            }
        }
    }
    protected val selectedSection: String?
        @RequiresEdt get() = (picker.selectedItem as? AgentManagerLayout.Section)?.key

    @RequiresEdt
    protected fun sectionPicker(sections: List<AgentManagerLayout.Section>, section: String?): ComboBox<Any> {
        picker.model = DefaultComboBoxModel((listOf(None) + sections).toTypedArray())
        picker.selectedItem = sections.firstOrNull { it.key == section } ?: None
        return picker
    }

    @RequiresEdt
    protected fun form(): FormBuilder = object : FormBuilder() {
        override fun getFill(component: JComponent) = GridBagConstraints.HORIZONTAL
    }.setVerticalGap(UiStyle.Gap.LG)

    @RequiresEdt
    protected fun content(above: JComponent?, below: JComponent, draft: PendingPrompt? = null): JComponent {
        restored = draft
        restored?.let { prompt.setText(it.text) }
        prompt.onChange = { syncValidation() }
        prompt.mode.onSelect = { item ->
            restored = null
            agent = item.id
            syncSelection()
        }
        prompt.model.favorites = { app.favorites.value }
        prompt.model.onFavoriteToggle = { item -> app.toggleModelFavorite(item.provider, item.id) }
        prompt.model.onSelect = { item ->
            restored = null
            model = item.key
            agent?.let { app.selectModel(it, item.provider, item.id) }
            syncReasoning(item)
            prompt.setAttachmentEnabled(local && item.attachment)
        }
        prompt.reasoning.onSelect = { item ->
            restored = restored?.copy(variant = item.id)
            variant = item.id
            model?.let { app.selectVariant(it, item.id) }
        }
        scope.launch {
            combine(app.state, app.models) { _, _ -> Unit }.collect { ui(::syncSelection) }
        }
        reloadModels()
        return BorderLayoutPanel().apply {
            border = JBUI.Borders.empty(UiStyle.Gap.sm())
            above?.let(::addToTop)
            addToCenter(
                BorderLayoutPanel(0, UiStyle.Gap.SM).andTransparent().addToTop(prompt.banner).addToCenter(prompt),
            )
            addToBottom(BorderLayoutPanel().apply {
                border = JBUI.Borders.emptyTop(UiStyle.Gap.PAD)
                addToCenter(below)
            })
        }
    }

    @RequiresEdt
    protected abstract fun submitCreate(text: String)

    @RequiresEdt
    protected fun reloadModels() {
        fetch?.cancel()
        fetch = scope.launch {
            val ws = workspaces.models(directory)
            ui {
                workspace = ws
                items = modelItems(ws.providers).filter { local || it.provider == "kilo" }
                agent = resolveSessionAgent(ws.agents, agent ?: restored?.agent ?: KiloPluginSettings.getAgent())
                prompt.mode.setItems(modeItems(ws.agents?.agents), agent)
                syncSelection()
                prompt.setReady(ready)
            }
        }
    }

    @RequiresEdt
    protected fun pending(text: String = prompt.text()): PendingPrompt? {
        val body = text.trim()
        if (body.isEmpty() && !allowEmptyPrompt) return null
        val item = items.firstOrNull { it.key == model }
        return PendingPrompt(body, agent, item?.provider, item?.id, variant)
    }

    @RequiresEdt
    private fun syncSelection() {
        val ws = workspace ?: return
        val first = items.firstOrNull() ?: return
        val id = agent
        val saved = restored?.let { draft ->
            items.firstOrNull { it.provider == draft.provider && it.id == draft.model }
        }
        val current = saved ?: if (id == null) {
            first
        } else {
            val state = app.models.value
            val cfg = app.state.value
            val fallback = resolveSessionDefaultModel(
                providers = ws.providers,
                agent = id,
                state = state,
                config = cfg.config,
                ready = cfg.status == KiloAppStatusDto.READY,
                first = ModelSelectionDto(first.provider, first.id),
            )
            val selection = resolveSessionModel(ws.providers, id, state, cfg.config, fallback)
            items.firstOrNull { it.key == selection?.key } ?: first
        }
        prompt.model.setItems(items, current.key)
        model = current.key
        syncReasoning(current)
        prompt.setAttachmentEnabled(local && current.attachment)
        syncValidation()
    }

    /** Re-runs dialog validation after the prompt, agent, or model selection changes. */
    @RequiresEdt
    protected open fun syncValidation() {
        setOKActionEnabled(!prompt.isSpeechActive)
    }

    @RequiresEdt
    private fun syncReasoning(item: ModelPicker.Item) {
        val saved = (restored?.variant ?: app.models.value.variant[item.key])?.takeIf { it in item.variants }
        variant = saved ?: item.variants.firstOrNull()
        prompt.reasoning.setItems(
            item.variants.map { ReasoningPicker.Item(it, it.replaceFirstChar { char -> char.titlecase() }) },
            variant,
        )
    }

    // Modal dialogs need UI updates in their nested event loop, not after they close.
    protected fun ui(block: () -> Unit) {
        ApplicationManager.getApplication().invokeLater({ if (!disposed) block() }, ModalityState.any())
    }

    private fun slashActions(): List<SlashAction> {
        val actions = mapOf(
            SlashAction.MODELS to { prompt.model.open() },
            SlashAction.AGENTS to { prompt.mode.open() },
            SlashAction.VARIANT to { prompt.reasoning.open() },
            SlashAction.RELOAD to { reloadCoreSettings(workspaces, directory, project, "slash_command") },
        )
        return SlashAction.ALL.map { spec ->
            SlashAction(spec.name, KiloBundle.message(spec.descriptionKey), spec.hints, actions[spec] ?: {})
        }
    }

    override fun dispose() {
        disposed = true
        scope.cancel()
        super.dispose()
    }
}
