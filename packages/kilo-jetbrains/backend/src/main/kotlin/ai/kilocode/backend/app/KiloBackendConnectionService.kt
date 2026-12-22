package ai.kilocode.backend.app

import ai.kilocode.backend.cli.CliServer
import ai.kilocode.backend.cli.KiloBackendHttpClients
import ai.kilocode.backend.cli.KiloCliDataParser
import ai.kilocode.log.ChatLogSummary
import ai.kilocode.log.KiloLog
import ai.kilocode.jetbrains.api.client.DefaultApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

sealed class ConnectionState {
    data object Disconnected : ConnectionState()
    data class Downloading(val percent: Int, val version: String, val platform: String) : ConnectionState()
    data object Connecting : ConnectionState()
    data class Connected(val port: Int, val password: String) : ConnectionState()
    /** [code] is the CLI's exit code when it exited before announcing a port. */
    data class Error(val message: String, val details: String? = null, val code: Int? = null) : ConnectionState()
}

data class SseEvent(val type: String, val data: String)

/**
 * Manages the CLI server connection: SSE stream, health polling, heartbeat,
 * and automatic reconnection.
 *
 * Uses two separate OkHttp clients mirroring the VS Code architecture:
 * - [apiClient]: no call/read timeout — used for the generated API client and SSE
 * - app-load client: bounded timeout — used for startup REST calls
 * - [healthClient]: 3 s timeout — used only for `/global/health` polling
 *
 * The generated [DefaultApi] is configured with [apiClient] and exposed via [api]
 * for typed access to all CLI server endpoints.
 *
 * Concurrency is handled by the owning [KiloBackendAppService] — `connect`,
 * `restart`, and `reinstall` are called under its mutex. Internal reconnect
 * attempts delegate back to the owner via [onReconnect].
 *
 * Not a service — owned and instantiated by [KiloBackendAppService].
 */
