package ai.kilocode.backend.workspace

import ai.kilocode.backend.app.ConfigWarning
import ai.kilocode.backend.app.KiloBackendSessionManager
import ai.kilocode.backend.app.LoadError
import ai.kilocode.backend.app.SseEvent
import ai.kilocode.backend.cli.KiloBackendHttpClients
import ai.kilocode.backend.cli.KiloCliDataParser
import ai.kilocode.backend.cli.policy
import ai.kilocode.backend.cli.ResponseFailure
import ai.kilocode.backend.cli.bodyName
import ai.kilocode.backend.cli.bodySummary
import ai.kilocode.backend.cli.responseFailure
import ai.kilocode.log.KiloLog
import ai.kilocode.jetbrains.api.client.DefaultApi
import ai.kilocode.jetbrains.api.infrastructure.ClientError
import ai.kilocode.jetbrains.api.infrastructure.ClientException
import ai.kilocode.jetbrains.api.infrastructure.ServerError
import ai.kilocode.jetbrains.api.infrastructure.ServerException
import ai.kilocode.jetbrains.api.model.Agent
import ai.kilocode.rpc.dto.SessionDto
import ai.kilocode.rpc.dto.SessionListDto
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import okhttp3.OkHttpClient
import okhttp3.Request
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicReference

/**
 * Single entry point for all directory-scoped data: project catalog
 * (providers, agents, commands, skills) and session access.
 *
 * **Not an IntelliJ service** — a plain class created by
 * [KiloBackendWorkspaceManager] for each directory. Receives a
 * pre-connected [DefaultApi] — no null checks needed.
 *
 * Session operations delegate to [KiloBackendSessionManager] with
 * this workspace's [directory], so the frontend only needs one
 * object per directory.
 */
