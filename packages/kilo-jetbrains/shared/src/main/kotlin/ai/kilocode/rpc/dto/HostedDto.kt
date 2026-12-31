package ai.kilocode.rpc.dto

import kotlinx.serialization.Serializable

/**
 * Composite identities for hosted Cloud sessions.
 *
 * A provider's native session id is only unique inside one workspace, so the local API and every
 * frontend cache key hosted sessions by `hosted:<provider>:<workspace>:<native-session>`.
 * Workspace-scoped calls use `hosted:<provider>:<workspace>`. These strings are routing/identity
 * values, never filesystem paths or Cloud API credentials.
 */
object HostedIDs {
    const val PREFIX = "hosted"

    fun workspace(providerID: String, workspaceID: String): String = "$PREFIX:$providerID:$workspaceID"

    fun session(providerID: String, workspaceID: String, sessionID: String): String =
        "${workspace(providerID, workspaceID)}:$sessionID"

    fun isWorkspace(value: String?): Boolean =
        value != null && parseWorkspace(value) != null

    fun isSession(value: String?): Boolean =
        value != null && parseSession(value) != null

    fun parseWorkspace(value: String): Pair<String, String>? {
        val parts = value.split(":")
        if (parts.size != 3 || parts.any { it.isBlank() } || parts[0] != PREFIX) return null
        return parts[1] to parts[2]
    }

    fun parseSession(value: String): Triple<String, String, String>? {
        val parts = value.split(":", limit = 4)
        if (parts.size != 4 || parts[0] != PREFIX) return null
        val provider = parts[1].takeIf { it.isNotBlank() } ?: return null
        val workspace = parts[2].takeIf { it.isNotBlank() } ?: return null
        val session = parts[3].takeIf { it.isNotBlank() } ?: return null
        return Triple(provider, workspace, session)
    }
}

@Serializable
data class HostedProviderDto(
    val id: String,
    val default: Boolean,
    val available: Boolean,
    val reason: String? = null,
    val message: String? = null,
)

@Serializable
data class HostedWorkspaceRefDto(
    val providerID: String,
    val workspaceID: String,
) {
    val key: String get() = HostedIDs.workspace(providerID, workspaceID)

    companion object {
        fun parse(value: String): HostedWorkspaceRefDto? {
            val (provider, workspace) = HostedIDs.parseWorkspace(value) ?: return null
            return HostedWorkspaceRefDto(provider, workspace)
        }
    }
}

@Serializable
data class HostedWorkspaceSessionDto(
    val id: String,
    val nativeSessionID: String,
    val title: String? = null,
    val createdOnPlatform: String = "",
    val created: Double = 0.0,
    val updated: Double = 0.0,
)

@Serializable
data class HostedWorkspaceDto(
    val ref: HostedWorkspaceRefDto,
    val name: String? = null,
    val repositoryUrl: String? = null,
    val branch: String? = null,
    val profileID: String? = null,
    val deletionState: String = "active",
    val created: Double = 0.0,
    val updated: Double = 0.0,
    val lastActivity: Double = 0.0,
    val sessions: List<HostedWorkspaceSessionDto> = emptyList(),
    val sessionCursor: String? = null,
    val computeStatus: String? = null,
    val computeDetail: String? = null,
    val estimatedSleepAt: Double? = null,
    val rateMicrodollarsPerHour: Long? = null,
    val activeSessionCount: Int = 0,
)

@Serializable
data class HostedWorkspaceListDto(
    val items: List<HostedWorkspaceDto> = emptyList(),
    val cursor: String? = null,
    val providers: List<HostedProviderDto> = emptyList(),
    val signedOut: Boolean = false,
)

@Serializable
data class HostedWorkspaceStatusDto(
    val ref: HostedWorkspaceRefDto,
    val deletionState: String,
    val computeStatus: String,
    val computeDetail: String,
    val observedAt: Double,
    val estimatedSleepAt: Double? = null,
    val activeSessionCount: Int = 0,
    val hasActiveTurn: Boolean = false,
    val wakeAvailable: Boolean = false,
    val wakeBlockedReason: String? = null,
    val rateMicrodollarsPerHour: Long? = null,
    val billingBlocked: Boolean? = null,
    val deletion: HostedDeletionDto? = null,
)

