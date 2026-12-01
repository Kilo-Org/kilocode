package ai.kilocode.rpc

import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedDeleteResultDto
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedMutationResultDto
import ai.kilocode.rpc.dto.HostedProfileDefaultDto
import ai.kilocode.rpc.dto.HostedProviderDto
import ai.kilocode.rpc.dto.HostedRepositoryCatalogDto
import ai.kilocode.rpc.dto.HostedStartSessionDto
import ai.kilocode.rpc.dto.HostedSystemEventDto
import ai.kilocode.rpc.dto.HostedWorkspaceDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesRefreshDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangeFileResultDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffFileResultDto
import ai.kilocode.rpc.dto.HostedWorkspaceListDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceRefDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceStatusDto
import com.intellij.platform.rpc.RemoteApiProviderService
import fleet.rpc.RemoteApi
import fleet.rpc.Rpc
import fleet.rpc.remoteApiDescriptor
import kotlinx.coroutines.flow.Flow

/**
 * Provider-neutral hosted Cloud workspace discovery, entirely through the local `kilo serve`
 * Session Host. No provider origin, credential, or Cloud transport is exposed here.
 */
@Rpc
@Suppress("TooManyFunctions")
interface KiloHostedRpcApi : RemoteApi<Unit> {
    companion object {
        suspend fun getInstance(): KiloHostedRpcApi =
            RemoteApiProviderService.resolve(remoteApiDescriptor<KiloHostedRpcApi>())
    }

    /** Hosted providers and their current availability. Signed out is a state, not an error. */
    suspend fun providers(): List<HostedProviderDto>

    /**
     * Authorized workspaces for [repositoryUrl]. [cursor] pages workspaces; each workspace carries
     * its first page of root sessions and a [HostedWorkspaceDto.sessionCursor] for further pages.
     */
    suspend fun workspaces(repositoryUrl: String?, cursor: String?, organizationID: String?): HostedWorkspaceListDto

    /** Personal workspaces across repositories, scoped to the explicit signed-in [account]. */
    suspend fun personalWorkspaces(account: String, cursor: String?): HostedWorkspaceListDto = workspaces(null, cursor, null)

    /** One workspace with a page of root sessions. */
    suspend fun workspace(ref: HostedWorkspaceRefDto, sessionCursor: String?, organizationID: String?): HostedWorkspaceDto

    /** Passive compute/billing status. Reads never wake compute. */
    suspend fun workspaceStatus(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspaceStatusDto

    /** Passive PR evidence. Absence of available evidence is not authoritative PR absence. */
    suspend fun workspacePullRequest(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspacePullRequestDto

    /** Explicit observation refresh, preserving cached evidence and cooldown metadata on failure. */
    suspend fun refreshWorkspacePullRequest(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspacePullRequestDto

    /** Passive saved comparison; never attaches a session or wakes compute. */
    suspend fun workspaceChanges(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspaceChangesDto

    suspend fun refreshWorkspaceChanges(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspaceChangesRefreshDto

    suspend fun workspaceChangeFile(
        ref: HostedWorkspaceRefDto,
        path: String,
        scope: String?,
        expectedRevision: Long,
        organizationID: String?,
    ): HostedWorkspaceChangeFileResultDto

    suspend fun workspacePullRequestDiff(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspacePullRequestDiffDto

    suspend fun workspacePullRequestDiffFile(
        ref: HostedWorkspaceRefDto,
        path: String,
        expectedHeadSha: String,
        organizationID: String?,
    ): HostedWorkspacePullRequestDiffFileResultDto

    /** Authorized, sanitized profile choices for workspace creation. */
    suspend fun workspaceProfiles(organizationID: String?): HostedWorkspaceProfileListDto

    /** Passive repository choices for an explicit signed-in account and organization. */
    suspend fun workspaceRepositories(request: HostedWorkspaceRepositoryRequestDto): HostedWorkspaceRepositoryPageDto =
        HostedWorkspaceRepositoryPageDto(
            failure = HostedFailureDto("hosted_workspace_repository_unsupported", "Repository selection is unavailable"),
        )

    /** Passive primary repository choices for [account]. A null [organizationID] explicitly selects Personal. */
    suspend fun repositoryCatalog(account: String, organizationID: String?): HostedRepositoryCatalogDto =
        HostedRepositoryCatalogDto(
            failure = HostedFailureDto("hosted_workspace_repository_unsupported", "Repository selection is unavailable"),
        )

    /** Set the authenticated user's personal default workspace profile. */
    suspend fun setPersonalDefaultProfile(profileID: String): HostedProfileDefaultDto

    /** Create a workspace and its first root session. Retry with the same operation/message IDs. */
    suspend fun createWorkspace(request: HostedCreateWorkspaceDto): HostedMutationResultDto

    /** Add a root session to [ref]. The workspace supplies repository, profile, and compute. */
    suspend fun startWorkspaceSession(
        ref: HostedWorkspaceRefDto,
        request: HostedStartSessionDto,
    ): HostedMutationResultDto

    /** Delete a whole workspace and invalidate only its local attachments. */
    suspend fun deleteWorkspace(ref: HostedWorkspaceRefDto, organizationID: String?): HostedDeleteResultDto

    /**
     * Decoded preparation/cloud/sandbox status for one attached hosted session. [sessionID] is the
     * provider-native session ID, not its composite hosted identity.
     */
    suspend fun systemEvents(ref: HostedWorkspaceRefDto, sessionID: String, organizationID: String?): Flow<HostedSystemEventDto>
}
