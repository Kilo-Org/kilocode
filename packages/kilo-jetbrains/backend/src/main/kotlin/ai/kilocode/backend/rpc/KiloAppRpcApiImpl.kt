@file:Suppress("UnstableApiUsage")

package ai.kilocode.backend.rpc

import ai.kilocode.backend.app.AccountSuperseded
import ai.kilocode.backend.app.KiloAppState
import ai.kilocode.backend.app.KiloBackendAppService
import ai.kilocode.backend.mcp.KiloAgentManagerMcpService
import ai.kilocode.backend.telemetry.KiloBackendTelemetry
import ai.kilocode.backend.app.LoadError
import ai.kilocode.backend.app.LoadFailure
import ai.kilocode.backend.app.LoadProgress
import ai.kilocode.backend.app.ProfileResult
import ai.kilocode.backend.cli.KiloCliPlatform
import ai.kilocode.backend.cli.KiloProps
import ai.kilocode.backend.cli.KiloRepoCli
import ai.kilocode.backend.workspace.KiloWorktreeIndexSettings
import ai.kilocode.jetbrains.api.model.KiloProfile200Response
import ai.kilocode.log.KiloLog
import ai.kilocode.log.LogConfig
import ai.kilocode.rpc.dto.AgentManagerMcpStatusDto
import ai.kilocode.rpc.dto.ConfigPatchDto
import ai.kilocode.rpc.KiloAppRpcApi
import ai.kilocode.rpc.dto.DeviceAuthDto
import ai.kilocode.rpc.dto.HealthDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.LoadErrorDto
import ai.kilocode.rpc.dto.LoadProgressDto
import ai.kilocode.rpc.dto.LogConfigDto
import ai.kilocode.rpc.dto.LogFileDto
import ai.kilocode.rpc.dto.ModelFavoriteUpdateDto
import ai.kilocode.rpc.dto.ModelSelectionUpdateDto
import ai.kilocode.rpc.dto.ModelStateDto
import ai.kilocode.rpc.dto.ModelVariantUpdateDto
import ai.kilocode.rpc.dto.ProfileBalanceDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.ProfileKiloPassDto
import ai.kilocode.rpc.dto.ProfileOrganizationDto
import ai.kilocode.rpc.dto.ProfileStatusDto
import ai.kilocode.rpc.dto.ProfileSyncDto
import ai.kilocode.rpc.dto.RetentionStatusDto
import ai.kilocode.rpc.dto.SpeechModelDto
import ai.kilocode.rpc.dto.SpeechRequestDto
import ai.kilocode.rpc.dto.SpeechResultDto
import ai.kilocode.rpc.dto.TelemetryCaptureDto
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.writeAction
import com.intellij.platform.ide.productMode.IdeProductMode
import com.intellij.openapi.components.service
import com.intellij.openapi.project.ProjectManager
import com.intellij.openapi.project.RootsChangeRescanningInfo
import com.intellij.openapi.roots.ex.ProjectRootManagerEx
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.nio.file.Files
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Backend implementation of [KiloAppRpcApi].
 *
 * Delegates directly to the app-level [KiloBackendAppService] —
 * no project resolution needed since all operations are app-scoped.
 */
