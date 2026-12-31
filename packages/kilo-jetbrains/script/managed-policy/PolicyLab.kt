package ai.kilocode.lab

import ai.kilocode.backend.cli.KiloProps
import ai.kilocode.client.app.CoreReloadResult
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloSessionService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.app.Workspace
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.session.SessionSidePanelManager
import ai.kilocode.client.session.SessionUi
import ai.kilocode.client.session.ui.SessionMessageListPanel
import ai.kilocode.client.session.ui.header.SessionHeaderPanel
import ai.kilocode.client.session.ui.prompt.PromptPanel
import ai.kilocode.client.session.views.MessageErrorView
import ai.kilocode.client.session.views.SessionOutcomeView
import ai.kilocode.client.session.views.permission.PermissionView
import ai.kilocode.client.session.views.tool.BaseSearchToolView
import ai.kilocode.client.session.views.tool.ReadToolView
import ai.kilocode.client.session.views.tool.ShellToolView
import ai.kilocode.client.session.views.tool.ToolView
import ai.kilocode.client.settings.AdvancedConfigurable
import ai.kilocode.client.settings.autoapprove.AutoApproveConfigurable
import ai.kilocode.client.settings.profile.UserProfileConfigurable
import ai.kilocode.client.settings.providers.ProvidersConfigurable
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.KiloWorkspaceStatusDto
import ai.kilocode.rpc.dto.PermissionReplyDto
import ai.kilocode.rpc.dto.SessionDto
import com.intellij.notification.Notification
import com.intellij.notification.NotificationAction
import com.intellij.notification.Notifications
import com.intellij.openapi.actionSystem.ActionToolbar
import com.intellij.openapi.actionSystem.ActionUiKind
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ApplicationStarter
import com.intellij.openapi.application.EDT
import com.intellij.openapi.components.service
import com.intellij.openapi.options.Configurable
import com.intellij.openapi.project.Project
import com.intellij.openapi.project.ProjectManager
import com.intellij.openapi.util.Disposer
import com.intellij.util.EnvironmentUtil
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.awt.Component
import java.awt.Container
import java.awt.image.BufferedImage
import java.io.FileDescriptor
import java.io.FileOutputStream
import java.io.PrintStream
import java.nio.file.Path
import java.util.Base64
import javax.imageio.ImageIO
import javax.swing.AbstractButton
import javax.swing.JComboBox
import javax.swing.JComponent
import javax.swing.JLabel
import javax.swing.text.JTextComponent
import kotlin.system.exitProcess

/** Private stdin/stdout control of the real packaged plugin. Never installed in a user IDE. */
class PolicyLab : ApplicationStarter {
    override val requiredModality = ApplicationStarter.NOT_IN_EDT

    override fun main(args: List<String>) {
        val output = PrintStream(FileOutputStream(FileDescriptor.out), true)
        fun send(values: Map<String, String>) {
            output.println("KILO_LAB:" + values.entries.joinToString(" ") { (key, value) ->
                "$key=" + Base64.getEncoder().encodeToString(value.toByteArray())
            })
        }
        try {
            check(ApplicationManager.getApplication().isHeadlessEnvironment)
            check(KiloProps.pinned())
            val project = checkNotNull(ProjectManager.getInstance().loadAndOpenProject(args[1]))
            val lab = Driver(project)
            runBlocking {
                send(withTimeout(45_000) { lab.connect(args[2]) })
                for (line in System.`in`.bufferedReader().lineSequence()) {
                    send(withTimeout(30_000) { lab.command(line.substringBefore('\t'), line.substringAfter('\t', "")) })
                }
                withContext(Dispatchers.EDT) { lab.close() }
            }
            exitProcess(0)
        } catch (err: Throwable) {
            // Never forward exception messages, HTTP bodies, or the IDE log to the evidence writer.
            val cause = generateSequence(err) { it.cause }.last()
            val frame = cause.stackTrace.firstOrNull { it.className.startsWith("ai.kilocode.") }
            send(mapOf("error" to "${cause.javaClass.simpleName} at ${frame?.fileName}:${frame?.lineNumber}"))
            exitProcess(1)
        }
    }
}

private class Driver(private val project: Project) : Notifications {
    private val dir = checkNotNull(project.basePath)
    private lateinit var workspace: Workspace
    private var host: SessionSidePanelManager? = null
    private var page: Configurable? = null
    private var panel: JComponent? = null
    @Volatile private var challenge: Notification? = null

