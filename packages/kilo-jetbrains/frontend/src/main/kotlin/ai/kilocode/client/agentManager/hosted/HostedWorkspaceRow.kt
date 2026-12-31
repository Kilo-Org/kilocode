package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.agentManager.AgentManagerElement
import ai.kilocode.client.agentManager.AgentManagerFacade
import ai.kilocode.client.agentManager.AgentManagerRowData
import ai.kilocode.client.agentManager.AgentManagerWorkspaceRow
import ai.kilocode.client.agentManager.worktree.WorktreeIcons
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.SessionActivityKind
import ai.kilocode.rpc.dto.HostedWorkspaceDto
import ai.kilocode.rpc.dto.HostedWorkspaceStatusDto
import ai.kilocode.rpc.dto.WorktreePrDto

/** A Cloud workspace row in the Agent Manager tree, distinct from local worktrees. */
internal data class HostedWorkspaceRowData(
    val dto: HostedWorkspaceDto,
    val status: HostedWorkspaceStatusDto? = null,
    val kind: SessionActivityKind? = null,
    val activity: String? = null,
) : AgentManagerRowData {
    override val element = AgentManagerElement.Cloud(dto)
    override val identity: Any get() = "hosted:${dto.ref.key}"
    override fun title(pr: WorktreePrDto?): String = HostedWorkspaceTitle.text(dto)
    override val description: String? get() = dto.branch?.takeIf { it.isNotBlank() }
    override val tooltip: String get() = listOfNotNull(
        dto.repositoryUrl,
        dto.branch,
        dto.ref.key,
        status?.let { HostedWorkspaceStatus.of(it).label() },
    ).joinToString("\n")
    override val icon get() = when {
        kind != null -> WorktreeIcons.forRow(
            busy = progress != null && kind != SessionActivityKind.RUNNING,
            kind = kind,
        )
        progress != null -> WorktreeIcons.forRow(busy = true)
        else -> HostedWorkspaceIcons.cloud
    }
    override val tinted get() = kind == null && progress == null
    override val search: String get() = (listOfNotNull(dto.name, dto.repositoryUrl, dto.branch, dto.ref.providerID,
        dto.ref.workspaceID) + dto.sessions.mapNotNull { it.title }).joinToString(" ")
    override val section get() = KiloBundle.message("worktree.section.cloud")
    override val progress: String? get() = activity ?: HostedWorkspaceStatus.of(status).takeIf { it.busy }?.label()
}

internal fun hostedWorkspaceRow(
    data: HostedWorkspaceRowData,
    facade: AgentManagerFacade,
): AgentManagerWorkspaceRow<HostedWorkspaceRowData> {
    return AgentManagerWorkspaceRow(data, facade)
}
