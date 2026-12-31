package ai.kilocode.client.settings

import ai.kilocode.client.KiloNotifications
import ai.kilocode.client.agentManager.worktree.WorktreeDiagnosticsAction
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.settings.base.SettingsRow
import ai.kilocode.client.settings.base.SettingsRows
import ai.kilocode.client.settings.base.SettingsToggle
import ai.kilocode.client.settings.base.SettingsPanel
import ai.kilocode.rpc.dto.AgentManagerMcpStatusDto
import ai.kilocode.rpc.dto.PolicyDto
import ai.kilocode.log.LogConfig
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.ui.ComboBox
import com.intellij.platform.ide.productMode.IdeProductMode
import com.intellij.ui.TitledSeparator
import com.intellij.ui.components.ActionLink
import com.intellij.ui.components.JBTextField
import com.intellij.util.concurrency.annotations.RequiresEdt
import java.awt.datatransfer.StringSelection
import javax.swing.DefaultComboBoxModel

internal class AdvancedSettingsUi(telemetryEnabled: Boolean?, mcpEnabled: Boolean = false) : SettingsPanel() {
    data class Values(
        val level: LogConfig.LogLevel,
        val mode: LogConfig.ContentMode,
        val preview: Int,
        val indexWorktrees: Boolean,
        val telemetry: Boolean,
        val mcp: Boolean,
    )

    private val level = ComboBox(DefaultComboBoxModel(LogConfig.LogLevel.all.toTypedArray()))
    private val mode = ComboBox(DefaultComboBoxModel(LogConfig.ContentMode.all.toTypedArray()))
    private val preview = JBTextField().apply { columns = 6 }

    /** Set once the user flips the toggle, so a late backend fetch cannot overwrite their choice. */
    private var touched = false
    private var telemetryTouched = false
    private var telemetryPending = false
    private var mcpTouched = false
    private var mcpPending = false
    private var mcpRunning = false
    private var mcpConfig: String? = null
    private var mcpGeneration = 0
    private var mcpPendingFetch = 0
    private var mcpDeferred: AgentManagerMcpStatusDto? = null
    private var mcpReconcileGeneration: Int? = null
    private val indexWorktrees = SettingsToggle { touched = true }
    private val telemetry = SettingsToggle(telemetryEnabled == true) { telemetryTouched = true }
    private val mcp = SettingsToggle(mcpEnabled) {
        mcpTouched = true
        syncMcpLink()
    }
    private val mcpCopy = ActionLink(KiloBundle.message("settings.advanced.mcp.config.copy")) { copyMcpConfig() }

    private var saved = current().copy(telemetry = telemetryEnabled == true, mcp = mcpEnabled)

    init {
        resetForm()
        refreshTelemetry(telemetryEnabled)
        syncMcpLink()

        val rows = SettingsRows().apply {
            row(TitledSeparator(KiloBundle.message("settings.advanced.telemetry.title")))
            row(SettingsRow(
                KiloBundle.message("settings.advanced.telemetry.enabled.title"),
                KiloBundle.message("settings.advanced.telemetry.enabled.description"),
                telemetry,
            ))
            row(TitledSeparator(KiloBundle.message("settings.advanced.logging.title")))
            row(SettingsRow(
                KiloBundle.message("logs.configuration.level.title"),
                KiloBundle.message("logs.configuration.level.description"),
                level,
            ))
            row(SettingsRow(
                KiloBundle.message("logs.configuration.preview.title"),
                KiloBundle.message("logs.configuration.preview.description"),
                mode,
            ))
            row(SettingsRow(
                KiloBundle.message("logs.configuration.previewSize.title"),
                KiloBundle.message("logs.configuration.previewSize.description", LogConfig.MIN_PREVIEW, LogConfig.MAX_PREVIEW),
                preview,
            ))
            logRows().forEach(::row)
            row(TitledSeparator(KiloBundle.message("settings.advanced.mcp.title")))
            row(SettingsRow(
                KiloBundle.message("settings.advanced.mcp.enabled.title"),
                KiloBundle.message("settings.advanced.mcp.enabled.description"),
                mcp,
            ))
            row(SettingsRow(
                KiloBundle.message("settings.advanced.mcp.config.title"),
                KiloBundle.message("settings.advanced.mcp.config.description"),
                mcpCopy,
            ))
            row(TitledSeparator(KiloBundle.message("settings.advanced.indexing.title")))
            row(SettingsRow(
                KiloBundle.message("settings.advanced.indexWorktrees.title"),
                KiloBundle.message("settings.advanced.indexWorktrees.description"),
                indexWorktrees,
            ))
        }
        setContent(rows)
    }

