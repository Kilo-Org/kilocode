package ai.kilocode.client.testing

import ai.kilocode.rpc.KiloAppRpcApi
import ai.kilocode.rpc.dto.AgentConfigDto
import ai.kilocode.rpc.dto.AgentManagerMcpStatusDto
import ai.kilocode.rpc.dto.CompactionConfigDto
import ai.kilocode.rpc.dto.ConfigDto
import ai.kilocode.rpc.dto.ConfigPatchDto
import ai.kilocode.rpc.dto.DeviceAuthDto
import ai.kilocode.rpc.dto.HealthDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.LogConfigDto
import ai.kilocode.rpc.dto.LogFileDto
import ai.kilocode.rpc.dto.ModelFavoriteUpdateDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.ModelSelectionUpdateDto
import ai.kilocode.rpc.dto.ModelStateDto
import ai.kilocode.rpc.dto.ModelVariantUpdateDto
import ai.kilocode.rpc.dto.PermissionConfigDto
import ai.kilocode.rpc.dto.PermissionRuleDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.ProfileSyncDto
import ai.kilocode.rpc.dto.RetentionConfigDto
import ai.kilocode.rpc.dto.RetentionStatusDto
import ai.kilocode.rpc.dto.SkillsConfigDto
import ai.kilocode.rpc.dto.SpeechModelDto
import ai.kilocode.rpc.dto.SpeechRequestDto
import ai.kilocode.rpc.dto.SpeechResultDto
import ai.kilocode.rpc.dto.TelemetryCaptureDto
import ai.kilocode.rpc.dto.WatcherConfigDto
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.MutableStateFlow
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/**
 * Fake [KiloAppRpcApi] for testing.
 *
 * Push state changes via [state]. Health check returns [health].
 *
 * Every `suspend` method asserts it is NOT called on the EDT.
 */
class FakeAppRpcApi : KiloAppRpcApi {

    val state = MutableStateFlow(KiloAppStateDto(KiloAppStatusDto.DISCONNECTED))
    var health = HealthDto(healthy = true, version = "1.0.0")
    var cliVersion = "1.0.0"
    var cliPlatform = "darwin-arm64"
    var cliBundled = false
    var cliInfoGate: CompletableDeferred<Unit>? = null
    var cliInfoError: Exception? = null
    var cliVersionCalls = 0
        private set
    var cliPlatformCalls = 0
        private set
    var models = ModelStateDto()
    val selections = mutableListOf<ModelSelectionUpdateDto>()
    val cleared = mutableListOf<String>()
    val variants = mutableListOf<ModelVariantUpdateDto>()
    val configPatches = mutableListOf<ConfigPatchDto>()
    var retention = RetentionStatusDto()
    val retentionStatusCalls = AtomicInteger()
    val retentionForces = CopyOnWriteArrayList<Boolean>()
    var retentionError: Exception? = null
    val logConfigs = mutableListOf<LogConfigDto>()
    var configUpdateAttempts = 0
        private set
    var configUpdateGate: CompletableDeferred<Unit>? = null
    var configUpdateError: Exception? = null

    /** Fails the update whose patch matches, so a test can fail one write in a two-write sequence. */
    var configUpdateErrorWhen: ((ConfigPatchDto) -> Boolean)? = null

    /** Counts the writes rejected by [configUpdateErrorWhen], so a bounded retry is observable. */
    var configUpdateFailedAttempts = 0
        private set

    var configUpdateReturnStale = false
    var afterConfig: (suspend (ConfigPatchDto) -> Unit)? = null
    var speechModels = listOf(SpeechModelDto("openai/whisper-1", "Whisper"))
    var speechModelsError: Exception? = null
    var speechModelCalls = 0
    var speechResult = SpeechResultDto("transcript")
    val speechDirectories = mutableListOf<String?>()
    val speechRequests = mutableListOf<SpeechRequestDto>()

    var connected = false
        private set
    var retries = 0
        private set
    var retryError: Exception? = null
    var restarts = 0
        private set
    var reinstalls = 0
        private set