    override fun notify(notification: Notification) {
        if (notification.title == KiloBundle.message("profile.switchingAccount")) challenge = notification
    }

    suspend fun connect(binary: String): Map<String, String> {
        check(EnvironmentUtil.getValue("KILO_CLI_UTS_ENVIRONMENT") == "development")
        check(EnvironmentUtil.getValue("KILO_CLI_UTS_DEV_ISSUER")?.startsWith("http://127.0.0.1:") == true)
        ApplicationManager.getApplication().messageBus.connect(project).subscribe(Notifications.TOPIC, this)
        val app = service<KiloAppService>()
        app.connect()
        val state = app.state.first {
            it.status in setOf(KiloAppStatusDto.READY, KiloAppStatusDto.ERROR, KiloAppStatusDto.MIGRATION_REQUIRED)
        }
        if (state.status != KiloAppStatusDto.READY) {
            return mapOf("error" to "app ${state.status}: ${state.errors.map { it.resource }}")
        }
        check(ProcessHandle.current().children().anyMatch { it.info().command().orElse("") == binary })
        val health = checkNotNull(app.health())
        check(health.healthy && health.version == KiloProps.cliVersion())
        workspace = service<KiloWorkspaceService>().workspace(dir)
        val loaded = workspace.state.first {
            it.status !in setOf(KiloWorkspaceStatusDto.PENDING, KiloWorkspaceStatusDto.LOADING)
        }
        if (loaded.status != KiloWorkspaceStatusDto.READY) {
            return mapOf("error" to "workspace ${loaded.status}: ${loaded.errors.map { it.resource }}")
        }
        return mapOf("version" to health.version, "org" to app.state.value.profile?.currentOrgId.orEmpty())
    }

    suspend fun command(action: String, value: String): Map<String, String> {
        val sessions = project.service<KiloSessionService>()
        when (action) {
            "capture" -> {
                require(value == "permission" || value == "providers")
                val image = withContext(Dispatchers.EDT) {
                    val root = checkNotNull(host).component
                    capture(checkNotNull(root.visible().filterIsInstance<PermissionView>().firstOrNull() ?: panel))
                }
                check(ImageIO.write(image, "png", Path.of(dir).resolveSibling("$value.png").toFile()))
                return emptyMap()
            }
            "login" -> {
                // A CLI device login would auto-select an organization for the needs-organization case.
                val app = service<KiloAppService>()
                val id = checkNotNull(app.startLogin().attemptID)
                if (app.completeLogin(attemptID = id).confirmationRequired) app.confirmLogin(id)
                return emptyMap()
            }
            "reload" -> {
                val result = CompletableDeferred<CoreReloadResult>()
                service<KiloWorkspaceService>().reloadCoreSettings(dir) { result.complete(it) }
                return mapOf("reload" to result.await().name)
            }
            "abort" -> {
                val id = withContext(Dispatchers.EDT) {
                    host?.component?.visible()?.filterIsInstance<SessionUi>()?.firstOrNull()?.id
                }
                if (id != null) sessions.abort(id, dir)
                return emptyMap()
            }
            "pending" -> return mapOf("count" to sessions.pendingPermissions(dir).size.toString())
            "recover" -> {
                val request = sessions.pendingPermissions(dir).single()
                check(request.managed != null)
                val refused = runCatching { sessions.replyPermission(request.id, dir, PermissionReplyDto("once")) }
                check(refused.exceptionOrNull()?.message == KiloBundle.message("session.permission.refused"))
                check(sessions.pendingPermissions(dir).single().id == request.id)
                val session = sessions.get(request.sessionID, dir)
                withContext(Dispatchers.EDT) { open(session) }
                return mapOf("revision" to request.managed?.revision.toString())
            }
            "sessionOpen" -> {
                val session = sessions.get(value, dir)
                withContext(Dispatchers.EDT) { open(session) }
                return emptyMap()
            }
        }
        return withContext(Dispatchers.EDT) { ui(action, value) }
    }

    @RequiresEdt
    fun close() {
        page?.disposeUIResources()
        page = null
        panel = null
        host?.component?.removeNotify()
        host?.let(Disposer::dispose)
        host = null
    }

