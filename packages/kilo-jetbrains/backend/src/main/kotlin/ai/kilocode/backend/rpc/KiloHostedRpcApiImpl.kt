@file:Suppress("UnstableApiUsage")

package ai.kilocode.backend.rpc

import ai.kilocode.backend.app.KiloAppState
import ai.kilocode.backend.app.KiloBackendAppService
import ai.kilocode.rpc.KiloHostedRpcApi
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedDeleteResultDto
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedMutationResultDto
import ai.kilocode.rpc.dto.HostedProfileDefaultDto
import ai.kilocode.rpc.dto.HostedProviderDto
import ai.kilocode.rpc.dto.HostedStartSessionDto
import ai.kilocode.rpc.dto.HostedSystemEventDto
import ai.kilocode.rpc.dto.HostedWorkspaceDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesRefreshDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangeFileResultDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRequestDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffFileResultDto
import ai.kilocode.rpc.dto.HostedWorkspaceListDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceRefDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceStatusDto
import com.intellij.openapi.components.service
import kotlinx.coroutines.flow.Flow

/**
 * Backend implementation of hosted workspace discovery. All calls cross the local CLI's Session
 * Host and its opaque attachment; nothing here talks to a provider directly.
 */
@Suppress("TooManyFunctions")
class KiloHostedRpcApiImpl internal constructor(
    private val appOverride: KiloBackendAppService? = null,
) : KiloHostedRpcApi {
    private val app: KiloBackendAppService
        get() = appOverride ?: service()

    override suspend fun providers(): List<HostedProviderDto> {
        app.requireReady()
        return app.hosted.providers()
    }

    override suspend fun workspaces(
        repositoryUrl: String?,
        cursor: String?,
        organizationID: String?,
    ): HostedWorkspaceListDto {
        app.requireReady()
        return app.hosted.workspaces(repositoryUrl, cursor, organizationID ?: organization())
    }

    override suspend fun workspace(
        ref: HostedWorkspaceRefDto,
        sessionCursor: String?,
        organizationID: String?,
    ): HostedWorkspaceDto {
        app.requireReady()
        return app.hosted.workspace(ref, sessionCursor, organizationID ?: organization())
    }

    override suspend fun workspaceStatus(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspaceStatusDto {
        app.requireReady()
        return app.hosted.workspaceStatus(ref, organizationID ?: organization())
    }

    override suspend fun workspaceProfiles(organizationID: String?): HostedWorkspaceProfileListDto {
        app.requireReady()
        return app.hosted.workspaceProfiles(organizationID ?: organization())
    }

    override suspend fun workspaceRepositories(request: HostedWorkspaceRepositoryRequestDto): HostedWorkspaceRepositoryPageDto {
        app.requireReady()
        scopeFailure(request.account, request.organizationID)?.let { return HostedWorkspaceRepositoryPageDto(failure = it) }
        val result = app.hosted.workspaceRepositories(request)
        return scopeFailure(request.account, request.organizationID)?.let { HostedWorkspaceRepositoryPageDto(failure = it) } ?: result
    }

    override suspend fun workspaceEnvironments(request: HostedWorkspaceEnvironmentRequestDto): HostedWorkspaceEnvironmentPageDto {
        app.requireReady()
        val personal = request.organizationID == null
        scopeFailure(request.account, request.organizationID, personal = personal)?.let {
            return HostedWorkspaceEnvironmentPageDto(failure = it)
        }
        val result = app.hosted.workspaceEnvironments(request)
        return scopeFailure(request.account, request.organizationID, personal = personal)?.let {
            HostedWorkspaceEnvironmentPageDto(failure = it)
        } ?: result
    }

    override suspend fun workspacePullRequest(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspacePullRequestDto {
        app.requireReady()
        return app.hosted.workspacePullRequest(ref, organizationID ?: organization())
    }

    override suspend fun refreshWorkspacePullRequest(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspacePullRequestDto {
        app.requireReady()
        return app.hosted.refreshWorkspacePullRequest(ref, organizationID ?: organization())
    }

    override suspend fun workspaceChanges(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspaceChangesDto {
        app.requireReady()
        return app.hosted.workspaceChanges(ref, organizationID ?: organization())
    }

    override suspend fun refreshWorkspaceChanges(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspaceChangesRefreshDto {
        app.requireReady()
        return app.hosted.refreshWorkspaceChanges(ref, organizationID ?: organization())
    }

    override suspend fun workspaceChangeFile(
        ref: HostedWorkspaceRefDto,
        path: String,
        scope: String?,
        expectedRevision: Long,
        organizationID: String?,
    ): HostedWorkspaceChangeFileResultDto {
        app.requireReady()
        return app.hosted.workspaceChangeFile(ref, path, scope, expectedRevision, organizationID ?: organization())
    }

    override suspend fun workspacePullRequestDiff(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspacePullRequestDiffDto {
        app.requireReady()
        return app.hosted.workspacePullRequestDiff(ref, organizationID ?: organization())
    }

    override suspend fun workspacePullRequestDiffFile(
        ref: HostedWorkspaceRefDto,
        path: String,
        expectedHeadSha: String,
        organizationID: String?,
    ): HostedWorkspacePullRequestDiffFileResultDto {
        app.requireReady()
        return app.hosted.workspacePullRequestDiffFile(ref, path, expectedHeadSha, organizationID ?: organization())
    }

    override suspend fun setPersonalDefaultProfile(profileID: String): HostedProfileDefaultDto {
        app.requireReady()
        return app.hosted.setPersonalDefaultProfile(profileID, organization())
    }

    override suspend fun createWorkspace(request: HostedCreateWorkspaceDto): HostedMutationResultDto {
        app.requireReady()
        if (request.environment != null && request.additionalRepositoryIDs.isNotEmpty()) {
            return HostedMutationResultDto(
                failure = HostedFailureDto(
                    "hosted_workspace_environment_repository_conflict",
                    "hosted_workspace_environment_repository_conflict",
                ),
            )
        }
        if (request.personal && (request.organizationID != null || request.additionalRepositoryIDs.isNotEmpty())) {
            return HostedMutationResultDto(
                failure = HostedFailureDto(
                    "hosted_workspace_repository_scope_required",
                    "Personal creation cannot specify an organization or additional repositories",
                ),
            )
        }
        if (!request.personal && request.account == null && request.additionalRepositoryIDs.isEmpty() && request.environment == null) {
            return app.hosted.createWorkspace(request.copy(organizationID = request.organizationID ?: organization()))
        }
        fun scope() = scopeFailure(request.account, request.organizationID, personal = request.personal)
        val result = app.hosted.createWorkspace(request, ::scope)
        return scope()?.let { HostedMutationResultDto(failure = it) } ?: result
    }

    override suspend fun startWorkspaceSession(
        ref: HostedWorkspaceRefDto,
        request: HostedStartSessionDto,
    ): HostedMutationResultDto {
        app.requireReady()
        return app.hosted.startWorkspaceSession(
            ref,
            request.copy(organizationID = request.organizationID ?: organization()),
        )
    }

    override suspend fun deleteWorkspace(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedDeleteResultDto {
        app.requireReady()
        return app.hosted.deleteWorkspace(ref, organizationID ?: organization())
    }

    override suspend fun systemEvents(
        ref: HostedWorkspaceRefDto,
        sessionID: String,
        organizationID: String?,
    ): Flow<HostedSystemEventDto> {
        app.requireReady()
        return app.hosted.systemEvents(ref, sessionID, organizationID ?: organization())
    }

    private fun organization(): String? =
        (app.appState.value as? KiloAppState.Ready)?.data?.profile?.currentOrgId

    private fun scopeFailure(account: String?, org: String?, personal: Boolean = false): HostedFailureDto? {
        val profile = (app.appState.value as? KiloAppState.Ready)?.data?.profile
            ?: return HostedFailureDto(
                "signed_out",
                if (personal) "Sign in to access Personal Cloud" else "Sign in to access Cloud workspaces",
            )
        return when {
            account.isNullOrBlank() || !personal && org.isNullOrBlank() -> HostedFailureDto(
                "hosted_workspace_repository_scope_required",
                if (personal) "An explicit Personal account is required" else "An explicit account and organization are required",
            )
            account != profile.profile.email -> HostedFailureDto("account_mismatch", "The signed-in account has changed")
            org != profile.currentOrgId -> HostedFailureDto("organization_mismatch", "The active organization has changed")
            else -> null
        }
    }
}
