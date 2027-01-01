package ai.kilocode.lab

import ai.kilocode.backend.cli.KiloProps
import ai.kilocode.client.KILO_TOOL_WINDOW_ID
import ai.kilocode.client.agentManager.AgentManagerPanel
import ai.kilocode.client.agentManager.SidePanelKeys
import ai.kilocode.client.agentManager.SidePanelMode
import ai.kilocode.client.agentManager.hosted.HostedWorkspaceEditorKind
import ai.kilocode.client.app.KiloAgentBehaviorService
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloHostedService
import ai.kilocode.client.app.KiloSessionService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.app.Workspace
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.settings.base.SettingsRow
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.session.SessionHost
import ai.kilocode.client.session.SessionManager
import ai.kilocode.client.session.SessionSidePanelManager
import ai.kilocode.client.session.SessionUi
import ai.kilocode.client.session.ui.LoadingPanel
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
import ai.kilocode.client.vfs.KiloVirtualFile
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.KiloWorkspaceStatusDto
import ai.kilocode.rpc.dto.PermissionReplyDto
import ai.kilocode.rpc.dto.SessionDto
import com.intellij.notification.Notification
import com.intellij.notification.NotificationAction
import com.intellij.notification.Notifications
import com.intellij.openapi.actionSystem.ActionGroup
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionToolbar
import com.intellij.openapi.actionSystem.ActionUiKind
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.DataProvider
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.options.Configurable
import com.intellij.openapi.options.ConfigurableWithId
import com.intellij.openapi.options.ShowSettingsUtil
import com.intellij.openapi.options.newEditor.SettingsDialog
import com.intellij.openapi.options.newEditor.SettingsEditor
import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.wm.ToolWindowManager
import com.intellij.ui.components.ActionLink
import com.intellij.ui.tabs.JBTabs
import com.intellij.util.EnvironmentUtil
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.UIUtil
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import java.awt.Component
import java.awt.Container
import java.awt.Dialog
import java.awt.Rectangle
import java.awt.Robot
import java.awt.Frame
import java.awt.Window
import java.awt.event.MouseEvent
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.function.Consumer
import java.util.function.Predicate
import javax.swing.AbstractButton
import javax.swing.JComboBox
import javax.swing.JComponent
import javax.swing.JLabel
import javax.swing.JList
import javax.swing.JScrollPane
import javax.swing.JTree
import javax.swing.text.JTextComponent
import javax.swing.tree.TreePath
import kotlin.concurrent.thread

/** Project-scoped loopback bridge into a normal headful IDE. Never installed in a user IDE. */
class HeadfulLabStartup : ProjectActivity {
    override suspend fun execute(project: Project) {
        HeadfulLabServer(project).start()
    }
}

private class HeadfulLabServer(private val project: Project) {
    private val log = Logger.getInstance("KiloPolicyLab")
    private val port = EnvironmentUtil.getValue("KILO_LAB_PORT")?.toIntOrNull() ?: 6335
    private val driver = HeadfulDriver(project)
    private var server: ServerSocket? = null

    fun start() {
        if (server != null) return
        val socket = try {
            ServerSocket(port, 32, InetAddress.getLoopbackAddress())
        } catch (err: Throwable) {
            log.warn("Kilo policy lab could not bind port $port", err)
            return
        }
        server = socket
        Disposer.register(project, Disposable {
            driver.dispose()
            runCatching { socket.close() }.onFailure { log.warn("Kilo policy lab close failed", it) }
        })
        log.info("Kilo policy lab listening on 127.0.0.1:$port")
        thread(isDaemon = true, name = "kilo-policy-lab") {
            while (!socket.isClosed) {
                val client = try {
                    socket.accept()
                } catch (err: Throwable) {
                    if (!socket.isClosed) log.warn("Kilo policy lab accept failed", err)
                    break
                }
                client.use { handle(it) }
            }
        }
    }

    private fun handle(socket: Socket) {
        val input = BufferedInputStream(socket.getInputStream())
        val output = socket.getOutputStream()
        try {
            val request = requestLine(input) ?: return
            val headers = headers(input)
            val length = headers["content-length"]?.toIntOrNull() ?: 0
            val body = ByteArray(length)
            var offset = 0
            while (offset < length) {
                val read = input.read(body, offset, length - offset)
                if (read < 0) break
                offset += read
            }
            val text = String(body, 0, offset, Charsets.UTF_8)
            if (request.startsWith("GET /ping")) {
                respond(output, "ok")
                return
            }
            if (!request.startsWith("POST /cmd")) {
                respond(output, "KILO_LAB:error=${b64("unknown path")}")
                return
            }
            val action = text.substringBefore('\t')
            val value = text.substringAfter('\t', "")
            val timeout = if (action == "ready") 110_000L else 55_000L
            driver.deadline = System.currentTimeMillis() + timeout
            val data = runCatching {
                runBlocking { withTimeout(timeout) { driver.command(action, value) } }
            }.getOrElse { describe(it) }
            respond(output, "KILO_LAB:" + data.entries.joinToString(" ") { (key, value) ->
                "$key=" + b64(value)
            })
        } catch (err: Throwable) {
            log.warn("Kilo policy lab request failed", err)
            runCatching { respond(output, "KILO_LAB:error=${b64(describe(err).values.firstOrNull().orEmpty())}") }
        }
    }

    private fun describe(err: Throwable): Map<String, String> {
        val cause = generateSequence(err) { it.cause }.last()
        val frame = cause.stackTrace.firstOrNull { it.className.startsWith("ai.kilocode.") }
        val message = cause.message?.take(400)
        val detail = buildString {
            append(cause.javaClass.simpleName)
            if (frame != null) append(" at ${frame.fileName}:${frame.lineNumber}")
            if (!message.isNullOrBlank()) append(": ").append(message)
        }
        return mapOf("error" to detail)
    }

    private fun b64(value: String) = Base64.getEncoder().encodeToString(value.toByteArray())

    private fun requestLine(input: BufferedInputStream): String? {
        val line = readLine(input) ?: return null
        return line
    }

    private fun headers(input: BufferedInputStream): Map<String, String> {
        val result = mutableMapOf<String, String>()
        while (true) {
            val line = readLine(input) ?: break
            if (line.isEmpty()) break
            val cut = line.indexOf(':')
            if (cut > 0) result[line.substring(0, cut).trim().lowercase()] = line.substring(cut + 1).trim()
        }
        return result
    }

    private fun readLine(input: BufferedInputStream): String? {
        val out = ByteArrayOutputStream()
        while (true) {
            val byte = input.read()
            if (byte < 0) return if (out.size() == 0) null else out.toString(Charsets.UTF_8)
            if (byte == '\n'.code) return out.toString(Charsets.UTF_8).trimEnd('\r')
            out.write(byte)
            if (out.size() > 64 * 1024) return out.toString(Charsets.UTF_8)
        }
    }

    private fun respond(output: OutputStream, body: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val head = "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\n" +
            "Content-Length: ${bytes.size}\r\nConnection: close\r\n\r\n"
        output.write(head.toByteArray(Charsets.UTF_8))
        output.write(bytes)
        output.flush()
    }
}

private class HeadfulDriver(private val project: Project) : Notifications {
    private val log = Logger.getInstance("KiloPolicyLab")
    private val dir = checkNotNull(project.basePath)
    private lateinit var workspace: Workspace
    private var connected = false
    private var subscribed = false
    @Volatile var deadline: Long = Long.MAX_VALUE
    @Volatile private var challenge: Notification? = null
    @Volatile private var settingsFailure: Throwable? = null
    @Volatile private var overlaySwitchFailure: Throwable? = null
    @Volatile private var overlaySwitchJob: Job? = null

