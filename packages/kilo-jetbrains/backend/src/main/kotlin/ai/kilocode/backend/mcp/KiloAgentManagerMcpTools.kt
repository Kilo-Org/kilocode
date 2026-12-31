package ai.kilocode.backend.mcp

import ai.kilocode.rpc.dto.AgentManagerMcpToolNames
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

internal const val WORKTREE_CREATE_TOOL = AgentManagerMcpToolNames.WORKTREE_CREATE
internal const val CLOUD_CREATE_TOOL = AgentManagerMcpToolNames.CLOUD_CREATE
internal const val CLOUD_OPTIONS_TOOL = AgentManagerMcpToolNames.CLOUD_OPTIONS
internal const val PR_STATUS_TOOL = AgentManagerMcpToolNames.PR_STATUS
internal const val WORKFLOW_LIST_TOOL = AgentManagerMcpToolNames.WORKFLOW_LIST
internal const val WORKFLOW_RUN_TOOL = AgentManagerMcpToolNames.WORKFLOW_RUN

internal val agentManagerMcpTools: List<KiloMcpTool> = listOf(
    KiloMcpTool(
        name = WORKTREE_CREATE_TOOL,
        title = "Create Agent Manager worktree",
        description = """
            Create a git worktree in the JetBrains Agent Manager with every setting from the New Worktree
            dialog: new branch (with optional local or origin-only base branch and fetch), importing an
            existing local or origin-only branch, or importing a PR. Optionally starts the new session with
            a prompt or runs a workflow (for example pr-address-reviews). Pass section to place the row in an
            Agent Manager section.
        """.trimIndent(),
        inputSchema = schema(required = emptyList()) {
            string("directory", "Repository root directory. Defaults to the active open project.", required = false)
            enum("mode", listOf("new", "branch", "pr"), "Creation mode: new branch (default), existing branch, or PR import.")
            string("branch", "Branch name for mode=new (generated when omitted) or the existing local or origin-only branch for mode=branch.")
            string("baseBranch", "Base branch for mode=new: a local branch or an origin-only branch name. Defaults to the dialog's default branch.")
            boolean("fetchBase", "Fetch the base branch before creating (mode=new). Defaults to the plugin worktree setting.")
            string("prUrl", "Pull request URL for mode=pr.")
            string("section", "Agent Manager section key or title for the new row.")
            string("prompt", "Starting prompt text. A leading /workflowName runs that workflow with the rest as arguments.")
            string("workflow", "Workflow/command name to run as the starting action, e.g. pr-address-reviews.")
            string("arguments", "Arguments for the starting workflow.")
            string("agent", "Agent/mode name. Defaults to the dialog selection.")
            string("model", "Model as provider/model. Defaults to the dialog selection.")
            string("variant", "Reasoning variant. Defaults to the dialog selection.")
        },
    ),
    KiloMcpTool(
        name = CLOUD_CREATE_TOOL,
        title = "Create Agent Manager cloud workspace",
        description = """
            Create a Kilo Cloud hosted workspace in the JetBrains Agent Manager with every setting from the
            New Cloud Workspace dialog: repository, branch, profile, additional repositories or environment,
            section, and the starting prompt with agent/model/reasoning selection. Use
            agent_manager_cloud_options to discover profile and environment IDs. Optionally run a workflow
            in the new workspace session instead of a plain prompt.
        """.trimIndent(),
        inputSchema = schema(required = emptyList()) {
            string("directory", "Repository root directory. Defaults to the active open project.", required = false)
            string("repository", "Repository remote URL or GitHub owner/repo. Defaults to the active project's origin.")
            string("branch", "Branch for the cloud workspace. Defaults to the current branch.")
            string("profile", "Cloud workspace profile ID or name. Defaults to the effective default profile.")
            string("environment", "Cloud environment ID or name (mutually exclusive with additionalRepositories).")
            array("additionalRepositories", "Additional repository IDs or owner/repo names (mutually exclusive with environment).")
            string("section", "Agent Manager section key or title for the new row.")
            string("prompt", "Starting prompt text. A leading /workflowName runs that workflow with the rest as arguments.")
            string("workflow", "Workflow/command name to run in the new workspace session, e.g. pr-address-reviews.")
            string("arguments", "Arguments for the starting workflow.")
            string("agent", "Agent/mode name. Defaults to the dialog selection.")
            string("model", "Kilo model as kilo/modelID. Defaults to the dialog selection.")
            string("variant", "Reasoning variant. Defaults to the dialog selection.")
        },
    ),
    KiloMcpTool(
        name = CLOUD_OPTIONS_TOOL,
        title = "List Agent Manager cloud options",
        description = """
            List the values the New Cloud Workspace dialog offers for a repository: connection state,
            repository URL, current branch, workspace profiles, environments, and additional repositories
            available in the active account or organization scope.
        """.trimIndent(),
        inputSchema = schema(required = emptyList()) {
            string("directory", "Repository root directory. Defaults to the active open project.", required = false)
        },
    ),
    KiloMcpTool(
        name = PR_STATUS_TOOL,
        title = "Read Agent Manager PR status",
        description = """
            Return pull request status exactly as the Agent Manager UI shows it: GitHub availability,
            worktree PR badges (state, title, URL, review verdict, check counts, unresolved comments,
            mergeability), worktree stats and dirty counts, cloud workspace PR status, and branch status
            for a target. Set refresh=true to force fresh GitHub lookups.
        """.trimIndent(),
        inputSchema = schema(required = emptyList()) {
            string("directory", "Repository root directory. Defaults to the active open project.", required = false)
            string("target", "Optional worktree path/branch or cloud workspace key to focus.")
            boolean("refresh", "Revalidate GitHub data now instead of using cached answers.")
            boolean("includeWorktrees", "Include local worktree rows (default true).")
            boolean("includeCloud", "Include cloud workspace rows (default true).")
        },
    ),
    KiloMcpTool(
        name = WORKFLOW_LIST_TOOL,
        title = "List Agent Manager workflows",
        description = """
            List workflows (slash commands and skills, such as pr-address-reviews) available to a session
            or repository so an orchestrator can pick one to run.
        """.trimIndent(),
        inputSchema = schema(required = emptyList()) {
            string("directory", "Repository or session directory. Defaults to the active open project.", required = false)
            string("session_id", "Optional session ID whose directory should be used.")
        },
    ),
    KiloMcpTool(
        name = WORKFLOW_RUN_TOOL,
        title = "Run workflow in Agent Manager session",
        description = """
            Run a workflow/slash command (for example pr-address-reviews) in an existing local or cloud
            session, or create a new session in the directory when session_id is omitted. Uses the same
            agent/model/reasoning resolution as the session prompt UI.
        """.trimIndent(),
        inputSchema = schema(required = listOf("workflow")) {
            string("workflow", "Workflow/command name without the leading slash, e.g. pr-address-reviews.", required = true)
            string("arguments", "Arguments passed to the workflow.")
            string("session_id", "Target session ID. Omit to create a new session.")
            string("directory", "Repository or working directory. Defaults to the active open project or session directory.")
            string("agent", "Agent/mode name. Defaults to the session prompt selection.")
            string("model", "Model as provider/model. Defaults to the session prompt selection.")
            string("variant", "Reasoning variant. Defaults to the session prompt selection.")
        },
    ),
)