class KiloAppRpcApiImpl internal constructor(
    private val svc: KiloBackendAppService? = null,
) : KiloAppRpcApi {

    private var speechTimeout = DEFAULT_SPEECH_TIMEOUT_SECONDS

    internal constructor(svc: KiloBackendAppService?, speechTimeout: Long) : this(svc) {
        this.speechTimeout = speechTimeout
    }

    companion object {
        private const val DEFAULT_SPEECH_TIMEOUT_SECONDS = 120L
        private const val MODEL_TIMEOUT_SECONDS = 30L
        private const val ERROR_BODY_LIMIT = 1000
        private val JSON = Json { ignoreUnknownKeys = true }
        private val JSON_TYPE = "application/json".toMediaType()
    }

    @Serializable
    private data class SpeechModelWire(
        val id: String,
        val name: String,
    )

    @Serializable
    private data class SpeechResultWire(
        val text: String,
    )

    private val app: KiloBackendAppService get() = svc ?: service()

    override suspend fun connect() = app.connect()

    override suspend fun state(): Flow<KiloAppStateDto> =
        combine(app.appState, app.capabilities) { state, caps -> appStateDto(state, caps) }
            .distinctUntilChanged()

    override suspend fun health(): HealthDto = app.health()

    override suspend fun cliVersion(): String = KiloProps.cliVersion()

    override suspend fun cliPlatform(): String = KiloCliPlatform.current()

    override suspend fun cliBundled(): Boolean = KiloRepoCli.available()

    override suspend fun retry() = app.retry()

    override suspend fun restart() = app.restart()

    override suspend fun reinstall() = app.reinstall()

    override suspend fun modelState(): ModelStateDto {
        app.requireReady()
        return app.models.state()
    }

    override suspend fun updateModelFavorite(update: ModelFavoriteUpdateDto): ModelStateDto {
        app.requireReady()
        return app.models.favorite(update)
    }

    override suspend fun updateModelSelection(update: ModelSelectionUpdateDto): ModelStateDto {
        app.requireReady()
        return app.models.selection(update)
    }

    override suspend fun clearModelSelection(agent: String): ModelStateDto {
        app.requireReady()
        return app.models.clear(agent)
    }

    override suspend fun updateModelVariant(update: ModelVariantUpdateDto): ModelStateDto {
        app.requireReady()
        return app.models.variant(update)
    }

    override suspend fun updateConfig(patch: ConfigPatchDto): KiloAppStateDto {
        app.requireReady()
        return appStateDto(app.updateConfig(patch), app.capabilities.value)
    }

    override suspend fun setTelemetryLevel(enabled: Boolean): KiloAppStateDto {
        app.requireReady()
        return appStateDto(app.setTelemetryLevel(enabled), app.capabilities.value)
    }

    override suspend fun retentionStatus(): RetentionStatusDto = app.retention.status()

    override suspend fun runRetention(force: Boolean): RetentionStatusDto = app.retention.run(force)

    override suspend fun applyLogConfig(config: LogConfigDto) {
        LogConfig.apply(config.level, config.contentMode, config.previewMax)
    }

    override suspend fun indexWorktrees(): Boolean = KiloWorktreeIndexSettings.get()

    override suspend fun setIndexWorktrees(value: Boolean) {
        if (KiloWorktreeIndexSettings.get() == value) return
        KiloWorktreeIndexSettings.set(value)
        if (ApplicationManager.getApplication() == null) return
        for (project in ProjectManager.getInstance().openProjects) {
            if (project.isDisposed) continue
            writeAction {
                ProjectRootManagerEx.getInstanceEx(project)
                    .makeRootsChange({}, RootsChangeRescanningInfo.RESCAN_DEPENDENCIES_IF_NEEDED)
            }
        }
    }

    override suspend fun agentManagerMcpStatus(): AgentManagerMcpStatusDto =
        service<KiloAgentManagerMcpService>().status()

    override suspend fun setAgentManagerMcp(enabled: Boolean): AgentManagerMcpStatusDto =
        service<KiloAgentManagerMcpService>().setEnabled(enabled)

    override suspend fun backendLogFile(): LogFileDto? = withContext(Dispatchers.IO) {
        val path = KiloLog.logFile()
        if (!Files.exists(path)) return@withContext null
        LogFileDto(path.fileName.toString(), Files.readString(path))
    }

    override suspend fun refreshProfile(): ProfileDto? = app.refreshProfile()?.let(::profileDto)

    override suspend fun refreshAccount(): ProfileSyncDto = sync { app.refreshAccount() }

    override suspend fun transcriptionModels(directory: String?): List<SpeechModelDto> {
        app.requireReady()
        val body = request("kilo/models/transcriptions", directory, null, MODEL_TIMEOUT_SECONDS)
        return JSON.decodeFromString<List<SpeechModelWire>>(body).map { model ->
            SpeechModelDto(model.id, model.name)
        }
    }

    override suspend fun transcribe(directory: String?, request: SpeechRequestDto): SpeechResultDto {
        app.requireReady()
        val payload = buildJsonObject {
            put("model", request.model)
            putJsonObject("input_audio") {
                put("data", Base64.getEncoder().encodeToString(request.data))
                put("format", request.format)
            }
            request.prompt?.let { put("prompt", it) }
        }
        val body = this.request("kilo/audio/transcriptions", directory, payload.toString(), speechTimeout)
        return SpeechResultDto(JSON.decodeFromString<SpeechResultWire>(body).text)
    }

    private suspend fun request(path: String, directory: String?, body: String?, timeout: Long): String {
        val http = app.http ?: error("Kilo Core is not connected")
        val url = "http://127.0.0.1:${app.port}".toHttpUrl().newBuilder()
            .addPathSegments(path)
            .apply { directory?.let { addQueryParameter("directory", it) } }
            .build()
        val builder = Request.Builder().url(url)
        if (body == null) builder.get() else builder.post(body.toRequestBody(JSON_TYPE))
        val call = http.newCall(builder.build())
        call.timeout().timeout(timeout, TimeUnit.SECONDS)
        return call.await().use { response ->
            if (!response.isSuccessful) {
                val content = response.peekBody(ERROR_BODY_LIMIT.toLong()).string()
                throw IOException("Kilo Core request failed (${response.code}): $content")
            }
            response.body.string()
        }
    }

    private suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
        continuation.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (!continuation.isCancelled) continuation.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                continuation.resume(response) { _, value, _ -> value.close() }
            }
        })
    }

    override suspend fun startLogin(directory: String?, reconnect: Boolean): DeviceAuthDto = app.startLogin(directory, reconnect)

    override suspend fun completeLogin(directory: String?, attemptID: String?): ProfileSyncDto = try {
        val result = app.completeLogin(directory, attemptID)
        val confirmation = result.confirmation
        ProfileSyncDto(
            profile = result.profile?.let(::profileDto),
            confirmationRequired = confirmation?.required == true,
            accountEmail = confirmation?.email,
            accountName = confirmation?.name,
        )
    } catch (e: LoadFailure) {
        ProfileSyncDto(error = error(e.error))
    } catch (_: AccountSuperseded) {
        ProfileSyncDto(superseded = true)
    }

    override suspend fun confirmLogin(attemptID: String?): ProfileSyncDto =
        sync { app.confirmLogin(attemptID) }

    override suspend fun cancelLogin(attemptID: String?): Boolean = app.cancelLogin(attemptID)

    override suspend fun logout(): Boolean = app.logout()

    override suspend fun setOrganization(organizationId: String?): Flow<ProfileSyncDto> = flow {
        val result = sync {
            app.setOrganization(organizationId, device = IdeProductMode.isBackend) {
                emit(ProfileSyncDto(challenge = it))
            }
        }
        emit(result)
    }

    override suspend fun cancelOrganization(attemptID: String) = app.cancelOrganization(attemptID)

    /**
     * Run one account step and report its outcome. A completed step reports the profile, null when
     * the CLI reports nobody signed in. A step whose profile read could not complete reports the
     * error, so the caller keeps the account it already has.
     */
    private suspend fun sync(step: suspend () -> KiloProfile200Response?): ProfileSyncDto = try {
        ProfileSyncDto(profile = step()?.let(::profileDto))
    } catch (e: LoadFailure) {
        ProfileSyncDto(error = error(e.error))
    } catch (_: AccountSuperseded) {
        ProfileSyncDto(superseded = true)
    }

    override suspend fun captureTelemetry(capture: TelemetryCaptureDto) {
        val state = app.appState.value as? KiloAppState.Ready ?: return
        if (!state.data.policy.telemetry) return
        service<KiloBackendTelemetry>().capture(app.http, app.port, capture.event, capture.properties)
    }

}

