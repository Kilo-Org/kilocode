package ai.kilocode.client.session.model

import ai.kilocode.rpc.dto.ManagedPermissionDto
import ai.kilocode.rpc.dto.PermissionReplyDto

enum class PermissionRequestState { PENDING, RESPONDING, RESOLVED, ERROR }

enum class PermissionReply { ONCE, ALWAYS, REJECT }

enum class PermissionRuleDecision { APPROVED, DENIED, PENDING }

data class Permission(
    val id: String,
    val sessionId: String,
    val name: String,
    val patterns: List<String>,
    val always: List<String>,
    val meta: PermissionMeta,
    val message: String? = null,
    val tool: ToolCallRef? = null,
    val state: PermissionRequestState = PermissionRequestState.PENDING,
    // A hosted workspace stores no per-pattern always-rules, so its card offers none.
    val hosted: Boolean = false,
    val managed: ManagedPermissionDto? = null,
) {
    val manual: Boolean
        get() = managed != null || meta.raw["skillShell"] == "true" || meta.raw["sandboxEscalation"] == "true"

    val persistent: Boolean
        get() = !hosted && !manual && meta.raw["disableAlways"] != "true"

    fun accepts(reply: PermissionReplyDto, save: Boolean, automatic: Boolean): Boolean = when {
        save || reply.reply == "always" -> persistent && automatic
        reply.reply == "once" -> reply.interactive || (automatic && !manual)
        else -> reply.reply == "reject"
    }
}

data class PermissionMeta(
    val command: String? = null,
    val rules: List<String> = emptyList(),
    val ruleDecisions: List<PermissionRuleCandidate> = emptyList(),
    val diff: String? = null,
    val filePath: String? = null,
    val fileDiff: PermissionFileDiff? = null,
    val fileDiffs: List<PermissionFileDiff> = emptyList(),
    val raw: Map<String, String> = emptyMap(),
    // Verbatim skill-shell commands to display when raw["skillShell"] == "true".
    val skillCommands: List<String> = emptyList(),
)

data class PermissionRuleCandidate(
    val pattern: String,
    val decision: PermissionRuleDecision = PermissionRuleDecision.PENDING,
    val defaultDecision: PermissionRuleDecision = decision,
)

data class PermissionFileDiff(
    val file: String,
    val patch: String? = null,
    val before: String? = null,
    val after: String? = null,
    val additions: Int,
    val deletions: Int,
)
