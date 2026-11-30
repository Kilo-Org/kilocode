package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import com.intellij.openapi.ui.ComboBox
import com.intellij.ui.CollectionListModel
import com.intellij.ui.DocumentAdapter
import com.intellij.ui.SimpleListCellRenderer
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBList
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextField
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.components.BorderLayoutPanel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import javax.swing.DefaultComboBoxModel
import javax.swing.JButton
import javax.swing.event.DocumentEvent

internal data class HostedRepositorySelection(
    val scope: HostedWorkspaceRepositoryRequestDto,
    val integrationID: String,
    val repositories: List<HostedWorkspaceRepositoryDto>,
)

internal class HostedRepositoryPicker @RequiresEdt constructor(
    private val current: () -> HostedWorkspaceRepositoryRequestDto?,
    private val load: suspend (HostedWorkspaceRepositoryRequestDto) -> HostedWorkspaceRepositoryPageDto,
    private val jobs: CoroutineScope,
    private val ui: (() -> Unit) -> Unit,
    private val changed: () -> Unit,
    private val draft: HostedRepositorySelection?,
) {
    private var scope: HostedWorkspaceRepositoryRequestDto? = null
    private var pending: Job? = null
    private var generation = 0
    private var integration: String? = null
    private var restoredPin: String? = null
    private var next: Int? = null
    private var failure: HostedFailureDto? = null
    private val rows = linkedMapOf<Long, HostedWorkspaceRepositoryDto>()
    private val selected = linkedMapOf<Long, HostedWorkspaceRepositoryDto>()
    private val search = JBTextField().apply {
        emptyText.text = KiloBundle.message("hosted.workspace.repositories.search")
        accessibleContext.accessibleName = emptyText.text
    }
    private val choices = ComboBox<HostedWorkspaceRepositoryDto>().apply {
        renderer = SimpleListCellRenderer.create("") { it.fullName }
        accessibleContext.accessibleName = KiloBundle.message("hosted.workspace.repositories.available")
    }
    private val model = CollectionListModel<HostedWorkspaceRepositoryDto>()
    private val list = JBList(model).apply {
        cellRenderer = SimpleListCellRenderer.create("") { it.fullName }
        accessibleContext.accessibleName = KiloBundle.message("hosted.workspace.repositories.selected")
        addListSelectionListener { syncActions() }
    }
    private val scroll = JBScrollPane(list)
    private val status = JBLabel()
    private val more = JButton()
    private val add = JButton(KiloBundle.message("hosted.workspace.repositories.add"))
    private val remove = JButton(KiloBundle.message("hosted.workspace.repositories.remove"))
    private val picked = BorderLayoutPanel(UiStyle.Gap.sm(), 0).addToCenter(scroll).addToRight(remove)
    val component = Stack.vertical(UiStyle.Gap.sm())
        .next(JBLabel(KiloBundle.message("hosted.workspace.repositories.title")).apply { labelFor = search })
        .next(search)
        .next(BorderLayoutPanel(UiStyle.Gap.sm(), 0).addToCenter(choices).addToRight(add))
        .next(picked)
        .next(BorderLayoutPanel(UiStyle.Gap.sm(), 0).addToCenter(status).addToRight(more))
        .apply { isVisible = false }

    val blocked: Boolean
        @RequiresEdt get() = selected.isNotEmpty() && integration == null

    init {
        search.document.addDocumentListener(object : DocumentAdapter() {
            @RequiresEdt
            override fun textChanged(e: DocumentEvent) = render()
        })
        choices.addActionListener { syncActions() }
        add.addActionListener {
            if (!checkScope() || selected.size >= LIMIT || integration == null) return@addActionListener
            val item = choices.selectedItem as? HostedWorkspaceRepositoryDto ?: return@addActionListener
            selected[item.id] = item
            syncSelection()
        }
        remove.addActionListener {
            if (!checkScope()) return@addActionListener
            list.selectedValuesList.forEach { selected.remove(it.id) }
            if (selected.isEmpty() && restoredPin != null) {
                restoredPin = null
                if (integration == null && pending == null) request(null)
            }
            syncSelection()
        }
        more.addActionListener { if (checkScope()) request(next) }
    }

    @RequiresEdt
    fun checkScope(): Boolean {
        val now = current()
        if (now == scope) return true
        val restore = draft?.takeIf { generation == 0 && it.scope == now }
        generation++
        pending?.cancel()
        pending = null
        scope = now
        integration = null
        restoredPin = restore?.integrationID
        next = null
        failure = null
        rows.clear()
        selected.clear()
        restore?.repositories?.forEach { selected[it.id] = it }
        search.text = ""
        component.isVisible = now != null
        if (now != null) request(null)
        syncSelection()
        return false
    }

    @RequiresEdt
    fun selection(): HostedRepositorySelection? {
        val scope = scope ?: return null
        val pin = integration ?: return null
        if (selected.isEmpty()) return null
        return HostedRepositorySelection(scope, pin, selected.values.toList())
    }

    @RequiresEdt
    private fun request(page: Int?) {
        val scope = scope ?: return
        if (pending != null) return
        val pin = integration ?: restoredPin
        val run = generation
        failure = null
        pending = jobs.launch {
            val result = load(scope.copy(integrationID = pin, page = page))
            ui {
                if (run != generation || !checkScope()) return@ui
                pending = null
                val returned = result.integrationID
                failure = result.failure ?: if (returned == null || pin != null && returned != pin) {
                    HostedFailureDto("unavailable", "", retryable = true)
                } else null
                if (integration == null && pin != restoredPin) {
                    request(null)
                    return@ui
                }
                if (failure == null) {
                    integration = returned
                    restoredPin = null
                    next = result.nextPage?.takeIf { it > (page ?: 1) }
                    result.repositories.filterNot { it.fullName.equals(scope.primaryRepo, ignoreCase = true) }
                        .forEach { rows.putIfAbsent(it.id, it) }
                }
                render()
                changed()
            }
        }
        render()
    }

    @RequiresEdt
    private fun syncSelection() {
        model.replaceAll(selected.values.toList())
        list.visibleRowCount = selected.size.coerceIn(1, 3)
        picked.isVisible = selected.isNotEmpty()
        render()
        changed()
    }

    @RequiresEdt
    private fun render() {
        val previous = choices.selectedItem
        val query = search.text.trim()
        val names = selected.values.map { it.fullName.lowercase() }.toSet()
        val items = rows.values.filter { row ->
            row.id !in selected && row.fullName.lowercase() !in names && row.fullName.contains(query, ignoreCase = true)
        }.distinctBy { it.fullName.lowercase() }
        choices.model = DefaultComboBoxModel(items.toTypedArray())
        if (previous in items) choices.selectedItem = previous
        search.isEnabled = integration != null
        choices.isEnabled = integration != null && items.isNotEmpty()
        syncActions()
        val key = when {
            pending != null -> "loading"
            failure?.code == "hosted_workspace_repository_unsupported" -> "unsupported"
            failure != null -> "failed"
            selected.size >= LIMIT -> "limit"
            items.isEmpty() && query.isNotEmpty() -> "noMatch"
            rows.isEmpty() && next == null -> "empty"
            else -> null
        }
        status.text = key?.let { KiloBundle.message("hosted.workspace.repositories.$it") }.orEmpty()
        more.text = KiloBundle.message(if (failure != null) "common.retry" else "hosted.workspace.repositories.more")
        more.isVisible = pending == null && (failure?.retryable == true || failure == null && next != null)
    }

    @RequiresEdt
    private fun syncActions() {
        add.isEnabled = choices.isEnabled && choices.selectedItem != null && selected.size < LIMIT
        remove.isEnabled = !list.isSelectionEmpty
    }

    private companion object {
        const val LIMIT = 5
    }
}