internal fun appStateDto(state: KiloAppState, backgroundSubagents: Boolean = false): KiloAppStateDto =
    when (state) {
        KiloAppState.Disconnected -> KiloAppStateDto(KiloAppStatusDto.DISCONNECTED)
        is KiloAppState.Downloading -> KiloAppStateDto(
            status = KiloAppStatusDto.DOWNLOADING,
            downloadPercent = state.percent,
            downloadVersion = state.version,
            downloadPlatform = state.platform,
        )
        KiloAppState.Connecting -> KiloAppStateDto(KiloAppStatusDto.CONNECTING)
        is KiloAppState.Loading -> KiloAppStateDto(
            status = KiloAppStatusDto.LOADING,
            progress = progress(state.progress),
        )
        is KiloAppState.MigrationRequired -> KiloAppStateDto(
            status = KiloAppStatusDto.MIGRATION_REQUIRED,
            migration = MigrationRpcMapper.toDto(state.detection),
        )
        is KiloAppState.Ready -> KiloAppStateDto(
            status = KiloAppStatusDto.READY,
            progress = LoadProgressDto(
                config = true,
                notifications = true,
                profile = if (state.data.profile != null) ProfileStatusDto.LOADED
                    else ProfileStatusDto.NOT_LOGGED_IN,
            ),
            config = state.data.config,
            profile = state.data.profile?.let(::profileDto),
            profileSignedOut = state.data.profileSignedOut,
            managedAccount = state.data.managedAccount,
            managedReconnectEligible = state.data.managedReconnectEligible,
            policy = state.data.policy,
            backgroundSubagents = backgroundSubagents,
        )
        is KiloAppState.Error -> KiloAppStateDto(
            status = KiloAppStatusDto.ERROR,
            error = state.message,
            errors = state.errors.map(::error),
        )
    }