    @RequiresEdt
    private fun open(session: SessionDto? = null) {
        close()
        val manager = SessionSidePanelManager(project, workspace)
        host = manager
        if (session == null) manager.newSession() else manager.openSession(session)
        manager.component.setSize(JBUI.scale(570), JBUI.scale(820))
        // A hidden session intentionally buffers transcript events. Attach its lightweight peers
        // as in SessionScrollTest, without creating a native window or touching the user's desktop.
        manager.component.addNotify()
        manager.component.validate()
    }

    @RequiresEdt
    private fun ui(action: String, value: String): Map<String, String> {
        if (action == "open") open()
        val root = checkNotNull(host).component
        val views = root.visible()
        val prompt = views.filterIsInstance<PromptPanel>().firstOrNull()
        val card = views.filterIsInstance<PermissionView>().firstOrNull()
        when (action) {
            "open" -> Unit
            "chat" -> {
                page?.disposeUIResources()
                page = null
                panel = null
            }
            "expandHeader" -> {
                val header = views.filterIsInstance<SessionHeaderPanel>().firstOrNull()
                val body = header?.let { field(it, "body") as? Component }
                if (header != null && body?.parent !== header) {
                    val toggle = header.javaClass.declaredMethods.firstOrNull { it.name == "toggle" }
                    toggle?.isAccessible = true
                    toggle?.invoke(header)
                }
            }
            "auto" -> {
                val shield = checkNotNull(prompt).visible().filterIsInstance<AbstractButton>()
                    .single { it.javaClass.simpleName == "AutoApproveButton" }
                check(shield.isEnabled)
                if (shield.isSelected != value.toBoolean()) shield.doClick(0)
            }
            "submit" -> {
                if (prompt == null) return mapOf("sent" to "false")
                if (prompt.text() != value) prompt.setText(value)
                if (!prompt.isSendEnabled) return mapOf("sent" to "false")
                prompt.send()
                return mapOf("sent" to "true")
            }
            "once", "reject" -> {
                val key = if (action == "once") "session.permission.allow.once" else "session.permission.reject"
                checkNotNull(card).visible().filterIsInstance<AbstractButton>().single {
                    it.text == KiloBundle.message(key) && it.isEnabled
                }.doClick(0)
            }
            "settings" -> {
                page?.disposeUIResources()
                page = when (value) {
                    "providers" -> ProvidersConfigurable()
                    "autoApproveSettings" -> AutoApproveConfigurable()
                    "profile" -> UserProfileConfigurable()
                    "about" -> AdvancedConfigurable()
                    else -> error("unknown page")
                }
                panel = page?.createComponent()
            }
            "switch" -> {
                val combo = checkNotNull(panel).visible().filterIsInstance<JComboBox<*>>().single()
                combo.selectedIndex = (0 until combo.itemCount).single { combo.getItemAt(it).toString() == value }
            }
            "cancel" -> {
                val notice = checkNotNull(challenge)
                val button = notice.actions.single() as NotificationAction
                button.actionPerformed(event(button), notice)
            }
            "model" -> {
                val picker = checkNotNull(prompt).model
                val before = picker.selectionKeyForTest()
                picker.select(value)
                val found = picker.selectionKeyForTest() == value
                if (before != null) picker.select(before) else picker.clearSelection()
                val state = workspace.state.value
                return mapOf(
                    "found" to found.toString(),
                    "enabled" to picker.isEnabled.toString(),
                    "status" to state.status.name,
                    "restricted" to state.policy.disableClientByok.toString(),
                    "connected" to state.providers?.connected?.contains(value.substringBefore('/')).toString(),
                )
            }
            "inspect" -> {
                val session = views.filterIsInstance<SessionUi>().single()
                val transcript = views.filterIsInstance<SessionMessageListPanel>().firstOrNull()
                val toggle = panel?.visible()?.filterIsInstance<AbstractButton>()
                    ?.firstOrNull { it.javaClass.simpleName == "SettingsToggle" }
                val combo = panel?.visible()?.filterIsInstance<JComboBox<*>>()?.firstOrNull()
                val shield = prompt?.visible()?.filterIsInstance<AbstractButton>()
                    ?.firstOrNull { it.javaClass.simpleName == "AutoApproveButton" }
                val add = panel?.visible()?.filterIsInstance<ActionToolbar>()
                    ?.flatMap { it.actionGroup.getChildren(null).asSequence() }
                    ?.firstOrNull { it.templateText == KiloBundle.message("settings.providers.addCustom") }
                    ?.let { event(it).also(it::update).presentation }
                val headerPanel = views.filterIsInstance<SessionHeaderPanel>().firstOrNull()
                val costLabel = headerPanel?.let { field(it, "cost") as? JLabel }
                val headerBody = headerPanel?.let { field(it, "body") as? Component }
                return mapOf(
                    "org" to service<KiloAppService>().state.value.profile?.currentOrgId.orEmpty(),
                    "policy" to service<KiloAppService>().state.value.policy.status,
                    "session" to session.id.orEmpty(),
                    "state" to transcript?.stateName().orEmpty(),
                    "text" to transcript?.messageText("assistant").orEmpty(),
                    "header" to headerPanel?.text().orEmpty(),
                    "headerExpanded" to (headerPanel != null && headerBody?.parent === headerPanel).toString(),
                    "cost" to costLabel?.text.orEmpty(),
                    "costVisible" to costLabel?.isVisible.toString(),
                    "costTip" to costLabel?.toolTipText.orEmpty(),
                    "costAccessible" to costLabel?.accessibleContext?.accessibleName.orEmpty(),
                    "prompt" to (prompt != null).toString(),
                    "auto" to session.auto.toString(),
                    "preference" to KiloPluginSettings.getAutoApprove().toString(),
                    "card" to card?.text().orEmpty(),
                    "errors" to views.filterIsInstance<JComponent>()
                        .filter { it is MessageErrorView || it is SessionOutcomeView }.joinToString("\n") { it.text() },
                    "tools" to views.mapNotNull {
                        when (it) {
                            is ToolView -> it.bodyText()
                            is ReadToolView -> it.bodyText()
                            is BaseSearchToolView -> it.bodyText()
                            is ShellToolView -> it.bodyText()
                            else -> null
                        }
                    }.joinToString("\n"),
                    "tooltip" to shield?.toolTipText.orEmpty(),
                    "enabled" to shield?.isEnabled.toString(),
                    "settings" to panel?.text().orEmpty(),
                    "add" to add?.isEnabled.toString(),
                    "visible" to add?.isVisible.toString(),
                    "toggle" to toggle?.let { "${it.isEnabled}:${it.isSelected}" }.orEmpty(),
                    "options" to combo?.let {
                        (0 until it.itemCount).joinToString("\n") { i -> it.getItemAt(i).toString() }
                    }.orEmpty(),
                    "account" to combo?.selectedItem?.toString().orEmpty(),
                    "notification" to challenge?.takeUnless { it.isExpired }?.content.orEmpty(),
                )
            }
            else -> error("unknown command")
        }
        return emptyMap()
    }

