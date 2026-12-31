package ai.kilocode.rpc.dto

import kotlinx.serialization.Serializable

/**
 * State of the JetBrains Agent Manager MCP server.
 *
 * [url] and [token] are non-null only while the server is running. Clients authenticate with
 * `Authorization: Bearer <token>`. [config] is a ready-to-paste MCP client JSON snippet.
 */
@Serializable
data class AgentManagerMcpStatusDto(
    val enabled: Boolean = false,
    val running: Boolean = false,
    val url: String? = null,
    val token: String? = null,
    val headerName: String = "Authorization",
    val config: String? = null,
    val directories: List<String> = emptyList(),
    val registeredDirectories: List<String> = emptyList(),
    val error: String? = null,
)

/** One tool invocation forwarded from the backend MCP server to the frontend Agent Manager. */
@Serializable
data class AgentManagerMcpRequestDto(
    val id: String,
    val tool: String,
    val arguments: String,
    val directory: String? = null,
)

/** Result of a forwarded tool invocation. [payload] is JSON text on success. */
@Serializable
data class AgentManagerMcpResponseDto(
    val id: String,
    val ok: Boolean,
    val payload: String? = null,
    val error: String? = null,
)

/** MCP tool names shared by the backend server definition and the frontend handler. */
object AgentManagerMcpToolNames {
    const val WORKTREE_CREATE = "agent_manager_worktree_create"
    const val CLOUD_CREATE = "agent_manager_cloud_workspace_create"
    const val CLOUD_OPTIONS = "agent_manager_cloud_options"
    const val PR_STATUS = "agent_manager_pr_status"
    const val WORKFLOW_LIST = "agent_manager_workflow_list"
    const val WORKFLOW_RUN = "agent_manager_workflow_run"
}
