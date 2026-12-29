package ai.kilocode.rpc.dto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// --- Messages ---

@Serializable
data class MessageDto(
    val id: String,
    val sessionID: String,
    val role: String,
    val time: MessageTimeDto,
    val agent: String? = null,
    val providerID: String? = null,
    val modelID: String? = null,
    val parentID: String? = null,
    val cost: Double? = null,
    val tokens: TokensDto? = null,
    val finish: String? = null,
    val error: MessageErrorDto? = null,
    val summary: MessageSummaryDto? = null,
)

@Serializable
data class MessageSummaryDto(
    val diffs: List<DiffFileDto> = emptyList(),
)

@Serializable
data class MessageTimeDto(
    val created: Double,
    val completed: Double? = null,
)

@Serializable
data class TokensDto(
    val input: Long,
    val output: Long,
    val reasoning: Long,
    val cacheRead: Long,
    val cacheWrite: Long,
)

@Serializable
data class MessageErrorDto(
    val type: String,
    val message: String? = null,
    val statusCode: Int? = null,
    val responseBody: String? = null,
    val dataKeys: List<String> = emptyList(),
    val ref: String? = null,
    val reason: String? = null,
) {
    val aborted: Boolean get() = type == ABORTED
    val policy: Boolean get() = when (reason) {
        "policy_invalid", "policy_unavailable", "policy_unauthorized", "policy_update_required" -> true
        else -> false
    }

    // Only the DTO crosses the RPC boundary, not the local exception wrapping it.
    class Refusal(val error: MessageErrorDto) : RuntimeException(error.message)

    companion object {
        const val ABORTED = "MessageAbortedError"
    }
}

@Serializable
data class MessageWithPartsDto(
    val info: MessageDto,
    val parts: List<PartDto>,
)

// --- Parts ---

@Serializable
data class PartDto(
    val id: String,
    val sessionID: String,
    val messageID: String,
    val type: String,
    val text: String? = null,
    val tool: String? = null,
    val callID: String? = null,
    val state: String? = null,
    val title: String? = null,
    val input: Map<String, String> = emptyMap(),
    val metadata: Map<String, String> = emptyMap(),
    val approval: ToolApprovalDto? = null,
    val output: String? = null,
    val error: String? = null,
    val time: PartTimeDto? = null,
    val todos: List<TodoDto> = emptyList(),
    val todoView: TodoViewDto? = null,
    val reason: String? = null,
    val cost: Double? = null,
    val tokens: TokensDto? = null,
    val mime: String? = null,
    val url: String? = null,
    val filename: String? = null,
    val synthetic: Boolean? = null,
    val source: PartSourceDto? = null,
    /** Set for user text that Kilo composed, e.g. "Update from main". Stored in metadata.kilo.injected. */
    val injectedTitle: String? = null,
)

@Serializable
data class ToolApprovalDto(
    val source: String,
    val agent: String? = null,
    val rulePermission: String? = null,
    val rulePattern: String? = null,
    val ruleAction: String? = null,
    val outsideWorkspace: Boolean = false,
    val outsideWorkspacePath: String? = null,
)

@Serializable
data class PartSourceDto(
    val type: String,
    val text: PartSourceTextDto,
    val path: String? = null,
    val clientName: String? = null,
    val uri: String? = null,
    val name: String? = null,
    val kind: Int? = null,
)

@Serializable
data class PartSourceTextDto(
    val value: String,
    val start: Double,
    val end: Double,
)

@Serializable
data class PartTimeDto(
    val start: Double? = null,
    val end: Double? = null,
)

// --- Prompt Input ---

@Serializable
data class PromptDto(
    val parts: List<PromptPartDto>,
    val messageID: String? = null,
    val providerID: String? = null,
    val modelID: String? = null,
    val agent: String? = null,
    val variant: String? = null,
    val noReply: Boolean? = null,
    val editorContext: EditorContextDto? = null,
)

@Serializable
data class EditorContextDto(
    val directory: String? = null,
    val worktree: String? = null,
    val visibleFiles: List<String>? = null,
    val openTabs: List<String>? = null,
    val activeFile: String? = null,
    val shell: String? = null,
)

@Serializable
data class PromptPartDto(
    val type: String,
    val text: String? = null,
    val mime: String? = null,
    val url: String? = null,
    val filename: String? = null,
    val source: PartSourceDto? = null,
    /** Hides the part from the transcript; used for handoff notes the agent reads but the user never sees. */
    val synthetic: Boolean? = null,
    /** Marks a text part Kilo composed instead of the user typing it. */
    val injectedTitle: String? = null,
)