    override suspend fun connect() {
        assertNotEdt("connect")
        connected = true
    }

    override suspend fun state(): Flow<KiloAppStateDto> {
        assertNotEdt("state")
        return state
    }

    override suspend fun health(): HealthDto {
        assertNotEdt("health")
        return health
    }

    override suspend fun transcriptionModels(directory: String?): List<SpeechModelDto> {
        assertNotEdt("transcriptionModels")
        speechModelCalls++
        speechModelsError?.let { throw it }
        speechDirectories.add(directory)
        return speechModels
    }

    override suspend fun transcribe(directory: String?, request: SpeechRequestDto): SpeechResultDto {
        assertNotEdt("transcribe")
        speechDirectories.add(directory)
        speechRequests.add(request)
        return speechResult
    }

    override suspend fun cliVersion(): String {
        assertNotEdt("cliVersion")
        cliVersionCalls += 1
        cliInfoGate?.await()
        cliInfoError?.let { throw it }
        return cliVersion
    }

    override suspend fun cliPlatform(): String {
        assertNotEdt("cliPlatform")
        cliPlatformCalls += 1
        cliInfoError?.let { throw it }
        return cliPlatform
    }

    override suspend fun cliBundled(): Boolean {
        assertNotEdt("cliBundled")
        return cliBundled
    }

    override suspend fun retry() {
        assertNotEdt("retry")
        retries += 1
        retryError?.let { throw it }
    }

    override suspend fun restart() {
        assertNotEdt("restart")
        restarts += 1
    }

    override suspend fun reinstall() {
        assertNotEdt("reinstall")
        reinstalls += 1
    }

    override suspend fun modelState(): ModelStateDto {
        assertNotEdt("modelState")
        return models
    }

    override suspend fun updateModelFavorite(update: ModelFavoriteUpdateDto): ModelStateDto {
        assertNotEdt("updateModelFavorite")
        val key = update.providerID to update.modelID
        val next = when (update.action) {
            "add" -> if (models.favorite.any { it.providerID to it.modelID == key }) {
                models.favorite
            } else {
                listOf(ModelSelectionDto(update.providerID, update.modelID)) + models.favorite
            }
            "remove" -> models.favorite.filterNot { it.providerID to it.modelID == key }
            else -> models.favorite
        }
        models = models.copy(favorite = next)
        return models
    }

    override suspend fun updateModelSelection(update: ModelSelectionUpdateDto): ModelStateDto {
        assertNotEdt("updateModelSelection")
        selections.add(update)
        models = models.copy(model = models.model + (update.agent to ModelSelectionDto(update.providerID, update.modelID)))
        return models
    }

    override suspend fun clearModelSelection(agent: String): ModelStateDto {
        assertNotEdt("clearModelSelection")
        cleared.add(agent)
        models = models.copy(model = models.model - agent)
        return models
    }

    override suspend fun updateModelVariant(update: ModelVariantUpdateDto): ModelStateDto {
        assertNotEdt("updateModelVariant")
        variants.add(update)
        models = models.copy(variant = models.variant + (update.key to update.value))
        return models
    }

    override suspend fun updateConfig(patch: ConfigPatchDto): KiloAppStateDto {
        assertNotEdt("updateConfig")
        configUpdateAttempts += 1
        configUpdateGate?.await()
        configUpdateError?.let { throw it }
        if (configUpdateErrorWhen?.invoke(patch) == true) {
            configUpdateFailedAttempts += 1
            throw IllegalStateException("config update rejected")
        }
        configPatches.add(patch)
        afterConfig?.invoke(patch)
        val current = state.value
        val next = current.copy(config = applyPatch(current.config ?: ConfigDto(), patch))
        state.value = next
        if (configUpdateReturnStale) return current
        return next
    }

