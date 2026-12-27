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

@Remote("javax.swing.JLabel")
internal interface HostedLabel {
    fun getText(): String?
}

@Remote("ai.kilocode.client.app.KiloHostedService", plugin = KILO_FRONTEND_MODULE)
internal interface HostedServiceRef {
    @Suppress("FunctionName")
    fun `canCreateWorkspace$frontend`(): Boolean

    @Suppress("FunctionName")
    fun `inPersonal$frontend`(account: String?): Boolean

    @Suppress("FunctionName")
    fun `inOrganization$frontend`(account: String?, organizationID: String?): Boolean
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

    fun waitReady(origin: String) {
        val service = ide.driver.service(HostedServiceRef::class, ide.project())
        val initial = watchdog.value("hosted environment fixture identity") {
            summary(origin).takeIf { it.account.isNotBlank() }
        }
        watchdog.await("Cloud workspace creation is ready", timeout = 90.seconds) {
            ide.driver.withContext(OnDispatcher.EDT) {
                service.`canCreateWorkspace$frontend`() &&
                    if (initial.organization.isNotBlank()) {
                        service.`inOrganization$frontend`(initial.account, initial.organization)
                    } else {
                        service.`inPersonal$frontend`(initial.account)
                    }
            }
        }
        watchdog.await("hosted workspace discovery settled", timeout = 90.seconds) { summary(origin).workspaceCalls > 0 }
        Thread.sleep(300)
    }

    fun awaitAdditionalRepositories(origin: String) {
        watchdog.await("additional repositories UI visible", timeout = 60.seconds) {
            summary(origin).repositoryCalls > 0 && visibleLabel(ADDITIONAL_REPOSITORIES_LABEL)
        }
        Thread.sleep(250)
        evidence.pass("hosted.repositories.visible", "Additional repositories row visible with the repository catalog loaded")
    }

    private fun visibleLabel(text: String): Boolean = runCatching {
        ide.driver.ui.xx(xQuery { byType("javax.swing.JLabel") }).list().any { item ->
            runCatching { item.component.isShowing() }.getOrDefault(false) &&
                runCatching { ide.driver.cast(item.component, HostedLabel::class).getText() }.getOrNull() == text
        }
    }.getOrDefault(false)

    private data class Summary(
        val account: String,
        val organization: String,
        val createCalls: Int,
        val repositoryCalls: Int,
        val workspaceCalls: Int,
    )

