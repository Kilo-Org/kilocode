package ai.kilocode.rpc

import ai.kilocode.rpc.dto.AgentManagerMcpStatusDto
import ai.kilocode.rpc.dto.DeviceAuthDto
import ai.kilocode.rpc.dto.ConfigPatchDto
import ai.kilocode.rpc.dto.HealthDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.LogConfigDto
import ai.kilocode.rpc.dto.LogFileDto
import ai.kilocode.rpc.dto.ModelFavoriteUpdateDto
import ai.kilocode.rpc.dto.ModelSelectionUpdateDto
import ai.kilocode.rpc.dto.ModelStateDto
import ai.kilocode.rpc.dto.ModelVariantUpdateDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.ProfileSyncDto
import ai.kilocode.rpc.dto.RetentionStatusDto
import ai.kilocode.rpc.dto.SpeechModelDto
import ai.kilocode.rpc.dto.SpeechRequestDto
import ai.kilocode.rpc.dto.SpeechResultDto
import ai.kilocode.rpc.dto.TelemetryCaptureDto
import com.intellij.platform.rpc.RemoteApiProviderService
import fleet.rpc.RemoteApi
import fleet.rpc.Rpc
import fleet.rpc.remoteApiDescriptor
import kotlinx.coroutines.flow.Flow

/**
 * App-level RPC API exposed from backend to frontend.
 *
 * All operations are project-neutral — the CLI backend runs once
 * per application, not per project.
 */
@Rpc
interface KiloAppRpcApi : RemoteApi<Unit> {
    companion object {
        suspend fun getInstance(): KiloAppRpcApi {
            return RemoteApiProviderService.resolve(remoteApiDescriptor<KiloAppRpcApi>())
        }
    }

    /** Ensure the CLI backend is running and connected. */
    suspend fun connect()

    /** Observe app lifecycle state changes. */
    suspend fun state(): Flow<KiloAppStateDto>

    /** One-shot health check against /global/health. */
    suspend fun health(): HealthDto

    /** Pinned Core version bundled in backend resources. */
    suspend fun cliVersion(): String

    /** Core platform downloaded by the backend process. */
    suspend fun cliPlatform(): String

    /** Whether the running Core is bundled in the plugin (true) or downloaded (false). */
    suspend fun cliBundled(): Boolean

    /** Retry app connection or loading after a failure. */
    suspend fun retry()

    /** Kill the Core process and restart it. */
    suspend fun restart()

    /** Kill the Core process, re-download the binary, and restart. */
    suspend fun reinstall()

    /** Load persisted CLI model state such as favorites. */
    suspend fun modelState(): ModelStateDto

    /** Toggle a persisted CLI model favorite. */
    suspend fun updateModelFavorite(update: ModelFavoriteUpdateDto): ModelStateDto

    /** Persist a per-agent model selection. */
    suspend fun updateModelSelection(update: ModelSelectionUpdateDto): ModelStateDto

    /**
     * Forget the persisted per-agent model selection.
     *
     * The persisted pick outranks every config default, so a reset that only cleared the in-memory
     * session pick resurrected the saved model on the next mode switch or new session.
     */
    suspend fun clearModelSelection(agent: String): ModelStateDto

    /** Persist a per-model reasoning variant selection. */
    suspend fun updateModelVariant(update: ModelVariantUpdateDto): ModelStateDto

    /** Patch global CLI config values. */
    suspend fun updateConfig(patch: ConfigPatchDto): KiloAppStateDto

    /** Persist and apply telemetry consent through the CLI core. */
    suspend fun setTelemetryLevel(enabled: Boolean): KiloAppStateDto

    /** Read the machine-wide session-retention policy, progress, and last run. */
    suspend fun retentionStatus(): RetentionStatusDto

    /** Trigger a machine-wide session-retention pass. */
    suspend fun runRetention(force: Boolean): RetentionStatusDto

    /** Apply frontend-managed diagnostic log settings in the backend process. */
    suspend fun applyLogConfig(config: LogConfigDto)

    /** Whether Kilo-managed worktrees under `.kilo/worktrees` are indexed by their containing project. */
    suspend fun indexWorktrees(): Boolean

    /**
     * Persist whether Kilo-managed worktrees under `.kilo/worktrees` are indexed, and reindex every
     * open project so the change takes effect immediately.
     */
    suspend fun setIndexWorktrees(value: Boolean)

    /** Read the backend diagnostic log file for download in split mode. Null when absent. */
    suspend fun backendLogFile(): LogFileDto?

    /** State of the JetBrains Agent Manager MCP server. Disabled by default. */
    suspend fun agentManagerMcpStatus(): AgentManagerMcpStatusDto

    /** Persist the Agent Manager MCP setting and start or stop the loopback server. */
    suspend fun setAgentManagerMcp(enabled: Boolean): AgentManagerMcpStatusDto

    /** Refresh the user profile and return the latest data, or null if not logged in. */
    suspend fun refreshProfile(): ProfileDto?

    /**
     * Re-read the account and report the outcome: the account, a definitive signed-out answer,
     * or the reason the read did not complete. A failed read leaves the published account alone.
     */
    suspend fun refreshAccount(): ProfileSyncDto

    /** Speech-to-text models available through the authenticated Kilo Gateway. */
    suspend fun transcriptionModels(directory: String?): List<SpeechModelDto>

    /** Transcribe an audio recording through the authenticated Kilo Gateway. */
    suspend fun transcribe(directory: String?, request: SpeechRequestDto): SpeechResultDto

    /**
     * Start the device auth login flow for Kilo Gateway.
     * Returns device auth details (verification URL and code) to show in the UI.
     */
    suspend fun startLogin(directory: String?, reconnect: Boolean): DeviceAuthDto

    /**
     * Complete the device auth login flow. Blocks until the user completes authentication.
     * Returns the fresh profile, or the reason a follow-up profile read did not complete.
     */
    suspend fun completeLogin(directory: String?, attemptID: String?): ProfileSyncDto

    /**
     * Approve the exact pending managed attempt the user was shown. A stale attempt publishes
     * nothing and fails with the CLI's typed reason.
     */
    suspend fun confirmLogin(attemptID: String?): ProfileSyncDto

    /**
     * Cancel one pending managed sign-in attempt. Legacy attempts carry no attempt id and cancel
     * nothing, so an older CLI keeps its current behaviour.
     */
    suspend fun cancelLogin(attemptID: String?): Boolean

    /** Log out from Kilo Gateway. */
    suspend fun logout(): Boolean

    /**
     * Switch the active account context.
     * Pass null for personal account, or an organization ID for org context.
     * Emits an optional consent challenge followed by the confirmed profile or failure.
     */
    suspend fun setOrganization(organizationId: String?): Flow<ProfileSyncDto>

    suspend fun cancelOrganization(attemptID: String): Boolean

    /** Fire-and-forget behavior telemetry routed through the CLI server. */
    suspend fun captureTelemetry(capture: TelemetryCaptureDto)
}
