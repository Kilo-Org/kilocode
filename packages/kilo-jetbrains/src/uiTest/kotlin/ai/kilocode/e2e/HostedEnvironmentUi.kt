package ai.kilocode.e2e

import com.intellij.driver.client.Driver
import com.intellij.driver.client.Remote
import com.intellij.driver.model.LockSemantics
import com.intellij.driver.model.OnDispatcher
import com.intellij.driver.sdk.ActionManager
import com.intellij.driver.sdk.AnAction
import com.intellij.driver.sdk.ui.components.UiComponent
import com.intellij.driver.sdk.ui.ui
import com.intellij.driver.sdk.ui.xQuery
import kotlin.time.Duration.Companion.seconds

@Remote("com.intellij.openapi.actionSystem.ActionGroup")
internal interface HostedActionGroup {
    fun getChildren(e: HostedAnActionEvent?): Array<AnAction>
}

@Remote("com.intellij.openapi.actionSystem.AnActionEvent")
internal interface HostedAnActionEvent

@Remote("javax.swing.JComboBox")
internal interface HostedCombo {
    fun getItemCount(): Int
    fun getItemAt(index: Int): HostedObject?
    fun getSelectedIndex(): Int
    fun setSelectedIndex(index: Int)
    fun isEnabled(): Boolean
}

@Remote("java.lang.Object")
internal interface HostedObject {
    override fun toString(): String
}

@Remote("javax.swing.AbstractButton")
internal interface HostedButton {
    fun doClick()
    fun isEnabled(): Boolean
    fun getText(): String?
}

@Remote("ai.kilocode.client.app.KiloHostedService", plugin = KILO_FRONTEND_MODULE)
internal interface HostedServiceRef {
    @Suppress("FunctionName")
    fun `canCreateWorkspace$frontend`(): Boolean
}

