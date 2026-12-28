package ai.kilocode.rpc.dto

import kotlinx.serialization.Serializable
import kotlinx.serialization.SerialName

@Serializable
enum class KiloAppStatusDto {
    DISCONNECTED,
    DOWNLOADING,
    CONNECTING,
    LOADING,
    MIGRATION_REQUIRED,
    READY,
    ERROR,
}

@Serializable
enum class ProfileStatusDto {
    PENDING,
    LOADED,
    NOT_LOGGED_IN,
}

@Serializable
data class LoadProgressDto(
    val config: Boolean = false,
    val notifications: Boolean = false,
    val profile: ProfileStatusDto = ProfileStatusDto.PENDING,
)

/**
 * For resource `connection`, [status] is the CLI's exit code when it exited before announcing a port.
 */
@Serializable
data class LoadErrorDto(
    val resource: String,
    val status: Int? = null,
    val detail: String? = null,
)

/** Exit codes of the Kilo CLI that clients map to their own message. */
object KiloCliExit {
    /**
     * The Kilo v1 CLI stopped because Kilo v2 has taken over this machine (`<XDG data home>/kilo/v2-install.json`
     * exists). Owned by `packages/opencode/src/kilocode/cli/moved.ts`.
     */
    const val MOVED_TO_V2 = 78
}

@Serializable
data class ConfigWarningDto(
    val path: String,
    val message: String,
    val detail: String? = null,
)

@Serializable
data class AgentConfigDto(
    val model: String? = null,
    val variant: String? = null,
    val prompt: String? = null,
    val description: String? = null,
    val mode: String? = null,
    val hidden: Boolean? = null,
    val disable: Boolean? = null,
    val temperature: Double? = null,
    val top_p: Double? = null,
    val steps: Long? = null,
    val permission: PermissionConfigDto? = null,
)

@Serializable
data class ConfigDto(
    val model: String? = null,
    val smallModel: String? = null,
    val subagentModel: String? = null,
    val subagentVariant: String? = null,
    val defaultAgent: String? = null,
    val watcher: WatcherConfigDto? = null,
    val compaction: CompactionConfigDto? = null,
    val instructions: List<String> = emptyList(),
    val skills: SkillsConfigDto? = null,
    val mcp: Map<String, McpConfigDto> = emptyMap(),
    val agent: Map<String, AgentConfigDto> = emptyMap(),
    val permission: PermissionConfigDto? = null,
    /** Kilo Swarm. Null means unset, which the CLI treats as enabled. */
    val shared_agent_board: Boolean? = null,
    /** Snapshot tracking. Null means unset, which the CLI treats as enabled. */
    val snapshot: Boolean? = null,
    /** Machine-wide session retention policy. Null means disabled with a 30-day default. */
    val retention: RetentionConfigDto? = null,
    /** Effective CLI telemetry level. Null means the settings endpoint is unavailable or has not responded yet. */
    val telemetry: Boolean? = null,
)

@Serializable
data class WatcherConfigDto(
    val ignore: List<String> = emptyList(),
)

@Serializable
data class CompactionConfigDto(
    val auto: Boolean? = null,
    val threshold_percent: Double? = null,
    val prune: Boolean? = null,
)

@Serializable
data class SkillsConfigDto(
    val paths: List<String> = emptyList(),
    val urls: List<String> = emptyList(),
)

@Serializable
data class SkillsPatchDto(
    val paths: List<String>? = null,
    val urls: List<String>? = null,
)

@Serializable
data class McpConfigDto(
    val type: String? = null,
    val command: List<String>? = null,
    val url: String? = null,
    val environment: Map<String, String>? = null,
    val headers: Map<String, String>? = null,
    val enabled: Boolean? = null,
    val timeout: Long? = null,
    val oauth: McpOAuthDto? = null,
)