// --- Streaming Events ---

@Serializable
sealed class ChatEventDto {

    @Serializable
    @SerialName("message.updated")
    data class MessageUpdated(
        val sessionID: String,
        val info: MessageDto,
    ) : ChatEventDto()

    /** Public Cloud terminal metadata; deliberately excludes provider error/reason text. */
    @Serializable
    @SerialName("cloud.message.terminal")
    data class MessageTerminal(
        val sessionID: String,
        val messageID: String,
        val status: String,
        val delivery: String,
        val accepted: Boolean,
    ) : ChatEventDto()

    @Serializable
    @SerialName("message.part.updated")
    data class PartUpdated(
        val sessionID: String,
        val part: PartDto,
    ) : ChatEventDto()

    @Serializable
    @SerialName("message.part.delta")
    data class PartDelta(
        val sessionID: String,
        val messageID: String,
        val partID: String,
        val field: String,
        val delta: String,
    ) : ChatEventDto()

    @Serializable
    @SerialName("message.part.removed")
    data class PartRemoved(
        val sessionID: String,
        val messageID: String,
        val partID: String,
    ) : ChatEventDto()

    @Serializable
    @SerialName("session.turn.open")
    data class TurnOpen(
        val sessionID: String,
    ) : ChatEventDto()

    /** [error] is the public, sanitized failure detail Cloud attaches to a failed turn close. */
    @Serializable
    @SerialName("session.turn.close")
    data class TurnClose(
        val sessionID: String,
        val reason: String,
        val error: String? = null,
    ) : ChatEventDto()

    @Serializable
    @SerialName("session.created")
    data class SessionCreated(
        val sessionID: String,
        val info: SessionDto,
    ) : ChatEventDto()

    @Serializable
    @SerialName("session.error")
    data class Error(
        val sessionID: String?,
        val error: MessageErrorDto? = null,
    ) : ChatEventDto()

    @Serializable
    @SerialName("message.removed")
    data class MessageRemoved(
        val sessionID: String,
        val messageID: String,
    ) : ChatEventDto()

    @Serializable
    @SerialName("permission.asked")
    data class PermissionAsked(
        val sessionID: String,
        val request: PermissionRequestDto,
    ) : ChatEventDto()

    @Serializable
    @SerialName("permission.replied")
    data class PermissionReplied(
        val sessionID: String,
        val requestID: String,
    ) : ChatEventDto()

    @Serializable
    @SerialName("question.asked")
    data class QuestionAsked(
        val sessionID: String,
        val request: QuestionRequestDto,
    ) : ChatEventDto()

    @Serializable
    @SerialName("question.replied")
    data class QuestionReplied(
        val sessionID: String,
        val requestID: String,
    ) : ChatEventDto()

    @Serializable
    @SerialName("question.rejected")
    data class QuestionRejected(
        val sessionID: String,
        val requestID: String,
    ) : ChatEventDto()

    @Serializable
    @SerialName("session.status")
    data class SessionStatusChanged(
        val sessionID: String,
        val status: SessionStatusDto,
    ) : ChatEventDto()

    @Serializable
    @SerialName("session.updated")
    data class SessionUpdated(
        val sessionID: String,
        val session: SessionDto,
    ) : ChatEventDto()

    @Serializable
    @SerialName("session.idle")
    data class SessionIdle(
        val sessionID: String,
    ) : ChatEventDto()

    @Serializable
    @SerialName("session.queue.changed")
    data class SessionQueueChanged(
        val sessionID: String,
        val queued: List<String> = emptyList(),
    ) : ChatEventDto()

    @Serializable
    @SerialName("session.compacted")
    data class SessionCompacted(
        val sessionID: String,
    ) : ChatEventDto()

    @Serializable
    @SerialName("session.diff")
    data class SessionDiffChanged(
        val sessionID: String,
        val diff: List<DiffFileDto> = emptyList(),
    ) : ChatEventDto()

    @Serializable
    @SerialName("todo.updated")
    data class TodoUpdated(
        val sessionID: String,
        val todos: List<TodoDto> = emptyList(),
    ) : ChatEventDto()

    /**
     * The hosted event stream reconnected after a gap. Backend-synthesized, never parsed from a CLI
     * event. The controller reloads hosted history and pending prompts so events missed during the
     * gap cannot leave the transcript or question cards stale.
     */
    @Serializable
    @SerialName("hosted.resnapshot")
    data class Resnapshot(
        val sessionID: String,
        val phase: String = "complete",
    ) : ChatEventDto()