internal fun profileDto(p: KiloProfile200Response): ProfileDto = ProfileDto(
    email = p.profile.email,
    name = p.profile.name,
    organizations = p.profile.organizations.orEmpty().map { org ->
        ProfileOrganizationDto(id = org.id, name = org.name, role = org.role)
    },
    // The policy-scoped profile reports whether a personal account exists; older CLIs omit
    // the field, and only then does the personal account stay visible by default.
    hasPersonalAccount = p.profile.hasPersonalAccount ?: true,
    balance = p.balance?.balance?.let { ProfileBalanceDto(balance = it) },
    kiloPass = p.kiloPass?.let {
        val base = it.currentPeriodBaseCreditsUsd ?: return@let null
        val usage = it.currentPeriodUsageUsd ?: return@let null
        val bonus = it.currentPeriodBonusCreditsUsd ?: return@let null
        ProfileKiloPassDto(
            currentPeriodBaseCreditsUsd = base,
            currentPeriodUsageUsd = usage,
            currentPeriodBonusCreditsUsd = bonus,
            nextBillingAt = it.nextBillingAt,
        )
    },
    currentOrgId = p.currentOrgId,
)

private fun progress(p: LoadProgress) = LoadProgressDto(
    config = p.config,
    notifications = p.notifications,
    profile = when (p.profile) {
        ProfileResult.PENDING -> ProfileStatusDto.PENDING
        ProfileResult.LOADED -> ProfileStatusDto.LOADED
        ProfileResult.NOT_LOGGED_IN -> ProfileStatusDto.NOT_LOGGED_IN
    },
)

private fun error(e: LoadError) = LoadErrorDto(
    resource = e.resource,
    status = e.status,
    detail = e.detail,
)