    var telemetryLevels = mutableListOf<Boolean>()
    var telemetryLevelGate: CompletableDeferred<Unit>? = null
    var telemetryLevelError: Throwable? = null
    var telemetryAllowed = true
    var telemetryLevelAttempts = 0
        private set

    override suspend fun setTelemetryLevel(enabled: Boolean): KiloAppStateDto {
        assertNotEdt("setTelemetryLevel")
        telemetryLevelAttempts += 1
        telemetryLevelGate?.await()
        telemetryLevelError?.let { throw it }
        telemetryLevels.add(enabled)
        val current = state.value
        val next = current.copy(config = (current.config ?: ConfigDto()).copy(telemetry = enabled && telemetryAllowed))
        state.value = next
        return next
    }

    override suspend fun retentionStatus(): RetentionStatusDto {
        assertNotEdt("retentionStatus")
        retentionStatusCalls.incrementAndGet()
        retentionError?.let { throw it }
        return retention
    }

    override suspend fun runRetention(force: Boolean): RetentionStatusDto {
        assertNotEdt("runRetention")
        retentionError?.let { throw it }
        retentionForces.add(force)
        return retention
    }

    override suspend fun applyLogConfig(config: LogConfigDto) {
        assertNotEdt("applyLogConfig")
        logConfigs.add(config)
    }

    var indexWorktrees = false
    val indexWorktreesSaves = mutableListOf<Boolean>()

    /** When set, [indexWorktrees] awaits this deferred, emulating a slow split-mode fetch. */
    var indexWorktreesGate: CompletableDeferred<Unit>? = null

    /** When set, [setIndexWorktrees] awaits this deferred before recording the save. */
    var indexWorktreesSaveGate: CompletableDeferred<Unit>? = null

    /** Incremented as soon as [setIndexWorktrees] is entered, before it awaits any gate. */
    var indexWorktreesSaveAttempts = 0
        private set

    override suspend fun indexWorktrees(): Boolean {
        assertNotEdt("indexWorktrees")
        indexWorktreesGate?.await()
        return indexWorktrees
    }

    override suspend fun setIndexWorktrees(value: Boolean) {
        assertNotEdt("setIndexWorktrees")
        indexWorktreesSaveAttempts += 1
        indexWorktreesSaveGate?.await()
        indexWorktrees = value
        indexWorktreesSaves.add(value)
    }

    var mcpStatus = AgentManagerMcpStatusDto(
        enabled = true,
        running = true,
        url = "http://127.0.0.1:1234/mcp",
        token = "secret-token",
        config = """{"type":"remote","url":"http://127.0.0.1:1234/mcp"}""",
    )
    val mcpSaves = mutableListOf<Boolean>()
    var mcpSaveGate: CompletableDeferred<Unit>? = null
    var mcpSaveError: Exception? = null
    var mcpStatusGate: CompletableDeferred<Unit>? = null
    var mcpStatusError: Exception? = null

    override suspend fun agentManagerMcpStatus(): AgentManagerMcpStatusDto {
        assertNotEdt("agentManagerMcpStatus")
        val snapshot = mcpStatus
        mcpStatusGate?.await()
        mcpStatusError?.let { throw it }
        return snapshot
    }

    override suspend fun setAgentManagerMcp(enabled: Boolean): AgentManagerMcpStatusDto {
        assertNotEdt("setAgentManagerMcp")
        mcpSaveGate?.await()
        mcpSaveError?.let { throw it }
        mcpSaves.add(enabled)
        mcpStatus = if (enabled) {
            AgentManagerMcpStatusDto(
                enabled = true,
                running = true,
                url = "http://127.0.0.1:1234/mcp",
                token = "secret-token",
                config = """{"type":"remote","url":"http://127.0.0.1:1234/mcp"}""",
            )
        } else AgentManagerMcpStatusDto()
        return mcpStatus
    }

    var backendLog: LogFileDto? = null

    override suspend fun backendLogFile(): LogFileDto? {
        assertNotEdt("backendLogFile")
        return backendLog
    }

