package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.ui.picker.PickerListRenderer
import ai.kilocode.client.ui.picker.PickerPopup
import ai.kilocode.rpc.dto.HostedPersonalRepositoryListDto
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
    private val changed: (HostedWorkspaceRepositoryDto) -> Unit,
    private val reload: () -> Unit,
) {
    private var catalog: HostedPersonalRepositoryListDto? = null
    private var selected: HostedWorkspaceRepositoryDto? = null
    private var popup: JBPopup? = null
    private var picker: PickerPopup<HostedWorkspaceRepositoryDto>? = null
    private var retry: JButton? = null
    private var warning: JBLabel? = null

    val button = JButton().apply {
        horizontalAlignment = SwingConstants.LEADING
        horizontalTextPosition = SwingConstants.LEADING
        accessibleContext.accessibleName = KiloBundle.message("hosted.workspace.dialog.repository")
        addActionListener {
            if (popup?.isVisible != true) {
                createPopup()
                picker?.show()
            }
        }
    }

    @RequiresEdt
    fun update(enabled: Boolean, value: HostedWorkspaceRepositoryDto?, list: HostedPersonalRepositoryListDto?) {
        selected = value
        catalog = list
        button.text = value?.fullName ?: remote ?: KiloBundle.message("hosted.workspace.repository.choose")
        button.icon = AllIcons.General.ChevronDown.takeIf { enabled }
        button.isEnabled = enabled
        if (!enabled) close()
        if (popup?.isVisible != true) return
        retry?.isVisible = catalog?.failure?.retryable == true
        warning?.isVisible = catalog?.partial == true
        picker?.refresh(message = message())
    }

    @RequiresEdt
    fun close() {
        popup?.cancel()
        popup = null
        picker = null
        retry = null
        warning = null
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
        val picker = PickerPopup(
            anchor = button,
            placement = PickerPopup.Placement.BELOW,
            rows = ::rows,
            model = model,
            renderer = object : PickerListRenderer<HostedWorkspaceRepositoryDto>(
                model = model,
                checked = { it.id == selected?.id || selected == null && it.fullName.equals(remote, ignoreCase = true) },
                sectionTitle = { _, _ -> null },
                content = label,
            ) {
                @RequiresEdt
                override fun update(
                    value: HostedWorkspaceRepositoryDto,
                    index: Int,
                    selected: Boolean,
                    focused: Boolean,
                    foreground: Color,
                    weak: Color,
                ) {
                    label.text = value.fullName
                    label.foreground = foreground
                    label.icon = AllIcons.Nodes.Locked.takeIf { value.isPrivate }
                }
            },
            key = { it.id },
            mode = PickerPopup.Mode.Single,
            onPrimary = changed,
            search = true,
            toolbar = listOf(retry, warning),
            maxWidth = 420,
            emptyText = message(),
            searchPlaceholder = KiloBundle.message("hosted.workspace.repository.search"),
        )
        this.picker = picker
        return picker.create().also { popup = it }
    }

    @RequiresEdt
    private fun rows(query: String): List<HostedWorkspaceRepositoryDto> = catalog?.repositories.orEmpty()
        .filter { it.fullName.contains(query.trim(), ignoreCase = true) }

    @RequiresEdt
    private fun message(): String = KiloBundle.message(when {
        catalog == null -> "hosted.workspace.repositories.loading"
        catalog?.failure?.code == "hosted_workspace_repository_unsupported" -> "hosted.workspace.repository.unsupported"
        catalog?.failure != null -> "hosted.workspace.repositories.failed"
        catalog?.hasIntegration != true -> "hosted.workspace.repository.noIntegration"
        catalog?.partial == true -> "hosted.workspace.repository.partial"
        catalog?.repositories.isNullOrEmpty() -> "hosted.workspace.repository.empty"
        else -> "hosted.workspace.repository.noMatch"
    })
}
