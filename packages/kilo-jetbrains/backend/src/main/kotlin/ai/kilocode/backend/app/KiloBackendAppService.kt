package ai.kilocode.backend.app

import ai.kilocode.backend.cli.CliServer
import ai.kilocode.backend.cli.KiloBackendCliManager
import ai.kilocode.backend.cli.KiloBackendHttpClients
import ai.kilocode.backend.cli.KiloCliDataParser
import ai.kilocode.backend.cli.policy
import ai.kilocode.backend.cli.unavailable
import ai.kilocode.backend.cli.ResponseFailure
import ai.kilocode.backend.cli.bodyName
import ai.kilocode.backend.cli.bodySummary
import ai.kilocode.backend.cli.responseFailure
import ai.kilocode.backend.migration.KiloBackendLegacyMigrationStoreService
import ai.kilocode.backend.migration.LegacyMigrationDetection
import ai.kilocode.backend.migration.LegacyMigrationStatus
import ai.kilocode.backend.telemetry.KiloBackendTelemetry
import ai.kilocode.log.KiloLog
import ai.kilocode.backend.workspace.KiloBackendWorkspaceManager
import ai.kilocode.backend.workspace.sameDirectory
import ai.kilocode.jetbrains.api.client.DefaultApi
import ai.kilocode.jetbrains.api.infrastructure.ClientError
import ai.kilocode.jetbrains.api.infrastructure.ClientException
import ai.kilocode.jetbrains.api.infrastructure.ServerError
import ai.kilocode.jetbrains.api.infrastructure.ServerException
import ai.kilocode.jetbrains.api.infrastructure.Serializer
import ai.kilocode.jetbrains.api.model.KiloNotifications200ResponseInner
import ai.kilocode.jetbrains.api.model.KiloProfile200Response
import ai.kilocode.jetbrains.api.model.ProviderOauthCallbackRequest
import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.ConfigDto
import ai.kilocode.rpc.dto.DeviceAuthDto
import ai.kilocode.rpc.dto.ConfigPatchDto
import ai.kilocode.rpc.dto.HealthDto
import ai.kilocode.rpc.dto.ManagedAccountStateDto
import ai.kilocode.rpc.dto.PolicyDto
import ai.kilocode.rpc.dto.ManagedAccountWire
import com.intellij.openapi.Disposable
import com.intellij.openapi.components.Service
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.ConnectException
import java.net.URLEncoder
import java.net.SocketTimeoutException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * App-level orchestrator that owns the CLI server lifecycle and
 * loads project-independent data after the connection is established.
 *
 * This is the single entry point for the CLI backend. The frontend
 * reaches it via [KiloAppRpcApi][ai.kilocode.rpc.KiloAppRpcApi] RPC.
 *
 * All lifecycle operations ([connect], [restart], [reinstall], and
 * internal reconnect) are serialized by a single [Mutex]. The owned
 * [KiloBackendCliManager] and [KiloConnectionService] perform no
 * internal synchronization — they rely on this mutex.
 *
 * After the CLI server connects, the app enters a [KiloAppState.Loading]
 * phase. Config and notifications are required (retried up to 3×).
 * Profile is optional — 401 (not logged in) is not an error.
 */