    private fun applyPatch(config: ConfigDto, patch: ConfigPatchDto): ConfigDto {
        val values = patch.values
        val agents = patch.agents.entries.fold(config.agent) { acc, (name, item) ->
            val cfg = acc[name] ?: AgentConfigDto()
            val cleared = item.clear.fold(cfg) { next, field ->
                when (field) {
                    "model" -> next.copy(model = null)
                    "variant" -> next.copy(variant = null)
                    "prompt" -> next.copy(prompt = null)
                    "description" -> next.copy(description = null)
                    "mode" -> next.copy(mode = null)
                    "temperature" -> next.copy(temperature = null)
                    "top_p" -> next.copy(top_p = null)
                    "steps" -> next.copy(steps = null)
                    "permission" -> next.copy(permission = null)
                    else -> next
                }
            }
            acc + (name to cleared.copy(
                model = item.model ?: cleared.model,
                variant = item.variant ?: cleared.variant,
                prompt = item.prompt ?: cleared.prompt,
                description = item.description ?: cleared.description,
                mode = item.mode ?: cleared.mode,
                hidden = item.hidden ?: cleared.hidden,
                disable = item.disable ?: cleared.disable,
                temperature = item.temperature ?: cleared.temperature,
                top_p = item.top_p ?: cleared.top_p,
                steps = item.steps ?: cleared.steps,
                permission = item.permission ?: cleared.permission,
            ))
        }
        val mcp = patch.mcp?.entries?.fold(config.mcp) { acc, (name, item) ->
            if (item == null) acc - name else acc + (name to item)
        } ?: config.mcp
        val watcher = patch.watcher?.let { item ->
            val cfg = config.watcher
            cfg?.copy(ignore = item.ignore ?: cfg.ignore)
                ?: WatcherConfigDto(ignore = item.ignore ?: emptyList())
        } ?: config.watcher
        val compaction = patch.compaction?.let { item ->
            val cfg = item.clear.fold(config.compaction ?: CompactionConfigDto()) { next, field ->
                when (field) {
                    "threshold_percent" -> next.copy(threshold_percent = null)
                    "auto" -> next.copy(auto = null)
                    "prune" -> next.copy(prune = null)
                    else -> next
                }
            }
            cfg.copy(
                auto = item.auto ?: cfg.auto,
                threshold_percent = item.threshold_percent ?: cfg.threshold_percent,
                prune = item.prune ?: cfg.prune,
            )
        } ?: config.compaction
        return config.copy(
            defaultAgent = if (values.containsKey("default_agent")) values["default_agent"] else config.defaultAgent,
            model = if (values.containsKey("model")) values["model"] else config.model,
            smallModel = if (values.containsKey("small_model")) values["small_model"] else config.smallModel,
            subagentModel = if (values.containsKey("subagent_model")) values["subagent_model"] else config.subagentModel,
            subagentVariant = if (values.containsKey("subagent_variant")) values["subagent_variant"] else config.subagentVariant,
            watcher = watcher,
            compaction = compaction,
            instructions = patch.instructions ?: config.instructions,
            skills = patch.skills?.let { SkillsConfigDto(paths = it.paths.orEmpty(), urls = it.urls.orEmpty()) } ?: config.skills,
            mcp = mcp,
            agent = agents,
            permission = mergePermission(config.permission, patch.permission),
            shared_agent_board = patch.shared_agent_board ?: config.shared_agent_board,
            snapshot = patch.snapshot ?: config.snapshot,
            retention = patch.retention?.let { item ->
                val current = config.retention ?: RetentionConfigDto()
                current.copy(
                    enabled = item.enabled ?: current.enabled,
                    maxAgeDays = item.maxAgeDays ?: current.maxAgeDays,
                )
            } ?: config.retention,
        )
    }