    fun dispose() {
        overlaySwitchJob?.cancel()
        overlaySwitchJob = null
    }

    override fun notify(notification: Notification) {
        if (notification.title == KiloBundle.message("profile.switchingAccount")) challenge = notification
    }

    private fun remaining(): Long {
        if (deadline == Long.MAX_VALUE) return Long.MAX_VALUE
        return (deadline - System.currentTimeMillis()).coerceAtLeast(0)
    }

    private fun checkAlive() {
        check(remaining() > 0) { "IDE command timed out" }
    }

    private fun pause(millis: Long) {
        checkAlive()
        val wait = if (deadline == Long.MAX_VALUE) millis else minOf(millis, remaining())
        if (wait > 0) Thread.sleep(wait)
        checkAlive()
    }

    private fun <T> edt(block: () -> T): T {
        val app = ApplicationManager.getApplication()
        if (app.isDispatchThread) return block()
        val future = CompletableFuture<T>()
        app.invokeLater({
            try {
                future.complete(block())
            } catch (err: Throwable) {
                future.completeExceptionally(err)
            }
        }, ModalityState.any())
        return try {
            val wait = if (deadline == Long.MAX_VALUE) 30_000L else minOf(30_000L, remaining().coerceAtLeast(1L))
            future.get(wait, TimeUnit.MILLISECONDS)
        } catch (err: ExecutionException) {
            throw err.cause ?: err
        } catch (err: TimeoutException) {
            throw IllegalStateException("IDE command timed out", err)
        }
    }

    private fun awaitEdt(what: String, timeout: Long = 30_000, test: () -> Boolean) {
        val end = System.currentTimeMillis() + if (deadline == Long.MAX_VALUE) timeout else minOf(timeout, remaining())
        while (true) {
            if (edt(test)) return
            checkAlive()
            check(System.currentTimeMillis() < end) { "Timed out waiting for $what" }
            pause(100)
        }
    }

    suspend fun connect(): Map<String, String> {
        check(EnvironmentUtil.getValue("KILO_CLI_UTS_ENVIRONMENT") == "development")
        check(EnvironmentUtil.getValue("KILO_CLI_UTS_DEV_ISSUER")?.startsWith("http://127.0.0.1:") == true)
        check(KiloProps.pinned()) { "Kilo plugin CLI must be pinned" }
        if (!subscribed) {
            ApplicationManager.getApplication().messageBus.connect(project).subscribe(Notifications.TOPIC, this)
            subscribed = true
        }
        if (!connected) {
            val app = service<KiloAppService>()
            app.connect()
            val state = app.state.first {
                it.status in setOf(
                    KiloAppStatusDto.READY,
                    KiloAppStatusDto.ERROR,
                    KiloAppStatusDto.MIGRATION_REQUIRED,
                )
            }
            if (state.status != KiloAppStatusDto.READY) {
                return mapOf("error" to "app ${state.status}: ${state.errors.map { it.resource }}")
            }
            val binary = EnvironmentUtil.getValue("KILO_LAB_BINARY")
                ?: return mapOf("error" to "KILO_LAB_BINARY is not set")
            check(ProcessHandle.current().children().anyMatch { it.info().command().orElse("") == binary }) {
                "Core process did not start from $binary"
            }
            val health = checkNotNull(app.health())
            check(health.healthy && health.version == KiloProps.cliVersion()) {
                "unhealthy Core ${health.version}, expected ${KiloProps.cliVersion()}"
            }
            workspace = service<KiloWorkspaceService>().workspace(dir)
            val loaded = workspace.state.first {
                it.status !in setOf(KiloWorkspaceStatusDto.PENDING, KiloWorkspaceStatusDto.LOADING)
            }
            if (loaded.status != KiloWorkspaceStatusDto.READY) {
                return mapOf("error" to "workspace ${loaded.status}: ${loaded.errors.map { it.resource }}")
            }
            connected = true
        }
        val app = service<KiloAppService>()
        return mapOf(
            "version" to KiloProps.cliVersion(),
            "org" to app.state.value.profile?.currentOrgId.orEmpty(),
        )
    }