@Serializable
data class McpOAuthDto(
    val enabled: Boolean? = null,
    val clientId: String? = null,
    val clientSecret: String? = null,
    val scope: String? = null,
    val callbackPort: Int? = null,
    val redirectUri: String? = null,
    val clear: Boolean = false,
) {
    /**
     * Redacts [clientSecret].
     *
     * The generated `toString` of a data class prints every field, and this DTO travels through RPC
     * logging and exception messages, so the secret would otherwise end up in the IDE log.
     */
    override fun toString(): String =
        "McpOAuthDto(enabled=$enabled, clientId=$clientId, clientSecret=${if (clientSecret == null) "null" else "***"}, " +
            "scope=$scope, callbackPort=$callbackPort, redirectUri=$redirectUri, clear=$clear)"
}

typealias PermissionConfigDto = Map<String, PermissionRuleDto>

@Serializable
sealed class PermissionRuleDto {
    @Serializable
    @SerialName("level")
    data class Level(val value: String? = null) : PermissionRuleDto()

    @Serializable
    @SerialName("patterns")
    data class Patterns(val map: Map<String, String?> = emptyMap()) : PermissionRuleDto()
}

@Serializable
data class ConfigPatchDto(
    val values: Map<String, String?> = emptyMap(),
    val watcher: WatcherPatchDto? = null,
    val compaction: CompactionPatchDto? = null,
    val instructions: List<String>? = null,
    val skills: SkillsPatchDto? = null,
    val mcp: Map<String, McpConfigDto?>? = null,
    val agents: Map<String, AgentConfigPatchDto> = emptyMap(),
    val permission: PermissionConfigDto? = null,
    /** Kilo Swarm. Always written as an explicit boolean, matching the VS Code toggle. */
    val shared_agent_board: Boolean? = null,
    /** Snapshot tracking. Always written as an explicit boolean, matching the VS Code toggle. */
    val snapshot: Boolean? = null,
    /** Machine-wide session retention policy. */
    val retention: RetentionPatchDto? = null,
)

@Serializable
data class RetentionConfigDto(
    val enabled: Boolean? = null,
    val maxAgeDays: Int? = null,
)

@Serializable
data class RetentionPatchDto(
    val enabled: Boolean? = null,
    val maxAgeDays: Int? = null,
)

@Serializable
data class WatcherPatchDto(
    val ignore: List<String>? = null,
)

@Serializable
data class CompactionPatchDto(
    val clear: List<String> = emptyList(),
    val auto: Boolean? = null,
    val threshold_percent: Double? = null,
    val prune: Boolean? = null,
)

@Serializable
data class AgentConfigPatchDto(
    val clear: List<String> = emptyList(),
    val model: String? = null,
    val variant: String? = null,
    val prompt: String? = null,
    val description: String? = null,
    val mode: String? = null,
    val hidden: Boolean? = null,
    val disable: Boolean? = null,
    val temperature: Double? = null,
    val top_p: Double? = null,
    val steps: Long? = null,
    val permission: PermissionConfigDto? = null,
)

@Serializable
data class ProfileOrganizationDto(
    val id: String,
    val name: String,
    val role: String,
)

@Serializable
data class ProfileBalanceDto(
    val balance: Double,
)

@Serializable
data class ProfileKiloPassDto(
    val currentPeriodBaseCreditsUsd: Double,
    val currentPeriodUsageUsd: Double,
    val currentPeriodBonusCreditsUsd: Double,
    val nextBillingAt: String? = null,
)

@Serializable
data class ProfileDto(
    val email: String,
    val name: String? = null,
    val organizations: List<ProfileOrganizationDto> = emptyList(),
    val hasPersonalAccount: Boolean = true,
    val balance: ProfileBalanceDto? = null,
    val kiloPass: ProfileKiloPassDto? = null,
    val currentOrgId: String? = null,
) {
    val requiresSelection: Boolean get() = !hasPersonalAccount && currentOrgId == null && organizations.isNotEmpty()
}

