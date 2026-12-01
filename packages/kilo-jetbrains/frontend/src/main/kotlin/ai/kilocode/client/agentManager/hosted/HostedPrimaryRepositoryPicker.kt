package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.ui.picker.PickerListRenderer
import ai.kilocode.client.ui.picker.PickerPopup
import ai.kilocode.rpc.dto.HostedRepositoryCatalogDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import com.intellij.icons.AllIcons
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.ui.CollectionListModel
import com.intellij.ui.components.JBLabel
import com.intellij.util.concurrency.annotations.RequiresEdt
import java.awt.Color
import javax.swing.JButton
import javax.swing.SwingConstants

internal class HostedPrimaryRepositoryPicker @RequiresEdt constructor(
    private val remote: String?,
    private val changed: (HostedWorkspaceRepositoryDto?) -> Unit,
    private val reload: () -> Unit,
) : JButton() {
    private data class Row(val name: String, val repo: HostedWorkspaceRepositoryDto? = null)

    private var catalog: HostedRepositoryCatalogDto? = null
    private var selected: HostedWorkspaceRepositoryDto? = null
    private var popup: JBPopup? = null
    private var picker: PickerPopup<Row>? = null
    private var retry: JButton? = null
    private var warning: JBLabel? = null
    private var status: JBLabel? = null

    init {
        horizontalAlignment = SwingConstants.LEADING
        horizontalTextPosition = SwingConstants.LEADING
        getAccessibleContext().accessibleName = KiloBundle.message("hosted.workspace.dialog.repository")
        addActionListener {
            if (popup?.isVisible != true) {
                createPopup()
                picker?.show()
            }
        }
    }

    @RequiresEdt
    fun update(enabled: Boolean, value: HostedWorkspaceRepositoryDto?, list: HostedRepositoryCatalogDto?) {
        selected = value
        catalog = list
        text = value?.fullName ?: remote ?: KiloBundle.message("hosted.workspace.repository.choose")
        icon = AllIcons.General.ChevronDown.takeIf { enabled }
        isEnabled = enabled
        if (!enabled) close()
        if (popup?.isVisible != true) return
        retry?.isVisible = catalog?.failure?.retryable == true
        warning?.isVisible = catalog?.partial == true
        status?.text = status()
        status?.isVisible = status?.text?.isNotEmpty() == true
        picker?.refresh(message = KiloBundle.message("hosted.workspace.repository.noMatch"))
    }

    @RequiresEdt
    fun close() {
        popup?.cancel()
        popup = null
        picker = null
        retry = null
        warning = null
        status = null
    }

    @RequiresEdt
    fun createPopup(): JBPopup {
        close()
        val model = CollectionListModel(rows(""))
        val label = JBLabel()
        val retry = JButton(KiloBundle.message("common.retry")).apply {
            isVisible = catalog?.failure?.retryable == true
            addActionListener { reload() }
        }
        this.retry = retry
        val warning = JBLabel(KiloBundle.message("hosted.workspace.repository.partialLabel")).apply {
            isVisible = catalog?.partial == true
            toolTipText = KiloBundle.message("hosted.workspace.repository.partial")
        }
        this.warning = warning
        val status = JBLabel(status()).apply { isVisible = text.isNotEmpty() }
        this.status = status
        val picker = PickerPopup(
            anchor = this,
            placement = PickerPopup.Placement.BELOW,
            rows = ::rows,
            model = model,
            renderer = object : PickerListRenderer<Row>(
                model = model,
                checked = { it.repo?.id == selected?.id },
                sectionTitle = { _, _ -> null },
                content = label,
            ) {
                @RequiresEdt
                override fun update(
                    value: Row,
                    index: Int,
                    selected: Boolean,
                    focused: Boolean,
                    foreground: Color,
                    weak: Color,
                ) {
                    label.text = value.name
                    label.foreground = foreground
                    label.icon = AllIcons.Nodes.Locked.takeIf { value.repo?.isPrivate == true }
                }
            },
            key = { it.repo?.id ?: it.name },
            mode = PickerPopup.Mode.Single,
            onPrimary = { changed(it.repo) },
            search = true,
            toolbar = listOf(retry, warning),
            status = status,
            maxWidth = 420,
            emptyText = KiloBundle.message("hosted.workspace.repository.noMatch"),
            searchPlaceholder = KiloBundle.message("hosted.workspace.repository.search"),
        )
        this.picker = picker
        return picker.create().also { popup = it }
    }

    @RequiresEdt
    private fun rows(query: String): List<Row> = buildList {
        val term = query.trim()
        val rows = catalog?.repositories.orEmpty()
        if (remote?.contains(term, ignoreCase = true) == true && rows.none { it.fullName.equals(remote, ignoreCase = true) }) {
            add(Row(remote))
        }
        rows.filter { it.fullName.contains(term, ignoreCase = true) }.forEach {
            add(Row(it.fullName, it.takeUnless { row -> row.fullName.equals(remote, ignoreCase = true) }))
        }
    }

    @RequiresEdt
    private fun status(): String = when {
        catalog == null -> "hosted.workspace.repositories.loading"
        catalog?.failure?.code == "hosted_workspace_repository_unsupported" -> "hosted.workspace.repository.unsupported"
        catalog?.failure?.code == "hosted_workspace_repository_access_denied" -> "hosted.workspace.repository.accessDenied"
        catalog?.failure != null -> "hosted.workspace.repositories.failed"
        catalog?.hasIntegration != true -> "hosted.workspace.repository.noIntegration"
        catalog?.partial == true -> null
        catalog?.repositories.isNullOrEmpty() -> "hosted.workspace.repository.empty"
        else -> null
    }?.let { KiloBundle.message(it) }.orEmpty()
}