    @RequiresEdt
    private fun event(action: AnAction) =
        AnActionEvent.createEvent(action, DataContext.EMPTY_CONTEXT, null, "policy", ActionUiKind.NONE, null)

    private fun field(target: Any, name: String): Any? {
        var type: Class<*>? = target.javaClass
        while (type != null) {
            val declared = type.declaredFields.firstOrNull { it.name == name }
            if (declared != null) {
                declared.isAccessible = true
                return declared.get(target)
            }
            type = type.superclass
        }
        return null
    }

    @RequiresEdt
    private fun Component.visible(): Sequence<Component> = sequence {
        if (!isVisible) return@sequence
        yield(this@visible)
        if (this@visible is Container) components.forEach { yieldAll(it.visible()) }
    }

    @RequiresEdt
    private fun JComponent.text() = visible().mapNotNull {
        when (it) {
            is JLabel -> it.text
            is JTextComponent -> it.document.getText(0, it.document.length)
            is AbstractButton -> it.text
            else -> null
        }
    }.joinToString("\n")

    @RequiresEdt
    private fun capture(view: JComponent): BufferedImage {
        view.setSize(JBUI.scale(570), JBUI.scale(150))
        view.visible().filterIsInstance<Container>().forEach { it.doLayout() }
        if (view is PermissionView) view.setSize(view.width, view.preferredSize.height)
        view.visible().filterIsInstance<Container>().forEach { it.doLayout() }
        val image = BufferedImage(view.width, view.height, BufferedImage.TYPE_INT_ARGB)
        val graphics = image.createGraphics()
        graphics.color = view.background
        graphics.fillRect(0, 0, image.width, image.height)
        view.printAll(graphics)
        graphics.dispose()
        return image
    }
}