    /** Mirrors the CLI's PATCH deep-merge for `config.permission`: `null` deletes a tool/pattern. */
    private fun mergePermission(base: PermissionConfigDto?, patch: PermissionConfigDto?): PermissionConfigDto? {
        if (patch == null) return base
        val result = (base ?: emptyMap()).toMutableMap()
        for ((tool, rule) in patch) {
            when (rule) {
                is PermissionRuleDto.Level -> {
                    if (rule.value == null) result.remove(tool) else result[tool] = rule
                }
                is PermissionRuleDto.Patterns -> {
                    val merged = when (val old = result[tool]) {
                        is PermissionRuleDto.Level -> old.value?.let { mapOf("*" to it) } ?: emptyMap()
                        is PermissionRuleDto.Patterns -> old.map
                        null -> emptyMap()
                    }.toMutableMap()
                    for ((pattern, level) in rule.map) {
                        if (level == null) merged.remove(pattern) else merged[pattern] = level
                    }
                    if (merged.isEmpty()) result.remove(tool) else result[tool] = PermissionRuleDto.Patterns(merged)
                }
            }
        }
        return result.takeIf { it.isNotEmpty() }
    }

    var fakeProfile: ProfileDto? = null
    var fakeDeviceAuth = DeviceAuthDto(code = "TEST-1234", verificationUrl = "https://auth.kilo.ai/device")
    val orgProfiles = mutableMapOf<String?, ProfileDto?>()
    val orgSelections = mutableListOf<String?>()
    val telemetry = mutableListOf<TelemetryCaptureDto>()

    /** When set, [completeLogin] will await this deferred before returning. */
    var completeGate: CompletableDeferred<Unit>? = null

    /** When set, [completeLogin] will throw this exception (after awaiting [completeGate] if set). */
    var completeError: Exception? = null

    /** When set, [startLogin] will throw this exception. */
    var startError: Exception? = null

    /** When set, [logout] will throw this exception instead of returning [logoutResult]. */
    var logoutError: Exception? = null

    /** Result returned by [logout] when [logoutError] is null. */
    var logoutResult = true

    /** When set, [refreshProfile] will throw this exception. */
    var refreshError: Exception? = null

    /** When set, [setOrganization] will throw this exception. */
    var organizationError: Exception? = null
    var organizationGate: CompletableDeferred<Unit>? = null
    val organizationAttempts = AtomicInteger()

    /** Directories passed to [startLogin] in order. */
    val startDirectories = mutableListOf<String?>()

    /** Directories passed to [completeLogin] in order. */
    val completeDirectories = mutableListOf<String?>()

    var starts = 0
        private set
    var completes = 0
        private set

    /** When set, [completeLogin] returns this result instead of the profile-derived one. */
    var completeResult: ProfileSyncDto? = null
    var completeReplyGate: CompletableDeferred<Unit>? = null
    var completeReplyEntered: CompletableDeferred<Unit>? = null
    var publishAccountState = false

    /** When set, [refreshAccount] returns this result instead of the profile-derived one. */
    var refreshAccountResult: ProfileSyncDto? = null

    /** When set, [refreshAccount] will throw this exception. */
    var refreshAccountError: Exception? = null

    /** When set, [setOrganization] returns this result instead of the profile-derived one. */
    var organizationResult: ProfileSyncDto? = null

    /** Number of [refreshProfile] calls, so a test can tell the tolerant read from [refreshAccount]. */
    var profileReads = 0
        private set

    /** Number of [refreshAccount] calls, the reporting read the account notice offers. */
    var accountReads = 0
        private set

    override suspend fun refreshProfile(): ProfileDto? {
        assertNotEdt("refreshProfile")
        profileReads++
        refreshError?.let { throw it }
        return fakeProfile.also { publishProfile(it, signedOut = false) }
    }

    override suspend fun refreshAccount(): ProfileSyncDto {
        assertNotEdt("refreshAccount")
        accountReads++
        refreshAccountError?.let { throw it }
        return publishResult(refreshAccountResult ?: ProfileSyncDto(profile = fakeProfile))
    }

    /** The `reconnect` flag of every [startLogin] call, in order. */
    val startReconnects = mutableListOf<Boolean>()