    suspend fun command(action: String, value: String): Map<String, String> {
        val sessions = project.service<KiloSessionService>()
        when (action) {
            "ready" -> return connect()
            "open" -> {
                open()
                return emptyMap()
            }
            "worktreeOpen" -> {
                openWorktree()
                return emptyMap()
            }
            "worktreeStatus" -> return worktreeStatus()
            "worktreeSection" -> return worktreeSection(value)
            "worktreeCollapse" -> {
                collapseWorktree(value)
                return emptyMap()
            }
            "worktreeSelect" -> {
                selectWorktree(value)
                return emptyMap()
            }
            "worktreeOpenEditor" -> {
                openWorktreeEditor(value)
                return emptyMap()
            }
            "worktreeNewDialog" -> {
                openWorktreeDialog()
                return emptyMap()
            }
            "worktreeDialogStatus" -> return worktreeDialogStatus()
            "worktreeDialogPrompt" -> {
                setWorktreeDialogPrompt(value)
                return emptyMap()
            }
            "worktreeDialogSection" -> {
                selectWorktreeDialogSection(value)
                return emptyMap()
            }
            "worktreeDialogTab" -> {
                selectWorktreeDialogTab(value)
                pause(100)
                return emptyMap()
            }
            "worktreeDialogPick" -> {
                pickWorktreeDialog(value)
                pause(100)
                return emptyMap()
            }
            "worktreeDialogSubmit" -> {
                submitWorktreeDialog()
                return emptyMap()
            }
            "openFile" -> {
                openFile(value)
                return emptyMap()
            }
            "focusWorktree" -> {
                focusWorktree(value)
                return emptyMap()
            }
            "worktreeSessions" -> return worktreeSessions(value)
            "settings" -> {
                openSettings(value)
                return emptyMap()
            }
            "settingsOk" -> {
                submitSettings()
                return emptyMap()
            }
            "mcpStatus" -> return mcpStatus()
            "coreMcpStatus" -> return coreMcpStatus(value)
            "mcpSettingStatus" -> return mcpSettingStatus()
            "mcpToggle" -> {
                toggleMcp()
                return emptyMap()
            }
            "mcpCopy" -> {
                clickMcpCopy()
                return emptyMap()
            }
            "clipboard" -> return mapOf("text" to clipboardText())
            "hostedWorkspaces" -> return hostedWorkspaces()
            "chat" -> {
                showChat()
                return emptyMap()
            }
            "dismiss" -> {
                overlaySwitchJob?.cancel()
                overlaySwitchJob = null
                overlaySwitchFailure = null
                closeSettings()
                return emptyMap()
            }
            "switchOverlay" -> {
                val org = service<KiloAppService>().state.value.profile?.organizations
                    ?.firstOrNull { it.name == value }?.id
                    ?: return mapOf("error" to "unknown organization: $value")
                overlaySwitchFailure = null
                overlaySwitchJob?.cancel()
                challenge = null
                val job = CoroutineScope(Dispatchers.Default).launch {
                    try {
                        val result = service<KiloAppService>().setOrganization(org)
                        val detail = result.error?.detail?.takeIf { it.isNotBlank() }
                        if (detail != null) overlaySwitchFailure = IllegalStateException(detail)
                    } catch (err: CancellationException) {
                        throw err
                    } catch (err: Throwable) {
                        overlaySwitchFailure = err
                        log.warn("Overlay organization switch failed", err)
                    }
                }
                overlaySwitchJob = job
                val end = System.currentTimeMillis() + 15_000
                while (challenge == null && job.isActive && System.currentTimeMillis() < end) pause(50)
                if (challenge == null) {
                    val active = job.isActive
                    if (active) job.cancel()
                    if (overlaySwitchJob === job) overlaySwitchJob = null
                    overlaySwitchFailure?.let { throw it }
                    if (active) throw IllegalStateException("Timed out waiting for the organization browser challenge")
                    throw IllegalStateException("Organization switch ended before a browser challenge")
                }
                return mapOf("pending" to "true")
            }
            "picker" -> {
                edt {
                    val views = manager()?.component?.visible()?.toList().orEmpty()
                    val prompt = views.filterIsInstance<PromptPanel>().firstOrNull()
                    checkNotNull(prompt).model.open()
                }
                pause(250)
                return emptyMap()
            }
            "pickerOpen" -> {
                val open = edt {
                    val views = manager()?.component?.visible()?.toList().orEmpty()
                    val prompt = views.filterIsInstance<PromptPanel>().firstOrNull()
                    prompt?.model?.popupOpenForTest() == true
                }
                return mapOf("open" to open.toString())
            }
            "hover" -> {
                edt {
                    val views = manager()?.component?.visible()?.toList().orEmpty()
                    val prompt = views.filterIsInstance<PromptPanel>().firstOrNull()
                    val shield = checkNotNull(prompt).visible().filterIsInstance<AbstractButton>()
                        .single { it.javaClass.simpleName == "AutoApproveButton" }
                    val point = shield.locationOnScreen
                    Robot().mouseMove(point.x + shield.width / 2, point.y + shield.height / 2)
                }
                pause(1_100)
                return emptyMap()
            }
            "unhover" -> {
                edt { Robot().mouseMove(4, 4) }
                pause(100)
                return emptyMap()
            }
            "capture" -> {
                check(value.isNotBlank())
                edt {
                    toolWindow()?.component?.let {
                        it.validate()
                        it.repaint()
                    }
                }
                pause(120)
                edt {
                    toolWindow()?.component?.let {
                        it.validate()
                        it.repaint()
                    }
                }
                return emptyMap()
            }
            "login" -> {
                val app = service<KiloAppService>()
                val id = checkNotNull(app.startLogin().attemptID)
                if (app.completeLogin(attemptID = id).confirmationRequired) app.confirmLogin(id)
                return emptyMap()
            }
            "reload" -> {
                val result = service<KiloWorkspaceService>().reloadCoreSettings(dir)
                return mapOf("reload" to result.name)
            }
            "abort" -> {
                val id = edt { manager()?.component?.visible()?.filterIsInstance<SessionUi>()?.lastOrNull()?.id }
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
                open(session)
                return mapOf("revision" to request.managed?.revision.toString())
            }
            "hostedOpen" -> {
                openHosted()
                return emptyMap()
            }
            "hostedStatus" -> return hostedStatus()
            "hostedSelect" -> {
                val raw = value.trim()
                val index = if (raw.isEmpty()) 1 else raw.toIntOrNull()
                    ?: error("hosted environment selection '$raw' must be a number")
                edt {
                    val combo = hostedCombo() ?: error("hosted environment selector is not visible")
                    check(combo.isEnabled) { "hosted environment selector is disabled" }
                    val environments = combo.itemCount - 1
                    check(index in 1..environments) {
                        "hosted environment selection $index is outside $environments catalog environments"
                    }
                    combo.selectedIndex = index
                }
                return emptyMap()
            }
            "hostedSubmit" -> {
                awaitEdt("enabled Create Cloud Workspace button", 30_000) {
                    hostedComponents().filterIsInstance<AbstractButton>().any {
                        it.isShowing && it.isEnabled && it.text == KiloBundle.message("hosted.workspace.dialog.create")
                    }
                }
                edt {
                    val button = hostedComponents().filterIsInstance<AbstractButton>().firstOrNull {
                        it.isShowing && it.isEnabled && it.text == KiloBundle.message("hosted.workspace.dialog.create")
                    } ?: error("Create Cloud Workspace button is not enabled")
                    button.doClick(0)
                }
                return emptyMap()
            }
            "sessionOpen" -> {
                edt {
                    val cached = manager() ?: return@edt
                    val dispose = SessionHost::class.java.getDeclaredMethod("disposeSession", String::class.java)
                    dispose.isAccessible = true
                    dispose.invoke(cached, value)
                }
                open(sessions.get(value, dir))
                return emptyMap()
            }
            "rail" -> return railInfo()
            "railHover" -> {
                val hovered = edt {
                    val session = session() ?: error("no session ui")
                    val ctrl = field(session, "promptRail") ?: error("no prompt rail controller")
                    val rail = field(ctrl, "rail") as? JComponent ?: error("no prompt rail")
                    val entries = invoke(rail, "entries") as? List<*> ?: error("no rail entries")
                    check(entries.isNotEmpty()) { "prompt rail has no entries" }
                    val index = if (value.isBlank() || value == "last") entries.lastIndex else value.toInt()
                    val y = invoke(rail, "tickCenterY", index) as Int
                    rail.dispatchEvent(
                        MouseEvent(
                            rail,
                            MouseEvent.MOUSE_MOVED,
                            System.currentTimeMillis(),
                            0,
                            rail.width / 2,
                            y,
                            0,
                            false,
                        ),
                    )
                    mapOf("hovered" to index.toString())
                }
                return hovered
            }
            "railLatest" -> {
                edt {
                    val session = session() ?: error("no session ui")
                    val ctrl = field(session, "promptRail") ?: error("no prompt rail controller")
                    val body = field(ctrl, "body") ?: error("prompt navigator popup is not open")
                    val root = invoke(body, "getComponent") as? Component ?: error("prompt navigator has no component")
                    val button = find(root).filterIsInstance<AbstractButton>().firstOrNull {
                        it.accessibleContext?.accessibleName == KiloBundle.message("session.prompts.latest")
                    } ?: error("latest button is missing")
                    button.doClick(0)
                }
                return emptyMap()
            }
            else -> return edt { ui(action, value) }
        }
    }

    @RequiresEdt
    private fun session(): SessionUi? = manager()?.component?.visible()?.filterIsInstance<SessionUi>()?.lastOrNull()

    private suspend fun mcpStatus(): Map<String, String> {
        val status = service<KiloAppService>().agentManagerMcpStatus() ?: error("MCP status is unavailable")
        return mapOf(
            "enabled" to status.enabled.toString(),
            "running" to status.running.toString(),
            "url" to status.url.orEmpty(),
            "token" to status.token.orEmpty(),
            "config" to status.config.orEmpty(),
            "directories" to status.directories.joinToString("\n"),
            "registered" to status.registeredDirectories.joinToString("\n"),
            "error" to status.error.orEmpty(),
        )
    }

    private suspend fun coreMcpStatus(directory: String): Map<String, String> {
        val dir = directory.ifBlank { project.basePath.orEmpty() }
        val servers = service<KiloAgentBehaviorService>().mcpStatus(dir)
        return mapOf(
            "directory" to dir,
            "servers" to servers.joinToString("\n") { "${it.name}|${it.status}|${it.error.orEmpty()}" },
        )
    }

