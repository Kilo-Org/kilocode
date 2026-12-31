package ai.kilocode.client.settings.integrations

import ai.kilocode.client.KiloNotifications
import ai.kilocode.client.agentManager.worktree.GithubIntegrationListener
import ai.kilocode.client.agentManager.worktree.setGithubIntegration
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.settings.base.BaseContentPanel
import ai.kilocode.client.settings.base.SettingsPanel
import ai.kilocode.client.settings.base.SettingsRow
import ai.kilocode.client.settings.base.SettingsToggle
import ai.kilocode.rpc.dto.AgentManagerMcpStatusDto
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.components.service
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.ui.components.ActionLink
import com.intellij.util.concurrency.annotations.RequiresEdt
import java.awt.datatransfer.StringSelection

/**
 * Integrations page. Every setting here is a local IDE preference, so the page renders immediately
 * and writes on toggle instead of going through [ai.kilocode.client.settings.base.BaseSettingsUi]'s
 * draft/apply flow, which would gate the UI on CLI readiness it does not need.
 */
internal class IntegrationsSettingsUi : SettingsPanel(), Disposable {
    private val app = service<KiloAppService>()
    private val github = SettingsToggle(KiloPluginSettings.getGithub()) { setGithubIntegration(it, "settings") }
    private val mcp = SettingsToggle(true) { submitMcp(it) }
    private val mcpCopy = ActionLink(KiloBundle.message("settings.integrations.mcp.config.copy")) { copyMcpConfig() }

    private var mcpPending = false
    private var mcpRunning = false
    private var mcpConfig: String? = null
    private var mcpBackend = true
    private var mcpGeneration = 0
    private var mcpPendingFetch = 0
    private var mcpDeferred: AgentManagerMcpStatusDto? = null
    private var mcpReconcileGeneration: Int? = null
    private var disposed = false

    init {
        val content = BaseContentPanel()
        content.section(
            KiloBundle.message("settings.integrations.github.title"),
            KiloBundle.message("settings.integrations.github.description"),
        ).row(
            SettingsRow(
                KiloBundle.message("settings.integrations.github.enabled.title"),
                KiloBundle.message("settings.integrations.github.enabled.description"),
                github,
            ),
        )
        content.section(
            KiloBundle.message("settings.integrations.mcp.title"),
            KiloBundle.message("settings.integrations.mcp.description"),
        ).row(
            SettingsRow(
                KiloBundle.message("settings.integrations.mcp.enabled.title"),
                KiloBundle.message("settings.integrations.mcp.enabled.description"),
                mcp,
            ),
        ).row(
            SettingsRow(
                KiloBundle.message("settings.integrations.mcp.config.title"),
                KiloBundle.message("settings.integrations.mcp.config.description"),
                mcpCopy,
            ),
        )
        setContent(content)
        syncMcpLink()
        val generation = beginMcpFetch()
        app.agentManagerMcpStatusAsync { status ->
            ApplicationManager.getApplication().invokeLater({
                if (!disposed) refreshMcp(status, generation)
            }, ModalityState.any())
        }
        // The gh banner can turn the integration off while this page is open.
        ApplicationManager.getApplication().messageBus.connect(this)
            .subscribe(GithubIntegrationListener.TOPIC, GithubIntegrationListener { sync() })
    }

    @RequiresEdt
    fun sync() {
        val value = KiloPluginSettings.getGithub()
        if (github.isSelected != value) github.isSelected = value
        if (!mcpPending) {
            if (mcp.isSelected != mcpBackend) mcp.isSelected = mcpBackend
            syncMcpLink()
        }
    }

    private fun beginMcpFetch(): Int = ++mcpGeneration

    @RequiresEdt
    private fun refreshMcp(status: AgentManagerMcpStatusDto?, generation: Int = mcpGeneration) {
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
        mcpBackend = enabled
        mcp.isSelected = enabled
        syncMcpLink()
    }

    @RequiresEdt
    private fun submitMcp(enabled: Boolean) {
        if (mcpPending || disposed) {
            mcp.isSelected = mcpBackend
            return
        }
        val previous = mcpBackend
        mcpPendingFetch = mcpGeneration
        mcpGeneration++
        mcpDeferred = null
        mcpReconcileGeneration = null
        mcpPending = true
        mcp.isEnabled = false
        syncMcpLink()
        app.setAgentManagerMcpAsync(enabled) { status ->
            ApplicationManager.getApplication().invokeLater({
                if (disposed) return@invokeLater
                if (status == null) {
                    KiloNotifications.error(
                        KiloBundle.message("settings.integrations.mcp.failed.title"),
                        KiloBundle.message("settings.integrations.mcp.failed.content"),
                    )
                }
                finishMcp(status, previous)
            }, ModalityState.any())
        }
    }

    @RequiresEdt
    private fun finishMcp(status: AgentManagerMcpStatusDto?, previous: Boolean) {
        mcpPending = false
        mcp.isEnabled = true
        if (status != null) {
            mcpDeferred = null
            mcpReconcileGeneration = null
            mcpRunning = status.running && status.enabled
            mcpConfig = status.config
            mcpBackend = status.enabled
            mcp.isSelected = status.enabled
        } else {
            val deferred = mcpDeferred
            mcpDeferred = null
            if (deferred != null) {
                mcpReconcileGeneration = null
                applyMcpStatus(deferred)
                return
            }
            mcpReconcileGeneration = mcpPendingFetch
            mcpBackend = previous
            mcp.isSelected = previous
        }
        syncMcpLink()
    }

    private fun syncMcpLink() {
        mcpCopy.isEnabled = !mcpPending && mcpRunning && mcp.isSelected
    }

    private fun copyMcpConfig() {
        val config = mcpConfig
        if (config == null || !mcpRunning) {
            KiloNotifications.warning(
                null,
                KiloBundle.message("settings.integrations.mcp.config.unavailable.title"),
                KiloBundle.message("settings.integrations.mcp.config.unavailable.content"),
            )
            return
        }
        CopyPasteManager.getInstance().setContents(StringSelection(config))
    }

    override fun dispose() {
        disposed = true
    }
}