    fun modified(): Boolean {
        if (level.selectedItem != saved.level) return true
        if (mode.selectedItem != saved.mode) return true
        if (indexWorktrees.isSelected != saved.indexWorktrees) return true
        if (telemetry.isSelected != saved.telemetry) return true
        if (mcp.isSelected != saved.mcp) return true
        return preview.text.trim() != saved.preview.toString()
    }

    fun error(): String? {
        val value = count() ?: return KiloBundle.message("logs.configuration.previewSize.invalid")
        if (value !in LogConfig.MIN_PREVIEW..LogConfig.MAX_PREVIEW) {
            return KiloBundle.message("logs.configuration.previewSize.outOfRange", LogConfig.MIN_PREVIEW, LogConfig.MAX_PREVIEW)
        }
        return null
    }

    fun resetForm() {
        level.selectedItem = saved.level
        mode.selectedItem = saved.mode
        preview.text = saved.preview.toString()
        indexWorktrees.isSelected = saved.indexWorktrees
        telemetry.isSelected = saved.telemetry
        mcp.isSelected = saved.mcp
        touched = false
        telemetryTouched = false
        mcpTouched = false
        syncMcpLink()
    }

    fun sync() {
        saved = value()
        resetForm()
    }

    fun value(): Values = Values(
        level = level.selectedItem as LogConfig.LogLevel,
        mode = mode.selectedItem as LogConfig.ContentMode,
        preview = count() ?: saved.preview,
        indexWorktrees = indexWorktrees.isSelected,
        telemetry = telemetry.isSelected,
        mcp = mcp.isSelected,
    )

    /** The index-worktrees value as of the last [sync] (or the initial fetch via [refreshIndexWorktrees]). */
    fun savedIndexWorktrees(): Boolean = saved.indexWorktrees

    /** The telemetry value as of the last [sync]. */
    fun savedTelemetry(): Boolean = saved.telemetry

    /** The MCP server enabled value as of the last [sync] (or the initial fetch). */
    fun savedMcp(): Boolean = saved.mcp

    /** Records the start of an asynchronous MCP status fetch. */
    fun beginMcpFetch(): Int = ++mcpGeneration

    /**
     * Populate the toggle and client config link from the backend MCP server status. Results from an
     * older fetch generation or arriving while an apply is in flight are ignored.
     */
    @RequiresEdt
    fun refreshMcp(status: AgentManagerMcpStatusDto?, generation: Int = mcpGeneration) {
        if (mcpPending) {
            if (generation == mcpPendingFetch && status != null) mcpDeferred = status
            return
        }
        if (generation != mcpGeneration) {
            if (generation != mcpReconcileGeneration) return
            mcpReconcileGeneration = null
        } else {
            mcpReconcileGeneration = null
        }
        applyMcpStatus(status)
    }

    private fun applyMcpStatus(status: AgentManagerMcpStatusDto?) {
        val enabled = status?.enabled == true
        mcpRunning = status?.running == true && enabled
        mcpConfig = status?.config
        saved = saved.copy(mcp = enabled)
        if (!mcpTouched) mcp.isSelected = enabled
        syncMcpLink()
    }

    /** Keep the submitted toggle visible and prevent more edits until the backend responds. */
    @RequiresEdt
    fun markMcpPending() {
        mcpPendingFetch = mcpGeneration
        mcpGeneration++
        mcpDeferred = null
        mcpReconcileGeneration = null
        mcpPending = true
        mcp.isEnabled = false
        syncMcpLink()
    }

    /** Reconcile the toggle with the backend result, reverting to [previous] on failure. */
    @RequiresEdt
    fun finishMcp(status: AgentManagerMcpStatusDto?, previous: Boolean) {
        mcpPending = false
        mcp.isEnabled = true
        mcpTouched = false
        if (status != null) {
            mcpDeferred = null
            mcpReconcileGeneration = null
            mcpRunning = status.running && status.enabled
            mcpConfig = status.config
            val enabled = status.enabled
            saved = saved.copy(mcp = enabled)
            mcp.isSelected = enabled
        } else {
            val deferred = mcpDeferred
            mcpDeferred = null
            if (deferred != null) {
                mcpReconcileGeneration = null
                applyMcpStatus(deferred)
                return
            }
            mcpReconcileGeneration = mcpPendingFetch
            saved = saved.copy(mcp = previous)
            mcp.isSelected = previous
        }
        syncMcpLink()
    }