    private fun settingsRow(title: String): SettingsRow? {
        val root = settingsRoot() ?: return null
        val all = listOf(root) + find(root)
        return all.filterIsInstance<SettingsRow>().firstOrNull { row ->
            (listOf(row) + find(row)).filterIsInstance<JLabel>().any { it.text == title }
        }
    }

    private fun mcpSettingStatus(): Map<String, String> = edt {
        val row = settingsRow(KiloBundle.message("settings.integrations.mcp.enabled.title"))
            ?: error("Agent Manager MCP settings row is missing")
        val toggle = find(row).filterIsInstance<AbstractButton>().firstOrNull {
            it.javaClass.simpleName == "SettingsToggle"
        } ?: error("Agent Manager MCP toggle is missing")
        val link = find(settingsRoot() ?: error("Settings page is missing"))
            .filterIsInstance<ActionLink>()
            .firstOrNull { it.text == KiloBundle.message("settings.integrations.mcp.config.copy") }
        val text = (settingsRoot() ?: error("Settings page is missing")).text()
        mapOf(
            "visible" to row.isShowing.toString(),
            "selected" to toggle.isSelected.toString(),
            "enabled" to toggle.isEnabled.toString(),
            "copyVisible" to (link?.isShowing == true).toString(),
            "copyEnabled" to (link?.isEnabled == true).toString(),
            "hasSection" to text.contains(KiloBundle.message("settings.integrations.mcp.title")).toString(),
            "hasDescription" to text.contains("On by default").toString(),
        )
    }

    private fun toggleMcp() = edt {
        val row = settingsRow(KiloBundle.message("settings.integrations.mcp.enabled.title"))
            ?: error("Agent Manager MCP settings row is missing")
        val toggle = find(row).filterIsInstance<AbstractButton>().firstOrNull {
            it.javaClass.simpleName == "SettingsToggle"
        } ?: error("Agent Manager MCP toggle is missing")
        check(toggle.isEnabled) { "Agent Manager MCP toggle is disabled" }
        toggle.doClick(0)
    }

    private fun clickMcpCopy() = edt {
        val link = find(settingsRoot() ?: error("Settings page is missing"))
            .filterIsInstance<ActionLink>()
            .firstOrNull { it.text == KiloBundle.message("settings.integrations.mcp.config.copy") }
            ?: error("Agent Manager MCP copy link is missing")
        check(link.isEnabled) { "Agent Manager MCP copy link is disabled" }
        link.doClick()
    }

    private fun clipboardText(): String = edt {
        CopyPasteManager.getInstance().getContents(java.awt.datatransfer.DataFlavor.stringFlavor) as? String ?: ""
    }

    private fun submitSettings() {
        awaitEdt("enabled settings OK button", 10_000) {
            Window.getWindows().filter { it.isShowing }.flatMap(::find).filterIsInstance<AbstractButton>().any {
                it.isShowing && it.isEnabled && it.text == "OK"
            }
        }
        edt {
            Window.getWindows().filter { it.isShowing }.flatMap(::find).filterIsInstance<AbstractButton>()
                .first { it.isShowing && it.isEnabled && it.text == "OK" }
                .doClick(0)
        }
        awaitEdt("settings dialog to close", 10_000) { settingsEditor() == null }
    }

    private suspend fun hostedWorkspaces(): Map<String, String> {
        val state = project.service<KiloHostedService>().state.value
        return mapOf(
            "items" to state.items.joinToString("\n") { "${it.ref.key}|${it.name}|${it.branch}|${it.profileID}" },
            "enabled" to state.enabled.toString(),
            "signedOut" to state.signedOut.toString(),
            "repositoryUrl" to state.repositoryUrl.orEmpty(),
        )
    }

    @RequiresEdt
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
    private fun invoke(target: Any, name: String, vararg args: Any?): Any? {
        val method = target.javaClass.methods.firstOrNull { candidate ->
            candidate.name == name && candidate.parameterCount == args.size &&
                candidate.parameterTypes.indices.all { index ->
                    val value = args[index]
                    value == null || candidate.parameterTypes[index].isInstance(value) ||
                        value is Number && candidate.parameterTypes[index].name == "int"
                }
        } ?: error("$name(${args.size}) not found on ${target.javaClass.name}")
        method.isAccessible = true
        return method.invoke(target, *args)
    }

    @RequiresEdt
    private fun find(root: Component): List<Component> = buildList {
        if (root !is Container) return@buildList
        for (child in root.components) {
            add(child)
            addAll(find(child))
        }
    }

    private fun railInfo(): Map<String, String> = edt {
        val session = session() ?: return@edt mapOf("error" to "no session ui")
        val ctrl = field(session, "promptRail") ?: return@edt mapOf("error" to "no prompt rail controller")
        val rail = field(ctrl, "rail") as? JComponent ?: return@edt mapOf("error" to "no prompt rail")
        val items = invoke(rail, "items") as? List<*> ?: emptyList<Any?>()
        val entries = invoke(rail, "entries") as? List<*> ?: emptyList<Any?>()
        val out = linkedMapOf(
            "items" to items.size.toString(),
            "entries" to entries.size.toString(),
            "active" to invoke(rail, "active").toString(),
            "pending" to field(ctrl, "pending").toString(),
            "railShowing" to rail.isShowing.toString(),
        )
        val body = field(ctrl, "body")
        val component = body?.let { invoke(it, "getComponent") } as? JComponent
        val open = component != null && component.isShowing
        out["popup"] = open.toString()
        if (body != null && component != null) {
            val rows = field(body, "rows")
            val scroll = rows?.let { field(it, "scroll") } as? JScrollPane
            val port = scroll?.viewport
            if (rows != null && port != null) {
                val list = find(component).filterIsInstance<JList<*>>().firstOrNull()
                val selected = invoke(rows, "selectedIndex") as? Int
                out["selected"] = selected.toString()
                out["selectedFullyVisible"] =
                    (selected != null && invoke(rows, "indexFullyVisible", selected) == true).toString()
                out["viewPositionY"] = port.viewPosition.y.toString()
                out["extentHeight"] = port.extentSize.height.toString()
                out["viewHeight"] = port.view?.height?.toString().orEmpty()
                out["popupWidth"] = component.width.toString()
                out["popupHeight"] = component.height.toString()
                list?.let { rowList ->
                    val last = rowList.model.size - 1
                    val lastCell = rowList.getCellBounds(last, last)
                    val selectedCell = selected?.let { index -> rowList.getCellBounds(index, index) }
                    val view = Rectangle(port.viewPosition, port.extentSize)
                    out["rows"] = rowList.model.size.toString()
                    out["lastFullyVisible"] = (lastCell != null && view.contains(lastCell)).toString()
                    out["selectedRect"] = selectedCell?.let { cell -> "${cell.y}+${cell.height}" }.orEmpty()
                    out["lastRect"] = lastCell?.let { cell -> "${cell.y}+${cell.height}" }.orEmpty()
                    out["visibleRange"] = "${view.y}..${view.y + view.height}"
                }
            }
        }
        out
    }

    private fun toolWindow(): ToolWindow? =
        ToolWindowManager.getInstance(project).getToolWindow(KILO_TOOL_WINDOW_ID)

    private fun manager(): SessionSidePanelManager? {
        val window = toolWindow() ?: return null
        for (content in window.contentManager.contents) {
            val provider = content.component as? DataProvider ?: continue
            val data = provider.getData(SessionManager.KEY.name)
            if (data is SessionSidePanelManager) return data
        }
        return null
    }