private fun schema(required: List<String>, body: JsonObjectBuilder.() -> Unit): JsonObject =
    buildJsonObject {
        put("type", "object")
        putJsonObject("properties") { body() }
        if (required.isNotEmpty()) {
            put("required", JsonArray(required.map { kotlinx.serialization.json.JsonPrimitive(it) }))
        }
        put("additionalProperties", false)
    }

private fun JsonObjectBuilder.string(name: String, description: String, required: Boolean = false) =
    prop(name, "string", description, required)

private fun JsonObjectBuilder.boolean(name: String, description: String, required: Boolean = false) =
    prop(name, "boolean", description, required)

private fun JsonObjectBuilder.enum(name: String, values: List<String>, description: String) {
    putJsonObject(name) {
        put("type", "string")
        put("description", description)
        put("enum", JsonArray(values.map { kotlinx.serialization.json.JsonPrimitive(it) }))
    }
}

private fun JsonObjectBuilder.array(name: String, description: String) {
    putJsonObject(name) {
        put("type", "array")
        put("description", description)
        putJsonObject("items") { put("type", "string") }
    }
}

private fun JsonObjectBuilder.prop(name: String, type: String, description: String, required: Boolean) {
    putJsonObject(name) {
        put("type", type)
        put("description", description)
    }
}