    private fun summary(origin: String): Summary {
        var connection: java.net.HttpURLConnection? = null
        try {
            connection = (java.net.URL("$origin/__e2e/summary").openConnection() as java.net.HttpURLConnection).apply {
                connectTimeout = 2000
                readTimeout = 2000
            }
            val body = connection.inputStream.use { input -> input.bufferedReader().use { it.readText() } }
            fun text(name: String) = Regex("\"$name\":\"([^\"]*)\"").find(body)?.groupValues?.get(1).orEmpty()
            fun count(name: String) = Regex("\"$name\":(\\d+)").find(body)?.groupValues?.get(1)?.toIntOrNull() ?: 0
            return Summary(
                account = text("account"),
                organization = text("organization"),
                createCalls = count("createCalls"),
                repositoryCalls = count("repositoryCalls"),
                workspaceCalls = count("workspaceCalls"),
            )
        } finally {
            runCatching { connection?.disconnect() }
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
        if (items.size >= 2 && items[1].contains(ENVIRONMENT_NAME)) {
            evidence.pass("hosted.environment.loaded", items.drop(1).joinToString(" | "))
        } else {
            evidence.fail("hosted.environment.loaded", "items=${items.joinToString(" | ")}")
        }
        return combo
    }

    fun select(combo: HostedCombo) {
        val items = items(combo)
        val environments = items.drop(1)
        check(environments.size >= 2) {
            "hosted environment catalog must contain at least two environments to verify switching: ${items.joinToString(" | ")}"
        }
        val first = environments[0]
        val second = environments[1]
        check(first.contains(ENVIRONMENT_NAME)) { "first environment '$first' does not match $ENVIRONMENT_NAME" }
        check(second.isNotBlank() && second != first) {
            "hosted environment catalog items are not distinct: ${items.joinToString(" | ")}"
        }
        choose(combo, 1, first)
        evidence.pass("hosted.environment.selected", first)
        choose(combo, 2, second)
        evidence.pass("hosted.environment.switched", second)
        choose(combo, 1, first)
    }

    private fun choose(combo: HostedCombo, index: Int, expected: String) {
        ide.driver.withContext(OnDispatcher.EDT) { combo.setSelectedIndex(index) }
        watchdog.await("environment selection $index applied", timeout = 30.seconds) {
            ide.driver.withContext(OnDispatcher.EDT) {
                combo.getSelectedIndex() == index && combo.getItemAt(index)?.toString() == expected
            }
        }
    }

    fun submit(combo: HostedCombo, origin: String) {
        val ui = watchdog.value("Create Cloud Workspace button", timeout = 30.seconds) { createButton() }
        val button = ide.driver.cast(ui.component, HostedButton::class)
        val enabled = runCatching {
            watchdog.await("Create Cloud Workspace button enabled", timeout = 30.seconds) {
                ide.driver.withContext(OnDispatcher.EDT) { button.isEnabled() }
            }
            true
        }.getOrDefault(false)
        evidence.state("hosted.dialog.create.enabled", enabled)
        if (!enabled) {
            evidence.fail("hosted.dialog.create", "Create Cloud Workspace button did not become enabled")
            return
        }
        ide.driver.withContext(OnDispatcher.EDT) { button.doClick() }
        watchdog.await("hosted creation dialog closed", timeout = 30.seconds) { dialogClosed() }
        evidence.pass("hosted.dialog.submitted", "Create button clicked and dialog closed")
        watchdog.await("Cloud create request received", timeout = 45.seconds) { createCalls(origin) > 0 }
        evidence.pass("hosted.create.request", "Cloud stand-in received createHostedWorkspace")
        val editor = runCatching {
            watchdog.await("hosted workspace editor opened for created workspace", timeout = 30.seconds) { ide.shows(HOSTED_EDITOR) }
            true
        }.getOrDefault(false)
        evidence.state("hosted.create.editorVisible", editor)
        if (editor) {
            evidence.pass("hosted.create.completed", "HostedWorkspaceEditorPanel visible after the create request")
        } else {
            val labels = runCatching {
                ide.driver.ui.xx(xQuery { byType("javax.swing.JLabel") }).list()
                    .filter { runCatching { it.component.isShowing() }.getOrDefault(false) }
                    .mapNotNull { item -> runCatching { ide.driver.cast(item.component, HostedLabel::class).getText() }.getOrNull() }
                    .filter { text -> text.isNotBlank() && (text.contains("Cloud", true) || text.contains("failed", true) || text.contains("workspace", true)) }
                    .distinct()
            }.getOrDefault(emptyList())
            evidence.state("hosted.create.failureLabels", labels.joinToString(" | "))
            evidence.fail("hosted.create.completed", "HostedWorkspaceEditorPanel did not open after the create request: ${labels.joinToString(" | ").take(600)}")
        }
    }

    private fun dialogClosed(): Boolean = try {
        ide.driver.ui.xx(xQuery { and(byType("javax.swing.JComboBox"), byAccessibleName(ENVIRONMENT_LABEL)) })
            .list()
            .none { it.component.isShowing() }
    } catch (_: Exception) {
        false
    }

    private fun createCalls(origin: String): Int = runCatching { summary(origin).createCalls }.getOrDefault(0)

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
        const val ENVIRONMENT_LABEL = "Environment:"
        const val ADDITIONAL_REPOSITORIES_LABEL = "Additional repositories:"
        const val ENVIRONMENT_NAME = "Build environment"
        const val CREATE_BUTTON = "Create Cloud Workspace"
        const val CANCEL_BUTTON = "Cancel"
        const val ADD_ACTION = "Kilo.AgentManager.Add"
        const val HOSTED_EDITOR = "ai.kilocode.client.agentManager.hosted.HostedWorkspaceEditorPanel"
    }
}