    private fun stretch(window: ToolWindow, target: Int = 600) {
        val method = window.javaClass.methods.firstOrNull {
            it.name == "stretchWidth" && it.parameterTypes.contentEquals(arrayOf(Int::class.java))
        }
        if (method == null) {
            log.warn("ToolWindow.stretchWidth is not available")
            return
        }
        val current = window.component?.width ?: return
        if (current <= 0) return
        val delta = target - current
        if (delta != 0) method.invoke(window, delta)
    }

    private fun promptReady(prompt: PromptPanel): Boolean = try {
        val field = prompt.javaClass.getDeclaredField("ready")
        field.isAccessible = true
        field.getBoolean(prompt)
    } catch (_: ReflectiveOperationException) {
        true
    }

    private fun settleSession() {
        awaitEdt("active session view", 20_000) {
            manager()?.component?.visible()?.filterIsInstance<SessionUi>()?.any() == true
        }
        awaitEdt("session rendered", 20_000) {
            val views = manager()?.component?.visible()?.toList().orEmpty()
            val prompt = views.filterIsInstance<PromptPanel>().lastOrNull()
            val ready = prompt == null || promptReady(prompt)
            val rendered = views.any { it is SessionMessageListPanel } ||
                views.any { it.javaClass.name.contains("SessionAccountOverlay") }
            views.none { it is LoadingPanel } && ready && rendered
        }
        awaitEdt("tool window layout", 10_000) { (toolWindow()?.component?.width ?: 0) > 0 }
        edt {
            val window = toolWindow() ?: return@edt
            stretch(window)
            window.component.validate()
            window.component.repaint()
        }
        pause(150)
    }

    private fun showWindow() {
        awaitEdt("Kilo tool window", 30_000) { toolWindow() != null }
        edt {
            ToolWindowManager.getInstance(project).getToolWindow("Project")?.hide()
            val window = toolWindow()!!
            window.show()
            val active = manager()
            val chat = if (active == null) null else window.contentManager.contents.firstOrNull { content ->
                val provider = content.component as? DataProvider ?: return@firstOrNull false
                provider.getData(SessionManager.KEY.name) === active
            }
            if (chat != null && window.contentManager.selectedContent !== chat) {
                window.contentManager.setSelectedContent(chat, true)
            }
            window.component.validate()
            window.component.repaint()
        }
    }

    private fun showChat() {
        closeSettings()
        showWindow()
        settleSession()
    }

    private fun open(session: SessionDto? = null) {
        closeSettings()
        showWindow()
        awaitEdt("Kilo session manager", 30_000) { manager() != null }
        edt {
            val active = manager()!!
            if (session == null) active.newSession() else active.openSession(session)
            val window = toolWindow()!!
            window.component.validate()
            window.component.repaint()
        }
        settleSession()
    }

    @RequiresEdt
    private fun findSettingsEditor(root: Component): SettingsEditor? {
        if (root is SettingsEditor) return root
        if (root is Container) {
            for (child in root.components) {
                val found = findSettingsEditor(child)
                if (found != null) return found
            }
        }
        return null
    }

    @RequiresEdt
    private fun settingsEditor(): SettingsEditor? {
        for (window in Window.getWindows()) {
            if (!window.isShowing) continue
            val found = findSettingsEditor(window)
            if (found != null) return found
        }
        return null
    }

    private fun settingsRoot(): JComponent? = settingsEditor()?.editor

    private fun closeSettings() {
        val component = edt { settingsEditor()?.let { it.editor ?: it } } ?: return
        edt { ShowSettingsUtil.getInstance().closeSettings(project, component) }
        awaitEdt("settings dialog to close", 10_000) { settingsEditor() == null }
    }

    private fun openSettings(value: String) {
        val id = when (value) {
            "providers" -> ProvidersPage
            "autoApproveSettings" -> AutoApprovePage
            "profile" -> ProfilePage
            "about" -> AboutPage
            "integrations" -> "ai.kilocode.jetbrains.settings.integrations"
            else -> error("unknown page")
        }
        closeSettings()
        settingsFailure = null
        log.info("Requesting settings $id")
        ApplicationManager.getApplication().invokeLater({
            try {
                log.info("Opening settings $id")
                ShowSettingsUtil.getInstance().showSettingsDialog(
                    project,
                    Predicate { cfg: Configurable -> cfg is ConfigurableWithId && cfg.getId() == id },
                    Consumer { _: Configurable -> },
                )
                log.info("Settings call returned $id")
            } catch (err: Throwable) {
                log.warn("Settings call failed $id", err)
                settingsFailure = err
            }
        }, ModalityState.any())
        val deadline = System.currentTimeMillis() + 30_000
        var seen = "no dialog"
        while (true) {
            val ready = edt {
                settingsFailure?.let { throw it }
                val editor = settingsEditor()
                if (editor == null) {
                    val wins = Window.getWindows().filter { it.isShowing }.joinToString("|") {
                        "${it.javaClass.simpleName}[${(it as? Frame)?.title ?: (it as? Dialog)?.title ?: ""}]"
                    }
                    seen = "no settings editor; windows=$wins"
                    return@edt false
                }
                val selected = editor.selectedConfigurableId
                val root = editor.editor
                seen = "selected=$selected root=${root?.javaClass?.name}"
                selected == id && root != null
            }
            if (ready) {
                log.info("Opened settings $id ($seen)")
                return
            }
            checkAlive()
            check(System.currentTimeMillis() < deadline) { "Timed out waiting for settings dialog $id ($seen)" }
            pause(100)
        }
    }

    @RequiresEdt
    private fun ui(action: String, value: String): Map<String, String> {
        val root = manager()?.component
        val views = root?.visible()?.toList().orEmpty()
        val prompt = views.filterIsInstance<PromptPanel>().firstOrNull()
        val card = views.filterIsInstance<PermissionView>().firstOrNull()
        val page = settingsRoot()
        when (action) {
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
            "switch" -> {
                val combo = checkNotNull(page).visible().filterIsInstance<JComboBox<*>>().single()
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
                val session = views.filterIsInstance<SessionUi>().lastOrNull()
                val transcript = views.filterIsInstance<SessionMessageListPanel>().firstOrNull()
                val toggle = page?.visible()?.filterIsInstance<AbstractButton>()
                    ?.firstOrNull { it.javaClass.simpleName == "SettingsToggle" }
                val combo = page?.visible()?.filterIsInstance<JComboBox<*>>()?.firstOrNull()
                val shield = prompt?.visible()?.filterIsInstance<AbstractButton>()
                    ?.firstOrNull { it.javaClass.simpleName == "AutoApproveButton" }
                val add = page?.visible()?.filterIsInstance<ActionToolbar>()
                    ?.flatMap { toolbar ->
                        val group = toolbar.actionGroup
                        val actions = (group as? DefaultActionGroup)?.getChildActionsOrStubs()
                            ?: group.getChildren(event(group))
                        actions.asSequence()
                    }
                    ?.firstOrNull { it.templateText == KiloBundle.message("settings.providers.addCustom") }
                    ?.let { event(it).also(it::update).presentation }
                val headerPanel = views.filterIsInstance<SessionHeaderPanel>().firstOrNull()
                val costLabel = headerPanel?.let { field(it, "cost") as? JLabel }
                val headerBody = headerPanel?.let { field(it, "body") as? Component }
                return mapOf(
                    "org" to service<KiloAppService>().state.value.profile?.currentOrgId.orEmpty(),
                    "policy" to service<KiloAppService>().state.value.policy.status,
                    "session" to session?.id.orEmpty(),
                    "state" to transcript?.stateName().orEmpty(),
                    "text" to transcript?.messageText("assistant").orEmpty(),
                    "header" to headerPanel?.text().orEmpty(),
                    "headerExpanded" to (headerPanel != null && headerBody?.parent === headerPanel).toString(),
                    "cost" to costLabel?.text.orEmpty(),
                    "costVisible" to costLabel?.isVisible.toString(),
                    "costTip" to costLabel?.toolTipText.orEmpty(),
                    "costAccessible" to costLabel?.accessibleContext?.accessibleName.orEmpty(),
                    "prompt" to (prompt != null).toString(),
                    "auto" to session?.auto.toString(),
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
                    "settings" to page?.text().orEmpty(),
                    "add" to add?.isEnabled.toString(),
                    "visible" to add?.isVisible.toString(),
                    "toggle" to toggle?.let { "${it.isEnabled}:${it.isSelected}" }.orEmpty(),
                    "options" to combo?.let {
                        (0 until it.itemCount).joinToString("\n") { index -> it.getItemAt(index).toString() }
                    }.orEmpty(),
                    "account" to combo?.selectedItem?.toString().orEmpty(),
                    "notification" to challenge?.takeUnless { it.isExpired }?.content.orEmpty(),
                )
            }
            else -> error("unknown command $action")
        }
        return emptyMap()
    }