/** Only `no_pr` authoritatively clears earlier evidence for the same account/org/workspace. */
@Serializable
data class HostedWorkspacePullRequestDto(
    val ref: HostedWorkspaceRefDto,
    val state: String,
    val pullRequest: HostedPullRequestSummaryDto?,
    val refresh: HostedPullRequestRefreshDto? = null,
)

@Serializable
data class HostedPullRequestSummaryDto(
    val url: String,
    val number: Long,
    val state: String,
    val title: String?,
    val headSha: String?,
    val lastSyncedAt: String,
    val review: HostedPullRequestReviewDto,
    val checks: HostedPullRequestChecksDto,
    val conversations: HostedPullRequestConversationsDto,
    val mergeability: HostedPullRequestMergeabilityDto,
    val partial: Boolean,
    val unavailable: List<String>,
)

@Serializable
data class HostedPullRequestReviewDto(
    val decision: String?,
    val available: Boolean,
    val pending: Boolean,
)

@Serializable
data class HostedPullRequestChecksDto(
    val total: Long,
    val passed: Long,
    val failed: Long,
    val pending: Long,
    val skipped: Long,
    val unknown: Long,
    val complete: Boolean,
    val available: Boolean,
)

@Serializable
data class HostedPullRequestConversationsDto(
    val unresolved: Long?,
    val complete: Boolean,
)

@Serializable
data class HostedPullRequestMergeabilityDto(
    val mergeable: Boolean?,
    val state: String?,
    val complete: Boolean,
)

@Serializable
data class HostedPullRequestRefreshDto(
    val status: String,
    val retryAt: String?,
)

@Serializable
data class HostedDeletionDto(
    val started: Boolean = false,
    val completed: Boolean = false,
    val startedAt: Double? = null,
    val phase: String = "not_started",
    val sessionCount: Int = 0,
    val runtimeLocationCount: Int = 0,
    val completedRuntimeLocationCount: Int = 0,
    val remainingRuntimeLocationCount: Int = 0,
)

@Serializable
data class HostedWorkspaceProfileDto(
    val id: String,
    val name: String,
    val description: String? = null,
    val ownerType: String? = null,
    val isPersonalDefault: Boolean = false,
    val isOrganizationDefault: Boolean = false,
    val isDefault: Boolean = isPersonalDefault || isOrganizationDefault,
)

@Serializable
data class HostedWorkspaceProfileListDto(
    val items: List<HostedWorkspaceProfileDto> = emptyList(),
    val error: HostedFailureDto? = null,
    val personalDefaultProfileID: String? = null,
    val organizationDefaultProfileID: String? = null,
    val effectiveDefaultProfileID: String? = null,
)

@Serializable
data class HostedProfileDefaultDto(
    val success: Boolean = false,
    val failure: HostedFailureDto? = null,
)

@Serializable
data class HostedRepositoryDto(
    val type: String,
    val repo: String? = null,
    val url: String? = null,
    val branch: String? = null,
)

@Serializable
data class HostedWorkspaceRepositoryDto(
    val id: Long,
    val fullName: String,
    val isPrivate: Boolean,
)

@Serializable
data class HostedWorkspaceRepositoryPageDto(
    val repositories: List<HostedWorkspaceRepositoryDto> = emptyList(),
    val integrationID: String? = null,
    val nextPage: Int? = null,
    val failure: HostedFailureDto? = null,
)

@Serializable
data class HostedWorkspaceRepositoryRequestDto(
    val account: String,
    val organizationID: String,
    val primaryRepo: String,
    val integrationID: String? = null,
    val page: Int? = null,
)

@Serializable
data class HostedWorkspaceEnvironmentRepositoryDto(
    val platform: String,
    val repoFullName: String,
)

