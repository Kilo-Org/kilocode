@file:Suppress("UnstableApiUsage")

package ai.kilocode.client.app

import ai.kilocode.rpc.dto.AgentManagerMcpStatusDto
import ai.kilocode.client.KiloNotifications
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.settings.profile.organizationRefusal
import ai.kilocode.client.util.webUrl
import ai.kilocode.rpc.KiloAppRpcApi
import ai.kilocode.rpc.dto.ConfigPatchDto
import ai.kilocode.rpc.dto.DeviceAuthDto
import ai.kilocode.rpc.dto.HealthDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.LoadErrorDto
import ai.kilocode.rpc.dto.LogConfigDto
import ai.kilocode.rpc.dto.LogFileDto
import ai.kilocode.rpc.dto.ModelFavoriteUpdateDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.ModelSelectionUpdateDto
import ai.kilocode.rpc.dto.ModelStateDto
import ai.kilocode.rpc.dto.ModelVariantUpdateDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.ProfileSyncDto
import ai.kilocode.rpc.dto.RetentionStatusDto
import ai.kilocode.rpc.dto.RetentionPatchDto
import ai.kilocode.rpc.dto.SpeechModelDto
import ai.kilocode.rpc.dto.SpeechRequestDto
import ai.kilocode.log.KiloLog
import ai.kilocode.client.settings.KiloLogSettingsService
import com.intellij.ide.BrowserUtil
import com.intellij.notification.Notification
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.xml.util.XmlStringUtil
import fleet.rpc.client.durable
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.last
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * App-level frontend service for Kilo Core interaction.
 *
 * Communicates with the backend via [KiloAppRpcApi]. All operations
 * are app-scoped — no project context is needed.
 */