    private data class WorktreeRow(val path: String, val id: String, val branch: String, val main: Boolean)

    private fun readField(target: Any, name: String): Any? {
        var type: Class<*>? = target.javaClass
        while (type != null) {
            try {
                val field = type.getDeclaredField(name)
                field.isAccessible = true
                return field.get(target)
            } catch (_: NoSuchFieldException) {
                type = type.superclass
            }
        }
        return null
    }

    private fun invokeMethod(target: Any, name: String, vararg args: Any?): Any? {
        val method = target.javaClass.methods.firstOrNull { candidate ->
            if (candidate.name != name || candidate.parameterCount != args.size) return@firstOrNull false
            candidate.parameterTypes.zip(args).all { (type, arg) ->
                arg == null || if (type.isPrimitive) {
                    when (type) {
                        java.lang.Boolean.TYPE -> arg is Boolean
                        java.lang.Integer.TYPE -> arg is Int
                        java.lang.Long.TYPE -> arg is Long
                        else -> false
                    }
                } else type.isInstance(arg)
            }
        } ?: error("Missing method $name(${args.size}) on ${target.javaClass.name}")
        return try {
            method.invoke(target, *args)
        } catch (err: java.lang.reflect.InvocationTargetException) {
            throw err.cause ?: err
        }
    }

    private fun entryKey(value: Any?): String? =
        value?.let { runCatching { invokeMethod(it, "getKey") as? String }.getOrNull() }

    private fun agentTree(panel: AgentManagerPanel): Any =
        readField(panel, "tree") ?: error("Agent Manager tree is missing")

    private fun agentView(panel: AgentManagerPanel): JTree =
        readField(agentTree(panel), "view") as? JTree ?: error("Agent Manager tree view is missing")

    private fun treePaths(view: JTree): Map<String, TreePath> {
        val result = linkedMapOf<String, TreePath>()
        for (index in 0 until view.rowCount) {
            val path = view.getPathForRow(index) ?: continue
            val key = entryKey(path.lastPathComponent) ?: continue
            result[key] = path
        }
        return result
    }

    private fun worktreeRows(panel: AgentManagerPanel): List<WorktreeRow> {
        val controller = readField(panel, "controller") ?: return emptyList()
        val model = invokeMethod(controller, "getModel") ?: return emptyList()
        val size = invokeMethod(model, "getSize") as? Int ?: return emptyList()
        return (0 until size).mapNotNull { index ->
            val dto = invokeMethod(model, "getElementAt", index) ?: return@mapNotNull null
            val path = (invokeMethod(dto, "getPath") as? String).orEmpty()
            val id = (invokeMethod(dto, "getId") as? String) ?: path
            val branch = (invokeMethod(dto, "getBranch") as? String).orEmpty()
            val main = (runCatching { invokeMethod(dto, "getMain") }.getOrNull() as? Boolean)
                ?: (runCatching { invokeMethod(dto, "isMain") }.getOrNull() as? Boolean) ?: false
            WorktreeRow(path, id, branch, main)
        }
    }

    private fun openWorktree() {
        val window = toolWindow() ?: error("Kilo tool window is missing")
        edt {
            ToolWindowManager.getInstance(project).getToolWindow("Project")?.hide()
            window.show()
            window.component.validate()
            window.component.repaint()
        }
        awaitEdt("Kilo Agent Manager panel", 30_000) { agentPanel() != null }
        val panel = checkNotNull(edt { agentPanel() })
        edt {
            val content = window.contentManager.contents.firstOrNull { agentPanel(it) === panel }
                ?: error("Kilo Agent Manager content is missing")
            window.contentManager.setSelectedContent(content, true)
            window.component.validate()
            window.component.repaint()
        }
    }

    private fun worktreeSection(title: String): Map<String, String> = edt {
        val panel = agentPanel() ?: error("Agent Manager panel is missing")
        val ordering = readField(panel, "ordering") ?: error("Agent Manager layout is missing")
        val section = invokeMethod(ordering, "create", title) ?: error("Section was not created")
        val sync = panel.javaClass.getDeclaredMethod("sync").apply { isAccessible = true }
        sync.invoke(panel)
        mapOf("key" to (invokeMethod(section, "getKey") as String))
    }

    private fun collapseWorktree(key: String) = edt {
        val view = agentView(agentPanel() ?: error("Agent Manager panel is missing"))
        val path = treePaths(view)[key] ?: error("Row $key is not visible in the Agent Manager tree")
        view.collapsePath(path)
    }

    private fun selectWorktree(key: String) = edt {
        val tree = agentTree(agentPanel() ?: error("Agent Manager panel is missing"))
        val selected = invokeMethod(tree, "select", key, true, true) as Boolean
        check(selected) { "Row $key is not available in the Agent Manager tree" }
        invokeMethod(tree, "focus")
    }

    private fun worktreeStatus(): Map<String, String> = edt {
        val panel = agentPanel() ?: return@edt mapOf("panel" to "false")
        val tree = agentTree(panel)
        val view = agentView(panel)
        val selected = entryKey(invokeMethod(tree, "selected")).orEmpty()
        val hidden = (invokeMethod(tree, "hidden") as? List<*>)?.mapNotNull(::entryKey).orEmpty()
        val visible = (0 until view.rowCount).mapNotNull { index ->
            val path = view.getPathForRow(index) ?: return@mapNotNull null
            val leaf = path.lastPathComponent
            val key = entryKey(leaf) ?: return@mapNotNull null
            val title = leaf.toString()
            "${path.pathCount - 1}|${view.isExpanded(path)}|$key|$title"
        }
        val rows = worktreeRows(panel).joinToString("\n") { "${it.path}|${it.id}|${it.branch}|${it.main}" }
        val editors = FileEditorManager.getInstance(project)
        val chosen = editors.selectedFiles
        val open = editors.openFiles.joinToString("\n") { file ->
            val path = if (file is KiloVirtualFile) file.path.params["path"].orEmpty() else file.path
            "$path|${if (chosen.contains(file)) "selected" else "background"}"
        }
        mapOf(
            "panel" to "true",
            "selected" to selected,
            "hidden" to hidden.joinToString("\n"),
            "visible" to visible.joinToString("\n"),
            "rows" to rows,
            "selectedFiles" to chosen.joinToString("\n") { it.path },
            "openFiles" to open,
        )
    }