    /**
     * The CLI cancelled this session's turn on its own, for [reason].
     *
     * Synthesized by the backend, never parsed from a CLI event. The CLI reports a server-side
     * cancellation as `MessageAbortedError` — byte-identical to what a user Stop produces — so
     * without this signal the UI silently renders "Stopped" for work nobody asked to stop.
     */
    @Serializable
    @SerialName("session.interrupted")
    data class SessionInterrupted(
        val sessionID: String,
        val reason: String,
    ) : ChatEventDto() {
        companion object {
            /** The CLI disposed its instances — a config, provider, or organization change — and cancelled every running turn. */
            const val RELOAD = "reload"
        }
    }
}

// --- Permission DTOs ---

@Serializable
data class PermissionFileDiffDto(
    val file: String,
    val patch: String? = null,
    val before: String? = null,
    val after: String? = null,
    val additions: Int = 0,
    val deletions: Int = 0,
)

@Serializable
data class PermissionRequestDto(
    val id: String,
    val sessionID: String,
    val permission: String,
    val patterns: List<String>,
    val metadata: Map<String, String> = emptyMap(),
    val always: List<String> = emptyList(),
    val tool: ToolRefDto? = null,
    val message: String? = null,
    val command: String? = null,
    val rules: List<String> = emptyList(),
    val ruleDecisions: List<PermissionRuleDecisionDto> = emptyList(),
    val filePath: String? = null,
    val fileDiffs: List<PermissionFileDiffDto> = emptyList(),
    // Verbatim skill-shell commands (metadata.commands) the prompt must display; empty for non-skill requests.
    val skillCommands: List<String> = emptyList(),
    val managed: ManagedPermissionDto? = null,
    val approval: PermissionApprovalDto? = null,
)

// Presence requires a human even if the revision cannot be read. Zero is a valid revision.
@Serializable
data class ManagedPermissionDto(val revision: Long?)

// Core approval provenance and capabilities; unknown/missing capabilities fail closed.
@Serializable
data class PermissionApprovalDto(
    val provenance: String = "",
    val capabilities: PermissionApprovalCapabilitiesDto = PermissionApprovalCapabilitiesDto(),
    val revalidation: PermissionApprovalRevalidationDto? = null,
)

@Serializable
data class PermissionApprovalCapabilitiesDto(
    val always: Boolean = false,
    val automatic: Boolean = false,
)

@Serializable
data class PermissionApprovalRevalidationDto(val revision: Long? = null)

@Serializable
data class PermissionRuleDecisionDto(
    val pattern: String,
    val decision: String = "pending",
    val defaultDecision: String = decision,
)

@Serializable
data class ToolRefDto(
    val messageID: String,
    val callID: String,
)

@Serializable
data class PermissionReplyDto(
    val reply: String,
    val message: String? = null,
    // Only a human answering the card can authorize a one-time interactive reply.
    val interactive: Boolean = false,
)

@Serializable
data class PermissionAlwaysRulesDto(
    val approvedAlways: List<String> = emptyList(),
    val deniedAlways: List<String> = emptyList(),
)

// --- Question DTOs ---

@Serializable
data class QuestionRequestDto(
    val id: String,
    val sessionID: String,
    val questions: List<QuestionInfoDto>,
    val tool: ToolRefDto? = null,
    val blocking: Boolean = false,
)

@Serializable
data class QuestionInfoDto(
    val question: String,
    val header: String,
    val options: List<QuestionOptionDto> = emptyList(),
    val multiple: Boolean = false,
    val custom: Boolean = true,
    val questionKey: String? = null,
    val headerKey: String? = null,
)

@Serializable
data class QuestionOptionDto(
    val label: String,
    val description: String,
    val labelKey: String? = null,
    val descriptionKey: String? = null,
    val mode: String? = null,
)

@Serializable
data class QuestionReplyDto(
    val answers: List<List<String>>,
)

// --- Todo DTO ---

@Serializable
data class TodoDto(
    val content: String,
    val status: String,
    val priority: String,
    val changed: Boolean = false,
)

@Serializable
data class TodoViewDto(
    val mode: String = "full",
    val todos: List<TodoDto> = emptyList(),
    val hiddenBefore: Int = 0,
    val hiddenAfter: Int = 0,
    val changed: Int = 0,
)

// --- Diff DTO ---

@Serializable
data class DiffFileDto(
    val file: String,
    val additions: Int,
    val deletions: Int,
    val patch: String? = null,
    val status: String? = null,
    val before: String? = null,
    val after: String? = null,
)