@Service(Service.Level.APP)
class KiloBackendAppService private constructor(
  private val cs: CoroutineScope,
  private val server: CliServer,
  private val log: KiloLog,
  private val loadTimeoutMs: Long,
) : Disposable {

    /** IntelliJ service injection entry point. */
    constructor(cs: CoroutineScope) : this(
        cs,
        KiloBackendCliManager(),
      KiloLog.create(KiloBackendAppService::class.java),
        APP_LOAD_TIMEOUT_MS,
    )

    companion object {
        private const val MAX_RETRIES = 3
        private const val RETRY_DELAY_MS = 1000L
        private const val APP_LOAD_TIMEOUT_MS = 30_000L
        private const val READY_TIMEOUT_MS = 120_000L
        /** Sign-out must not wait on a stalled CLI; matches the provider-settings call bound. */
        private const val DISPOSE_TIMEOUT_SECONDS = 15L
        private const val CANCEL_TIMEOUT_SECONDS = 5L
        private const val HTTP_RATE_LIMITED = 429

        /** Sign-out waits at most this long for the lifecycle mutex before dropping state alone. */
        private const val CLOSE_TIMEOUT_MS = 5_000L

        /** Test factory — no IntelliJ deps needed. */
        internal fun create(
          cs: CoroutineScope,
          server: CliServer,
          log: KiloLog,
          loadTimeoutMs: Long = APP_LOAD_TIMEOUT_MS,
        ) = KiloBackendAppService(cs, server, log, loadTimeoutMs)
    }

    private val mutex = Mutex()
    private val telemetryLock = Mutex()
    private val connection = KiloConnectionService(cs, server, onReconnect = {
        cs.launch { reconnect() }
    }, appLoadTimeoutMs = loadTimeoutMs, log = log)

    private var watcher: Job? = null
    private var eventWatcher: Job? = null
    private var loader: Job? = null
    private var closed = false
    private var migrationOffered = false
    private var migrationSuppressed = false
    private var migrationForceRequested = false
    private val loadLock = Any()
    private val rev = AtomicLong()
    private val accounts = AccountPublication()
    private val logoutLock = Mutex()
    private data class ExactAttempt(val id: String, val directory: String?)
    private data class ManagedLogin(val attempt: ExactAttempt, val intent: AccountPublication.Login, var cancelRequested: Boolean = false)
    private data class LoginRead(val revision: Long, val epoch: Long, val reclaim: AccountPublication.Login?)
    private data class OrganizationRead(val revision: Long, val context: HostedContext?)
    private data class HostedContext(val account: String, val organization: String?)
    private var managedLogin: ManagedLogin? = null
    private var legacyLogin: AccountPublication.Login? = null
    private var profileSignedOut = false
    // Guarded by loadLock. A failed projection read cannot change the mode of a live CLI.
    private var managedModeTransport: OkHttpClient? = null
    // Guarded by loadLock. Bumped on every account-context change so stale policy reads are
    // discarded; policyReloadGeneration records the context change that already reloaded
    // workspaces, so that context's first policy publication must not reload them again.
    private var policyGeneration = 0L
    private var policyReloadGeneration: Long? = null

    private val _appState = MutableStateFlow<KiloAppState>(KiloAppState.Disconnected)
    val appState: StateFlow<KiloAppState> = _appState.asStateFlow()

    /**
     * Whether the connected CLI allows background subagents, from `GET /experimental/capabilities`.
     *
     * Deliberately not part of [AppData]: it is a property of the connected CLI rather than loaded
     * app data, it is probed off the load's critical path, and folding it into [AppData] would churn
     * that object's identity — which `updateConfig` and [refreshConfigState] use to detect a
     * concurrent reload, so a late probe would silently cancel a config write.
     */
    private val _capabilities = MutableStateFlow(false)
    val capabilities: StateFlow<Boolean> = _capabilities.asStateFlow()

    val events: SharedFlow<SseEvent> get() = connection.events
    val api: DefaultApi? get() = connection.api
    val http: OkHttpClient? get() = connection.apiClient
    val port: Int get() = connection.port

    val sessions = KiloBackendSessionManager(cs, log)
    val retention = KiloBackendRetentionManager(this)
    val chat = KiloBackendChatManager(cs, log)
    val hosted = KiloBackendHostedManager(cs, log)
    val activity = KiloBackendActivityManager(cs, log)
    val models = KiloBackendModelStateManager(log)
    val workspaces = KiloBackendWorkspaceManager(cs, sessions, log)
    @Volatile var profile: KiloProfile200Response? = null
        private set

    /**
     * The managed-mode account projection from `GET /kilo/auth-status`, or null when the connected
     * CLI keeps the legacy credential store (no `uts` field). Read alongside the profile and after
     * every account step, so the Reconnect affordance follows the CLI's real state.
     */
    @Volatile var managedAccount: ManagedAccountStateDto? = null
        private set

    /** The host-derived Reconnect eligibility; false until the CLI and legacy marker agree. */
    @Volatile var managedReconnectEligible: Boolean = false
        private set

    @Volatile var config: ConfigDto? = null
        private set

    @Volatile var notifications: List<KiloNotifications200ResponseInner> = emptyList()
        private set

    suspend fun connect() {
        mutex.withLock {
            val current = _appState.value
            if (current is KiloAppState.Ready || current is KiloAppState.Downloading || current is KiloAppState.Connecting || current is KiloAppState.Loading || current is KiloAppState.MigrationRequired) return
            ensureWatcher()
            connection.connect()
        }
    }

    suspend fun restart() {
        log.info("restart: requested — waiting for lifecycle mutex")
        mutex.withLock {
            log.info("restart: acquired lifecycle mutex")
            try {
                clear()
                connection.restart()
                log.info("restart: complete")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log.warn("restart: failed", e)
                throw e
            }
        }
    }

    suspend fun reinstall() {
        log.info("reinstall: requested — waiting for lifecycle mutex")
        mutex.withLock {
            log.info("reinstall: acquired lifecycle mutex")
            try {
                clear()
                connection.reinstall()
                log.info("reinstall: complete")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log.warn("reinstall: failed", e)
                throw e
            }
        }
    }

    /**
     * Synchronous CLI teardown for plugin unload. Confirms process exit but does not wait on the
     * lifecycle mutex, so an in-flight download/spawn cannot delay unload. Safe to call repeatedly.
     */
    fun shutdownForUnload() = shutdown(fast = false)

    /** Best-effort CLI teardown for IDE app close. Non-blocking; safe to call repeatedly. */
    fun shutdownForAppClose() = shutdown(fast = true)

    suspend fun retry() {
        mutex.withLock {
            when (val current = _appState.value) {
                KiloAppState.Disconnected -> {
                    ensureWatcher()
                    connection.connect()
                }
                is KiloAppState.Downloading,
                KiloAppState.Connecting,
                is KiloAppState.Loading -> Unit
                is KiloAppState.MigrationRequired -> {
                    log.info("retry: rerunning migration detection")
                    load()
                }
                is KiloAppState.Ready -> if (!current.data.policy.available) refreshPolicy()
                is KiloAppState.Error -> {
                    val load = current.errors.none { it.resource == "connection" }
                    if (load && connection.api != null) {
                        log.info("retry: rerunning app load from ${current.message}")
                        val prev = _appState.value
                        load()
                        val next = awaitLoadResult(prev)
                        if (next is KiloAppState.Ready) return
                        restartConnection("state remained problematic after load retry")
                        return
                    }
                    restartConnection("connection error: ${current.message}")
                }
            }
        }
    }

    /** One-shot health check via the generated API client. */
    suspend fun health(): HealthDto {
        val client = api ?: throw IllegalStateException("Not connected")
        val response = client.globalHealth()
        return HealthDto(healthy = response.healthy, version = response.version)
    }

    fun requireReady() {
        when (_appState.value) {
            is KiloAppState.Ready -> return
            is KiloAppState.MigrationRequired -> throw IllegalStateException("Migration required")
            else -> throw IllegalStateException("Kilo backend is not ready")
        }
    }

    suspend fun awaitReady(timeoutMs: Long = READY_TIMEOUT_MS) {
        when (_appState.value) {
            is KiloAppState.Ready -> return
            is KiloAppState.MigrationRequired -> throw IllegalStateException("Migration required")
            is KiloAppState.Downloading,
            is KiloAppState.Loading,
            KiloAppState.Connecting -> {
                val state = withTimeoutOrNull(timeoutMs) {
                    appState.first { it !is KiloAppState.Downloading && it !is KiloAppState.Loading && it !is KiloAppState.Connecting }
                }
                when (state) {
                    is KiloAppState.Ready -> return
                    is KiloAppState.MigrationRequired -> throw IllegalStateException("Migration required")
                    else -> throw IllegalStateException("Kilo backend is not ready")
                }
            }
            else -> throw IllegalStateException("Kilo backend is not ready")
        }
    }

    suspend fun updateConfig(patch: ConfigPatchDto): KiloAppState {
        val http = connection.apiClient ?: throw IllegalStateException("Not connected")
        val current = _appState.value as? KiloAppState.Ready ?: throw IllegalStateException("Kilo backend is not ready")
        val connected = connection.state.value as? ConnectionState.Connected
        val body = KiloCliDataParser.buildConfigPatch(patch)
        val summary = summary(patch)
        log.info("Global config patch: started $summary")
        val request = Request.Builder()
            .url("http://127.0.0.1:$port/global/config")
            .header("Accept", "application/json")
            .patch(body.toRequestBody("application/json".toMediaType()))
            .build()
        withContext(Dispatchers.IO) {
            http.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    log.warn("Global config patch failed: HTTP ${response.code} ${response.message} $summary")
                    throw IllegalStateException("Global config patch failed: HTTP ${response.code} ${response.message}")
                }
            }
        }
        log.info("Global config patch: saved $summary")
        val cfg = fetchConfig().value
        if (cfg == null) {
            log.warn("Global config patch: config reload failed after save $summary")
            return (_appState.value as? KiloAppState.Ready) ?: current
        }
        publishConfig(connected, current.data, cfg)
        log.info("Global config patch: state refreshed $summary")
        return (_appState.value as? KiloAppState.Ready) ?: current
    }

    suspend fun setTelemetryLevel(enabled: Boolean): KiloAppState = telemetryLock.withLock {
        val connected = connection.state.value as? ConnectionState.Connected ?: throw IllegalStateException("Not connected")
        val http = checkNotNull(connection.apiClient) { "Not connected" }
        requireReady()
        val (revision, generation) = synchronized(loadLock) { accounts.revision to policyGeneration }
        val status = policy(http, connected.port)
        checkAccountRead(revision)
        val level = status.telemetry && KiloBackendTelemetry(log).setLevel(http, connected.port, enabled)
        publishTelemetry(connected, level, status, revision, generation)
        // An effective off state is not a receipt for a persisted opt-out.
        if (!status.available) throw LoadFailure(LoadError("telemetry", detail = status.reason))
        _appState.value
    }

    internal suspend fun resumeAfterMigration() {
        mutex.withLock {
            if (_appState.value !is KiloAppState.MigrationRequired) return
            migrationSuppressed = true
            load()
            migrationForceRequested = false
        }
    }

    internal fun resetMigrationOfferForRerun() {
        migrationOffered = false
        migrationSuppressed = false
        migrationForceRequested = true
        log.info("Migration check: reset in-memory offer suppression for forced rerun")
    }

    internal fun forceMigrationRequested(): Boolean = migrationForceRequested

    private suspend fun reconnect() {
        mutex.withLock {
            val current = _appState.value
            if (current is KiloAppState.Ready || current is KiloAppState.Downloading || current is KiloAppState.Loading || current is KiloAppState.MigrationRequired) {
                log.info("reconnect: already ${current::class.simpleName} — skipping")
                return
            }
            log.info("reconnect: full restart under mutex")
            connection.restart()
        }
    }

    private fun ensureWatcher() {
        if (watcher?.isActive == true) return
        watcher = cs.launch {
            connection.state.collect { next ->
                if (preservesMigration(_appState.value, next)) {
                    log.info("Connection ${next::class.simpleName} while migration pending — keeping migration wizard")
                    return@collect
                }
                when (next) {
                    ConnectionState.Disconnected -> {
                        _capabilities.value = false
                        _appState.value = KiloAppState.Disconnected
                    }
                    is ConnectionState.Downloading -> _appState.value = KiloAppState.Downloading(next.percent, next.version, next.platform)
                    ConnectionState.Connecting -> _appState.value = KiloAppState.Connecting
                    is ConnectionState.Connected -> {
                        synchronized(loadLock) {
                            if (managedModeTransport !== connection.apiClient) managedModeTransport = null
                        }
                        load()
                    }
                    is ConnectionState.Error -> setAppError(
                        message = next.message,
                        // `status` carries the CLI exit code, so clients can tell a machine that moved to
                        // Kilo v2 (KiloCliExit.MOVED_TO_V2) from any other startup failure.
                        errors = if (next.details == null && next.code == null) emptyList()
                        else listOf(LoadError(resource = "connection", status = next.code, detail = next.details)),
                    )
                }
            }
        }
    }

    /**
     * Launch all project-independent data fetches in parallel.
     *
     * Config and notifications are required — retried up to [MAX_RETRIES] times.
     * Profile is optional — 401 (not logged in) is fine.
     *
     * Progress is tracked via [LoadProgress] and emitted as [KiloAppState.Loading].
     * On success, transitions to [KiloAppState.Ready].
     * On failure of required data, transitions to [KiloAppState.Error].
     */
    private fun load() {
        synchronized(loadLock) {
            loader?.cancel()
            loader = cs.launch {
                val start = System.currentTimeMillis()
                log.info("Application starting — loading config, profile, notifications")
                val progress = AtomicReference(LoadProgress())
                _appState.value = KiloAppState.Loading(progress.get())

                val migration = detectMigration()
                if (migration != null) {
                    captureLoad("Backend Migration Required", start, mapOf("migrationRequired" to "true"))
                    stopRuntime()
                    profile = null
                    config = null
                    notifications = emptyList()
                    _appState.value = KiloAppState.MigrationRequired(migration)
                    log.info("Application paused — legacy migration required")
                    return@launch
                }

                val errors = CopyOnWriteArrayList<LoadError>()
                var cfg: ConfigDto? = null
                var prof: KiloProfile200Response? = null
                var signedOut = false
                var profileVersion: CliAccountVersion.Active? = null
                var profileAuthority: ManagedAuthStatus? = null
                var notifs: List<KiloNotifications200ResponseInner> = emptyList()
                val accountTransport = connection.apiClient
                val accountRead = synchronized(loadLock) { accounts.revision }

                try {
                    withTimeout(loadTimeoutMs) {
                        coroutineScope {
                        launch {
                            val result = fetchProfile()
                            signedOut = result.signedOut
                            val held = profile
                            // A reload keeps the account it already holds whenever its own read did not
                            // produce one: a definitive signed-out answer alone may clear it.
                            val current = synchronized(loadLock) {
                                connection.apiClient === accountTransport && accounts.canPublish(accountRead)
                            }
                            if (current) profileAuthority = fetchProfileAuthority(result)
                            val keep = held != null && (!signedOut || synchronized(loadLock) {
                                !matchesProfile(version = null, signedOut = true, status = profileAuthority)
                            })
                            val status = when {
                                !current -> if (held != null) ProfileResult.LOADED else ProfileResult.NOT_LOGGED_IN
                                result.error != null && !keep -> {
                                    errors.add(result.error)
                                    throw LoadFailure(result.error)
                                }
                                result.error != null -> {
                                    prof = held
                                    ProfileResult.LOADED
                                }
                                result.value != null -> {
                                    profileVersion = result.value.version
                                    prof = result.value.profile
                                    ProfileResult.LOADED
                                }
                                keep -> {
                                    prof = held
                                    ProfileResult.LOADED
                                }
                                else -> ProfileResult.NOT_LOGGED_IN
                            }
                            progress.updateAndGet { it.copy(profile = status) }
                                .also { _appState.value = KiloAppState.Loading(it) }
                        }
                        launch {
                            val result = fetchWithRetry("config") { fetchConfig() }
                            if (result.value != null) {
                                cfg = result.value
                                progress.updateAndGet { it.copy(config = true) }
                                    .also { _appState.value = KiloAppState.Loading(it) }
                            } else {
                                val err = result.error!!
                                errors.add(err)
                                throw LoadFailure(err)
                            }
                        }
                        launch {
                            val result = fetchWithRetry("notifications") { fetchNotifications() }
                            if (result.value != null) {
                                notifs = result.value
                                progress.updateAndGet { it.copy(notifications = true) }
                                    .also { _appState.value = KiloAppState.Loading(it) }
                            } else {
                                val err = result.error!!
                                errors.add(err)
                                throw LoadFailure(err)
                            }
                        }
                        }
                    }

                    ensureActive()
                    val status = policy(checkNotNull(accountTransport), connection.port)
                    ensureActive()
                    val loadedConfig = checkNotNull(cfg)
                    config = loadedConfig
                    notifications = notifs
                    models.start(connection.apiClient!!, connection.port)
                    sessions.start(connection.api!!, connection.apiClient!!, connection.port, connection.events)
                    chat.start(connection.apiClient!!, connection.port, connection.events)
                    hosted.start(connection.api!!, connection.apiClient!!, connection.port, chat)
                    activity.start(
                        sessions.statuses,
                        { id -> hosted.directory(id) ?: sessions.sessionDirectory(id) },
                        sessions::sessionParent,
                        chat.events,
                    )
                    workspaces.start(connection.api!!, connection.apiClient!!, connection.port, connection.events)
                    startWatchingGlobalSseEvents()
                    synchronized(loadLock) {
                        // Publishing the profile itself may advance the account revision.
                        val current = connection.apiClient === accountTransport && accounts.canPublish(accountRead)
                        if (current) {
                            profileAuthority?.let(::updateManagedAccount)
                            if (matchesProfile(profileVersion, signedOut, profileAuthority)) {
                                profile = prof
                                profileSignedOut = signedOut
                                accounts.observeProfile(prof != null, signedOut)
                            }
                        }
                        setAppReady(AppData(
                            profile = profile,
                            config = loadedConfig,
                            notifications = notifs,
                            managedAccount = managedAccount,
                            managedReconnectEligible = managedReconnectEligible,
                            profileSignedOut = profileSignedOut,
                            policy = if (current) status else unavailable,
                        ))
                    }
                    captureBackend("Backend Connected", mapOf("portKnown" to "true"))
                    captureLoad("Backend Load Completed", start, mapOf(
                        "profileStatus" to if (prof != null) "loaded" else "not_logged_in",
                        "migrationRequired" to "false",
                    ))
                    log.info(
                        "Application snapshot: profile=${if (prof != null) "loaded" else "not_logged_in"} " +
                            "notifications=${notifs.size} ${configSummary(loadedConfig)}",
                    )
                    log.info("Application started — config, profile, notifications loaded")
                    // Off the critical path on purpose: this is an optional probe, and the generated
                    // client's call is blocking, so a timeout inside the load's coroutineScope could
                    // not actually release it — structured concurrency would still wait for the
                    // socket and fail an otherwise-successful load. Ready therefore starts with the
                    // capability off and flips once the probe answers.
                    cs.launch { refreshCapabilities() }
                    cs.launch { refreshPolicy(status) }
                    // Unversioned positive profiles need no authority read. In that case fetch the
                    // managed projection for the reconnect affordance after publishing Ready.
                    if (profileAuthority == null) cs.launch { refreshManagedAccount() }
                } catch (e: TimeoutCancellationException) {
                    val err = LoadError(
                        resource = "app",
                        detail = "Timed out loading app data after ${loadTimeoutMs}ms",
                    )
                    log.warn("Application start timed out after ${loadTimeoutMs}ms")
                    captureLoad("Backend Load Failed", start, mapOf(
                        "errorCount" to (errors.size + 1).toString(),
                        "resources" to (errors.map { it.resource } + err.resource).distinct().joinToString(","),
                        "reason" to "timeout",
                    ))
                    setAppError(
                        message = "Failed to load required data",
                        errors = errors.toList() + err,
                    )
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    ensureActive()
                    log.warn("Application start failed: ${e.message}")
                    captureLoad("Backend Load Failed", start, mapOf(
                        "errorCount" to errors.size.toString(),
                        "resources" to errors.map { it.resource }.distinct().joinToString(","),
                        "reason" to e::class.java.name,
                    ))
                    setAppError(
                        message = "Failed to load required data",
                        errors = errors.toList(),
                    )
                }
            }
        }
    }

    private fun captureLoad(event: String, start: Long, props: Map<String, String>) =
        captureBackend(event, props + ("durationMs" to (System.currentTimeMillis() - start).toString()))

    private fun captureBackend(event: String, props: Map<String, String>) {
        val http = connection.apiClient ?: return
        val port = connection.port
        val revision = synchronized(loadLock) { accounts.revision }
        cs.launch {
            // Migration and failed loads never reach Ready. Ask the same Core rather than assuming
            // a personal account or inheriting consent from a previous account/connection.
            val status = (_appState.value as? KiloAppState.Ready)?.data?.policy ?: policy(http, port)
            if (!status.telemetry) {
                log.debug { "Skipping $event: telemetry blocked by policy" }
                return@launch
            }
            val current = synchronized(loadLock) { connection.apiClient === http && accounts.canPublish(revision) }
            if (current) KiloBackendTelemetry(log).capture(http, port, event, props)
        }
    }

    private suspend fun detectMigration(): LegacyMigrationDetection? = withContext(Dispatchers.IO) {
        try {
            val http = connection.apiClient ?: run {
                log.info("Migration check: skipped because CLI HTTP client is not connected")
                return@withContext null
            }
            log.info("Migration check: started")
            // Status is only consulted when the in-memory flags do not already block the offer,
            // preserving the original short-circuit order.
            val status = if (migrationSuppressed || migrationOffered) null
            else KiloBackendLegacyMigrationStoreService.status(log)
            val gate = migrationGate(migrationSuppressed, migrationOffered, status)
            if (gate != MigrationGate.Proceed) {
                log.info("Migration check: skipped gate=$gate status=$status")
                return@withContext null
            }
            val source = KiloBackendLegacyMigrationStoreService.resolveSource(log, includeFile = migrationForceRequested)
            val store = source.store
            val detection = KiloBackendMigrationManager(http, connection.port).detect(store)
            log.info("Migration check: completed hasData=${detection.hasData} ${migrationSummary(detection)}")
            if (!detection.hasData) return@withContext null
            migrationOffered = true
            detection
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            log.warn("Migration check failed: ${e.message}", e)
            null
        }
    }

    private fun migrationSummary(detection: LegacyMigrationDetection): String {
        val providers = detection.providers.count { it.supported }
        val unsupported = detection.providers.size - providers
        return "providers=$providers unsupportedProviders=$unsupported mcp=${detection.mcpServers.size} modes=${detection.customModes.size} sessions=${detection.sessions.size} model=${detection.defaultModel != null} settings=${detection.settings != null}"
    }

    /**
     * Fetch the user profile. Returns [FetchResult.ok] with the response on success, and a
     * [FetchResult] whose value and error follow [strict]. Never throws: a failed read is a value.
     *
     * Profile is optional on the startup load and a background refresh: 401 (not logged in),
     * 400 (missing/corrupt local auth, or an upstream profile failure), and 5xx (gateway/network
     * errors) are all non-fatal there.
     *
     * The startup load and a background refresh treat a 400 or a 5xx as signed out. A read that
     * follows a completed account step passes [strict]: there a 401 is the only signed-out answer,
     * and any other status, including a 400, is a failure, so the caller keeps the account it
     * already published.
     *
     * A caller can tell a signed-out answer ([FetchResult.signedOut]) from a read that could not
     * complete ([FetchResult.error]). [load] keeps an account it already holds when a reload's read
     * does not answer signed out.
     */
    private suspend fun fetchProfile(strict: Boolean = false): FetchResult<ProfileSnapshot?> {
        val http = connection.appLoadClient
            ?: return if (strict) FetchResult.fail("profile", detail = "Not connected") else FetchResult.ok(null)
        val request = Request.Builder().url("http://127.0.0.1:$port/kilo/profile?scope=policy").header("Accept", "application/json").build()
        return try {
            withContext(Dispatchers.IO) {
                http.newCall(request).execute().use { response ->
                    val body = response.body.string()
                    val code = response.code
                    when {
                        code == 401 || (code == 400 && !strict) -> {
                            log.info("Profile: unavailable ($code)")
                            log.warn("profile response failed: status=$code chars=${body.length}")
                            if (code == 401) FetchResult.signedOut() else FetchResult.ok(null)
                        }
                        !response.isSuccessful -> {
                            val failure = responseFailure(code, null, body)
                            if (code >= 500) logFailure("Profile fetch: server error — treating as unavailable", failure)
                            else logFailure("Profile fetch failed", failure)
                            if (!strict && code >= 500) FetchResult.ok(null)
                            else FetchResult(null, LoadError("profile", code, failure.message))
                        }
                        else -> {
                            val json = Serializer.kotlinxSerializationJson
                            val wire = json.parseToJsonElement(body)
                            // The Kotlin generator flattens ClientContext's mutually exclusive union branches.
                            // Neither metadata field is consumed here, so keep it out of generated-model decoding.
                            val payload = if (wire is JsonObject) {
                                JsonObject(wire.filterKeys { it != "clientContext" && it != "workDenied" })
                            } else wire
                            val profile = json.decodeFromJsonElement<KiloProfile200Response>(payload)
                            val version = activeAccountVersion((wire as? JsonObject)?.get("accountVersion"))
                            log.info("Profile: ${profile.profile.email}")
                            FetchResult.ok(ProfileSnapshot(profile, version))
                        }
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logFailure("Profile fetch failed", e)
            FetchResult.fail("profile", e)
        }
    }

    private suspend fun fetchConfig(): FetchResult<ConfigDto> {
        val http = connection.apiClient
            ?: return FetchResult.fail("config", detail = "Not connected")
        return try {
            val request = Request.Builder()
                .url("http://127.0.0.1:$port/global/config")
                .header("Accept", "application/json")
                .get()
                .build()
            val body = withContext(Dispatchers.IO) {
                suspendCancellableCoroutine { cont ->
                    val call = http.newCall(request)
                    cont.invokeOnCancellation { call.cancel() }
                    try {
                        val text = call.execute().use { response ->
                            val text = response.body?.string().orEmpty()
                            if (!response.isSuccessful) throw responseFailure(response.code, response.message, text)
                            text
                        }
                        if (cont.isActive) cont.resume(text)
                    } catch (e: Exception) {
                        if (cont.isActive) cont.resumeWithException(e)
                    }
                }
            }
            FetchResult.ok(KiloCliDataParser.parseConfig(body))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val line = "Global config fetch failed: ${failureLogDetail(e)}"
            if (e is ResponseFailure) log.warn(line) else log.warn(line, e)
            FetchResult.fail("config", e)
        }
    }

    private suspend fun fetchNotifications(): FetchResult<List<KiloNotifications200ResponseInner>> {
        val client = connection.appLoadApi
            ?: return FetchResult.fail("notifications", detail = "Not connected")
        return try {
            FetchResult.ok(client.kiloNotifications())
        } catch (e: ClientException) {
            // A managed CLI reports unsupported destinations as a typed refusal. Notifications are
            // not a managed destination yet, so the required-load read projects an empty list
            // instead of failing startup; every other 403 keeps its failure.
            if (e.statusCode == 403 && failureBody(e)?.toString().orEmpty().contains("not_available_in_this_mode")) {
                log.info("Notifications: unavailable in this CLI mode")
                FetchResult.ok(emptyList())
            } else {
                logFailure("Notifications fetch failed", e)
                FetchResult.fail("notifications", e)
            }
        } catch (e: Exception) {
            logFailure("Notifications fetch failed", e)
            FetchResult.fail("notifications", e)
        }
    }

    /**
     * Reads the managed-mode account projection from `GET /kilo/auth-status`.
     *
     * Returns null when the connected CLI keeps the legacy credential store — the response carries
     * no `uts` field — or when the read cannot complete. The Reconnect affordance therefore never
     * appears against a CLI that cannot honour it, and a failed read never fails the app load.
     */
    private suspend fun fetchManagedAccount(): ManagedAuthStatus? {
        val http = connection.apiClient ?: return null
        val serverPort = port
        return try {
            val text = withContext(Dispatchers.IO) {
                val request = Request.Builder()
                    .url("http://127.0.0.1:$serverPort/kilo/auth-status")
                    .header("Accept", "application/json")
                    .get()
                    .build()
                KiloBackendHttpClients.bounded(http, 10).newCall(request).execute().use { response ->
                    if (!response.isSuccessful) return@use null
                    response.body?.string()
                }
            }
            val status = text?.let(::parseManagedAuthStatus)
            synchronized(loadLock) {
                if (connection.apiClient !== http || port != serverPort) return null
                if (status?.account != null) managedModeTransport = http
            }
            status
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            log.debug { "Managed account state unavailable: ${e.message}" }
            null
        }
    }

    /**
     * Re-reads the managed account state after an account step and republishes it, so the
     * Reconnect affordance follows the CLI's real state instead of a client-side guess.
     */
    internal suspend fun refreshManagedAccount() =
        refreshManagedAccount(synchronized(loadLock) { accounts.revision })

    private suspend fun refreshManagedAccount(revision: Long) {
        if (!synchronized(loadLock) { accounts.canPublish(revision) }) return
        val status = fetchManagedAccount()
        synchronized(loadLock) {
            if (accounts.canPublish(revision)) publishManagedAccount(status)
        }
    }

    private fun publishManagedAccount(status: ManagedAuthStatus?) {
        updateManagedAccount(status)
        val current = _appState.value
        if (current is KiloAppState.Ready) {
            setAppReady(current.data.copy(managedAccount = managedAccount, managedReconnectEligible = managedReconnectEligible))
        }
    }

    private fun updateManagedAccount(status: ManagedAuthStatus?) {
        val fresh = status?.account
        accounts.observeVersion(status?.version)
        // Reconnect re-enrolls the same account so a device can pick up newer scopes.
        managedReconnectEligible = fresh != null && (fresh.state == "signed_out" || fresh.state == "failed")
        managedAccount = fresh
    }

    /**
     * Reads the CLI's background-subagent capability. Returns false when it cannot be read — an older
     * CLI has no `/experimental/capabilities` route at all — which matches VS Code's
     * `data?.backgroundSubagents === true` fallback and hides the affordance rather than offering one
     * that would fail.
     *
     * Called off the load's critical path — see the call site in the start flow.
     */
    private suspend fun fetchCapabilities(): Boolean {
        val client = connection.appLoadApi ?: return false
        return try {
            withContext(Dispatchers.IO) { client.experimentalCapabilitiesGet().backgroundSubagents }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logFailure("Experimental capabilities fetch failed", e)
            false
        }
    }

    /**
     * Publishes the probe result into [capabilities], ignoring a late answer that arrives after the
     * connection changed under us.
     */
    private suspend fun refreshCapabilities() {
        val conn = connection.state.value as? ConnectionState.Connected ?: return
        val enabled = fetchCapabilities()
        if (connection.state.value != conn) return
        _capabilities.value = enabled
    }

    internal suspend fun refreshPolicy(initial: PolicyDto? = null) = telemetryLock.withLock {
        val conn = connection.state.value as? ConnectionState.Connected ?: return@withLock
        val http = connection.apiClient ?: return@withLock
        val (revision, generation) = synchronized(loadLock) { accounts.revision to policyGeneration }
        val status = initial?.takeIf { it === (_appState.value as? KiloAppState.Ready)?.data?.policy }
            ?: policy(http, conn.port)
        val level = try {
            if (status.telemetry) KiloBackendTelemetry(log).level(http, conn.port) else false
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            log.warn("Could not read effective telemetry level: ${e.message}", e)
            null
        }
        publishTelemetry(conn, level, status, revision, generation)
    }

    private fun publishTelemetry(
        conn: ConnectionState.Connected,
        level: Boolean?,
        policy: PolicyDto,
        revision: Long,
        generation: Long,
    ) {
        synchronized(loadLock) {
            if (generation != policyGeneration) return
            val state = _appState.value as? KiloAppState.Ready
            val placeholder = policyReloadGeneration == generation
            if (state == null || connection.state.value != conn || !accounts.canPublish(revision)) {
                if (placeholder) policyReloadGeneration = null
                return
            }
            if (placeholder) policyReloadGeneration = null
            if (state.data.config.telemetry != level || policy != state.data.policy) {
                val cfg = state.data.config.copy(telemetry = level)
                config = cfg
                setAppReady(state.data.copy(config = cfg, policy = policy))
                if (policy != state.data.policy && !placeholder) workspaces.reload()
            }
        }
    }

    private suspend fun refreshConfigState() {
        val current = _appState.value as? KiloAppState.Ready ?: return
        val connection = connection.state.value as? ConnectionState.Connected ?: return
        val cfg = fetchConfig().value ?: return
        publishConfig(connection, current.data, cfg)
    }

    private fun publishConfig(conn: ConnectionState.Connected?, before: AppData, cfg: ConfigDto) {
        synchronized(loadLock) {
            val state = _appState.value as? KiloAppState.Ready ?: return
            if (connection.state.value != conn) return
            // Only another config publication supersedes this write, not profile or telemetry.
            val data = state.data
            if (data.config.copy(telemetry = before.config.telemetry) != before.config) return
            val next = cfg.copy(telemetry = data.config.telemetry)
            config = next
            setAppReady(data.copy(config = next))
        }
    }

    private fun setAppReady(data: AppData) {
        _appState.value = KiloAppState.Ready(data, rev.incrementAndGet())
    }

    private fun setAppError(message: String, errors: List<LoadError>) {
        val state = KiloAppState.Error(message, errors)
        warnAppError(state)
        _appState.value = state
    }

    private fun warnAppError(state: KiloAppState.Error) {
        val text = if (state.errors.isEmpty()) state.message
        else "${state.message} [${state.errors.joinToString("; ") { error(it) }}]"
        log.warn("App error: $text")
    }

    private fun error(err: LoadError): String {
        val status = err.status?.let { " status=$it" } ?: ""
        val detail = err.detail?.let { " detail=$it" } ?: ""
        return "${err.resource}$status$detail"
    }

    private fun configSummary(cfg: ConfigDto): String {
        val text = cfg.toString()
        return "configChars=${text.length} configHash=${text.hashCode().toUInt().toString(16)}"
    }

    private suspend fun restartConnection(reason: String) {
        clear()
        connection.restart()
        log.info("retry: restarted connection ($reason)")
    }

    private suspend fun awaitLoadResult(prev: KiloAppState): KiloAppState {
        val next = appState.first { it !== prev }
        if (next !is KiloAppState.Loading) return next
        return appState.first { it !is KiloAppState.Loading }
    }

    /**
     * Log a failed CLI call with its status and body size. The throwable is passed only when the
     * call carried no response body and the body did not fail to decode — the formatter otherwise
     * writes the throwable with its stack trace.
     */
    private fun logFailure(message: String, e: Exception) {
        val line = "$message: ${failureLogDetail(e)}"
        val bodyOnly = failureBody(e) != null || e is SerializationException || e is ResponseFailure
        if (bodyOnly) {
            log.warn(line)
            return
        }
        log.warn(line, e)
    }

    private suspend fun <T> fetchWithRetry(
        name: String,
        block: suspend () -> FetchResult<T>,
    ): FetchResult<T> {
        var last: FetchResult<T> = FetchResult.fail(name, detail = "No attempts made")
        repeat(MAX_RETRIES) { attempt ->
            last = block()
            if (last.value != null) return last
            if (attempt < MAX_RETRIES - 1) {
                log.warn("$name: attempt ${attempt + 1}/$MAX_RETRIES failed — retrying in ${RETRY_DELAY_MS}ms")
                delay(RETRY_DELAY_MS)
            }
        }
        log.warn("$name: all $MAX_RETRIES attempts failed${last.error?.let { ": ${error(it)}" } ?: ""}")
        return last
    }

    /**
     * Watch global SSE events to keep app state in sync with the CLI server.
     *
     * - `global.config.updated` — the project config changed on disk or via CLI.
     *   Re-fetches config and updates [KiloAppState.Ready] data in-place.
     *
     * - `global.disposed` — the CLI server's global context was torn down
     *   (e.g. during a restart). Triggers a full reload to re-populate all data.
     *
     * - `server.instance.disposed` — a specific server instance was disposed. Only sessions in
     *   that instance's directory were cancelled, so only they are interrupted; app-level data
     *   is global and stays valid, and each project workspace reloads itself when its own
     *   directory is disposed. A payload without a directory keeps the old full-reload fallback.
     *
     * Idempotent — only one watcher runs at a time.
     */
    private fun startWatchingGlobalSseEvents() {
        synchronized(loadLock) {
            if (eventWatcher?.isActive == true) return
            log.info("Started watching global SSE events (config.updated, disposed)")
            eventWatcher = cs.launch(start = CoroutineStart.UNDISPATCHED) {
                connection.events.collect { event ->
                    when (event.type) {
                        "global.config.updated" -> {
                            log.info("SSE global.config.updated — reloading config")
                            launch {
                                refreshConfigState()
                                log.info("Config reloaded successfully")
                                refreshPolicy()
                            }
                        }
                        "global.disposed" -> {
                            reportDisposal("global.disposed")
                            log.info("SSE global.disposed — triggering full application reload")
                            val current = _appState.value
                            if (current is KiloAppState.Ready) load()
                        }
                        "server.instance.disposed" -> {
                            val dir = KiloCliDataParser.extractEventDirectory(event.data)
                            if (dir == null) {
                                reportDisposal("server.instance.disposed")
                                log.info("SSE server.instance.disposed without a directory — triggering full application reload")
                                val current = _appState.value
                                if (current is KiloAppState.Ready) load()
                            } else {
                                reportDisposal("server.instance.disposed", dir)
                                log.info("SSE server.instance.disposed — scoped to $dir; skipping application reload")
                            }
                        }
                    }
                }
            }
        }
    }

    /**
     * Warn, and tell every running session that the CLI is about to cancel it.
     *
     * Disposing an instance cancels every runner it owns, and the CLI reports that as the same
     * `MessageAbortedError` a user Stop produces. Naming the cause here is the only way the UI can
     * tell the difference and explain itself instead of quietly reporting "Stopped".
     *
     * When [directory] is set, only sessions whose own directory matches it were owned by the
     * disposed instance; a worktree teardown must not badge or interrupt sessions in other
     * worktrees that are still running.
     */
    private fun reportDisposal(event: String, directory: String? = null) {
        val active = sessions.statuses.value.filterValues { it.type != "idle" }.filterKeys { id ->
            if (directory == null) return@filterKeys true
            val dir = hosted.directory(id) ?: sessions.sessionDirectory(id)
            sameDirectory(dir, directory)
        }
        if (active.isEmpty()) return
        log.warn(
            "SSE $event while sessions are active; sessions may be cancelled count=${active.size} " +
                "statuses=${active.values.map { it.type }.distinct()}" +
                if (directory != null) " directory=$directory" else "",
        )
        // Badged here rather than off the event below, because a global reload restarts the activity
        // collector and the event could be dropped in the gap. Both still matter: the badge marks the
        // worktree row, the event lets the open session name its own reason.
        activity.interrupt(active.keys)
        chat.interrupt(active.keys, ChatEventDto.SessionInterrupted.RELOAD)
    }

    private suspend fun clear() {
        synchronized(loadLock) {
            val jobs = listOfNotNull(loader, eventWatcher)
            loader = null
            eventWatcher = null
            jobs
        }.forEach { job ->
            // LLM note: restart/reinstall must not open a new CLI while old app-load requests are still unwinding.
            job.cancelAndJoin()
        }
        reset()
    }

    private fun clearNow() {
        synchronized(loadLock) {
            loader?.cancel()
            eventWatcher?.cancel()
            loader = null
            eventWatcher = null
        }
        reset()
    }

    private fun reset() {
        stopRuntime()
        synchronized(loadLock) {
            accounts.reset()
            policyGeneration++
            policyReloadGeneration = null
            managedLogin = null
            legacyLogin = null
            profileSignedOut = false
            profile = null
            managedAccount = null
            managedReconnectEligible = false
            _appState.value = KiloAppState.Disconnected
        }
        config = null
        notifications = emptyList()
        _capabilities.value = false
    }

    private fun stopRuntime() {
        workspaces.stop()
        models.stop()
        activity.stop()
        hosted.stop()
        chat.stop()
        sessions.stop()
    }

    /** Publish against the latest snapshot under loadLock, preserving config and telemetry changes. */
    private fun publishProfile(fresh: KiloProfile200Response?, signedOut: Boolean = false) {
        accounts.observeProfile(fresh != null, signedOut)
        profileSignedOut = signedOut
        val current = _appState.value
        if (current is KiloAppState.Ready) {
            val changed = context(fresh) != context(profile)
            val policy = if (changed) unavailable else current.data.policy
            if (changed) {
                synchronized(loadLock) {
                    policyReloadGeneration = ++policyGeneration
                }
                workspaces.reload()
            }
            setAppReady(current.data.copy(
                profile = fresh,
                policy = policy,
                profileSignedOut = signedOut,
                managedAccount = managedAccount,
                managedReconnectEligible = managedReconnectEligible,
            ))
            cs.launch { refreshPolicy() }
        }
        profile = fresh
    }

    /**
     * Refresh the user profile from the CLI backend.
     * Returns the latest profile data, or null when not logged in.
     * Updates the current [KiloAppState.Ready] profile in-place if the app is ready.
     */
    suspend fun refreshProfile(): KiloProfile200Response? = try {
        refreshProfile(synchronized(loadLock) { accounts.revision }, strict = false)
    } catch (_: AccountSuperseded) {
        null
    }

    /**
     * Re-read the account on demand. Used by the two account steps and by the account-details
     * retry in the UI.
     *
     * A definitive signed-out answer publishes null and clears the account; a read that could not
     * complete keeps the published account and reports the failure.
     */
    internal suspend fun refreshAccount(): KiloProfile200Response? =
        refreshProfile(synchronized(loadLock) { accounts.revision }, strict = true)

    private suspend fun refreshProfile(
        revision: Long,
        strict: Boolean,
        probeManaged: Boolean = false,
        attempt: ExactAttempt? = null,
        reclaim: AccountPublication.Login? = null,
    ): KiloProfile200Response? {
        val transport = connection.apiClient
        checkAccountRead(revision)
        val result = fetchProfile(strict)
        checkAccountRead(revision)
        val version = result.value?.version
        // Read the account, then validate the exact attempt, then verify that the same account is
        // still current. A global profile may publish independently even if the attempt did not survive.
        val requireReceipt = attempt != null && (reclaim != null || version != null)
        val exact = !requireReceipt || (result.value != null && verifyExactCompletion(checkNotNull(attempt)))
        val status = fetchProfileAuthority(result, probeManaged)
        return synchronized(loadLock) {
            if (connection.apiClient !== transport || !accounts.canPublish(revision)) throw AccountSuperseded()
            status?.let(::publishManagedAccount)
            if (!matchesProfile(version, result.signedOut, status)) throw AccountSuperseded()
            if (strict) result.error?.let { if (reclaim == null) throw LoadFailure(it) else throw AccountSuperseded() }
            val fresh = result.value?.profile
            publishProfile(fresh, result.signedOut)
            if (!exact || (requireReceipt && version != null && status?.version != version)) throw AccountSuperseded()
            if (reclaim != null && accounts.claim(reclaim, exactOutcome = true) == null) throw AccountSuperseded()
            fresh
        }
    }

    private suspend fun fetchProfileAuthority(result: FetchResult<ProfileSnapshot?>, always: Boolean = false): ManagedAuthStatus? =
        if (always || result.signedOut || result.value?.version != null) fetchManagedAccount() else null

    private fun matchesProfile(version: CliAccountVersion.Active?, signedOut: Boolean, status: ManagedAuthStatus?): Boolean {
        if (signedOut) {
            // Legacy profile can reject a stored OAuth login even when auth-status reports it present.
            // Managed status expresses whether the grant is usable now, independently of its version.
            if (status?.managed == true) return status.phase == AccountPublication.Phase.SIGNED_OUT
            val confirmedManaged = managedModeTransport
            return confirmedManaged == null || confirmedManaged !== connection.apiClient
        }
        return version == null || (status?.phase != AccountPublication.Phase.SIGNED_OUT && accounts.matchesProfile(version))
    }

    private suspend fun verifyExactCompletion(attempt: ExactAttempt): Boolean = try {
        val body = postExactCallback(attempt, timeoutSeconds = 15)
        body.trim() == "true" || (Json.parseToJsonElement(body) as? JsonObject)?.get("confirmationRequired") == JsonPrimitive(false)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        false
    }

    private suspend fun postExactCallback(attempt: ExactAttempt, timeoutSeconds: Long?): String = loopbackPost(
        "/provider/kilo/oauth/callback" + directoryQuery(attempt.directory),
        JsonObject(mapOf("method" to JsonPrimitive(0), "attemptID" to JsonPrimitive(attempt.id))).toString(),
        timeoutSeconds = timeoutSeconds,
    )

    private fun checkAccountRead(revision: Long) {
        if (!synchronized(loadLock) { accounts.canPublish(revision) }) throw AccountSuperseded()
    }

    /**
     * Start the Kilo device auth login flow.
     * Returns [DeviceAuthDto] containing the verification URL and code for display in the UI.
     *
     * A managed CLI names the attempt it started, so the UI can later complete or cancel exactly
     * that attempt. The legacy flow has no attempt id and keeps its generated-client path.
     */
    suspend fun startLogin(directory: String?, reconnect: Boolean = false): DeviceAuthDto {
        val login = synchronized(loadLock) { accounts.startLogin() }
        // Same request the generated client sends: the managed CLI answers it with an attempt id,
        // the legacy CLI with the historical authorization only.
        val raw = loopbackPost(
            "/provider/kilo/oauth/authorize" + directoryQuery(directory),
            buildJsonObject {
                put("method", JsonPrimitive(0))
                put("flow", JsonPrimitive("device"))
                // The guided same-account path; ordinary sign-in omits it.
                if (reconnect) put("reconnect", JsonPrimitive(true))
            }.toString(),
        )
        val obj = runCatching { Json.parseToJsonElement(raw).jsonObject }.getOrNull()
            ?: throw IllegalStateException("Kilo authorize returned no authorization")
        log.debug { "Kilo authorize fields=${obj.keys.sorted()}" }
        val attempt = (obj["attemptID"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotBlank() }
        if (reconnect && attempt == null) throw ManagedAccountWire.terminal("not_available_in_this_mode")
        val url = obj["url"]?.jsonPrimitive?.contentOrNull
            ?: throw IllegalStateException("Kilo authorize returned no verification URL")
        val instructions = obj["instructions"]?.jsonPrimitive?.contentOrNull
        synchronized(loadLock) {
            if (!accounts.accepts(login)) throw ManagedAccountWire.terminal("cancelled")
            if (attempt != null && (managedLogin?.intent?.order ?: 0) < login.order) {
                managedLogin = ManagedLogin(ExactAttempt(attempt, directory), login)
            } else if (attempt == null && (legacyLogin?.order ?: 0) < login.order) {
                legacyLogin = login
            }
        }
        val match = instructions?.let { Regex("""code:\s*(\S+)""", RegexOption.IGNORE_CASE).find(it) }
        return DeviceAuthDto(
            code = match?.groupValues?.get(1),
            verificationUrl = url,
            expiresIn = 900,
            attemptID = attempt,
        )
    }

    /**
     * Complete the Kilo device auth login flow.
     * Blocks until the user completes authentication on the browser side.
     *
     * A managed CLI whose verified account the issuer could not match against a prior grant answers
     * with `confirmationRequired` instead of publishing: the caller must show that exact account and
     * call [confirmLogin] before anything becomes active. Legacy flows and known accounts publish
     * immediately.
     */
    internal suspend fun completeLogin(directory: String?, attemptID: String? = null): LoginCompletion {
        val attempt = loginFor(attemptID)
        if (attemptID != null) {
            // The managed callback is a long poll: it arms the attempt and returns only when the
            // user finishes. Use the unbounded API client, exactly like the legacy callback.
            val exact = ExactAttempt(attemptID, directory)
            val body = loginStep(attempt) { postExactCallback(exact, timeoutSeconds = null) }
            parseLoginConfirmation(body)?.takeIf { it.required }?.let {
                val current = synchronized(loadLock) {
                    managedLogin?.let { it.attempt.id == attemptID && !it.cancelRequested } == true &&
                        accounts.signOut == null && !accounts.removalSince(attempt)
                }
                if (!current) throw AccountSuperseded()
                return LoginCompletion(profile = null, confirmation = it)
            }
            return LoginCompletion(refreshAfterLogin(attempt, exact))
        }
        val client = connection.api ?: throw IllegalStateException("Not connected")
        loginStep(attempt) {
            client.providerOauthCallback(providerID = "kilo", directory = directory, providerOauthCallbackRequest = ProviderOauthCallbackRequest(method = 0.0))
        }
        return LoginCompletion(refreshAfterLogin(attempt))
    }

    /**
     * Approve the exact pending attempt. A stale attempt fails with the CLI's typed reason;
     * a successful confirm whose reads were superseded also publishes nothing.
     */
    suspend fun confirmLogin(attemptID: String?): KiloProfile200Response? {
        val attempt = attemptID?.takeIf { it.isNotBlank() }
            ?: throw IllegalStateException("Kilo confirm requires the attempt that was shown to the user")
        val (exact, login) = synchronized(loadLock) {
            val intent = loginFor(attempt)
            checkNotNull(managedLogin).attempt to intent
        }
        loginStep(login) {
            loopbackPost(
                "/provider/kilo/oauth/confirm",
                JsonObject(mapOf("attemptID" to JsonPrimitive(attempt))).toString(),
                timeoutSeconds = null,
            )
        }
        return refreshAfterLogin(login, exact)
    }

    private fun loginFor(attemptID: String?): AccountPublication.Login = synchronized(loadLock) {
        if (attemptID == null) legacyLogin ?: accounts.startLogin()
        else {
            val managed = managedLogin?.takeIf { it.attempt.id == attemptID } ?: throw AccountSuperseded()
            if (managed.cancelRequested) throw ManagedAccountWire.terminal("cancelled")
            managed.intent
        }
    }

    private suspend fun <T> loginStep(login: AccountPublication.Login, step: suspend () -> T): T = try {
        step()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        awaitSignOut()
        if (!synchronized(loadLock) { accounts.mayReportLoginFailure(login) }) throw AccountSuperseded()
        throw e
    }

    private suspend fun awaitSignOut() {
        while (true) {
            val unsettled = synchronized(loadLock) { accounts.signOut } ?: return
            unsettled.settled.await()
        }
    }

    private suspend fun refreshAfterLogin(login: AccountPublication.Login, attempt: ExactAttempt? = null): KiloProfile200Response? {
        while (true) {
            awaitSignOut()
            val read = synchronized(loadLock) {
                if (accounts.signOut != null) return@synchronized null
                if (!accounts.ownsLogin(login)) throw AccountSuperseded()
                val reclaim = login.takeIf { attempt != null && accounts.removalSince(it) }
                val revision = if (reclaim != null) accounts.revision else accounts.claim(login) ?: throw AccountSuperseded()
                LoginRead(revision, accounts.signOutEpoch, reclaim)
            } ?: continue
            try {
                return refreshProfile(read.revision, strict = true, probeManaged = true, attempt = attempt, reclaim = read.reclaim)
            } catch (superseded: AccountSuperseded) {
                // A refused removal invalidates the held read, not the surviving grant.
                awaitSignOut()
                if (!synchronized(loadLock) { accounts.signOutEpoch != read.epoch && accounts.mayRecoverClaim(login) }) throw superseded
            }
        }
    }

    /**
     * Cancel one exact managed sign-in attempt. A legacy attempt carries no id, so this is a
     * no-op and an older CLI keeps its current behaviour.
     */
    suspend fun cancelLogin(attemptID: String?): Boolean {
        val attempt = attemptID?.takeIf { it.isNotBlank() } ?: return false
        val (owned, revision) = synchronized(loadLock) {
            val current = managedLogin?.takeIf { it.attempt.id == attempt }
            current?.cancelRequested = true
            current to accounts.revision
        }
        val cancelled = runCatching {
            loopbackDelete("/provider/kilo/oauth?attemptID=" + URLEncoder.encode(attempt, "UTF-8"))
        }.getOrDefault(false)
        if (cancelled && owned != null) {
            val fresh = fetchManagedAccount()
            synchronized(loadLock) {
                if (managedLogin === owned && accounts.canPublish(revision)) publishManagedAccount(fresh)
            }
        }
        return cancelled
    }

    private fun directoryQuery(directory: String?): String =
        directory?.takeIf { it.isNotBlank() }?.let { "?directory=" + URLEncoder.encode(it, "UTF-8") } ?: ""

    private suspend fun loopbackPost(path: String, body: String, timeoutSeconds: Long? = 15): String =
        loopbackAccountRequest(
            Request.Builder()
                .url("http://127.0.0.1:$port$path")
                .post(body.toRequestBody("application/json".toMediaType()))
                .build(),
            timeoutSeconds,
        )

    private suspend fun loopbackAccountRequest(request: Request, timeoutSeconds: Long?): String {
        val http = checkNotNull(connection.apiClient) { "Not connected" }
        return withContext(Dispatchers.IO) {
            val client = timeoutSeconds?.let { KiloBackendHttpClients.bounded(http, it) } ?: http
            client.newCall(request).await().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    // Only forward a typed reason or a structured organization message, never the response body.
                    val reason = runCatching {
                        val obj = Json.parseToJsonElement(text).jsonObject
                        obj["error"]?.jsonPrimitive?.contentOrNull ?: KiloCliDataParser.parseError(obj).reason
                    }.getOrNull()?.takeIf { MANAGED_REASON.matches(it) }
                    if (request.url.encodedPath.startsWith("/kilo/organization/")) {
                        val detail = organizationRefusalMessage(text) ?: reason
                            ?: "rate_limited".takeIf { response.code == HTTP_RATE_LIMITED }
                        throw LoadFailure(LoadError("organization", response.code, detail))
                    }
                    if (response.code == HTTP_RATE_LIMITED) {
                        throw ManagedAccountWire.rateLimited(retryAfterSeconds(response.header("Retry-After")))
                    }
                    // The managed wire types its failures as `reason` on 400/403/409 alike.
                    if (reason != null) {
                        throw ManagedAccountWire.terminal(reason, retryAfterSecondsOrNull(response.header("Retry-After")))
                    }
                    error("Kilo account request failed: HTTP ${response.code}")
                }
                text
            }
        }
    }

    /** Bounded Retry-After seconds; an unreadable or absent header falls back to one minute. */
    private fun retryAfterSeconds(value: String?): Int =
        value?.trim()?.toIntOrNull()?.coerceIn(0, 3600) ?: 60

    private fun retryAfterSecondsOrNull(value: String?): Int? =
        value?.trim()?.toIntOrNull()?.coerceIn(1, 600)

    private suspend fun loopbackDelete(path: String, confirm: Boolean = false): Boolean {
        val http = connection.apiClient ?: return false
        return withContext(Dispatchers.IO) {
            val request = Request.Builder().url("http://127.0.0.1:$port$path").delete().build()
            KiloBackendHttpClients.bounded(http, CANCEL_TIMEOUT_SECONDS).newCall(request).await().use {
                it.isSuccessful && (!confirm || it.body.string().trim() == "true")
            }
        }
    }

    /**
     * Log out from Kilo Gateway.
     * Removes credentials and clears the profile from app state. A successful sign-out also drops
     * the hosted session state derived from that credential — attachments, transcripts, statuses,
     * retained owners — and asks the CLI to rebuild its global state, so the next sign-in starts
     * from an empty hosted manager. A refused removal changes nothing.
     */
    suspend fun logout(): Boolean = logoutLock.withLock {
        checkNotNull(connection.apiClient) { "Not connected" }
        val request = synchronized(loadLock) { accounts.beginSignOut() }
        var removalError: Exception? = null
        val removed: Boolean
        val gone: Boolean
        val observed: ManagedAuthStatus?
        try {
            removed = try {
                // Read both the older boolean and the managed local-only success on the same wire.
                val logoutRequest = Request.Builder().url("http://127.0.0.1:$port/auth/kilo").delete().build()
                val result = Json.parseToJsonElement(loopbackAccountRequest(logoutRequest, null))
                result == JsonPrimitive(true) || result == JsonPrimitive("local_reset")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                removalError = e
                false
            }
            observed = fetchManagedAccount()
            gone = when (observed?.phase) {
                AccountPublication.Phase.SIGNED_OUT -> true
                AccountPublication.Phase.SIGNED_IN -> false
                else -> removed
            }
            synchronized(loadLock) {
                if (accounts.signOut !== request) return@withLock false
                if (gone) {
                    updateManagedAccount(observed?.takeIf { it.phase == AccountPublication.Phase.SIGNED_OUT })
                    publishProfile(null, signedOut = true)
                } else if (observed?.phase == AccountPublication.Phase.SIGNED_IN) {
                    publishManagedAccount(observed)
                }
                accounts.finishSignOut(request, gone, observed?.version, removalApplied = gone || removed)
            }
        } finally {
            synchronized(loadLock) { accounts.finishSignOut(request, false, null) }
        }
        if (!gone) {
            if (observed?.phase == AccountPublication.Phase.SIGNED_IN) {
                val revision = synchronized(loadLock) { accounts.revision }
                try {
                    refreshProfile(revision, strict = true)
                } catch (_: LoadFailure) {
                    // The status found an active account, but its details could not be read.
                } catch (_: AccountSuperseded) {
                    // A concurrent login already owns publication.
                }
            }
            removalError?.let { throw it }
            return@withLock removed
        }
        // Close before start: close() forgets retained owners, while start() on a started manager
        // only rebinds transports and would restore the previous credential's continuity.
        // Under the lifecycle mutex, so a concurrent CLI restart cannot swap the transport between
        // the read below and the bind, which would leave the manager on a replaced client. That
        // mutex is also held across a CLI download, so the wait is bounded: dropping the
        // credential-derived state matters, binding to the replacement transport does not, and a
        // later load() starts the manager on it.
        var rebound = false
        val bound = withTimeoutOrNull(CLOSE_TIMEOUT_MS) {
            mutex.withLock {
                hosted.close()
                val api = connection.api
                val http = connection.apiClient
                val port = connection.port
                // The CLI may already be gone; the manager just stays closed instead of throwing.
                if (api != null && http != null && port != 0) hosted.start(api, http, port, chat)
                rebound = true
            }
        }
        if (bound == null && !rebound) {
            // The wait expired before the block ran; dropping the credential-derived state is the
            // part that matters, and the next load() starts the manager on its transport.
            log.info("Sign-out: lifecycle busy, dropping hosted state without rebinding")
            hosted.close()
        }
        // After the credential removal: the CLI rebuilds global state without the account. Reads the
        // transport again, so a restart in between is rebuilt from as well.
        disposeGlobal(connection.apiClient, connection.port)
        true
    }

    /**
     * Best-effort `POST /global/dispose` so the CLI rebuilds global state; a failure never blocks
     * sign-out. The client is bounded, because the shared API client has no call timeout and a
     * stalled CLI would otherwise hold sign-out open.
     */
    private suspend fun disposeGlobal(http: OkHttpClient?, port: Int) {
        if (http == null || port == 0) return
        val request = Request.Builder()
            .url("http://127.0.0.1:$port/global/dispose")
            .header("Accept", "application/json")
            .post("{}".toRequestBody("application/json".toMediaType()))
            .build()
        try {
            withContext(Dispatchers.IO) {
                KiloBackendHttpClients.bounded(http, DISPOSE_TIMEOUT_SECONDS)
                    .newCall(request)
                    .execute()
                    .use { it.body?.string() }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            log.debug { "Global dispose skipped after logout: ${e.message}" }
        }
    }

    /**
     * Switch the active account context.
     * Pass null for personal account, an organization ID for org context.
     * A changed scope starts a fresh hosted context; reselecting the current organization renews its
     * retired leases without forgetting live owners. A refused selection changes nothing.
     * Returns the updated profile after the switch; null only when the CLI reports nobody signed in.
     */
    suspend fun setOrganization(
        organizationId: String?,
        device: Boolean = false,
        challenge: suspend (DeviceAuthDto) -> Unit = {},
    ): KiloProfile200Response? {
        val http = checkNotNull(connection.apiClient) { "Not connected" }
        val read = synchronized(loadLock) { OrganizationRead(accounts.revision, context(profile)) }
        val body = buildJsonObject {
            put("organizationId", organizationId?.let(::JsonPrimitive) ?: JsonNull)
            if (device) put("flow", JsonPrimitive("device"))
        }
        val start = loopbackPost("/kilo/organization/start?scope=policy", body.toString())
        consent(Json.parseToJsonElement(start).jsonObject, challenge)
        val same = synchronized(loadLock) {
            if (connection.apiClient !== http || !accounts.canPublish(read.revision)) throw AccountSuperseded()
            read.context != null && context(profile) == read.context && organizationId == read.context.organization
        }
        if (same) hosted.rebindContext() else hosted.resetContext()
        return try {
            refreshProfile(read.revision, strict = true)
        } catch (e: LoadFailure) {
            // Selection already succeeded even if the follow-up profile request could not complete.
            refreshPolicy()
            workspaces.reload()
            throw e
        }
    }

    // The generated start union only decodes device challenges, not browser or immediate completion.
    private suspend fun consent(start: JsonObject, challenge: suspend (DeviceAuthDto) -> Unit) {
        when (start["status"]?.jsonPrimitive?.content) {
            "completed" -> return
            "pending" -> Unit
            else -> throw LoadFailure(LoadError("organization", detail = "invalid_request"))
        }
        val id = start.getValue("attemptID").jsonPrimitive.content
        try {
            val code = start["code"]?.jsonPrimitive?.contentOrNull
            val url = start["completeUrl"]?.jsonPrimitive?.contentOrNull ?: start.getValue("url").jsonPrimitive.content
            challenge(DeviceAuthDto(code, url, attemptID = id))
            val body = buildJsonObject { put("attemptID", JsonPrimitive(id)) }
            val path = "/kilo/organization/complete?scope=policy"
            val result = loopbackPost(path, body.toString(), timeoutSeconds = null)
            if (result.trim() != "true") throw LoadFailure(LoadError("organization", detail = "denied"))
        } catch (e: CancellationException) {
            withContext(NonCancellable) {
                runCatching { cancelOrganization(id) }
                    .onFailure { log.warn("Could not cancel organization switch", it) }
            }
            throw e
        }
    }

    suspend fun cancelOrganization(attemptID: String): Boolean {
        if (attemptID.isBlank()) return false
        val id = URLEncoder.encode(attemptID, "UTF-8")
        return loopbackDelete("/kilo/organization?scope=policy&attemptID=$id", confirm = true)
    }

    private fun context(profile: KiloProfile200Response?): HostedContext? =
        profile?.let { HostedContext(it.profile.email, it.currentOrgId) }

    override fun dispose() {
        shutdown(fast = false)
    }

    private fun shutdown(fast: Boolean) {
        if (closed) return
        closed = true
        watcher?.cancel()
        watcher = null
        clearNow()
        hosted.close()
        connection.dispose()
        if (fast) server.closeForShutdown() else server.dispose()
    }
}

/** The `message` member of a structured CLI refusal body, or null when the body carries none. */
internal fun organizationRefusalMessage(body: String): String? = runCatching {
    val obj = Json.parseToJsonElement(body) as? JsonObject ?: return null
    val member = (obj["message"] ?: (obj["data"] as? JsonObject)?.get("message")) as? JsonPrimitive
    member?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotBlank() }
}.getOrNull()

private fun summary(patch: ConfigPatchDto): String {
    val values = patch.values.keys.sorted().joinToString(",").ifEmpty { "none" }
    return "values=$values agents=${patch.agents.size}"
}

private data class ProfileSnapshot(val profile: KiloProfile200Response, val version: CliAccountVersion.Active?)

/**
 * Result of a data fetch — either a value, an error with details, or a definitive signed-out answer.
 *
 * [signedOut] separates a definitive "nobody is signed in" answer from a read that could not
 * complete: both carry no value and no error, but only the former may clear an account a caller
 * already holds. A tolerant 400 or 5xx is a read that could not complete, not a sign-out.
 */
private data class FetchResult<T>(
    val value: T?,
    val error: LoadError?,
    val signedOut: Boolean = false,
) {
    companion object {
        fun <T> ok(value: T) = FetchResult<T>(value, null)

        fun <T> signedOut() = FetchResult<T>(value = null, error = null, signedOut = true)

        fun <T> fail(resource: String, exception: Exception) = FetchResult<T>(
            value = null,
            error = LoadError(
                resource = resource,
                status = failureStatus(exception),
                detail = failureDetail(exception),
            ),
        )

        fun <T> fail(resource: String, detail: String) = FetchResult<T>(
            value = null,
            error = LoadError(resource = resource, detail = detail),
        )
    }
}

/** HTTP status of a failed CLI call, or null when the call never reached the server. */
private fun failureStatus(e: Exception): Int? = when (e) {
    is ClientException -> e.statusCode
    is ServerException -> e.statusCode
    else -> null
}

/** Raw response body of a failed CLI call. */
private fun failureBody(e: Exception): Any? = when (e) {
    is ClientException -> (e.response as? ClientError<*>)?.body
    is ServerException -> (e.response as? ServerError<*>)?.body
    else -> null
}

/** User-facing detail of a failed call: the status and, when the body carries one, the error name. */
private fun failureDetail(e: Exception): String? {
    val status = failureStatus(e)
    val name = bodyName(failureBody(e)?.toString().orEmpty())
    return when {
        status != null && name != null -> "HTTP $status $name"
        status != null -> "HTTP $status"
        e is ConnectException -> "Connection refused: ${e.message}"
        e is SocketTimeoutException -> "Timeout: ${e.message}"
        e is SerializationException -> "Response parse error: ${e.javaClass.simpleName}"
        else -> e.message
    }
}

/** Status and body size for the log line of a failed call. */
private fun failureLogDetail(e: Exception): String {
    if (e is ResponseFailure) return e.summary
    val status = failureStatus(e)
    val body = failureBody(e)
    if (status != null && body != null) return "HTTP $status: ${bodySummary(body.toString())}"
    return failureDetail(e).orEmpty()
}

/** Thrown when a required data fetch exhausts all retries. */
internal class LoadFailure(val error: LoadError) : Exception("Failed to load ${error.resource}")

/** A newer CLI account transition owns the state stream now. */
internal class AccountSuperseded : Exception()

/** One `GET /kilo/auth-status` answer: the managed projection. */
internal data class ManagedAuthStatus(
    val account: ManagedAccountStateDto?,
    val version: CliAccountVersion? = null,
    val legacySignedIn: Boolean = false,
    val managed: Boolean = account != null,
) {
    val phase: AccountPublication.Phase get() = when {
        account?.state == "signed_in" || legacySignedIn -> AccountPublication.Phase.SIGNED_IN
        account?.state == "signed_out" || version == CliAccountVersion.SignedOut -> AccountPublication.Phase.SIGNED_OUT
        else -> AccountPublication.Phase.UNKNOWN
    }
}

/**
 * Parses `GET /kilo/auth-status`.
 *
 * The optional `uts` member marks managed mode; an absent `uts` is an older CLI and never grants eligibility.
 */
internal fun parseManagedAuthStatus(text: String): ManagedAuthStatus? {
    val obj = runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
    val uts = obj["uts"] as? JsonObject
    if (uts == null) return ManagedAuthStatus(
        account = null,
        // Older CLIs can report an active account without a version.
        legacySignedIn = !obj.containsKey("uts") && obj["authenticated"] == JsonPrimitive(true),
        managed = obj.containsKey("uts"),
    )
    val state = (uts["state"] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
        ?: return ManagedAuthStatus(account = null, managed = true)
    val rawVersion = uts["version"]
    val version = when {
        state == "signed_in" -> activeAccountVersion(rawVersion)
        rawVersion === JsonNull && (state == "signed_out" || (state == "failed" && uts["reason"] == JsonPrimitive("inactive"))) ->
            CliAccountVersion.SignedOut
        else -> null
    }
    return ManagedAuthStatus(
        account = ManagedAccountStateDto(
            state = state,
            displayName = (uts["displayName"] as? JsonPrimitive)?.contentOrNull,
            reason = (uts["reason"] as? JsonPrimitive)?.contentOrNull,
            retryAfterSeconds = (uts["retryAfterSeconds"] as? JsonPrimitive)?.contentOrNull?.toIntOrNull(),
        ),
        version = version,
    )
}

private fun activeAccountVersion(raw: JsonElement?): CliAccountVersion.Active? =
    (raw as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotBlank() }?.let { CliAccountVersion.Active(it) }

/** Kept for callers that only need the projection. */
internal fun parseManagedAccount(text: String): ManagedAccountStateDto? = parseManagedAuthStatus(text)?.account

/** A completed account step: the published profile, or the confirmation the user must approve. */
internal data class LoginCompletion(
    val profile: KiloProfile200Response?,
    val confirmation: LoginConfirmation? = null,
)

/** The issuer-verified account a managed confirmation names, before its grant becomes active. */
internal data class LoginConfirmation(
    val required: Boolean,
    val email: String?,
    val name: String?,
)

/**
 * Parses a managed callback body.
 *
 * A compatible CLI answers with `{displayName, account:{email,name}, confirmationRequired}`; the
 * pinned build answers `true`, which carries no confirmation and completes as before.
 */
internal fun parseLoginConfirmation(text: String): LoginConfirmation? {
    val obj = runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
    val account = obj["account"] as? JsonObject
    val email = account?.get("email")?.jsonPrimitive?.contentOrNull
    val name = account?.get("name")?.jsonPrimitive?.contentOrNull
        ?: obj["displayName"]?.jsonPrimitive?.contentOrNull
    val required = obj["confirmationRequired"]?.jsonPrimitive?.contentOrNull?.toBooleanStrictOrNull() ?: false
    return LoginConfirmation(required, email, name ?: email)
}

/** The managed wire's failure reason shape; anything else is never surfaced as a token. */
private val MANAGED_REASON = Regex("^[a-z_]{1,40}$")

/** Why a startup migration offer is or is not made. */
internal enum class MigrationGate { Proceed, Suppressed, AlreadyOffered, StatusSet }

/**
 * Pure startup-gating decision for the migration offer. Suppression (dismissed this startup)
 * takes priority, then a prior offer this startup, then a persisted status.
 */
internal fun migrationGate(
    suppressed: Boolean,
    offered: Boolean,
    status: LegacyMigrationStatus?,
): MigrationGate = when {
    suppressed -> MigrationGate.Suppressed
    offered -> MigrationGate.AlreadyOffered
    status != null -> MigrationGate.StatusSet
    else -> MigrationGate.Proceed
}

/**
 * Whether a connection-state transition must be ignored to keep the migration wizard up.
 *
 * A pending migration is a higher-level gate that must survive transient connection churn — for
 * example a health-check blip that force-reconnects the SSE. Applying [ConnectionState.Connecting],
 * [ConnectionState.Connected], or [ConnectionState.Error] while [KiloAppState.MigrationRequired]
 * would flip the app out of the wizard: a reconnect's `Connected` re-runs load(), which hits
 * `migrationOffered=true` (gate=[MigrationGate.AlreadyOffered]) and drops the app into Ready,
 * silently dismissing the wizard. Only the user resolving migration (skip/later/finish) leaves the
 * state, via resumeAfterMigration()/load(). Mirrors the same guard in reconnect().
 */
internal fun preservesMigration(appState: KiloAppState, next: ConnectionState): Boolean =
    appState is KiloAppState.MigrationRequired &&
        (next == ConnectionState.Connecting || next is ConnectionState.Connected || next is ConnectionState.Error)