    /**
     * Populates the toggle with the value fetched asynchronously from the backend. The fetch is a
     * no-op once the user has flipped the toggle: in split mode the RPC can land after they acted,
     * and overwriting then would silently discard their choice and clear [modified].
     */
    @RequiresEdt
    fun refreshIndexWorktrees(value: Boolean) {
        if (touched) return
        saved = saved.copy(indexWorktrees = value)
        indexWorktrees.isSelected = value
    }

    /** Keep the submitted value visible and prevent more edits until the CLI responds. */
    @RequiresEdt
    fun markTelemetryPending() {
        telemetryPending = true
        telemetry.isEnabled = false
    }

    /** Refresh consent from the backend without discarding a choice or an in-flight write. */
    @RequiresEdt
    fun refreshTelemetry(value: Boolean?, policy: PolicyDto = PolicyDto()) {
        top.restriction(policy, KiloBundle.message("policy.telemetry").takeIf { policy.disableTelemetry })
        if (telemetryPending) return
        if (!policy.telemetry) {
            telemetry.isEnabled = false
            telemetry.isSelected = false
            telemetryTouched = false
            saved = saved.copy(telemetry = false)
            return
        }
        telemetry.isEnabled = value != null
        if (value == null) {
            telemetry.isSelected = saved.telemetry
            telemetryTouched = false
            return
        }
        if (telemetryTouched) return
        saved = saved.copy(telemetry = value)
        telemetry.isSelected = value
    }

    /** Reconcile the switch even when the effective level differs from the requested preference. */
    @RequiresEdt
    fun finishTelemetry(value: Boolean?, previous: Boolean, policy: PolicyDto) {
        telemetryPending = false
        saved = saved.copy(telemetry = value ?: previous)
        telemetryTouched = false
        telemetry.isSelected = saved.telemetry
        refreshTelemetry(value, policy)
    }

    private fun current(): Values = Values(
        LogConfig.level(),
        LogConfig.contentMode(),
        LogConfig.previewMax(),
        indexWorktrees = false,
        telemetry = false,
        mcp = false,
    )

    private fun count(): Int? = preview.text.trim().toIntOrNull()

    private fun syncMcpLink() {
        mcpCopy.isEnabled = !mcpPending && mcpRunning && mcp.isSelected
    }

    private fun copyMcpConfig() {
        val config = mcpConfig
        if (config == null || !mcpRunning) {
            KiloNotifications.warning(
                null,
                KiloBundle.message("settings.advanced.mcp.config.unavailable.title"),
                KiloBundle.message("settings.advanced.mcp.config.unavailable.content"),
            )
            return
        }
        CopyPasteManager.getInstance().setContents(StringSelection(config))
    }

    /** Worktree health in one paste-able block, rather than inferred from the log. */
    private fun diagnosticsRow(): SettingsRow = SettingsRow(
        KiloBundle.message("worktree.diagnostics.title"),
        KiloBundle.message("worktree.diagnostics.description"),
        ActionLink(KiloBundle.message("worktree.diagnostics.copy")) { WorktreeDiagnosticsAction.copy() },
    )

    // In monolith mode one reveal opens the shared log; in split mode the client log is revealed
    // locally and the remote backend log is downloaded.
    private fun logRows(): List<SettingsRow> {
        if (IdeProductMode.isMonolith) {
            return listOf(
                SettingsRow(
                    KiloBundle.message("settings.advanced.logs.title"),
                    KiloBundle.message("settings.advanced.logs.description"),
                    ActionLink(AdvancedLogActions.revealLabel()) { AdvancedLogActions.reveal() },
                ),
                diagnosticsRow(),
            )
        }
        return listOf(
            diagnosticsRow(),
            SettingsRow(
                KiloBundle.message("settings.advanced.logs.client.title"),
                KiloBundle.message("settings.advanced.logs.client.description"),
                ActionLink(AdvancedLogActions.revealLabel()) { AdvancedLogActions.reveal() },
            ),
            SettingsRow(
                KiloBundle.message("settings.advanced.logs.backend.title"),
                KiloBundle.message("settings.advanced.logs.backend.description"),
                ActionLink(KiloBundle.message("settings.advanced.logs.backend.download")) {
                    AdvancedLogActions.downloadBackend(this)
                },
            ),
        )
    }
}