/**
 * Result of a profile refresh that follows a completed account step (sign-in, organization switch).
 *
 * [profile] is the account, or null when the CLI reports that nobody is signed in.
 * [error] is set when the profile could not be read; [profile] is then null and the caller must
 * keep its current account state, because the step itself already succeeded.
 * [superseded] means the backend discarded the response; it is not a signed-out answer.
 */
@Serializable
data class ProfileSyncDto(
    val profile: ProfileDto? = null,
    val error: LoadErrorDto? = null,
    /**
     * The managed CLI admitted the attempt but has not published the grant yet: the user must
     * explicitly confirm the exact verified account before it becomes active. Legacy flows and
     * known accounts complete without it.
     */
    val confirmationRequired: Boolean = false,
    /** The issuer-verified account email the confirmation names, when [confirmationRequired]. */
    val accountEmail: String? = null,
    /** Display name for the confirmation, falling back to the verified email. */
    val accountName: String? = null,
    val superseded: Boolean = false,
    /** A switch is still awaiting consent; no account has been published yet. */
    val challenge: DeviceAuthDto? = null,
)

@Serializable
data class DeviceAuthDto(
    val code: String?,
    val verificationUrl: String,
    val expiresIn: Int = 900,
    /** Managed CLI attempt to cancel or complete exactly; null for the legacy flow. */
    val attemptID: String? = null,
)

/**
 * The managed (`KILO_CLI_TOKEN_ISSUER=uts`) account projection from `GET /kilo/auth-status`.
 *
 * Present only when the connected CLI runs the managed account mode. An older CLI keeps the legacy
 * credential entirely, and the host then shows no reconnect affordance at all.
 */
@Serializable
data class ManagedAccountStateDto(
    /** `pending`, `signed_in`, `signed_out`, or `failed`. */
    val state: String,
    val displayName: String? = null,
    /** Wire terminal reason for `failed`, e.g. `account_choice_required` or `account_mismatch`. */
    val reason: String? = null,
    val retryAfterSeconds: Int? = null,
)

@Serializable
data class PolicyDto(
    val status: String = "personal",
    val organization: String? = null,
    val revision: Long? = null,
    val reason: String? = null,
    val unrestricted: Boolean = true,
    val disableAutoApprove: Boolean = false,
    val disableTelemetry: Boolean = false,
    val disableClientByok: Boolean = false,
) {
    val available: Boolean get() = status == "personal" || status == "active" || status == "disabled"
    val automatic: Boolean get() = available && !disableAutoApprove
    val credentials: Boolean get() = available && !disableClientByok
    val telemetry: Boolean get() = available && !disableTelemetry
}

@Serializable
data class KiloAppStateDto(
    val status: KiloAppStatusDto,
    val error: String? = null,
    val errors: List<LoadErrorDto> = emptyList(),
    val progress: LoadProgressDto? = null,
    val downloadPercent: Int? = null,
    val downloadVersion: String? = null,
    val downloadPlatform: String? = null,
    val config: ConfigDto? = null,
    val profile: ProfileDto? = null,
    /** The CLI confirmed no account, rather than failing to load its details. */
    val profileSignedOut: Boolean = false,
    /** Managed-mode account projection; null when the CLI keeps the legacy credential store. */
    val managedAccount: ManagedAccountStateDto? = null,
    /**
     * True only when the CLI is in managed mode with no active account *and* the host still holds
     * legacy Kilo account metadata. The guided Reconnect action is offered on exactly this signal.
     */
    val managedReconnectEligible: Boolean = false,
    val migration: LegacyMigrationDetectionDto? = null,
    /**
     * Whether the connected CLI allows background subagents, from `GET /experimental/capabilities`.
     * Driven by the CLI's `KILO_EXPERIMENTAL_BACKGROUND_SUBAGENTS` kill switch (default on), not by
     * Kilo config, so it is app state rather than a [ConfigDto] field. False when the capability
     * could not be read, matching VS Code's `features()` fallback.
     */
    val backgroundSubagents: Boolean = false,
    val policy: PolicyDto = PolicyDto(),
)
