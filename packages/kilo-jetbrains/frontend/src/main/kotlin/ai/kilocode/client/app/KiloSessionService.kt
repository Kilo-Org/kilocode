@file:Suppress("UnstableApiUsage")

package ai.kilocode.client.app

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.log.ChatLogSummary
import ai.kilocode.rpc.KiloSessionRpcApi
import ai.kilocode.client.session.SessionActivityKind
import ai.kilocode.client.session.toKind
import ai.kilocode.rpc.dto.BackgroundJobDto
import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.CloudSessionListDto
import ai.kilocode.rpc.dto.DiffFileDto
import ai.kilocode.rpc.dto.MessageErrorDto
import ai.kilocode.rpc.dto.MessageWithPartsDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.PermissionAlwaysRulesDto
import ai.kilocode.rpc.dto.PermissionReplyDto
import ai.kilocode.rpc.dto.PermissionRequestDto
import ai.kilocode.rpc.dto.PartDto
import ai.kilocode.rpc.dto.PromptDto
import ai.kilocode.rpc.dto.QuestionReplyDto
import ai.kilocode.rpc.dto.QuestionRequestDto
import ai.kilocode.rpc.dto.SessionActivityDto
import ai.kilocode.rpc.dto.SessionBoardDto
import ai.kilocode.rpc.dto.SessionActivityKindDto
import ai.kilocode.rpc.dto.SessionChangeDto
import ai.kilocode.rpc.dto.SessionDto
import ai.kilocode.rpc.dto.SessionListDto
import ai.kilocode.rpc.dto.SessionStatusDto
import ai.kilocode.rpc.dto.SessionVisibilityDto
import com.intellij.openapi.components.Service
import ai.kilocode.log.KiloLog
import com.intellij.openapi.project.Project
import fleet.rpc.client.durable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * Project-level frontend service for session management.
 *
 * Stateless with respect to "active session" — callers pass explicit
 * session IDs. [ai.kilocode.client.session.controller.SessionController] owns the
 * active session concept.
 */
