package ai.kilocode.backend.mcp

import ai.kilocode.backend.app.KiloAppState
import ai.kilocode.backend.app.KiloBackendAppService
import ai.kilocode.log.KiloLog
import ai.kilocode.rpc.KiloAgentManagerMcpRpcApi
import ai.kilocode.rpc.dto.AgentManagerMcpRequestDto
import ai.kilocode.rpc.dto.AgentManagerMcpResponseDto
import ai.kilocode.rpc.dto.AgentManagerMcpStatusDto
import com.intellij.openapi.Disposable
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.project.ProjectManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.nio.file.Path
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Owns the JetBrains Agent Manager MCP server: persisted enabled flag (off by default), loopback
 * HTTP listener, and dynamic registration of the server with the local Kilo CLI for open
 * directories. Tool calls are forwarded to the frontend Agent Manager services.
 */
@Service(Service.Level.APP)
class KiloAgentManagerMcpService internal constructor(
    private val cs: CoroutineScope,
    private val store: AgentManagerMcpStore,
    private val app: () -> KiloBackendAppService?,
    private val createServer: (String, List<KiloMcpTool>, suspend (String, JsonObject) -> String) -> KiloMcpServerHandle,
    private val log: KiloLog,
) : Disposable {
    constructor(cs: CoroutineScope) : this(
        cs,
        PropertiesAgentManagerMcpStore(),
        { service<KiloBackendAppService>() },
        { token, tools, invoke -> KiloAgentManagerMcpServer(token, tools, invoke) },
        LOG,
    )

    private val lock = Any()
    private val known = LinkedHashSet<String>()
    private val registered = LinkedHashSet<String>()
    private val inFlight = HashSet<String>()
    private val retries = ConcurrentHashMap<String, Retry>()
    private val pending = ConcurrentHashMap<String, CompletableDeferred<AgentManagerMcpResponseDto>>()
    private val requestsFlow = MutableSharedFlow<AgentManagerMcpRequestDto>(extraBufferCapacity = 64)
    private val subscribers = AtomicInteger()
    @Volatile private var handle: KiloMcpServerHandle? = null
    @Volatile private var watch: Job? = null
    @Volatile private var failure: String? = null
    private val random = SecureRandom()

    internal fun status(): AgentManagerMcpStatusDto {
        val server = handle
        val knownDirs = synchronized(lock) { known.toList() }
        val regDirs = synchronized(lock) { registered.toList() }
        val enabled = store.enabled()
        return AgentManagerMcpStatusDto(
            enabled = enabled,
            running = server != null,
            url = server?.url,
            token = server?.token,
            config = server?.let { snippet(it) },
            directories = knownDirs,
            registeredDirectories = regDirs,
            error = failure,
        )
    }

    suspend fun start(): AgentManagerMcpStatusDto {
        if (store.enabled()) {
            startServer()
            registerKnown()
        }
        return status()
    }

    suspend fun setEnabled(enabled: Boolean): AgentManagerMcpStatusDto {
        store.setEnabled(enabled)
        if (enabled) {
            startServer()
            registerKnown()
        } else {
            stopServer()
        }
        return status()
    }

    private data class Retry(val failures: Int, val nextAt: Long)

    /** Ensures the CLI knows about [directory] without blocking session or prompt creation. */
    fun ensureDirectory(directory: String) {
        val dir = normalize(directory) ?: return
        synchronized(lock) { known.add(dir) }
        scheduleRegistration(dir)
    }

    private fun scheduleRegistration(dir: String) {
        if (!store.enabled() || handle == null) return
        val app = serviceApp() ?: return
        if (app.appState.value !is KiloAppState.Ready) return
        val retry = retries[dir]
        if (retry != null && retry.nextAt > System.currentTimeMillis()) return
        synchronized(lock) {
            if (dir in registered || !inFlight.add(dir)) return
        }
        cs.launch {
            try {
                registerCli(dir)
            } finally {
                synchronized(lock) { inFlight.remove(dir) }
            }
        }
    }

    private fun markSuccess(directory: String) {
        retries.remove(directory)
    }

    private fun markFailure(directory: String) {
        val failures = (retries[directory]?.failures ?: 0) + 1
        retries[directory] = Retry(failures, System.currentTimeMillis() + mcpRegistrationBackoff(failures))
    }

    suspend fun registerDirectory(directory: String): AgentManagerMcpStatusDto {
        val dir = normalize(directory) ?: return status()
        synchronized(lock) { known.add(dir) }
        if (store.enabled() && handle != null) {
            val already = synchronized(lock) { dir in registered }
            if (!already) registerCli(dir)
        }
        return status()
    }

    fun requests(): Flow<AgentManagerMcpRequestDto> =
        requestsFlow.onStart { subscribers.incrementAndGet() }.onCompletion { subscribers.decrementAndGet() }

    fun respond(response: AgentManagerMcpResponseDto) {
        pending.remove(response.id)?.complete(response)
    }

    private fun startServer() {
        if (handle != null) return
        synchronized(lock) {
            if (handle != null) return
            val token = ByteArray(32).also(random::nextBytes).joinToString("") { "%02x".format(it) }
            failure = null
            val next = createServer(token, agentManagerMcpTools, ::invoke)
            handle = next
            watch = cs.launch { watchApp(next) }
            log.info("Agent Manager MCP server started at ${next.url}")
        }
    }

    private suspend fun stopServer() {
        val current: KiloMcpServerHandle?
        val dirs: List<String>
        synchronized(lock) {
            current = handle
            handle = null
            dirs = registered.toList()
            registered.clear()
            watch?.cancel()
            watch = null
            pending.values.forEach { it.completeExceptionally(IllegalStateException("Agent Manager MCP server stopped")) }
            pending.clear()
        }
        if (current != null) {
            try {
                withContext(NonCancellable) {
                    dirs.forEach { unregisterCli(it) }
                }
            } finally {
                runCatching { current.close() }
                log.info("Agent Manager MCP server stopped")
            }
        }
        failure = null
    }

    private suspend fun registerKnown() {
        for (dir in activeKnown()) registerCli(dir)
    }

    private suspend fun watchApp(server: KiloMcpServerHandle) {
        val app = serviceApp() ?: return
        coroutineScope {
            launch {
                app.appState.collect { state ->
                    if (handle !== server) return@collect
                    if (state is KiloAppState.Ready) {
                        val dirs = activeKnown().filterNot { dir -> synchronized(lock) { dir in registered } }
                        dirs.forEach { registerCli(it) }
                    } else {
                        synchronized(lock) { registered.clear() }
                    }
                }
            }
            launch {
                app.events.collect { event ->
                    if (handle !== server) return@collect
                    if (event.type != "server.instance.disposed" && event.type != "global.disposed") return@collect
                    synchronized(lock) { registered.clear() }
                    if (app.appState.value !is KiloAppState.Ready) return@collect
                    delay(RE_REGISTER_DELAY_MS)
                    activeKnown().forEach { registerCli(it) }
                }
            }
        }
    }

    private suspend fun invoke(tool: String, args: JsonObject): String {
        val dir = args["directory"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }?.let(::normalize)
            ?: defaultDirectory()
        val id = UUID.randomUUID().toString()
        val waiter = CompletableDeferred<AgentManagerMcpResponseDto>()
        pending[id] = waiter
        try {
            val ready = withTimeoutOrNull(SUBSCRIBER_TIMEOUT_MS) {
                while (subscribers.get() == 0) delay(SUBSCRIBER_POLL_MS)
                true
            }
            if (ready == null) throw IllegalStateException("JetBrains Agent Manager is not connected")
            requestsFlow.emit(AgentManagerMcpRequestDto(id, tool, args.toString(), dir))
            val response = withTimeout(TOOL_TIMEOUT_MS) { waiter.await() }
            if (!response.ok) throw IllegalStateException(response.error ?: "Agent Manager tool failed")
            return response.payload ?: "{}"
        } catch (err: TimeoutCancellationException) {
            throw IllegalStateException("Agent Manager tool timed out after ${TOOL_TIMEOUT_MS}ms")
        } catch (err: CancellationException) {
            throw err
        } finally {
            pending.remove(id)
        }
    }

    private fun openDirectories(): List<String>? {
        val projects = try {
            ProjectManager.getInstanceIfCreated()?.openProjects?.filterNot { it.isDisposed } ?: return null
        } catch (e: Exception) {
            return null
        }
        return projects.mapNotNull { project -> project.basePath?.takeIf { it.isNotBlank() }?.let(::normalize) }
    }

    private fun activeKnown(): List<String> {
        val open = openDirectories()
        return synchronized(lock) { activeKnownDirectories(open, known.toList()) }
    }

    private fun defaultDirectory(): String? {
        val open = openDirectories()
        if (open.isNullOrEmpty()) return null
        val recent = synchronized(lock) { known.lastOrNull { it in open } }
        return recent ?: open.firstOrNull()
    }

    private fun serviceApp(): KiloBackendAppService? = try {
        app()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }

    private suspend fun registerCli(directory: String): Boolean {
        val server = handle ?: return false
        val app = serviceApp() ?: return false
        if (app.appState.value !is KiloAppState.Ready) return false
        val http = app.http ?: return false
        val port = app.port
        val body = buildJsonObject {
            put("name", CLI_SERVER_NAME)
            putJsonObject("config") {
                put("type", "remote")
                put("url", server.url)
                putJsonObject("headers") { put("Authorization", "Bearer ${server.token}") }
                put("enabled", true)
                put("oauth", false)
                put("timeout", CLI_REQUEST_TIMEOUT_MS)
            }
        }
        val url = "http://127.0.0.1:$port/mcp?directory=${encode(directory)}"
        val request = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .post(body.toString().toRequestBody(JSON))
            .build()
        return try {
            val result = callCli(http, request)
            val (code, text) = result ?: return false
            if (code !in 200..299) {
                failure = "CLI MCP registration failed: HTTP $code"
                log.warn("Agent Manager MCP CLI registration failed for $directory: HTTP $code")
                markFailure(directory)
                synchronized(lock) { registered.remove(directory) }
                return false
            }
            if (failedStatus(text)) {
                failure = "CLI could not connect to the Agent Manager MCP server"
                log.warn("Agent Manager MCP CLI connection failed for $directory: $text")
                markFailure(directory)
                synchronized(lock) { registered.remove(directory) }
                return false
            }
            synchronized(lock) { if (handle === server) registered.add(directory) }
            markSuccess(directory)
            true
        } catch (err: CancellationException) {
            throw err
        } catch (err: Exception) {
            failure = err.message
            log.warn("Agent Manager MCP CLI registration failed for $directory", err)
            markFailure(directory)
            synchronized(lock) { registered.remove(directory) }
            false
        }
    }

    private suspend fun unregisterCli(directory: String) {
        val app = serviceApp() ?: return
        val http = app.http ?: return
        val url = "http://127.0.0.1:${app.port}/mcp/${encode(CLI_SERVER_NAME)}/disconnect?directory=${encode(directory)}"
        val request = Request.Builder().url(url).header("Accept", "application/json").post(ByteArray(0).toRequestBody(null)).build()
        try {
            val result = callCli(http, request) ?: return
            if (result.first !in 200..299) {
                log.warn("Agent Manager MCP CLI disconnect failed for $directory: HTTP ${result.first}")
            }
        } catch (err: CancellationException) {
            throw err
        } catch (err: Exception) {
            log.warn("Agent Manager MCP CLI disconnect failed for $directory", err)
        }
    }

    private suspend fun callCli(base: OkHttpClient, request: Request): Pair<Int, String>? = suspendCancellableCoroutine { cont ->
        val client = base.newBuilder()
            .callTimeout(CLI_HTTP_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .connectTimeout(CLI_CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .readTimeout(CLI_HTTP_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .writeTimeout(CLI_HTTP_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .build()
        val call = client.newCall(request)
        cont.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (cont.isActive) cont.resumeWith(Result.failure(e))
            }

            override fun onResponse(call: Call, response: Response) {
                val result = runCatching { response.use { it.code to it.body.string() } }
                if (cont.isActive) cont.resumeWith(result)
            }
        })
    }

    private fun failedStatus(body: String): Boolean = runCatching {
        val map = Json.parseToJsonElement(body).jsonObject
        val status = map[CLI_SERVER_NAME]?.jsonObject ?: return@runCatching false
        status["status"]?.jsonPrimitive?.contentOrNull == "failed"
    }.getOrDefault(false)

    private fun snippet(server: KiloMcpServerHandle): String = buildJsonObject {
        put("type", "remote")
        put("url", server.url)
        putJsonObject("headers") { put("Authorization", "Bearer ${server.token}") }
        put("enabled", true)
        put("oauth", false)
        put("timeout", CLI_REQUEST_TIMEOUT_MS)
    }.toString()

    private fun normalize(directory: String): String? = runCatching {
        Path.of(directory).toAbsolutePath().normalize().toString()
    }.getOrNull()

    private fun encode(value: String): String = URLEncoder.encode(value, StandardCharsets.UTF_8)

    override fun dispose() {
        synchronized(lock) {
            handle?.let { runCatching { it.close() } }
            handle = null
            watch?.cancel()
            watch = null
            pending.clear()
        }
    }

    private companion object {
        val LOG = KiloLog.create(KiloAgentManagerMcpService::class.java)
        const val CLI_SERVER_NAME = "kilo-jetbrains-agent-manager"
        const val CLI_REQUEST_TIMEOUT_MS = 300_000
        const val CLI_HTTP_TIMEOUT_MS = 10_000L
        const val CLI_CONNECT_TIMEOUT_MS = 5_000L
        const val TOOL_TIMEOUT_MS = 180_000L
        const val SUBSCRIBER_TIMEOUT_MS = 10_000L
        const val SUBSCRIBER_POLL_MS = 50L
        const val RE_REGISTER_DELAY_MS = 200L
        val JSON = "application/json".toMediaType()
    }
}

internal fun activeKnownDirectories(open: List<String>?, known: List<String>): List<String> = when {
    open == null -> known
    open.isEmpty() -> emptyList()
    else -> known.filter { it in open }
}

internal fun mcpRegistrationBackoff(failures: Int): Long =
    if (failures <= 0) 0 else minOf(60_000L, 5_000L shl minOf(failures - 1, 5))
