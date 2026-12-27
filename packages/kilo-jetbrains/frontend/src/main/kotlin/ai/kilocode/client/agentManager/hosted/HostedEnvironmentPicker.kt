package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.app.HostedScope
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.hoverTextButton
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentSelectionDto
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.ui.ComboBox
import com.intellij.ui.SimpleListCellRenderer
import com.intellij.ui.components.JBLabel
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.components.BorderLayoutPanel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import javax.swing.DefaultComboBoxModel
import javax.swing.JComponent

internal class HostedEnvironmentPicker @RequiresEdt constructor(
    private val current: () -> HostedWorkspaceEnvironmentRequestDto?,
    private val load: suspend (HostedWorkspaceEnvironmentRequestDto) -> HostedWorkspaceEnvironmentPageDto,
    private val saved: suspend (HostedWorkspaceEnvironmentRequestDto) -> HostedEnvironmentPreference?,
    private val jobs: CoroutineScope,
    private val ui: (() -> Unit) -> Unit,
    private val changed: () -> Unit,
    private val draft: HostedWorkspaceEnvironmentSelectionDto?,
    private val draftScope: HostedScope?,
) {
    private object None
    private object Loading
    private object Failed

    private data class Key(val account: String, val organizationID: String?, val primaryRepo: String)

    private var scope: HostedWorkspaceEnvironmentRequestDto? = null
    private var pending: Job? = null
    private var generation = 0
    private var loading = false
    private var loaded = false
    private var failure: HostedFailureDto? = null
    private var blocked = false
    private var updating = false
    private val rows = mutableListOf<HostedWorkspaceEnvironmentDto>()
    private val choices = mutableMapOf<Key, String?>()
    val combo = ComboBox<Any>(arrayOf(Loading)).apply {
        renderer = SimpleListCellRenderer.create("") {
            when (it) {
                None -> KiloBundle.message("hosted.workspace.dialog.environment.none")
                Loading -> KiloBundle.message("hosted.workspace.dialog.environment.loading")
                Failed -> failureMessage ?: KiloBundle.message("hosted.workspace.environments.failed")
                is HostedWorkspaceEnvironmentDto -> it.name
                else -> ""
            }
        }
        isEnabled = false
        accessibleContext.accessibleName = KiloBundle.message("hosted.workspace.dialog.environment")
        addActionListener {
            if (updating || blocked) return@addActionListener
            val key = keyOf(scope) ?: return@addActionListener
            val item = selectedItem
            when {
                item === None -> {
                    choices[key] = null
                    changed()
                }
                item is HostedWorkspaceEnvironmentDto && item in rows -> {
                    choices[key] = item.id
                    changed()
                }
                item !== Loading && item !== Failed -> render()
            }
        }
    }
    private val status = JBLabel().apply { isVisible = false }
    private val retry = hoverTextButton(KiloBundle.message("common.retry")) { retry() }
    private val row = BorderLayoutPanel(UiStyle.Gap.pad(), 0).addToCenter(combo).addToRight(retry).apply {
        isVisible = false
    }
    val input: JComponent = row
    val message: JComponent = status

    val applicable: Boolean
        @RequiresEdt get() = scope != null

    val busy: Boolean
        @RequiresEdt get() = loading

    val failed: Boolean
        @RequiresEdt get() = failure != null

    val failureMessage: String?
        @RequiresEdt get() = failure?.let {
            KiloBundle.message(
                if (it.code == UNSUPPORTED) "hosted.workspace.environments.unsupported"
                else "hosted.workspace.environments.failed",
            )
        }

    val invalid: Boolean
        @RequiresEdt get() {
            val item = combo.selectedItem ?: return false
            if (item === None || item === Loading || item === Failed) return false
            return item !is HostedWorkspaceEnvironmentDto || item !in rows
        }

    @RequiresEdt
    fun checkScope(): Boolean {
        val now = current()
        if (now == scope) return true
        generation++
        pending?.cancel()
        pending = null
        scope = now
        rows.clear()
        loading = false
        loaded = false
        failure = null
        if (now == null) {
            render()
            changed()
        } else start(now)
        return false
    }

    @RequiresEdt
    fun established(): Boolean = scope == null || !loading && failure == null && loaded

    @RequiresEdt
    fun selection(): HostedWorkspaceEnvironmentSelectionDto? {
        if (blocked || scope == null || failure != null || !loaded) return null
        val item = combo.selectedItem as? HostedWorkspaceEnvironmentDto ?: return null
        if (item !in rows) return null
        return HostedWorkspaceEnvironmentSelectionDto(item.id, item.configurationRevision)
    }

    @RequiresEdt
    fun setBlocked(value: Boolean): Boolean {
        if (blocked == value) return false
        blocked = value
        val before = combo.selectedItem
        render()
        return combo.selectedItem !== before
    }

    @RequiresEdt
    fun retry() {
        val now = current() ?: return
        if (!checkScope()) return
        generation++
        pending?.cancel()
        pending = null
        start(now)
    }

    @RequiresEdt
    fun retryIfFailed() {
        if (failure != null && pending == null) retry()
    }

    /** Reloads an empty or retryable catalog, for example after returning from environment management. */
    @RequiresEdt
    fun refreshIfEmpty() {
        if (loading || pending != null) return
        if (failure != null && !failure.retryable) return
        if (failure == null && loaded && rows.isNotEmpty()) return
        retry()
    }

    @RequiresEdt
    private fun start(request: HostedWorkspaceEnvironmentRequestDto) {
        val key = Key(request.account, request.organizationID, request.primaryRepo)
        val run = generation
        loading = true
        loaded = false
        failure = null
        rows.clear()
        val known = choices.containsKey(key)
        val previous = choices[key]
        val owned = draftScope != null && draftScope.account == request.account &&
            draftScope.organizationID == request.organizationID
        val drafted = draft?.id
        render()
        changed()
        pending = jobs.launch {
            val preferred = if (known) {
                previous
            } else if (owned) {
                drafted
            } else {
                val preference = try {
                    saved(request)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    log.warn("Cloud environment preference load failed", e)
                    null
                }
                preference?.environment?.id
            }
            val pages = mutableListOf<HostedWorkspaceEnvironmentDto>()
            var page: Int? = null
            var reason: HostedFailureDto? = null
            while (true) {
                val result = try {
                    load(request.copy(page = page))
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    HostedWorkspaceEnvironmentPageDto(
                        failure = HostedFailureDto(
                            "unavailable",
                            KiloBundle.message("hosted.workspace.environments.failed"),
                            retryable = true,
                        ),
                    )
                }
                if (result.failure != null) {
                    reason = result.failure
                    break
                }
                pages += result.environments
                val next = result.nextPage ?: break
                if (next <= (page ?: 1) || next > 100) {
                    reason = HostedFailureDto("invalid_response", "", retryable = true)
                    break
                }
                page = next
            }
            ui {
                if (run != generation || !checkScope()) return@ui
                pending = null
                loading = false
                if (reason != null) {
                    loaded = false
                    failure = reason
                    rows.clear()
                } else if (pages.map { it.id }.distinct().size != pages.size) {
                    loaded = false
                    failure = HostedFailureDto("invalid_response", "", retryable = true)
                    rows.clear()
                } else {
                    loaded = true
                    rows += pages
                    val matched = preferred?.takeIf { id -> rows.any { it.id == id } }
                    choices[key] = matched
                }
                render()
                changed()
            }
        }
    }

    @RequiresEdt
    private fun render() {
        val active = scope
        val key = keyOf(active)
        val items: List<Any> = when {
            active == null -> listOf(None)
            loading -> listOf(Loading)
            failure != null -> listOf(Failed)
            else -> listOf(None) + rows
        }
        updating = true
        try {
            val model = combo.model
            val same = model.size == items.size && items.indices.all { model.getElementAt(it) == items[it] }
            if (!same) combo.model = DefaultComboBoxModel(items.toTypedArray())
            val target: Any = when {
                active == null -> None
                loading -> Loading
                failure != null -> Failed
                blocked -> None
                else -> rows.find { it.id == key?.let(choices::get) } ?: None
            }
            if (combo.selectedItem !== target) combo.selectedItem = target
            combo.isEnabled = active != null && loaded && failure == null && !loading && !blocked
        } finally {
            updating = false
        }
        input.isVisible = active != null
        val text = when {
            active == null -> null
            failure != null -> failureMessage
            else -> null
        }
        status.text = text.orEmpty()
        status.isVisible = text != null
        retry.isVisible = active != null && failure?.retryable == true && pending == null
    }

    private fun keyOf(request: HostedWorkspaceEnvironmentRequestDto?): Key? =
        request?.let { Key(it.account, it.organizationID, it.primaryRepo) }

    private companion object {
        const val UNSUPPORTED = "hosted_workspace_environment_unsupported"
        val log = logger<HostedEnvironmentPicker>()
    }
}