@Serializable
data class HostedWorkspaceEnvironmentDto(
    val id: String,
    val name: String,
    val description: String? = null,
    val configurationRevision: Long,
    val repositories: List<HostedWorkspaceEnvironmentRepositoryDto> = emptyList(),
)

@Serializable
data class HostedWorkspaceEnvironmentPageDto(
    val environments: List<HostedWorkspaceEnvironmentDto> = emptyList(),
    val nextPage: Int? = null,
    val failure: HostedFailureDto? = null,
)

@Serializable
data class HostedWorkspaceEnvironmentRequestDto(
    val account: String,
    val organizationID: String? = null,
    val primaryRepo: String,
    val page: Int? = null,
)

@Serializable
data class HostedWorkspaceEnvironmentSelectionDto(
    val id: String,
    val configurationRevision: Long,
)

@Serializable
data class HostedAgentDto(
    val mode: String,
    val model: String,
    val variant: String? = null,
)

@Serializable
data class HostedCreateWorkspaceDto(
    val repository: HostedRepositoryDto,
    val profileID: String? = null,
    val prompt: String,
    val agent: HostedAgentDto,
    val operationKey: String,
    val messageID: String,
    val organizationID: String? = null,
    val additionalRepositoryIDs: List<Long> = emptyList(),
    val integrationID: String? = null,
    val environment: HostedWorkspaceEnvironmentSelectionDto? = null,
    val account: String? = null,
    val personal: Boolean = false,
)

@Serializable
data class HostedStartSessionDto(
    val prompt: String,
    val agent: HostedAgentDto,
    val operationKey: String,
    val messageID: String,
    val organizationID: String? = null,
)

@Serializable
data class HostedFailureDto(
    val code: String,
    val message: String,
    val retryable: Boolean = false,
)

@Serializable
data class HostedMutationResultDto(
    val workspace: HostedWorkspaceDto? = null,
    val session: HostedWorkspaceSessionDto? = null,
    val messageID: String? = null,
    val replayed: Boolean = false,
    val failure: HostedFailureDto? = null,
)

@Serializable
data class HostedDeleteResultDto(
    val ref: HostedWorkspaceRefDto,
    val success: Boolean = false,
    val failure: HostedFailureDto? = null,
)

/**
 * The native routes Session Host can actually serve for a hosted session. Local-only operations
 * (Git/PR/file/terminal/run/fork/compact/revert/share) stay disabled in the UI.
 */
@Serializable
data class HostedCapabilitiesDto(
    val prompt: Boolean = true,
    val command: Boolean = true,
    val abort: Boolean = true,
    val questions: Boolean = true,
    val permissions: Boolean = true,
    val diff: Boolean = true,
    val todo: Boolean = true,
    val history: Boolean = true,
)

/**
 * Decoded `cloudAgent.systemEvents` preparation/status event. [sessionID] is the composite hosted
 * identity; the raw provider session id and directory never cross the backend boundary.
 * [observedAt] belongs only to [kind]'s clock: preparation timestamp or sandbox observation.
 * A zero clock is unknown; [revision] orders progress within [attemptID].
 */
@Serializable
data class HostedSystemEventDto(
    val sessionID: String,
    val kind: String,
    val step: String? = null,
    val action: String? = null,
    val message: String? = null,
    val cloudStatus: String? = null,
    val sandboxStatus: String? = null,
    val sandboxDetail: String? = null,
    val observedAt: Double = 0.0,
    val attemptID: String? = null,
    val revision: Long? = null,
    /** Explicit provider safe-error code only; never a raw server error or progress detail. */
    val failure: String? = null,
    /** Failed step label, full provider-retained output tail, or provider-safe error detail. */
    val detail: String? = null,
    val triggerMessageID: String? = null,
    val stepID: String? = null,
    val stepKind: String? = null,
    /** Provider-bounded preparation output tail; the backend accumulates live chunks before delivery. */
    val output: String? = null,
    val outputTruncated: Boolean = false,
)