class KiloConnectionService(
  private val cs: CoroutineScope,
  private val server: CliServer,
  private val onReconnect: () -> Unit,
  private val log: KiloLog,
  private val appLoadTimeoutMs: Long,
  private val healthPollIntervalMs: Long = HEALTH_POLL_INTERVAL_MS,
) {

    constructor(
      cs: CoroutineScope,
      server: CliServer,
      onReconnect: () -> Unit,
    ) : this(cs, server, onReconnect, KiloLog.create(KiloConnectionService::class.java), 30_000L)

    constructor(
      cs: CoroutineScope,
      server: CliServer,
      onReconnect: () -> Unit,
      log: KiloLog,
    ) : this(cs, server, onReconnect, log, 30_000L)

    companion object {
        private const val HEARTBEAT_TIMEOUT_MS = 15_000L
        private const val HEALTH_POLL_INTERVAL_MS = 10_000L
        private const val RECONNECT_DELAY_MS = 250L
        private const val SSE_CONNECT_TIMEOUT_MS = 5_000L
    }

    // Test seams: expose reconnect scheduling and health-poll completion.
    @Volatile internal var onScheduleReconnect: ((String) -> Unit)? = null
    @Volatile internal var onHealthPollFinished: ((Boolean) -> Unit)? = null
    // Test seam: runs after clients close, before any later disconnect publication.
    @Volatile internal var afterClientsClosed: (() -> Unit)? = null

    private val _state = MutableStateFlow<ConnectionState>(ConnectionState.Disconnected)
    val state: StateFlow<ConnectionState> = _state.asStateFlow()

    private val _events = MutableSharedFlow<SseEvent>(extraBufferCapacity = 64)
    val events: SharedFlow<SseEvent> = _events.asSharedFlow()
    private val queue = Channel<SseEvent>(Channel.UNLIMITED)
    private val lock = Any()
    private val eventJob = cs.launch {
        for (event in queue) _events.emit(event)
    }

    /** Generated API client — null when disconnected. */
    var api: DefaultApi? = null
        private set

    /** OkHttp client used for API calls — no call/read timeout. Null when disconnected. */
    var apiClient: OkHttpClient? = null
        private set
    var appLoadApi: DefaultApi? = null
        private set
    var appLoadClient: OkHttpClient? = null
        private set
    private var healthClient: OkHttpClient? = null
    /** Port the CLI server is listening on. Zero when disconnected. */
    var port = 0
        private set
    private var password = ""

    private val source = AtomicReference<EventSource?>(null)
    private val lastEvent = AtomicLong(0L)
    @Volatile private var disposed = false
    private var heartbeatJob: Job? = null
    private var healthJob: Job? = null
    private var processJob: Job? = null
    private var reconnectJob: Job? = null
    private var timeoutJob: Job? = null

    /**
     * Open a connection to the CLI server.
     *
     * Called under [KiloBackendAppService]'s mutex — no internal guard needed.
     */
    suspend fun connect() {
        open()
    }

    /**
     * Kill the CLI process and restart it. Tears down all connections first.
     *
     * Called under [KiloBackendAppService]'s mutex.
     */
    suspend fun restart() {
        log.info("restart: initiated — tearing down current connection")
        teardown()
        log.info("restart: teardown complete — spawning new CLI process")
        open()
        log.info("restart: open() returned — CLI process started")
    }

    /**
     * Kill the CLI process, re-download the binary, and restart.
     *
     * Called under [KiloBackendAppService]'s mutex.
     */
    suspend fun reinstall() {
        log.info("reinstall: initiated — tearing down current connection")
        teardown()
        log.info("reinstall: teardown complete — setting forceExtract flag")
        server.forceExtract = true
        log.info("reinstall: spawning new CLI process (binary will be re-downloaded)")
        open()
        log.info("reinstall: open() returned — CLI process started with fresh binary")
    }

    /**
     * Full teardown: cancel all jobs, close SSE, shutdown HTTP clients, kill process.
     *
     * Order matters — reconnect/health/heartbeat jobs are cancelled first so they
     * cannot race with the SSE close or process kill.
     */
    private fun teardown() {
        log.info("teardown: cancelling background jobs (reconnect, heartbeat, health, process)")
        reconnectJob?.cancel()
        heartbeatJob?.cancel()
        healthJob?.cancel()
        processJob?.cancel()
        timeoutJob?.cancel()
        // Publish the disconnect before closing clients: a health poll woken by
        // the client shutdown must not observe Connected and schedule a reconnect
        // that could cancel the replacement CLI's SSE.
        setState(ConnectionState.Disconnected)
        log.info("teardown: closing SSE event source")
        source.getAndSet(null)?.cancel()
        log.info("teardown: shutting down OkHttp clients")
        close()
        afterClientsClosed?.invoke()
        log.info("teardown: killing CLI process via ServerManager.stop()")
        server.stop()
        log.info("teardown: complete")
    }

    private suspend fun open() {
        source.getAndSet(null)?.cancel()
        close()
        processJob?.cancel()
        healthJob?.cancel()
        timeoutJob?.cancel()

        setState(ConnectionState.Connecting)

        val result = server.init(
            onProgress = { item -> setState(ConnectionState.Downloading(item.percent, item.version, item.platform)) },
            onResolved = { setState(ConnectionState.Connecting) },
        )

        if (result is CliServer.State.Error) {
            setState(ConnectionState.Error(result.message, result.details, result.code))
            return
        }

        val ready = result as CliServer.State.Ready
        setState(ConnectionState.Connecting)
        port = ready.port
        password = ready.password

        // Create dual OkHttp clients (bundled — no IntelliJ platform deps)
        val ac = KiloBackendHttpClients.api(password)
        val lc = KiloBackendHttpClients.appLoad(password, appLoadTimeoutMs)
        val hc = KiloBackendHttpClients.health(password)
        apiClient = ac
        appLoadClient = lc
        healthClient = hc

        // Configure generated API client with the no-timeout api client
        api = DefaultApi(basePath = "http://127.0.0.1:$port", client = ac)
        appLoadApi = DefaultApi(basePath = "http://127.0.0.1:$port", client = lc)

        startSse()
        startHeartbeatWatcher()
        healthJob = healthLoop()
        server.process()?.let { proc ->
            processJob = monitorProcess(proc)
        }
    }

    private fun startSse() {
        val http = apiClient ?: return
        val request = Request.Builder()
            .url("http://127.0.0.1:$port/global/event")
            .header("Accept", "text/event-stream")
            // Forking replays the whole copied transcript as durable "sync" events on top of the
            // ordinary ones. Nothing here consumes "sync" payloads, so this only spares the reader a
            // duplicate event per copied message and part.
            .header("x-kilo-sse-skip-fork-sync", "1")
            .build()

        val factory = EventSources.createFactory(
            http.newBuilder()
                .callTimeout(0, TimeUnit.MILLISECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .build()
        )
        // Reset heartbeat timestamp before connecting so the watcher
        // doesn't fire against a stale timestamp from the old connection.
        lastEvent.set(System.currentTimeMillis())
        val src = factory.newEventSource(request, listener)
        source.compareAndSet(null, src)
        if (source.get() !== src) {
            src.cancel()
            return
        }
        log.info("SSE: connecting to port $port")
        timeoutJob?.cancel()
        timeoutJob = cs.launch {
            delay(SSE_CONNECT_TIMEOUT_MS)
            if (source.get() !== src) return@launch
            if (_state.value !is ConnectionState.Connecting) return@launch
            log.warn("SSE: connection timed out - scheduling reconnect")
            source.getAndSet(null)?.cancel()
            scheduleReconnect()
        }
    }

    private val listener = object : EventSourceListener() {
        override fun onOpen(src: EventSource, response: Response) {
            source.compareAndSet(null, src)
            if (source.get() !== src) return
            if (response.request.url.port != port) return
            timeoutJob?.cancel()
            log.info("SSE: connected")
            setState(ConnectionState.Connected(port, password))
            lastEvent.set(System.currentTimeMillis())
        }

        override fun onEvent(src: EventSource, id: String?, type: String?, data: String) {
            if (source.get() !== src) return
            synchronized(lock) {
                if (disposed) return@synchronized
                lastEvent.set(System.currentTimeMillis())
                val kind = type ?: KiloCliDataParser.extractEventType(data)
                log.debug { "evt=$kind bytes=${data.length} hasId=${id != null} ${ChatLogSummary.body(data)}" }
                val result = queue.trySend(SseEvent(type = kind, data = data))
                if (result.isFailure && !disposed) {
                    log.warn("SSE: event queue rejected type=$kind", result.exceptionOrNull())
                }
            }
        }

        override fun onClosed(src: EventSource) {
            if (source.get() !== src) return
            timeoutJob?.cancel()
            log.info("SSE: stream closed — scheduling reconnect")
            scheduleReconnect()
        }

        override fun onFailure(src: EventSource, t: Throwable?, response: Response?) {
            if (source.get() !== src) return
            timeoutJob?.cancel()
            val raw = response?.body?.string()?.trim()?.ifEmpty { null }
            val body = raw?.let { ChatLogSummary.body(it) }
            val detail = t?.stackTraceToString() ?: body
            if (t != null) {
                log.warn("SSE: failure (${t.message}) code=${response?.code} body=${body ?: "none"} — scheduling reconnect", t)
            } else {
                log.warn("SSE: failure (HTTP ${response?.code}) body=${body ?: "none"} — scheduling reconnect")
            }
            setState(ConnectionState.Error(t?.message ?: "SSE connection failed (HTTP ${response?.code})", detail))
            scheduleReconnect()
        }
    }

    /**
     * Schedule a reconnect attempt. If the CLI process is still alive,
     * just reconnect SSE. Otherwise, delegate to [onReconnect] which
     * goes through [KiloBackendAppService]'s mutex for a full restart.
     */
    private fun scheduleReconnect() {
        if (disposed) return
        if (reconnectJob?.isActive == true) return
        onScheduleReconnect?.invoke("reconnect")
        reconnectJob = cs.launch {
            delay(RECONNECT_DELAY_MS)
            if (!isActive) return@launch

            val proc = server.process()

            if (proc?.isAlive == true) {
                log.info("SSE: reconnecting (process alive)")
                source.getAndSet(null)?.cancel()
                setState(ConnectionState.Connecting)
                startSse()
                return@launch
            }

            log.warn("CLI process not running — delegating full reconnect to AppService")
            onReconnect()
        }
    }

    private fun startHeartbeatWatcher() {
        heartbeatJob?.cancel()
        heartbeatJob = cs.launch {
            while (isActive) {
                delay(1_000)
                if (_state.value !is ConnectionState.Connected) continue
                val elapsed = System.currentTimeMillis() - lastEvent.get()
                if (elapsed > HEARTBEAT_TIMEOUT_MS) {
                    ensureActive()
                    log.warn("SSE: heartbeat timeout (${elapsed}ms) — forcing reconnect")
                    source.getAndSet(null)?.cancel()
                    scheduleReconnect()
                }
            }
        }
    }

    private fun healthLoop() = cs.launch(Dispatchers.IO) {
        while (isActive) {
            delay(healthPollIntervalMs)
            try {
                if (_state.value !is ConnectionState.Connected) continue
                val ok = checkHealth()
                ensureActive()
                if (!ok && _state.value is ConnectionState.Connected) {
                    log.warn("Health check failed — forcing SSE reconnect")
                    source.getAndSet(null)?.cancel()
                    scheduleReconnect()
                }
            } finally {
                onHealthPollFinished?.invoke(!isActive)
            }
        }
    }

    private fun checkHealth(): Boolean {
        val http = healthClient ?: return false
        return try {
            val req = Request.Builder()
                .url("http://127.0.0.1:$port/global/health")
                .build()
            http.newCall(req).execute().use { it.isSuccessful }
        } catch (e: Exception) {
            log.warn("kind=health-check port=$port failed message=${e.message}", e)
            false
        }
    }

    private fun monitorProcess(proc: Process) = cs.launch(Dispatchers.IO) {
        proc.waitFor()
        ensureActive()
        server.exited(proc)
        val code = proc.exitValue()
        log.warn("CLI process exited with code $code")
        source.getAndSet(null)?.cancel()
        setState(ConnectionState.Error("CLI process exited with code $code"))
        scheduleReconnect()
    }

    private fun close() {
        api = null
        appLoadApi = null
        apiClient?.let { KiloBackendHttpClients.shutdown(it) }
        apiClient = null
        appLoadClient?.let { KiloBackendHttpClients.shutdown(it) }
        appLoadClient = null
        healthClient?.let { KiloBackendHttpClients.shutdown(it) }
        healthClient = null
    }

    private fun setState(next: ConnectionState) {
        if (disposed) return
        _state.value = next
    }

    fun dispose() {
        disposed = true
        source.getAndSet(null)?.cancel()
        heartbeatJob?.cancel()
        healthJob?.cancel()
        processJob?.cancel()
        reconnectJob?.cancel()
        timeoutJob?.cancel()
        eventJob.cancel()
        queue.close()
        close()
        _state.value = ConnectionState.Disconnected
        log.info("KiloConnectionService disposed")
    }
}