class KiloBackendWorkspace(
    val directory: String,
    private val cs: CoroutineScope,
    private val api: DefaultApi,
    private val http: OkHttpClient,
    private val port: Int,
    private val events: SharedFlow<SseEvent>,
    private val sessions: KiloBackendSessionManager,
    private val log: KiloLog,
) {
    companion object {
        private const val MAX_RETRIES = 3
        private const val RETRY_DELAY_MS = 1000L
        private const val WARNINGS_TIMEOUT_SECONDS = 5L
    }

    private val _state = MutableStateFlow<KiloWorkspaceState>(KiloWorkspaceState.Pending)
    val state: StateFlow<KiloWorkspaceState> = _state.asStateFlow()

    /**
     * Config warnings are optional, so they use a bounded client rather than the workspace [api],
     * which has no call/read timeout. A stalled fetch would otherwise hold the workspace on
     * Connecting even though the required catalog already loaded.
     */
    private val warningsApi by lazy {
        DefaultApi(
            basePath = "http://127.0.0.1:$port",
            client = KiloBackendHttpClients.bounded(http, WARNINGS_TIMEOUT_SECONDS),
        )
    }

    private var loader: Job? = null
    private var eventWatcher: Job? = null
    private val loadLock = Any()

    /** Load project data (providers, agents, commands, skills). */
    fun load() {
        synchronized(loadLock) {
            loader?.cancel()
            eventWatcher?.cancel()
            loader = cs.launch {
                log.info("Loading workspace data for $directory")
                val reason = RemoteDirectory.detect(directory)
                if (reason != null) {
                    log.info("Workspace directory is unsupported for host-side Kilo runtime: $reason [$directory]")
                    _state.value = KiloWorkspaceState.Unsupported(reason)
                    return@launch
                }
                if (!Files.isDirectory(Path.of(directory))) {
                    log.info("Workspace directory is missing: $directory")
                    _state.value = KiloWorkspaceState.Missing(directory)
                    return@launch
                }
                val progress = AtomicReference(KiloWorkspaceLoadProgress())
                _state.value = KiloWorkspaceState.Loading(progress.get())

                var prov: ProviderData? = null
                var ag: AgentData? = null
                var cmd: List<CommandInfo>? = null
                var sk: List<SkillInfo>? = null
                val errors = mutableListOf<LoadError>()

                try {
                    val status = policy(http, port, directory)
                    coroutineScope {
                        launch {
                            val result = fetchWithRetry("providers") { fetchProviders() }
                            ensureActive()
                            if (result.value != null) {
                                prov = result.value
                                progress.updateAndGet { it.copy(providers = true) }
                                    .also { _state.value = KiloWorkspaceState.Loading(it) }
                            } else {
                                val err = result.error ?: LoadError(resource = "providers")
                                synchronized(errors) { errors.add(err) }
                                throw LoadFailure(err)
                            }
                        }
                        launch {
                            val result = fetchWithRetry("agents") { fetchAgents() }
                            ensureActive()
                            if (result.value != null) {
                                ag = result.value
                                progress.updateAndGet { it.copy(agents = true) }
                                    .also { _state.value = KiloWorkspaceState.Loading(it) }
                            } else {
                                val err = result.error ?: LoadError(resource = "agents")
                                synchronized(errors) { errors.add(err) }
                                throw LoadFailure(err)
                            }
                        }
                        launch {
                            val result = fetchWithRetry("commands") { fetchCommands() }
                            ensureActive()
                            if (result.value != null) {
                                cmd = result.value
                                progress.updateAndGet { it.copy(commands = true) }
                                    .also { _state.value = KiloWorkspaceState.Loading(it) }
                            } else {
                                val err = result.error ?: LoadError(resource = "commands")
                                synchronized(errors) { errors.add(err) }
                                throw LoadFailure(err)
                            }
                        }
                        launch {
                            val result = fetchWithRetry("skills") { fetchSkills() }
                            ensureActive()
                            if (result.value != null) {
                                sk = result.value
                                progress.updateAndGet { it.copy(skills = true) }
                                    .also { _state.value = KiloWorkspaceState.Loading(it) }
                            } else {
                                val err = result.error ?: LoadError(resource = "skills")
                                synchronized(errors) { errors.add(err) }
                                throw LoadFailure(err)
                            }
                        }
                    }

                    ensureActive()
                    val warns = warnings()
                    ensureActive()
                    startWatchingGlobalSseEvents()
                    _state.value = KiloWorkspaceState.Ready(
                        providers = prov!!,
                        agents = ag!!,
                        commands = cmd!!,
                        skills = sk!!,
                        warnings = warns,
                        policy = status,
                    )
                    log.info("Workspace data loaded for $directory")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    log.warn("Workspace data load failed for $directory: ${e.message}")
                    val items = synchronized(errors) { errors.toList() }
                    val names = items.joinToString { it.resource }
                    setWorkspaceError("Failed to load: $names", items)
                }
            }
        }
    }

    /** Force a full reload of workspace data. */
    fun reload() {
        load()
    }

    /** Stop all background work. */
    fun stop() {
        synchronized(loadLock) {
            loader?.cancel()
            eventWatcher?.cancel()
        }
        _state.value = KiloWorkspaceState.Pending
    }

    // ------ session access (delegates to session manager) ------

    fun sessions(): SessionListDto = sessions.list(directory)
    fun createSession(): SessionDto = sessions.create(directory)
    fun deleteSession(id: String) = sessions.delete(id, directory)
    fun seedStatuses() = sessions.seed(directory)

    // ------ SSE watching ------

    /**
     * Watch global SSE events that invalidate workspace data.
     *
     * - `global.disposed` — CLI server context torn down, all data stale.
     * - `server.instance.disposed` — the instance for this workspace's directory was disposed;
     *   another directory's disposal does not invalidate this workspace.
     * - `global.config.updated` — project config changed on disk or via CLI; refresh only
     *   config warnings in-place, without reloading providers/agents/commands/skills.
     *
     * Idempotent — only one watcher runs at a time.
     */
    private fun startWatchingGlobalSseEvents() {
        synchronized(loadLock) {
            if (eventWatcher?.isActive == true) return
            log.info("Started watching global SSE events for workspace $directory")
            eventWatcher = cs.launch {
                events.collect { event ->
                    when (event.type) {
                        "global.disposed" -> {
                            log.info("SSE global.disposed — reloading workspace data for $directory")
                            load()
                        }
                        "server.instance.disposed" -> {
                            val disposed = KiloCliDataParser.extractEventDirectory(event.data)
                            if (disposed != null && !sameDirectory(disposed, directory)) {
                                log.debug { "SSE server.instance.disposed for $disposed ignored by workspace $directory" }
                                return@collect
                            }
                            log.info("SSE server.instance.disposed — reloading workspace data for $directory")
                            load()
                        }
                        "global.config.updated" -> {
                            log.info("SSE global.config.updated — refreshing config warnings for $directory")
                            // Launched so a slow fetch cannot block this collector and stall the
                            // shared global SSE flow for chat and other workspaces.
                            launch { refreshWarnings() }
                        }
                    }
                }
            }
        }
    }

    /** Refetches config warnings and updates [Ready][KiloWorkspaceState.Ready] in-place, if still current. */
    private suspend fun refreshWarnings() {
        val current = _state.value
        if (current !is KiloWorkspaceState.Ready) return
        val status = policy(http, port, directory)
        if (_state.value !== current) return
        if (status != current.policy) {
            load()
            return
        }
        val next = warnings()
        _state.compareAndSet(current, current.copy(warnings = next))
    }

    // ------ fetch methods ------

    private suspend fun warnings(): List<ConfigWarning> = withContext(Dispatchers.IO) {
        try {
            warningsApi.configWarnings(directory = directory).map {
                ConfigWarning(path = it.path, message = it.message, detail = it.detail)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logFailure("Config warnings fetch failed for $directory", e)
            emptyList()
        }
    }

    private suspend fun fetchProviders(): FetchResult<ProviderData> = withContext(Dispatchers.IO) {
        try {
            FetchResult.ok(KiloCliDataParser.parseProviders(fetch("/provider?directory=${encode(directory)}")))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logFailure("Providers fetch failed", e)
            FetchResult.fail("providers", e)
        }
    }

    private suspend fun fetchAgents(): FetchResult<AgentData> = withContext(Dispatchers.IO) {
        try {
            val response = api.appAgents(directory = directory)
            val mapped = response.map(::mapAgent)
            val visible = response.filter { it.mode != Agent.Mode.SUBAGENT && it.hidden != true }
            FetchResult.ok(AgentData(
                agents = visible.map(::mapAgent),
                all = mapped,
                default = visible.firstOrNull()?.name ?: "code",
            ))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logFailure("Agents fetch failed", e)
            FetchResult.fail("agents", e)
        }
    }

    private suspend fun fetchCommands(): FetchResult<List<CommandInfo>> = withContext(Dispatchers.IO) {
        try {
            FetchResult.ok(KiloCliDataParser.parseCommands(fetch("/command?directory=${encode(directory)}")))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logFailure("Commands fetch failed", e)
            FetchResult.fail("commands", e)
        }
    }

    private suspend fun fetchSkills(): FetchResult<List<SkillInfo>> = withContext(Dispatchers.IO) {
        try {
            FetchResult.ok(api.appSkills(directory = directory).map { s ->
                SkillInfo(
                    name = s.name,
                    description = s.description,
                    location = s.location,
                    content = s.content,
                )
            })
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logFailure("Skills fetch failed", e)
            FetchResult.fail("skills", e)
        }
    }

    // ------ helpers ------

    private fun mapAgent(a: Agent) = AgentInfo(
        name = a.name,
        displayName = a.displayName,
        description = a.description,
        mode = a.mode.value,
        native = a.native,
        hidden = a.hidden,
        color = a.color,
        deprecated = a.deprecated,
    )

    private fun fetch(path: String): String {
        val request = Request.Builder().url("http://127.0.0.1:$port$path").get().build()
        http.newCall(request).execute().use { response ->
            val raw = response.body?.string().orEmpty()
            if (!response.isSuccessful) throw responseFailure(response.code, null, raw)
            return raw
        }
    }

    private suspend fun <T> fetchWithRetry(
        name: String,
        block: suspend () -> FetchResult<T>,
    ): FetchResult<T> {
        var last = FetchResult.fail<T>(name)
        repeat(MAX_RETRIES) { attempt ->
            val result = block()
            if (result.value != null) return result
            last = result
            if (attempt < MAX_RETRIES - 1) {
                log.warn("$name: attempt ${attempt + 1}/$MAX_RETRIES failed — retrying in ${RETRY_DELAY_MS}ms")
                delay(RETRY_DELAY_MS)
            }
        }
        log.warn("$name: all $MAX_RETRIES attempts failed${last.error?.let { ": ${error(it)}" } ?: ""}")
        return last
    }

    private fun setWorkspaceError(message: String, errors: List<LoadError>) {
        val text = if (errors.isEmpty()) message else "$message [${errors.joinToString("; ") { error(it) }}]"
        log.warn("Workspace error [$directory]: $text")
        _state.value = KiloWorkspaceState.Error(message, errors)
    }

    /**
     * Log a failed CLI call with its status and body size. The throwable is passed only when the
     * call carried no response body and the body did not fail to decode — the formatter otherwise
     * writes the throwable with its stack trace.
     */
    private fun logFailure(message: String, e: Exception) {
        val line = "$message: ${logDetail(e)}"
        val bodyOnly = body(e) != null || e is SerializationException || e is ResponseFailure
        if (bodyOnly) {
            log.warn(line)
            return
        }
        log.warn(line, e)
    }

    private fun error(err: LoadError): String {
        val status = err.status?.let { " status=$it" } ?: ""
        val detail = err.detail?.let { " detail=$it" } ?: ""
        return "${err.resource}$status$detail"
    }

    private data class FetchResult<T>(val value: T?, val error: LoadError?) {
        companion object {
            fun <T> ok(value: T) = FetchResult<T>(value, null)
            fun <T> fail(resource: String, e: Exception? = null) = FetchResult<T>(
                null,
                LoadError(resource, status = e?.let(::status), detail = e?.let(::detail)),
            )
        }
    }

    private class LoadFailure(val error: LoadError) : Exception("Failed to load ${error.resource}")

}

private fun encode(value: String) = java.net.URLEncoder.encode(value, Charsets.UTF_8)

private fun status(e: Exception): Int? = when (e) {
    is ClientException -> e.statusCode
    is ServerException -> e.statusCode
    else -> null
}

private fun body(e: Exception): String? = when (e) {
    is ClientException -> (e.response as? ClientError<*>)?.body?.toString()
    is ServerException -> (e.response as? ServerError<*>)?.body?.toString()
    else -> null
}

/** User-facing detail of a failed call: the status and, when the body carries one, the error name. */
private fun detail(e: Exception): String? {
    val status = status(e)
    val name = bodyName(body(e).orEmpty())
    if (status != null && name != null) return "HTTP $status $name"
    if (status != null) return "HTTP $status"
    if (e is SerializationException) return "Response parse error: ${e.javaClass.simpleName}"
    return e.message
}

/** Status and body size for the log line of a failed call. */
private fun logDetail(e: Exception): String {
    if (e is ResponseFailure) return e.summary
    val status = status(e)
    val body = body(e)
    if (status != null && !body.isNullOrBlank()) return "HTTP $status: ${bodySummary(body)}"
    return detail(e).orEmpty()
}