    private fun openWorktreeDialog() {
        val panel = checkNotNull(edt { agentPanel() })
        val group = ActionManager.getInstance().getAction("Kilo.AgentManager.Add") as? ActionGroup
            ?: error("Kilo Agent Manager Add action is missing")
        val context = object : DataContext {
            override fun getData(dataId: String): Any? = when {
                SidePanelKeys.MODE.`is`(dataId) -> SidePanelMode.AGENT_MANAGER
                SidePanelKeys.WORKTREE_PANEL.`is`(dataId) -> panel
                else -> null
            }
        }
        val probe = AnActionEvent.createEvent(group, DataContext.EMPTY_CONTEXT, null, "Kilo.AgentManager.Add", ActionUiKind.NONE, null)
        val local = edt {
            group.getChildren(probe).firstOrNull {
                it.templateText == KiloBundle.message("agentManager.add.local")
            } ?: error("New Worktree action is missing from Kilo Agent Manager Add")
        }
        ApplicationManager.getApplication().invokeLater({
            try {
                val event = AnActionEvent.createEvent(local, context, null, "Kilo.AgentManager.Add", ActionUiKind.NONE, null)
                local.actionPerformed(event)
            } catch (err: Throwable) {
                log.warn("Worktree dialog failed", err)
            }
        }, ModalityState.any())
    }

    private fun dialogComponents(): List<Component> {
        val dialogs = Window.getWindows().filter { it.isShowing && it is Dialog }
        val source = dialogs.ifEmpty { Window.getWindows().filter { it.isShowing && it !is Frame } }
        return source.flatMap { it.visible().toList() }
    }

    private fun sectionTitle(item: Any?): String {
        if (item == null) return ""
        if (item.javaClass.simpleName == "None") return ""
        return (runCatching { invokeMethod(item, "getTitle") as? String }.getOrNull()).orEmpty()
    }

    private fun sectionCombo(components: List<Component>): JComboBox<*>? =
        components.filterIsInstance<JComboBox<*>>().firstOrNull { combo ->
            (0 until combo.itemCount).any { index ->
                combo.getItemAt(index)?.javaClass?.name?.contains("AgentManagerLayout") == true
            }
        }

    private fun dialogTabs(components: List<Component>): JBTabs? =
        components.filterIsInstance<JBTabs>().firstOrNull()

    private fun branchPicker(components: List<Component>): JComboBox<*>? =
        components.filterIsInstance<JComboBox<*>>().firstOrNull { it.javaClass.simpleName == "BranchPicker" }

    private fun pickerValue(combo: JComboBox<*>?): String {
        if (combo == null) return ""
        val field = combo.editor?.editorComponent as? JTextComponent
        return (field?.text ?: combo.selectedItem?.toString().orEmpty()).trim()
    }

    private fun submitButton(components: List<Component>): AbstractButton? =
        components.filterIsInstance<AbstractButton>().firstOrNull {
            it.isShowing && (
                it.text == KiloBundle.message("worktree.dialog.create") ||
                    it.text == KiloBundle.message("worktree.dialog.import")
            )
        }

    private fun worktreeDialogStatus(): Map<String, String> = edt {
        val components = dialogComponents().filter { it.isShowing }
        val prompt = components.filterIsInstance<PromptPanel>().firstOrNull { it.isShowing }
        val combo = sectionCombo(components)
        val tabs = dialogTabs(components)
        val picker = branchPicker(components)
        val button = submitButton(components)
        mapOf(
            "dialog" to (prompt != null && button != null).toString(),
            "tab" to (tabs?.selectedInfo?.text.orEmpty()),
            "prompt" to (prompt?.text().orEmpty()),
            "sections" to ((0 until (combo?.itemCount ?: 0)).joinToString("|") {
                sectionTitle(combo?.getItemAt(it)).ifEmpty { "(none)" }
            }),
            "section" to sectionTitle(combo?.selectedItem).ifEmpty { "(none)" },
            "enabled" to (button?.isEnabled == true).toString(),
            "submit" to (button?.text.orEmpty()),
            "pickerValue" to pickerValue(picker),
            "pickerOptions" to ((0 until (picker?.itemCount ?: 0)).joinToString("|") {
                picker?.getItemAt(it)?.toString().orEmpty()
            }),
            "buttons" to components.filterIsInstance<AbstractButton>()
                .filter { it.text.isNotBlank() }.joinToString("|") { it.text },
        )
    }

    private fun setWorktreeDialogPrompt(value: String) = edt {
        val prompt = dialogComponents().filter { it.isShowing }.filterIsInstance<PromptPanel>().firstOrNull()
            ?: error("New Worktree prompt is missing")
        prompt.setText(value)
    }

    private fun selectWorktreeDialogSection(value: String) = edt {
        val combo = sectionCombo(dialogComponents().filter { it.isShowing })
            ?: error("New Worktree section picker is missing")
        val index = (0 until combo.itemCount).firstOrNull { sectionTitle(combo.getItemAt(it)) == value }
            ?: error("Section $value is missing from the New Worktree picker")
        combo.selectedIndex = index
    }

    private fun selectWorktreeDialogTab(value: String) = edt {
        val tabs = dialogTabs(dialogComponents().filter { it.isShowing })
            ?: error("New Worktree tabs are missing")
        val info = tabs.tabs.firstOrNull { it.text == value }
            ?: error("Tab $value is missing from the New Worktree dialog")
        tabs.select(info, true)
        UIUtil.dispatchAllInvocationEvents()
    }

    private fun pickWorktreeDialog(value: String) = edt {
        val combo = branchPicker(dialogComponents().filter { it.isShowing })
            ?: error("New Worktree branch picker is missing")
        val index = (0 until combo.itemCount).firstOrNull { combo.getItemAt(it)?.toString() == value }
            ?: error("Option $value is missing from the New Worktree picker")
        combo.selectedItem = combo.getItemAt(index)
        (combo.editor?.editorComponent as? JTextComponent)?.text = value
        UIUtil.dispatchAllInvocationEvents()
        combo.isPopupVisible = false
    }

    private fun submitWorktreeDialog() {
        val panel = checkNotNull(edt { agentPanel() })
        val before = edt { worktreeRows(panel).map { it.id }.toSet() }
        edt {
            val button = submitButton(dialogComponents().filter { it.isShowing })
                ?: error("Worktree dialog submit button is missing")
            check(button.isEnabled) { "Worktree dialog submit button is disabled" }
            button.doClick()
        }
        awaitEdt("New Worktree creation to start", 20_000) {
            worktreeRows(panel).any { it.id !in before }
        }
    }

    private fun openFile(value: String) = edt {
        val file = File(dir, value)
        check(file.exists()) { "File is missing: $value" }
        val virtual = LocalFileSystem.getInstance().refreshAndFindFileByIoFile(file)
            ?: error("Cannot find file: $value")
        FileEditorManager.getInstance(project).openFile(virtual, true)
    }

    private fun openWorktreeEditor(key: String) = edt {
        val panel = agentPanel() ?: error("Agent Manager panel is missing")
        val item = invokeDeclared(panel, "item", key) ?: error("Worktree $key is not available")
        invokeDeclared(panel, "open", item, true, true)
    }