@Service(Service.Level.PROJECT)
class KiloSessionService internal constructor(
    private val project: Project,
    private val cs: CoroutineScope,
    private val rpc: KiloSessionRpcApi?,
    private val log: KiloLog = LOG,
    private val grace: Long = ATTENTION_GRACE_MS,
) {
    /** Platform constructor — resolves RPC from the service container. */
    constructor(project: Project, cs: CoroutineScope) : this(project, cs, null)

    companion object {
        private val LOG = KiloLog.create(KiloSessionService::class.java)
        private const val ATTENTION_GRACE_MS = 400L
    }

    // Reflects the sessions from the most recent tracking [list]/[renameSession] call, which is
    // scoped to a single directory. It is NOT a per-workspace source of truth: a caller listing a
    // different directory (e.g. an Agent Manager worktree tab) overwrites it. Directory-scoped
    // callers must consume the return value of [list]/[sessionsFor], never this flow.
    private val _sessions = MutableStateFlow<List<SessionDto>>(emptyList())
    val sessions: StateFlow<List<SessionDto>> = _sessions.asStateFlow()

    // Sessions deleted this run. The backend does not always emit a status/activity clear for a
    // session left in a waiting or failed state, so a deleted question/error entry would otherwise
    // linger and keep its badge on the session list, worktree list, and tab attention dot. Pruning
    // it locally forces every derived status to re-evaluate the moment the delete resolves.
    private val removed = MutableStateFlow<Set<String>>(emptySet())

    /** Live session status map from SSE events, minus sessions deleted this run. */
    val statuses: StateFlow<Map<String, SessionStatusDto>> =
        combine(stream { statuses() }, removed) { map, gone -> map - gone }
            .stateIn(cs, SharingStarted.Eagerly, emptyMap())

    // Last snapshot published downstream, and per session the moment the attention still being held
    // back was first seen. Touched only from the single upstream collector below, so no
    // synchronisation.
    private var shown = emptyMap<String, SessionActivityDto>()
    private val since = mutableMapOf<String, Long>()

    /**
     * Live session activity map from backend global events, minus sessions deleted this run.
     *
     * A permission the client answers itself (auto-approve) still goes through a real
     * `permission.asked`/`permission.replied` pair, so every auto-approved edit would otherwise swap
     * every badge to the attention glyph and straight back. A session that newly enters an attention
     * state therefore keeps its previously published kind for [ATTENTION_GRACE_MS]; a machine-answered
     * permission resolves inside that window and is never published.
     *
     * The hold is per session, not per snapshot: every other session in the same snapshot — and every
     * clearing, RUNNING or ERROR transition — is published immediately. [since] is keyed per session
     * and survives further snapshots, so churn cannot starve a real prompt.
     */
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    val activity: StateFlow<Map<String, SessionActivityDto>> =
        combine(stream { activity() }, removed) { map, gone -> map - gone }
            .transformLatest { next ->
                // Publish what is ready now, then wait out the earliest held session and re-settle
                // the same snapshot. A newer snapshot cancels the wait, which is why [since] is kept.
                while (true) {
                    emit(settle(next))
                    val first = since.values.minOrNull() ?: return@transformLatest
                    delay((first + grace - System.currentTimeMillis()).coerceAtLeast(1))
                }
            }
            .stateIn(cs, SharingStarted.Eagerly, emptyMap())

    /**
     * The snapshot to publish for [next]: every entry as it arrived, except sessions that just
     * entered an attention state and have not held it for [grace] yet, which keep the kind they were
     * last published with (or stay absent when they had none). Records the held sessions in [since]
     * and updates [shown].
     */
    private fun settle(next: Map<String, SessionActivityDto>): Map<String, SessionActivityDto> {
        val now = System.currentTimeMillis()
        val rising = next.filterValues { waiting(it.kind) }.keys.filterTo(mutableSetOf()) { !waiting(shown[it]?.kind) }
        // The first sighting starts the clock; a later snapshot still holding the attention keeps the
        // original deadline instead of extending it.
        val held = rising.filterTo(mutableSetOf()) { now - since.getOrPut(it) { now } < grace }
        since.keys.retainAll(held)
        val settled = if (held.isEmpty()) next else buildMap {
            next.forEach { (id, dto) -> if (id in held) shown[id]?.let { put(id, it) } else put(id, dto) }
        }
        shown = settled
        return settled
    }

    private fun waiting(kind: SessionActivityKindDto?): Boolean =
        kind == SessionActivityKindDto.PERMISSION ||
            kind == SessionActivityKindDto.QUESTION ||
            kind == SessionActivityKindDto.PLAN

    /**
     * Session create/update/delete across every directory the CLI serves, including sessions
     * started in another project frame. Consumers filter by directory and must coalesce: a single
     * turn produces many `session.updated` events as the title and summary stream in.
     */
    val changes: Flow<SessionChangeDto> = stream { changes() }

    // ------ RPC helpers ------

    private suspend fun <T> call(block: suspend KiloSessionRpcApi.() -> T): T {
        val api = rpc
        return if (api != null) block(api) else durable { block(KiloSessionRpcApi.getInstance()) }
    }

    private fun <T> stream(block: suspend KiloSessionRpcApi.() -> Flow<T>): Flow<T> = flow {
        val api = rpc
        if (api != null) block(api).collect { emit(it) }
        else durable { block(KiloSessionRpcApi.getInstance()).collect { emit(it) } }
    }

    // ------ Session CRUD ------

    /** Refresh the session list from the server. */
    fun refresh(dir: String) {
        cs.launch {
            try {
                list(dir)
            } catch (e: Exception) {
                log.warn("kind=session-list dir=${ChatLogSummary.dir(dir)} failed message=${e.message}", e)
            }
        }
    }

    /**
     * Per-session activity for history and session lists. [activity] is the richer source — it also
     * carries waiting and failed sessions, and it covers sessions that are not open — but it drops
     * sessions whose directory the backend cannot resolve, so the busy statuses stay as a fallback.
     *
     * [statuses] and [activity] prune [removed] through separate collectors, so one can still carry
     * a deleted session while the other has already dropped it. Subtracting [removed] here keeps the
     * merged snapshot consistent instead of briefly badging a deleted session as running.
     */
    internal fun activitySnapshot(): Map<String, SessionActivityKind> {
        val busy = statuses.value.filterValues { it.type == "busy" }.mapValues { SessionActivityKind.RUNNING }
        return (busy + activity.value.mapValues { it.value.kind.toKind() }) - removed.value
    }

    suspend fun list(dir: String): SessionListDto {
        val result = call { list(dir) }
        _sessions.value = result.sessions
        return result
    }

    /**
     * List sessions for [dir] without touching the shared [sessions] flow. Use this for
     * directory-scoped views (e.g. Agent Manager worktree tabs) that maintain their own model, so a
     * background refresh does not clobber the primary workspace's [sessions] snapshot.
     */
    suspend fun sessionsFor(dir: String): SessionListDto = call { list(dir) }

    /** Load recent sessions for the worktree containing [dir]; sibling worktrees are excluded. */
    suspend fun recent(dir: String, limit: Int): List<SessionDto> =
        call { recent(dir, limit) }.sessions

    /** Get a single session. */
    suspend fun get(id: String, dir: String): SessionDto =
        call { get(id, dir) }

    suspend fun find(id: String, dir: String): SessionDto? =
        call { find(id, dir) }

    /** Core's scoped decision for whether this session's dollar amounts may be displayed. */
    suspend fun visibility(id: String, dir: String): SessionVisibilityDto =
        call { visibility(id, dir) }

    /** Create a new session. Caller awaits the result. */
    suspend fun create(dir: String): SessionDto {
        log.info("kind=session create=true dir=${ChatLogSummary.dir(dir)}")
        val session = call { create(dir) }
        log.info("${ChatLogSummary.sid(session.id)} kind=session create=true ok=true dir=${ChatLogSummary.dir(dir)}")
        refresh(dir)
        return session
    }

    /**
     * Fork session [id] into [dir], copying its history into a new session. With [messageId] the
     * fork truncates at that message. Caller awaits the result.
     *
     * Deliberately does not refresh the shared [sessions] flow: forking is only offered from
     * directory-scoped worktree surfaces, which keep their own model, so refreshing here would
     * replace the primary workspace's snapshot with a worktree's listing (the same hazard
     * [sessionsFor] exists for). The caller inserts the returned session itself, and the CLI's
     * `session.created` reaches every directory-scoped list through [changes].
     */
    suspend fun fork(id: String, dir: String, messageId: String? = null): SessionDto {
        log.info("${ChatLogSummary.sid(id)} kind=session fork=true message=${messageId != null} dir=${ChatLogSummary.dir(dir)}")
        val session = call { fork(id, dir, messageId) }
        log.info("${ChatLogSummary.sid(session.id)} kind=session fork=true ok=true forkedFrom=${ChatLogSummary.sid(id)}")
        return session
    }

    /** Delete a session. */
    fun delete(id: String, dir: String) {
        cs.launch {
            try {
                deleteSession(id, dir)
            } catch (e: Exception) {
                log.warn("${ChatLogSummary.sid(id)} kind=session delete=true dir=${ChatLogSummary.dir(dir)} failed message=${e.message}", e)
            }
        }
    }

    suspend fun deleteSession(id: String, dir: String) {
        log.info("${ChatLogSummary.sid(id)} kind=session delete=true dir=${ChatLogSummary.dir(dir)}")
        call { delete(id, dir) }
        log.info("${ChatLogSummary.sid(id)} kind=session delete=true ok=true dir=${ChatLogSummary.dir(dir)}")
        removed.update { it + id }
        list(dir)
    }

    suspend fun renameSession(id: String, dir: String, newTitle: String): ai.kilocode.rpc.dto.SessionDto {
        val session = call { rename(id, dir, newTitle) }
        _sessions.value = _sessions.value.map { if (it.id == id) session else it }
        return session
    }

    /** Create a public share link. Throws when the CLI refuses (no credentials, sharing disabled). */
    suspend fun shareSession(id: String, dir: String): SessionDto {
        log.info("${ChatLogSummary.sid(id)} kind=session share=true dir=${ChatLogSummary.dir(dir)}")
        val session = call { share(id, dir) }
        _sessions.value = _sessions.value.map { if (it.id == id) session else it }
        return session
    }

    /** Revoke a public share link. */
    suspend fun unshareSession(id: String, dir: String): SessionDto {
        log.info("${ChatLogSummary.sid(id)} kind=session unshare=true dir=${ChatLogSummary.dir(dir)}")
        val session = call { unshare(id, dir) }
        _sessions.value = _sessions.value.map { if (it.id == id) session else it }
        return session
    }

    suspend fun cloudSessions(dir: String, cursor: String?, limit: Int, gitUrl: String?): CloudSessionListDto =
        call { cloudSessions(dir, cursor, limit, gitUrl) }

    suspend fun importCloudSession(id: String, dir: String): SessionDto =
        call { importCloudSession(id, dir) }

    /** Register a worktree directory override for a session. */
    fun setDirectory(id: String, dir: String) {
        cs.launch {
            try {
                call { setDirectory(id, dir) }
            } catch (e: Exception) {
                log.warn("${ChatLogSummary.sid(id)} kind=session setDirectory=true dir=${ChatLogSummary.dir(dir)} failed message=${e.message}", e)
            }
        }
    }

    // ------ Chat ops (explicit session ID) ------

    suspend fun enhancePrompt(dir: String, text: String): String =
        call { enhancePrompt(dir, text) }

    /** Resolve the effective directory for a session (worktree override, hosted key, or fallback). */
    suspend fun getDirectory(id: String, fallback: String): String = call { getDirectory(id, fallback) }

    /** Send a prompt to a session. */
    suspend fun prompt(id: String, dir: String, dto: PromptDto) {
        val meta = if (log.isDebugEnabled) {
            "${ChatLogSummary.dir(dir)} ${ChatLogSummary.prompt(dto)}"
        } else {
            "kind=prompt parts=${dto.parts.size}"
        }
        log.info("${ChatLogSummary.sid(id)} $meta")
        call { prompt(id, dir, dto) }?.let { throw MessageErrorDto.Refusal(it) }
        log.info("${ChatLogSummary.sid(id)} kind=prompt ok=true")
    }

    suspend fun command(id: String, dir: String, command: String, args: String, dto: PromptDto) {
        log.info("${ChatLogSummary.sid(id)} kind=command command=$command parts=${dto.parts.size}")
        call { command(id, dir, command, args, dto) }?.let { throw MessageErrorDto.Refusal(it) }
        log.info("${ChatLogSummary.sid(id)} kind=command ok=true")
    }

    /** Abort ongoing processing for a session. */
    suspend fun abort(id: String, dir: String) {
        log.info("${ChatLogSummary.sid(id)} kind=abort ${ChatLogSummary.dir(dir)}")
        call { abort(id, dir) }
        log.info("${ChatLogSummary.sid(id)} kind=abort ok=true")
    }

    /** Summarize/compact a session. */
    suspend fun compact(id: String, dir: String, model: ModelSelectionDto) {
        call { compact(id, dir, model) }
    }

    suspend fun revert(id: String, dir: String, message: String, part: String?) {
        log.info(
            "${ChatLogSummary.sid(id)} kind=revert ${ChatLogSummary.dir(dir)} " +
                "message=$message part=${part ?: "none"}",
        )
        call { revert(id, dir, message, part) }
        log.info("${ChatLogSummary.sid(id)} kind=revert ok=true")
    }

    suspend fun deleteMessage(id: String, dir: String, message: String): Boolean =
        call { deleteMessage(id, dir, message) }

    suspend fun unrevert(id: String, dir: String) {
        call { unrevert(id, dir) }
    }

    /** Load message history for a session. */
    suspend fun messages(id: String, dir: String): List<MessageWithPartsDto> =
        call { messages(id, dir) }
            .also { log.debug { "${ChatLogSummary.sid(id)} ${ChatLogSummary.history(it)} ${ChatLogSummary.dir(dir)}" } }

    // Errors propagate so the diff editor can distinguish a real failure (retry link) from "no changes".
    suspend fun diff(id: String, dir: String): List<DiffFileDto> =
        call { diff(id, dir) }

    suspend fun diffSides(sessionId: String?, dir: String, file: DiffFileDto, messageId: String?): DiffFileDto? =
        call { diffSides(sessionId, dir, file, messageId) }

    suspend fun attachmentPart(id: String, dir: String, message: String, part: String, key: String?): PartDto? =
        call { attachmentPart(id, dir, message, part, key) }

    /** Load the shared agent board for root session [id], paging backward from [before]. */
    suspend fun sessionBoard(id: String, dir: String, before: String?, limit: Int?): SessionBoardDto =
        call { sessionBoard(id, dir, before, limit) }

    /** Clear the shared agent board for root session [id]. Null means [revision] is stale. */
    suspend fun resetSessionBoard(id: String, dir: String, revision: Int): SessionBoardDto? =
        call { resetSessionBoard(id, dir, revision) }

    /** Subscribe to streaming chat events for a session. */
    fun events(id: String, dir: String): Flow<ChatEventDto> {
        val api = rpc
        val events = if (api != null) flow {
            api.events(id, dir).collect {
                log.debug { ChatLogSummary.event(it) }
                ChatLogSummary.error(it)?.let { msg -> log.warn("${ChatLogSummary.sid(id)} route=client-events $msg") }
                emit(it)
            }
        } else flow {
            durable {
                KiloSessionRpcApi.getInstance().events(id, dir).collect {
                    log.debug { ChatLogSummary.event(it) }
                    ChatLogSummary.error(it)?.let { msg -> log.warn("${ChatLogSummary.sid(id)} route=client-events $msg") }
                    emit(it)
                }
            }
        }
        return events
            .onStart { log.info("${ChatLogSummary.sid(id)} kind=subscription route=client-events start=true dir=${ChatLogSummary.dir(dir)}") }
            .onCompletion { cause ->
                if (cause == null || cause is CancellationException) {
                    log.info("${ChatLogSummary.sid(id)} kind=subscription route=client-events stop=true cancelled=${cause is CancellationException}")
                    return@onCompletion
                }
                log.warn("${ChatLogSummary.sid(id)} kind=subscription route=client-events stop=true failed message=${cause.message}", cause)
            }
    }

    // ------ background subagents ------

    /** Observe background subagent jobs owned by root session [id]. */
    fun backgroundJobs(id: String, dir: String): Flow<List<BackgroundJobDto>> {
        val api = rpc
        val jobs = if (api != null) flow {
            api.backgroundJobs(id, dir).collect { emit(it) }
        } else flow {
            durable {
                KiloSessionRpcApi.getInstance().backgroundJobs(id, dir).collect { emit(it) }
            }
        }
        return jobs
            .onStart { log.debug { "${ChatLogSummary.sid(id)} kind=subscription route=background-jobs start=true dir=${ChatLogSummary.dir(dir)}" } }
            .onCompletion { cause ->
                if (cause == null || cause is CancellationException) {
                    log.debug { "${ChatLogSummary.sid(id)} kind=subscription route=background-jobs stop=true cancelled=${cause is CancellationException}" }
                    return@onCompletion
                }
                log.warn("${ChatLogSummary.sid(id)} kind=subscription route=background-jobs stop=true failed message=${cause.message}", cause)
            }
    }

    /** Cancel one background subagent job and its child session tree. */
    suspend fun cancelBackgroundJob(id: String, dir: String): Boolean =
        call { cancelBackgroundJob(id, dir) }

    /** Continue one foreground subagent job in the background. Returns false when the CLI's background-subagent kill switch is off. */
    suspend fun promoteBackgroundJob(id: String, dir: String): Boolean =
        call { promoteBackgroundJob(id, dir) }

    // ------ permission / question resolution ------

    /** Reply to a pending permission request. */
    suspend fun replyPermission(requestId: String, dir: String, reply: PermissionReplyDto) {
        check(call { replyPermission(requestId, dir, reply) }) { KiloBundle.message("session.permission.refused") }
    }

    /** Save always-rules for a pending permission request. */
    suspend fun savePermissionRules(requestId: String, dir: String, rules: PermissionAlwaysRulesDto) {
        check(call { savePermissionRules(requestId, dir, rules) }) { KiloBundle.message("session.permission.refused") }
    }

    /** Reply to a pending question with user answers. */
    suspend fun replyQuestion(requestId: String, dir: String, answers: QuestionReplyDto) {
        call { replyQuestion(requestId, dir, answers) }
    }

    /** Reject a pending question. */
    suspend fun rejectQuestion(requestId: String, dir: String) {
        call { rejectQuestion(requestId, dir) }
    }

    /** List pending permissions (caller filters by session ID). */
    suspend fun pendingPermissions(dir: String): List<PermissionRequestDto> =
        call { pendingPermissions(dir) }

    /** List pending questions (caller filters by session ID). */
    suspend fun pendingQuestions(dir: String): List<QuestionRequestDto> =
        call { pendingQuestions(dir) }
}