    override suspend fun startLogin(directory: String?, reconnect: Boolean): DeviceAuthDto {
        assertNotEdt("startLogin")
        starts++
        startDirectories.add(directory)
        startReconnects.add(reconnect)
        startError?.let { throw it }
        return fakeDeviceAuth
    }

    /** Attempt ids passed to [completeLogin] in order. */
    val completeAttempts = mutableListOf<String?>()

    override suspend fun completeLogin(directory: String?, attemptID: String?): ProfileSyncDto {
        assertNotEdt("completeLogin")
        completes++
        completeDirectories.add(directory)
        completeAttempts.add(attemptID)
        completeGate?.await()
        completeError?.let { throw it }
        val result = publishResult(completeResult ?: ProfileSyncDto(profile = fakeProfile))
        completeReplyEntered?.complete(Unit)
        completeReplyGate?.await()
        return result
    }

    /** Attempt ids passed to [cancelLogin] in order. */
    val cancelAttempts = mutableListOf<String?>()

    /** Attempt ids passed to [confirmLogin] in order. */
    val confirmAttempts = mutableListOf<String?>()

    /** When set, [confirmLogin] returns this result instead of the profile-derived one. */
    var confirmResult: ProfileSyncDto? = null

    /** When set, [confirmLogin] awaits this before returning. */
    var confirmGate: CompletableDeferred<Unit>? = null

    /** When set, [confirmLogin] throws this exception. */
    var confirmError: Exception? = null

    override suspend fun confirmLogin(attemptID: String?): ProfileSyncDto {
        assertNotEdt("confirmLogin")
        confirmAttempts.add(attemptID)
        confirmGate?.await()
        confirmError?.let { throw it }
        return publishResult(confirmResult ?: ProfileSyncDto(profile = fakeProfile))
    }

    /** When set, [cancelLogin] returns this result. */
    var cancelLoginResult = true

    override suspend fun cancelLogin(attemptID: String?): Boolean {
        assertNotEdt("cancelLogin")
        cancelAttempts.add(attemptID)
        return cancelLoginResult
    }

    override suspend fun logout(): Boolean {
        assertNotEdt("logout")
        logoutError?.let { throw it }
        if (logoutResult) {
            fakeProfile = null
            publishProfile(null, signedOut = true)
        }
        return logoutResult
    }

    var challenge: DeviceAuthDto? = null
    val cancelled = CopyOnWriteArrayList<String>()
    var cancelGate: CompletableDeferred<Boolean>? = null

    override suspend fun cancelOrganization(attemptID: String): Boolean {
        assertNotEdt("cancelOrganization")
        cancelled.add(attemptID)
        return cancelGate?.await() ?: true
    }

    override suspend fun setOrganization(organizationId: String?): Flow<ProfileSyncDto> = flow {
        assertNotEdt("setOrganization")
        organizationAttempts.incrementAndGet()
        challenge?.let { emit(ProfileSyncDto(challenge = it)) }
        organizationGate?.await()
        organizationError?.let { throw it }
        orgSelections.add(organizationId)
        if (organizationResult == null && orgProfiles.containsKey(organizationId)) fakeProfile = orgProfiles[organizationId]
        emit(publishResult(organizationResult ?: ProfileSyncDto(profile = fakeProfile)))
    }

    private fun publishResult(result: ProfileSyncDto): ProfileSyncDto {
        if (!result.superseded && !result.confirmationRequired && result.error == null) {
            fakeProfile = result.profile
            publishProfile(result.profile, signedOut = result.profile == null)
        }
        return result
    }

    private fun publishProfile(profile: ProfileDto?, signedOut: Boolean) {
        if (!publishAccountState) return
        state.value = state.value.copy(status = KiloAppStatusDto.READY, profile = profile, profileSignedOut = signedOut)
    }

    override suspend fun captureTelemetry(capture: TelemetryCaptureDto) {
        assertNotEdt("captureTelemetry")
        telemetry.add(capture)
    }
}