internal class HostedEnvironmentDialogPage(
    private val ide: KiloIdePage,
    private val watchdog: Watchdog,
    private val evidence: DriverEvidence,
) {
    fun combo(): UiComponent? = runCatching {
        ide.driver.ui.xx(xQuery { and(byType("javax.swing.JComboBox"), byAccessibleName(ENVIRONMENT_LABEL)) })
            .list()
            .firstOrNull { runCatching { it.component.isShowing() }.getOrDefault(false) }
    }.getOrNull()

    fun createButton(): UiComponent? = runCatching {
        ide.driver.ui.xx(xQuery {
            and(
                byType("javax.swing.JButton"),
                or(
                    byAccessibleName(CREATE_BUTTON),
                    byVisibleText(CREATE_BUTTON),
                    byText(CREATE_BUTTON),
                ),
            )
        }).list().firstOrNull { runCatching { it.component.isShowing() }.getOrDefault(false) }
    }.getOrNull()

    fun waitReady() {
        val service = ide.driver.service(HostedServiceRef::class, ide.project())
        watchdog.await("Cloud workspace creation is ready", timeout = 90.seconds) {
            ide.driver.withContext(OnDispatcher.EDT) { service.`canCreateWorkspace$frontend`() }
        }
    }

    fun open() {
        val manager = ide.driver.service(ActionManager::class)
        val action = watchdog.value("Kilo Agent Manager add action") { manager.getAction(ADD_ACTION) }
        val group = ide.driver.cast(action, HostedActionGroup::class)
        val children = ide.driver.withContext(OnDispatcher.EDT, LockSemantics.READ_ACTION) {
            group.getChildren(null).toList()
        }
        val texts = children.map { runCatching { it.getTemplateText() }.getOrNull().orEmpty() }
        evidence.state("hosted.open.actions", texts.joinToString(" | "))
        val cloud = children.firstOrNull { runCatching { it.getTemplateText() }.getOrNull().orEmpty().contains("Cloud", ignoreCase = true) }
            ?: error("Cloud action not found among: $texts")
        val panel = watchdog.value("Agent Manager panel", timeout = 60.seconds) { ide.showing(AgentManagerPage.AGENT_MANAGER_PANEL) }
        val callback = ide.driver.withContext(OnDispatcher.EDT, LockSemantics.READ_ACTION) {
            manager.tryToExecute(cloud, null, panel.component, ADD_ACTION, false)
        }
        if (runCatching { callback.isRejected() }.getOrDefault(false)) {
            error("Cloud action was rejected: ${runCatching { callback.getError() }.getOrNull()}")
        }
        evidence.pass("hosted.dialog.open", "Cloud creation action dispatched")
    }

    fun awaitCombo(): UiComponent {
        val found = watchdog.value("hosted creation dialog environment selector", timeout = 45.seconds) { combo() }
        evidence.pass("hosted.dialog.visible", "hosted creation dialog environment selector is showing")
        return found
    }

    fun awaitCatalog(ui: UiComponent): HostedCombo {
        val combo = ide.driver.cast(ui.component, HostedCombo::class)
        watchdog.await("environment catalog loaded in the dialog", timeout = 60.seconds) {
            ide.driver.withContext(OnDispatcher.EDT) { combo.isEnabled() && combo.getItemCount() >= 2 }
        }
        val items = items(combo)
        evidence.state("hosted.environment.items", items.joinToString(" | "))
        if (items.size == 2 && items[1].contains(ENVIRONMENT_NAME)) {
            evidence.pass("hosted.environment.loaded", items[1])
        } else {
            evidence.fail("hosted.environment.loaded", "items=${items.joinToString(" | ")}")
        }
        return combo
    }

    fun select(combo: HostedCombo) {
        ide.driver.withContext(OnDispatcher.EDT) { combo.setSelectedIndex(1) }
        watchdog.await("environment selection applied", timeout = 30.seconds) {
            ide.driver.withContext(OnDispatcher.EDT) {
                combo.getSelectedIndex() == 1 && combo.getItemAt(1)?.toString()?.contains(ENVIRONMENT_NAME) == true
            }
        }
        evidence.pass("hosted.environment.selected", items(combo).getOrElse(1) { "index 1" })
    }

    fun submit(combo: HostedCombo, origin: String) {
        val ui = watchdog.value("Create Cloud Workspace button", timeout = 30.seconds) { createButton() }
        val button = ide.driver.cast(ui.component, HostedButton::class)
        val enabled = ide.driver.withContext(OnDispatcher.EDT) { button.isEnabled() }
        evidence.state("hosted.dialog.create.enabled", enabled)
        if (!enabled) {
            evidence.fail("hosted.dialog.create", "Create Cloud Workspace button is disabled")
            return
        }
        ide.driver.withContext(OnDispatcher.EDT) { button.doClick() }
        watchdog.await("hosted creation dialog closed", timeout = 30.seconds) { combo() == null }
        evidence.pass("hosted.dialog.submitted", "Create button clicked and dialog closed")
        watchdog.await("Cloud create request received", timeout = 45.seconds) { createCalls(origin) > 0 }
        evidence.pass("hosted.create.request", "Cloud stand-in received createHostedWorkspace")
        val editor = runCatching {
            watchdog.await("hosted workspace editor opened", timeout = 20.seconds) { ide.shows(HOSTED_EDITOR) }
            true
        }.getOrDefault(false)
        evidence.state("hosted.create.editorVisible", editor)
    }

    private fun createCalls(origin: String): Int = runCatching {
        val connection = java.net.URL("$origin/__e2e/summary").openConnection() as java.net.HttpURLConnection
        connection.connectTimeout = 2000
        connection.readTimeout = 2000
        val body = connection.inputStream.bufferedReader().readText()
        connection.disconnect()
        Regex("\"createCalls\":(\\d+)").find(body)?.groupValues?.get(1)?.toIntOrNull() ?: 0
    }.getOrDefault(0)

    fun cancel() {
        val cancel = runCatching {
            ide.driver.ui.xx(xQuery {
                and(
                    byType("javax.swing.JButton"),
                    or(byAccessibleName(CANCEL_BUTTON), byVisibleText(CANCEL_BUTTON), byText(CANCEL_BUTTON)),
                )
            }).list().firstOrNull { runCatching { it.component.isShowing() }.getOrDefault(false) }
        }.getOrNull() ?: return
        val button = ide.driver.cast(cancel.component, HostedButton::class)
        ide.driver.withContext(OnDispatcher.EDT) { runCatching { button.doClick() } }
    }

    private fun items(combo: HostedCombo): List<String> =
        ide.driver.withContext(OnDispatcher.EDT) {
            (0 until combo.getItemCount()).map { combo.getItemAt(it)?.toString().orEmpty() }
        }

    companion object {
        const val ENVIRONMENT_LABEL = "Saved environment:"
        const val ENVIRONMENT_NAME = "Build environment"
        const val CREATE_BUTTON = "Create Cloud Workspace"
        const val CANCEL_BUTTON = "Cancel"
        const val ADD_ACTION = "Kilo.AgentManager.Add"
        const val HOSTED_EDITOR = "ai.kilocode.client.agentManager.hosted.HostedWorkspaceEditorPanel"
    }
}