    @RequiresEdt
    private fun invokeDeclared(target: Any, name: String, vararg args: Any?): Any? {
        var type: Class<*>? = target.javaClass
        while (type != null) {
            val method = type.declaredMethods.firstOrNull { candidate ->
                candidate.name == name && candidate.parameterCount == args.size &&
                    candidate.parameterTypes.indices.all { index ->
                        val value = args[index]
                        value == null || candidate.parameterTypes[index].isInstance(value) ||
                            value is Number && candidate.parameterTypes[index].name == "int"
                    }
            }
            if (method != null) {
                method.isAccessible = true
                return method.invoke(target, *args)
            }
            type = type.superclass
        }
        error("Missing declared method $name(${args.size}) on ${target.javaClass.name}")
    }

    private fun focusWorktree(value: String) = edt {
        val editors = FileEditorManager.getInstance(project)
        val file = editors.openFiles.filterIsInstance<KiloVirtualFile>().firstOrNull {
            it.path.params["path"] == value
        } ?: error("Worktree editor is not open: $value")
        editors.openFile(file, true)
    }

    private suspend fun worktreeSessions(directory: String): Map<String, String> {
        val sessions = project.service<KiloSessionService>()
        val listed = sessions.sessionsFor(directory).sessions
        val messages = mutableListOf<String>()
        for (session in listed) {
            for (item in sessions.messages(session.id, directory)) {
                val text = item.parts.filter { it.type == "text" }.mapNotNull { it.text }.joinToString(" ")
                messages += "${session.id}|${item.info.role}|$text"
            }
        }
        return mapOf(
            "ids" to listed.joinToString("\n") { it.id },
            "messages" to messages.joinToString("\n"),
        )
    }

    private fun hostedComponents(): List<Component> =
        Window.getWindows().filter { it.isShowing }.flatMap { it.visible().toList() }

    private fun hostedCombo(): JComboBox<*>? = hostedComponents().filterIsInstance<JComboBox<*>>().firstOrNull {
        it.accessibleContext.accessibleName == KiloBundle.message("hosted.workspace.dialog.environment")
    }

    private fun agentPanel(content: com.intellij.ui.content.Content): AgentManagerPanel? {
        val provider = content.component as? DataProvider ?: return null
        if (provider.getData(SidePanelKeys.MODE.name) != SidePanelMode.AGENT_MANAGER) return null
        return provider.getData(SidePanelKeys.WORKTREE_PANEL.name) as? AgentManagerPanel
    }

    private fun agentPanel(): AgentManagerPanel? =
        toolWindow()?.contentManager?.contents?.firstNotNullOfOrNull(::agentPanel)

    private fun openHosted() {
        val window = toolWindow() ?: error("Kilo tool window is missing")
        edt {
            ToolWindowManager.getInstance(project).getToolWindow("Project")?.hide()
            window.show()
            window.component.validate()
            window.component.repaint()
        }
        awaitEdt("Kilo Agent Manager panel", 30_000) { agentPanel() != null }
        val panel = checkNotNull(edt { agentPanel() })
        edt {
            val content = window.contentManager.contents.firstOrNull { agentPanel(it) === panel }
                ?: error("Kilo Agent Manager content is missing")
            window.contentManager.setSelectedContent(content, true)
            window.component.validate()
            window.component.repaint()
        }
        val hosted = project.service<KiloHostedService>()
        awaitEdt("Cloud workspace action ready", 30_000) {
            hosted.enabled() && !hosted.state.value.repositoryUrl.isNullOrBlank()
        }
        awaitEdt("Agent Manager hosted state", 30_000) {
            val field = panel.javaClass.getDeclaredField("hostedState").apply { isAccessible = true }
            val state = field.get(panel) as KiloHostedService.HostedState
            state.enabled && !state.repositoryUrl.isNullOrBlank() && !state.signedOut
        }
        val group = ActionManager.getInstance().getAction("Kilo.AgentManager.Add") as? ActionGroup
            ?: error("Kilo Agent Manager Add action is missing")
        val context = object : DataContext {
            override fun getData(dataId: String): Any? = when {
                SidePanelKeys.MODE.`is`(dataId) -> SidePanelMode.AGENT_MANAGER
                SidePanelKeys.WORKTREE_PANEL.`is`(dataId) -> panel
                else -> null
            }
        }
        val probe = AnActionEvent.createEvent(group, DataContext.EMPTY_CONTEXT, null, "Kilo.AgentManager.Add", ActionUiKind.NONE, null)
        val cloud = edt {
            group.getChildren(probe).firstOrNull {
                it.templateText == KiloBundle.message("agentManager.add.cloud")
            } ?: error("Cloud Task action is missing from Kilo Agent Manager Add")
        }
        ApplicationManager.getApplication().invokeLater({
            try {
                val event = AnActionEvent.createEvent(cloud, context, null, "Kilo.AgentManager.Add", ActionUiKind.NONE, null)
                cloud.actionPerformed(event)
            } catch (err: Throwable) {
                log.warn("Hosted dialog failed", err)
            }
        }, ModalityState.any())
    }

    private fun hostedStatus(): Map<String, String> = edt {
        val components = hostedComponents().filter { it.isShowing }
        val combo = components.filterIsInstance<JComboBox<*>>().firstOrNull {
            it.accessibleContext.accessibleName == KiloBundle.message("hosted.workspace.dialog.environment")
        }
        val additional = components.filterIsInstance<JLabel>().firstOrNull {
            it.text == KiloBundle.message("hosted.workspace.repositories.title")
        }
        val gears = components.filterIsInstance<AbstractButton>().filter {
            it.toolTipText == KiloBundle.message("hosted.workspace.dialog.profile.manage") ||
                it.toolTipText == KiloBundle.message("hosted.workspace.dialog.environment.manage")
        }
        val editors = FileEditorManager.getInstance(project)
        val hosted = editors.openFiles.mapNotNull { file ->
            val kilo = file as? KiloVirtualFile ?: return@mapNotNull null
            if (kilo.path.kind != HostedWorkspaceEditorKind.ID) return@mapNotNull null
            kilo.path.params[HostedWorkspaceEditorKind.WORKSPACE].orEmpty()
        }
        val selected = (editors.selectedEditor?.file as? KiloVirtualFile)
            ?.takeIf { it.path.kind == HostedWorkspaceEditorKind.ID }
            ?.path?.params?.get(HostedWorkspaceEditorKind.WORKSPACE)
            .orEmpty()
        mapOf(
            "dialog" to (combo != null).toString(),
            "enabled" to (combo?.isEnabled == true).toString(),
            "items" to ((0 until (combo?.itemCount ?: 0)).joinToString("|") { combo?.getItemAt(it).toString() }),
            "selected" to (combo?.selectedIndex ?: -1).toString(),
            "selectedText" to (combo?.selectedItem?.toString().orEmpty()),
            "additional" to (additional != null).toString(),
            "additionalEnabled" to (additional?.isEnabled == true).toString(),
            "gears" to gears.size.toString(),
            "hostedEditors" to hosted.joinToString("|"),
            "hostedSelected" to selected,
            "buttons" to components.filterIsInstance<AbstractButton>()
                .filter { it.text.isNotBlank() }.joinToString("|") { it.text },
        )
    }

    @RequiresEdt
    private fun event(action: AnAction) =
        AnActionEvent.createEvent(action, DataContext.EMPTY_CONTEXT, null, "policy", ActionUiKind.NONE, null)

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

    companion object {
        private const val ProvidersPage = "ai.kilocode.jetbrains.settings.providers"
        private const val AutoApprovePage = "ai.kilocode.jetbrains.settings.autoApprove"
        private const val ProfilePage = "ai.kilocode.jetbrains.settings.profile"
        private const val AboutPage = "ai.kilocode.jetbrains.settings.advanced"
    }
}