@Service(Service.Level.APP)
class KiloAppService internal constructor(
    private val cs: CoroutineScope,
    private val rpc: KiloAppRpcApi?,
) {
    /** Platform constructor — resolves RPC from the service container. */
    constructor(cs: CoroutineScope) : this(cs, null)

    companion object {
        private val LOG = KiloLog.create(KiloAppService::class.java)
        private val init = KiloAppStateDto(KiloAppStatusDto.DISCONNECTED)
        private const val DEFAULT_SPEECH_MODEL = "openai/whisper-1"
        private const val RESTORE_ATTEMPTS = 3
        private const val RESTORE_RETRY_MS = 200L
    }

    private val started = AtomicBoolean(false)
    @Volatile
    private var speechModel: String? = null

    /** Core version and platform from the backend, or null if unknown. */
    @Volatile
    private var info: CoreInfo? = null
    private val coreLock = Any()
    private val coreDone = mutableListOf<(CoreInfo?) -> Unit>()
    private var coreJob: Job? = null

    val core: CoreInfo? get() = info

    val version: String? get() = info?.version

    /**
     * Whether the running Core is bundled in the plugin (true) or downloaded (false).
     * Null until fetched. This is a static property of the plugin build, so it is
     * fetched once via RPC independently of the download-progress state.
     */
    @Volatile
    private var bundledFlag: Boolean? = null
    private val bundledLock = Any()
    private var bundledJob: Job? = null

    val bundled: Boolean? get() = bundledFlag

    /**
     * App-lifetime scope for fire-and-forget work that must outlive transient UIs such as the
     * settings dialog (whose own scope is cancelled the moment it closes on OK).
     */
    internal val scope: CoroutineScope get() = cs

    internal val _state = MutableStateFlow(init)
    val state: StateFlow<KiloAppStateDto> = _state.asStateFlow()
    private val _models = MutableStateFlow(ModelStateDto())
    val models: StateFlow<ModelStateDto> = _models.asStateFlow()
    private val _favorites = MutableStateFlow<List<ModelSelectionDto>>(emptyList())
    val favorites: StateFlow<List<ModelSelectionDto>> = _favorites.asStateFlow()

    // ------ RPC helper ------

    private suspend fun <T> call(block: suspend KiloAppRpcApi.() -> T): T {
        val api = rpc
        return if (api != null) block(api) else durable { block(KiloAppRpcApi.getInstance()) }
    }

    // ------ Lifecycle ------

    fun connect() {
        if (!started.compareAndSet(false, true)) return
        cs.launch { call { connect() } }
        cs.launch {
            val api = rpc
            if (api != null) api.state().collect { onState(it) }
            else durable { KiloAppRpcApi.getInstance().state().collect { onState(it) } }
        }
    }

    private fun onState(state: KiloAppStateDto) {
        val version = state.downloadVersion
        val platform = state.downloadPlatform
        if (version != null && platform != null) info = CoreInfo(version, platform)
        if (_state.value.profile != state.profile || _state.value.profileSignedOut != state.profileSignedOut) speechModel = null
        _state.value = state
        if (state.status == KiloAppStatusDto.READY) {
            refreshModelFavoritesAsync()
            service<KiloLogSettingsService>().apply(this)
        }
    }

    /** Read the backend diagnostic log file for download in split mode. Null when absent or on failure. */
    suspend fun backendLog(): LogFileDto? = try {
        call { backendLogFile() }
    } catch (e: Exception) {
        LOG.warn("backend log fetch failed", e)
        null
    }

    /** One-shot health check. Returns null on failure. */
    suspend fun health(): HealthDto? = try {
        call { health() }
    } catch (e: Exception) {
        LOG.warn("health check failed", e)
        null
    }

    suspend fun transcriptionModels(directory: String?): List<SpeechModelDto> =
        call { transcriptionModels(directory) }

    suspend fun transcribe(directory: String?, data: ByteArray): String {
        val model = model(directory)
        return call {
            transcribe(directory, SpeechRequestDto(data = data, model = model)).text
        }
    }

    private suspend fun model(directory: String?): String {
        speechModel?.let { return it }
        val models = try {
            transcriptionModels(directory)
        } catch (err: CancellationException) {
            throw err
        } catch (err: Exception) {
            LOG.warn("speech model discovery failed; using default", err)
            return DEFAULT_SPEECH_MODEL
        }
        val model = models.firstOrNull { it.id == DEFAULT_SPEECH_MODEL }?.id
            ?: models.firstOrNull()?.id
            ?: return DEFAULT_SPEECH_MODEL
        speechModel = model
        return model
    }

    suspend fun retry() {
        LOG.info("retry: sending RPC")
        call { retry() }
    }

    /** Kill the Core process and restart it. */
    suspend fun restart() {
        LOG.info("restart: resetting state and sending RPC")
        started.set(false)
        info = null
        call { restart() }
        LOG.info("restart: RPC returned — backend restart complete")
    }

    /** Kill the Core process, re-download the binary, and restart. */
    suspend fun reinstall() {
        LOG.info("reinstall: resetting state and sending RPC")
        started.set(false)
        info = null
        call { reinstall() }
        LOG.info("reinstall: RPC returned — backend reinstall complete")
    }

    /** Fire-and-forget restart from non-suspend context (e.g. action handlers). */
    fun restartAsync() {
        LOG.info("restartAsync: launching restart")
        cs.launch { restart() }
    }

    fun retryAsync() {
        LOG.info("retryAsync: launching retry")
        cs.launch { retry() }
    }

    /** Fire-and-forget reinstall from non-suspend context (e.g. action handlers). */
    fun reinstallAsync() {
        LOG.info("reinstallAsync: launching reinstall")
        cs.launch { reinstall() }
    }

    suspend fun coreInfo(): CoreInfo? = try {
        val next = CoreInfo(
            version = call { cliVersion() },
            platform = call { cliPlatform() },
        )
        info = next
        bundledFlag = call { cliBundled() }
        next
    } catch (e: Exception) {
        LOG.warn("core info failed", e)
        null
    }

    /** Fetch the pinned Core version and platform and cache it. */
    fun fetchCoreInfoAsync(done: (CoreInfo?) -> Unit = {}) {
        val cached = info
        if (cached != null) {
            done(cached)
            return
        }

        synchronized(coreLock) {
            val current = info
            if (current != null) {
                done(current)
                return
            }
            coreDone.add(done)
            if (coreJob != null) return
            coreJob = cs.launch {
                fetchCoreInfo()
            }
        }
    }

    private suspend fun fetchCoreInfo() {
        LOG.info("fetchCoreInfo: requesting Core version and platform")
        val next = coreInfo()
        val list = synchronized(coreLock) {
            val items = coreDone.toList()
            coreDone.clear()
            coreJob = null
            items
        }
        list.forEach { it(next) }
        if (next != null) {
            LOG.info("fetchCoreInfo: Core version is ${next.version} (${next.platform})")
        }
    }

    /** Fetch the pinned Core version and cache it. */
    fun fetchVersionAsync(done: (String?) -> Unit = {}) {
        fetchCoreInfoAsync { done(it?.version) }
    }

    /** Fetch whether the running Core is bundled and cache it. Deduped and fetched once. */
    fun fetchBundledAsync() {
        if (bundledFlag != null) return
        synchronized(bundledLock) {
            if (bundledFlag != null || bundledJob != null) return
            bundledJob = cs.launch {
                val value = try {
                    call { cliBundled() }
                } catch (e: Exception) {
                    LOG.warn("core bundled check failed", e)
                    null
                }
                synchronized(bundledLock) {
                    if (value != null) bundledFlag = value
                    bundledJob = null
                }
            }
        }
    }

    fun refreshModelFavoritesAsync() {
        cs.launch {
            try {
                setModelState(call { modelState() })
            } catch (e: Exception) {
                LOG.warn("model favorites refresh failed", e)
            }
        }
    }

    fun toggleModelFavorite(providerID: String, modelID: String) {
        val key = providerID to modelID
        val prev = _favorites.value
        val exists = prev.any { it.providerID to it.modelID == key }
        val action = if (exists) "remove" else "add"
        val next = if (exists) {
            _models.value.copy(favorite = prev.filterNot { it.providerID to it.modelID == key })
        } else {
            _models.value.copy(favorite = listOf(ModelSelectionDto(providerID, modelID)) + prev)
        }
        setModelState(next)
        cs.launch {
            try {
                setModelState(call { updateModelFavorite(ModelFavoriteUpdateDto(action, providerID, modelID)) })
            } catch (e: Exception) {
                LOG.warn("model favorite update failed", e)
                setModelState(_models.value.copy(favorite = prev))
            }
        }
    }

    fun selectModel(agent: String, providerID: String, modelID: String) {
        val prev = _models.value
        setModelState(prev.copy(model = prev.model + (agent to ModelSelectionDto(providerID, modelID))))
        cs.launch {
            try {
                setModelState(call { updateModelSelection(ModelSelectionUpdateDto(agent, providerID, modelID)) })
            } catch (e: Exception) {
                LOG.warn("model selection update failed", e)
                setModelState(prev)
            }
        }
    }

    fun clearModel(agent: String) {
        val prev = _models.value
        setModelState(prev.copy(model = prev.model - agent))
        cs.launch {
            try {
                setModelState(call { clearModelSelection(agent) })
            } catch (e: Exception) {
                LOG.warn("model selection clear failed", e)
                setModelState(prev)
            }
        }
    }

    fun selectVariant(key: String, value: String) {
        val prev = _models.value
        setModelState(prev.copy(variant = prev.variant + (key to value)))
        cs.launch {
            try {
                setModelState(call { updateModelVariant(ModelVariantUpdateDto(key, value)) })
            } catch (e: Exception) {
                LOG.warn("model variant update failed", e)
                setModelState(prev)
            }
        }
    }

    /** Effective telemetry level reported by the connected CLI. */
    fun telemetryConfig(): Boolean? = _state.value.config?.telemetry

    suspend fun updateConfig(patch: ConfigPatchDto): KiloAppStateDto? = try {
        LOG.info("config update: sending RPC ${summary(patch)}")
        val next = call { updateConfig(patch) }
        _state.value = next
        LOG.info("config update: RPC completed ${summary(patch)}")
        next
    } catch (e: Exception) {
        LOG.warn("config update failed ${summary(patch)}", e)
        null
    }

    private suspend fun setTelemetryLevel(enabled: Boolean): Boolean = try {
        val next = call { setTelemetryLevel(enabled) }
        _state.value = next
        true
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        LOG.warn("telemetry level update failed", e)
        false
    }

    fun updateConfigAsync(
        patch: ConfigPatchDto,
        done: (KiloAppStateDto?) -> Unit,
    ): Job = cs.launch {
        val state = updateConfig(patch)
        done(state)
    }

    suspend fun retentionStatus(): RetentionStatusDto? = try {
        call { fetchRetention() }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        LOG.warn("Session cleanup status failed", e)
        null
    }

    suspend fun runRetention(force: Boolean): RetentionStatusDto? = try {
        call { triggerRetention(force) }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        LOG.warn("Session cleanup run failed", e)
        null
    }

    fun runRetentionAsync(force: Boolean, done: (RetentionStatusDto?) -> Unit): Job = cs.launch {
        done(runRetention(force))
    }

    /**
     * Run cleanup once, then restore the saved retention policy so a disabled policy stays disabled.
     * Reports when the cleanup did not run or did not report a result, and when the saved policy
     * could not be confirmed back in place.
     */
    internal suspend fun runManualRetention(policy: RetentionPatchDto): ManualRetentionResult {
        if (policy.enabled == true) {
            val status = runRetention(true) ?: return ManualRetentionResult.RunFailed
            return ManualRetentionResult.Complete(status)
        }
        if (updateConfig(ConfigPatchDto(retention = policy.copy(enabled = true))) == null) {
            // The write may have landed even though the call reported nothing, so put the saved
            // policy back before reporting that the cleanup never started.
            val restored = withContext(NonCancellable) { restoreRetention(policy) }
            return if (restored) ManualRetentionResult.NotStarted else ManualRetentionResult.NotStartedWithPolicyOn
        }
        var status: RetentionStatusDto? = null
        var cancelled: CancellationException? = null
        var restored = false
        try {
            status = runRetention(true)
        } catch (e: CancellationException) {
            cancelled = e
        } catch (e: Exception) {
            LOG.warn("manual cleanup: run failed", e)
        } finally {
            restored = withContext(NonCancellable) { restoreRetention(policy) }
        }
        val failure = cancelled
        if (!restored) return ManualRetentionResult.PolicyNotRestored
        if (failure != null) throw failure
        if (status == null) return ManualRetentionResult.RunFailed
        return ManualRetentionResult.Complete(status)
    }

    /**
     * Write a saved cleanup policy back with `enabled = false`, retrying a bounded number of times.
     * Returns whether the write landed.
     */
    internal suspend fun restoreRetention(policy: RetentionPatchDto): Boolean {
        val patch = ConfigPatchDto(retention = policy.copy(enabled = false))
        repeat(RESTORE_ATTEMPTS) { attempt ->
            if (attempt > 0) delay(RESTORE_RETRY_MS)
            try {
                if (updateConfig(patch) != null) return true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                LOG.warn("manual cleanup: retention restore attempt failed", e)
                return@repeat
            }
            LOG.warn("manual cleanup: retention restore attempt reported no result")
        }
        return false
    }

    internal fun runManualRetentionAsync(
        policy: RetentionPatchDto,
        done: (ManualRetentionResult) -> Unit,
    ): Job = cs.launch {
        done(runManualRetention(policy))
    }

    /** Run the saved-policy write-back on the app-lifetime scope, so it survives a closed page. */
    internal fun restoreRetentionAsync(policy: RetentionPatchDto, done: (Boolean) -> Unit): Job = cs.launch {
        done(restoreRetention(policy))
    }

    fun applyLogConfigAsync(config: LogConfigDto): Job = cs.launch {
        try {
            call { applyLogConfig(config) }
        } catch (e: Exception) {
            LOG.warn("log config apply failed", e)
        }
    }

    /** State of the JetBrains Agent Manager MCP server. */
    suspend fun agentManagerMcpStatus(): AgentManagerMcpStatusDto? = try {
        call { agentManagerMcpStatus() }
    } catch (e: Exception) {
        LOG.warn("Agent Manager MCP status read failed", e)
        null
    }

    /** Read the MCP status on the app scope so the Integrations page updates when the RPC lands. */
    fun agentManagerMcpStatusAsync(done: (AgentManagerMcpStatusDto?) -> Unit): Job = cs.launch {
        done(agentManagerMcpStatus())
    }

    /** Persist the MCP toggle on the app scope so it survives the settings dialog closing on OK. */
    fun setAgentManagerMcpAsync(enabled: Boolean, done: (AgentManagerMcpStatusDto?) -> Unit): Job = cs.launch {
        val result = try {
            call { setAgentManagerMcp(enabled) }
        } catch (e: Exception) {
            LOG.warn("Agent Manager MCP setting apply failed", e)
            null
        }
        done(result)
    }

    /** Whether Kilo-managed worktrees under `.kilo/worktrees` are indexed by their containing project. */
    suspend fun indexWorktrees(): Boolean = try {
        call { indexWorktrees() }
    } catch (e: Exception) {
        LOG.warn("index worktrees read failed", e)
        false
    }

    /** Persist telemetry consent through the CLI on the app scope, even if settings closes. */
    fun setTelemetryLevelAsync(
        enabled: Boolean,
        done: (Boolean) -> Unit,
    ): Job = cs.launch {
        done(setTelemetryLevel(enabled))
    }

    /**
     * Persist the worktree-indexing setting and reindex every open project. Runs on the app-lifetime
     * [scope] so the write and the reindex it triggers survive the settings dialog closing on OK.
     */
    fun setIndexWorktreesAsync(value: Boolean): Job = cs.launch {
        try {
            call { setIndexWorktrees(value) }
        } catch (e: Exception) {
            LOG.warn("index worktrees apply failed", e)
        }
    }

    private fun setModelState(state: ModelStateDto) {
        _models.value = state
        _favorites.value = state.favorite
    }

    /** Refresh the user profile and return the latest data. Null = not logged in. */
    suspend fun refreshProfile(): ProfileDto? = try {
        call { refreshProfile() }
    } catch (e: Exception) {
        LOG.warn("profile refresh failed", e)
        null
    }

    /**
     * Re-read the account and report the outcome, for an action whose result must tell a failed
     * read apart from a signed-out answer. A failed read leaves the published account alone.
     */
    suspend fun refreshAccount(): ProfileSyncDto = call { refreshAccount() }

    /** Refresh profile in fire-and-forget fashion from non-suspend context. */
    fun refreshProfileAsync() {
        cs.launch { refreshProfile() }
    }

    /**
     * Start the Kilo device auth login flow.
     * Returns [DeviceAuthDto] with the URL/code to display.
     * Throws on failure.
     */
    suspend fun startLogin(directory: String? = null, reconnect: Boolean = false): DeviceAuthDto = call { startLogin(directory, reconnect) }

    /**
     * Complete the login flow. Blocks until authentication finishes.
     *
     * The result carries the account, a definitive signed-out answer, or the reason the follow-up
     * profile read did not complete. A thrown failure is the account step itself failing.
     */
    suspend fun completeLogin(directory: String? = null, attemptID: String? = null): ProfileSyncDto =
        call { completeLogin(directory, attemptID) }

    /**
     * Approve the exact pending managed attempt the user confirmed. A stale attempt publishes
     * nothing and reports the CLI's typed reason.
     */
    suspend fun confirmLogin(attemptID: String?): ProfileSyncDto = call { confirmLogin(attemptID) }

    /**
     * Cancel one pending managed sign-in attempt. Legacy attempts carry no attempt id and cancel
     * nothing, so an older CLI keeps its current behaviour.
     */
    suspend fun cancelLogin(attemptID: String?): Boolean = try {
        call { cancelLogin(attemptID) }
    } catch (e: Exception) {
        LOG.warn("cancel login failed", e)
        false
    }

    /** End a managed attempt even when the Settings panel that started it is being disposed. */
    internal fun cancelLoginAsync(attemptID: String) {
        cs.launch { cancelLogin(attemptID) }
    }

    /** Log out and clear the user profile. */
    suspend fun logout(): Boolean = try {
        call { logout() }
    } catch (e: Exception) {
        LOG.warn("logout failed", e)
        false
    }

    /**
     * Switch active account context.
     * Pass null for personal account, organization ID for org context.
     *
     * The result carries the account, a definitive signed-out answer, or the reason the follow-up
     * profile read did not complete. A thrown failure is the account step itself failing.
     */
    suspend fun setOrganization(organizationId: String?): ProfileSyncDto {
        var notice: Notification? = null
        return try {
            val result = call {
                setOrganization(organizationId).onEach { step ->
                    val challenge = step.challenge ?: return@onEach
                    val id = challenge.attemptID
                    if (id.isNullOrBlank()) throw InvalidConsent(KiloBundle.message("profile.switch.invalid"))
                    if (challenge.code != null && !webUrl(challenge.verificationUrl)) {
                        withContext(NonCancellable) { cancelConsent(id) }
                        throw InvalidConsent(KiloBundle.message("profile.switch.invalidUrl"))
                    }
                    withContext(Dispatchers.Main) {
                        notice?.expire()
                        notice = consent(challenge, id)
                    }
                }.last()
            }
            val error = result.error?.takeIf { it.resource == "organization" }
            val detail = error?.detail.orEmpty().trim()
            // Reauthorizing the current organization has its own guidance when Core supplies no detail.
            val renewal = organizationId != null && organizationId == state.value.profile?.currentOrgId
            if (error == null || (renewal && detail.isEmpty())) return result
            result.copy(error = error.copy(detail = organizationRefusal(detail)))
        } catch (e: InvalidConsent) {
            ProfileSyncDto(error = LoadErrorDto("organization", detail = e.message))
        } finally {
            notice?.let { withContext(NonCancellable + Dispatchers.Main) { it.expire() } }
        }
    }

    // Stop collection before Core waits for approval, without signalling a second cancellation to the backend.
    private class InvalidConsent(message: String) : Exception(message)

    private suspend fun cancelConsent(id: String): Boolean = runCatching {
        // Bound the RPC as well as the backend request: a split-mode reconnect can otherwise wait indefinitely.
        withTimeoutOrNull(5.seconds) { call { cancelOrganization(id) } } == true
    }.getOrElse { err ->
        if (err !is Exception || err is CancellationException) throw err
        LOG.warn("Organization cancellation failed: ${err::class.simpleName}")
        false
    }

    @RequiresEdt
    private fun consent(challenge: DeviceAuthDto, id: String): Notification {
        val message = challenge.code?.let { code ->
            BrowserUtil.browse(challenge.verificationUrl.trim())
            KiloBundle.message("profile.switch.device", XmlStringUtil.escapeString(code))
        } ?: KiloBundle.message("profile.switch.browser")
        var job: Job? = null
        var warning: Notification? = null
        return KiloNotifications.pending(
            null, KiloBundle.message("profile.switchingAccount"), message, KiloBundle.message("session.action.cancel"),
        ) { prompt ->
            if (job?.isActive == true) return@pending
            warning?.expire()
            job = cs.launch {
                val cancelled = cancelConsent(id)
                withContext(Dispatchers.Main) {
                    if (prompt.isExpired) return@withContext
                    job = null
                    if (cancelled) {
                        prompt.expire()
                        return@withContext
                    }
                    warning = KiloNotifications.warning(null, KiloBundle.message("profile.switch.cancelFailed"))
                        .setRemoveWhenExpired(true)
                }
            }
        }.whenExpired {
            job?.cancel()
            warning?.expire()
        }
    }

    /**
     * Collect app state changes and invoke [fn] for each update.
     */
    fun watch(fn: (KiloAppStateDto) -> Unit): Job {
        return cs.launch {
            state.collect { next ->
                if (next.status == KiloAppStatusDto.READY) fetchCoreInfoAsync()
                fn(next)
            }
        }
    }
}

private suspend fun KiloAppRpcApi.fetchRetention(): RetentionStatusDto = retentionStatus()
private suspend fun KiloAppRpcApi.triggerRetention(force: Boolean): RetentionStatusDto = runRetention(force)

data class CoreInfo(val version: String, val platform: String)

private fun summary(patch: ConfigPatchDto): String {
    val values = patch.values.keys.sorted().joinToString(",").ifEmpty { "none" }
    val permission = if (patch.permission != null) " permission" else ""
    return "values=$values agents=${patch.agents.size}$permission"
}
