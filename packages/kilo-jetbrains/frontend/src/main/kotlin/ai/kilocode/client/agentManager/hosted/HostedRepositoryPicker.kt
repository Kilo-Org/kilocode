package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.ui.hoverTextButton
import ai.kilocode.client.ui.picker.PickerListRenderer
import ai.kilocode.client.ui.picker.PickerPopup
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import com.intellij.ui.CollectionListModel
import com.intellij.ui.components.JBLabel
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import java.awt.Color
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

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
    private var restorePending: HostedRepositorySelection? = null
    private var locked = false
    private val consumed = mutableSetOf<HostedWorkspaceRepositoryRequestDto>()
    private val status = JBLabel()
    private val reset = hoverTextButton(KiloBundle.message("hosted.workspace.repositories.reset")) { clear() }
    private val more = hoverTextButton(KiloBundle.message("hosted.workspace.repositories.more")) {
        if (checkScope()) request(next)
    }
    val component = HostedRepositoryBadges(::popup).apply { isVisible = false }

    val blocked: Boolean
        @RequiresEdt get() = selected.isNotEmpty() && integration == null

    val hasSelection: Boolean
        @RequiresEdt get() = selected.isNotEmpty()

    val visible: Boolean
        @RequiresEdt get() = scope != null && !locked

    @RequiresEdt
    private fun popup(): PickerPopup<HostedWorkspaceRepositoryDto> {
        val data = CollectionListModel<HostedWorkspaceRepositoryDto>()
        val label = JBLabel()
        val hint = JBLabel().apply {
            border = JBUI.Borders.emptyLeft(JBUI.CurrentTheme.ActionsList.elementIconGap())
        }
        return PickerPopup(
            anchor = component,
            placement = PickerPopup.Placement.BELOW,
            rows = ::matches,
            model = data,
            renderer = object : PickerListRenderer<HostedWorkspaceRepositoryDto>(
                model = data,
                checked = { it.id in selected },
                sectionTitle = { _, _ -> null },
                content = label,
                trailing = hint,
            ) {
                @RequiresEdt
                override fun update(
                    value: HostedWorkspaceRepositoryDto, index: Int, selected: Boolean,
                    focused: Boolean, foreground: Color, weak: Color,
                ) {
                    label.text = value.fullName
                    label.foreground = if (value.id in this@HostedRepositoryPicker.selected || canAdd()) foreground else weak
                    hint.text = KiloBundle.message("hosted.workspace.repositories.public").takeUnless { value.isPrivate }.orEmpty()
                    hint.foreground = weak
                    hint.isVisible = !value.isPrivate
                }
            },
            key = { it.id },
            mode = PickerPopup.Mode.Multi,
            onPrimary = ::toggle,
            search = true,
            toolbar = listOf(reset, more),
            status = status,
            maxWidth = HostedRepositoryBadges.PICKER_WIDTH,
            emptyText = KiloBundle.message("hosted.workspace.repositories.noMatch"),
            searchPlaceholder = KiloBundle.message("hosted.workspace.repositories.search"),
        )
    }

    @RequiresEdt
    private fun matches(query: String) = (rows.values + selected.values).distinctBy { it.id }
        .distinctBy { it.fullName.lowercase() }
        .filter { it.fullName.contains(query.trim(), ignoreCase = true) }

    @RequiresEdt
    private fun canAdd() = !locked && selected.size < LIMIT && integration != null

    @RequiresEdt
    private fun toggle(repo: HostedWorkspaceRepositoryDto) {
        if (locked || !checkScope() || repo.fullName.equals(scope?.primaryRepo, ignoreCase = true)) return
        scope?.let(consumed::add)
        restorePending = null
        if (selected.remove(repo.id) != null) {
            if (selected.isEmpty() && restoredPin != null) {
                restoredPin = null
                if (integration == null && pending == null) request(null)
            }
        } else {
            if (!canAdd() || repo.id !in rows || selected.values.any { it.fullName.equals(repo.fullName, true) }) return
            selected[repo.id] = repo
        }
        syncSelection()
    }

    @RequiresEdt
    fun checkScope(): Boolean {
        val now = current()
        if (now == scope) return true
        val restore = draft?.takeIf { generation == 0 && it.scope == now }
        component.close()
        generation++
        pending?.cancel()
        pending = null
        scope = now
        integration = null
        restoredPin = restore?.integrationID
        next = null
        failure = null
        restorePending = null
        rows.clear()
        selected.clear()
        restore?.repositories?.filterNot { it.fullName.equals(now?.primaryRepo, ignoreCase = true) }
            ?.forEach { selected[it.id] = it }
        syncVisible()
        if (now != null) request(null)
        syncSelection()
        return false
    }

    @RequiresEdt
    fun setLocked(value: Boolean) {
        if (locked == value) return
        locked = value
        if (value) {
            component.close()
            restorePending = null
            scope?.let(consumed::add)
            val had = selected.isNotEmpty()
            selected.clear()
            syncVisible()
            if (had) syncSelection() else render()
        } else {
            syncVisible()
            render()
        }
    }

    @RequiresEdt
    fun selection(): HostedRepositorySelection? {
        if (locked) return null
        val scope = scope ?: return null
        val pin = integration ?: return null
        if (selected.isEmpty()) return null
        return HostedRepositorySelection(scope, pin, selected.values.toList())
    }

    @RequiresEdt
    fun retry() {
        if (!checkScope() || scope == null) return
        generation++
        pending?.cancel()
        pending = null
        request(null)
    }

    @RequiresEdt
    fun retryIfFailed() {
        if (failure != null && pending == null) retry()
    }

    @RequiresEdt
    fun restoring(): Boolean = restorePending != null || restoredPin != null && pending != null

    @RequiresEdt
    fun restore(saved: HostedRepositorySelection?) {
        if (locked) return
        val now = current() ?: return
        if (saved == null || saved.scope != now || now in consumed) return
        if (selected.isNotEmpty() || restoredPin != null) return
        val repos = saved.repositories.filterNot { it.fullName.equals(now.primaryRepo, ignoreCase = true) }
        val pin = saved.integrationID.takeIf { it.isNotBlank() } ?: return
        if (repos.isEmpty()) return
        consumed.add(now)
        restorePending = null
        if (pending != null) {
            restorePending = saved
            return
        }
        applyRestore(saved, now)
    }

    @RequiresEdt
    private fun applyRestore(saved: HostedRepositorySelection, now: HostedWorkspaceRepositoryRequestDto) {
        val repos = saved.repositories.filterNot { it.fullName.equals(now.primaryRepo, ignoreCase = true) }
        val pin = saved.integrationID
        if (integration == pin) {
            repos.forEach { selected[it.id] = it }
            syncSelection()
            return
        }
        generation++
        pending?.cancel()
        pending = null
        integration = null
        restoredPin = pin
        next = null
        failure = null
        rows.clear()
        selected.clear()
        repos.forEach { selected[it.id] = it }
        request(null)
        syncSelection()
    }

    @RequiresEdt
    private fun clear() {
        if (locked || !checkScope()) return
        scope?.let(consumed::add)
        if (selected.isEmpty()) return
        restorePending = null
        selected.clear()
        if (restoredPin != null) {
            restoredPin = null
            if (integration == null && pending == null) request(null)
        }
        syncSelection()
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
                restorePending?.let {
                    restorePending = null
                    if (it.scope == scope && selected.isEmpty() && restoredPin == null) applyRestore(it, scope)
                }
                render()
                changed()
            }
        }
        render()
        changed()
    }

    @RequiresEdt
    private fun syncVisible() {
        component.isVisible = scope != null && !locked
        component.isEnabled = component.isVisible
    }

    @RequiresEdt
    private fun syncSelection() {
        component.update(selected.values.map { it.fullName })
        render()
        changed()
    }

    @RequiresEdt
    private fun render() {
        val key = when {
            pending != null -> "loading"
            failure?.code == "hosted_workspace_repository_unsupported" -> "unsupported"
            failure?.code == "hosted_workspace_repository_access_denied" -> "noAccess"
            failure != null -> "failed"
            selected.size >= LIMIT -> "limit"
            rows.isEmpty() && next == null -> "empty"
            else -> null
        }
        status.text = key?.let { KiloBundle.message("hosted.workspace.repositories.$it") }.orEmpty()
        status.isVisible = status.text.isNotEmpty()
        val label = KiloBundle.message(if (failure != null) "common.retry" else "hosted.workspace.repositories.more")
        more.text = label
        more.toolTipText = label
        more.accessibleContext.accessibleName = label
        more.isVisible = pending == null && (failure?.retryable == true || failure == null && next != null)
        reset.isVisible = selected.isNotEmpty()
        component.refresh(if (rows.isEmpty() && key != null) status.text else KiloBundle.message("hosted.workspace.repositories.noMatch"))
    }

    private companion object {
        const val LIMIT = 5
    }
}
