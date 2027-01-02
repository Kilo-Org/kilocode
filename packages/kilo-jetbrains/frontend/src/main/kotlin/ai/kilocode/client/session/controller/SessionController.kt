package ai.kilocode.client.session.controller

import ai.kilocode.client.KiloNotifications
import ai.kilocode.client.agentManager.hosted.hostedMessageID
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.HostedReadiness
import ai.kilocode.client.app.KiloSessionService
import ai.kilocode.client.app.Workspace
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.background.BackgroundAgents
import ai.kilocode.client.session.model.AgentItem
import ai.kilocode.client.session.model.ModelLimitItem
import ai.kilocode.client.session.model.ModelItem
import ai.kilocode.client.session.model.SessionModel
import ai.kilocode.client.session.model.SessionModelEvent
import ai.kilocode.client.session.model.SessionState
import ai.kilocode.client.session.model.Permission
import ai.kilocode.client.session.model.PermissionFileDiff
import ai.kilocode.client.session.model.PermissionMeta
import ai.kilocode.client.session.model.PermissionRuleCandidate
import ai.kilocode.client.session.model.PermissionRuleDecision
import ai.kilocode.client.session.model.PermissionRequestState
import ai.kilocode.client.session.model.Question
import ai.kilocode.client.session.model.QuestionItem
import ai.kilocode.client.session.model.QuestionOption
import ai.kilocode.client.session.model.QuestionRequestState
import ai.kilocode.client.session.model.Reasoning
import ai.kilocode.client.session.ui.mode.agentTitle
import ai.kilocode.client.session.model.ToolCallRef
import ai.kilocode.client.session.model.Text
import ai.kilocode.client.session.model.Outcome
import ai.kilocode.client.session.model.TurnOutcome
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.session.SessionRef
import ai.kilocode.client.telemetry.Telemetry
import ai.kilocode.client.settings.profile.accountErrorToken
import ai.kilocode.client.settings.base.problem
import ai.kilocode.client.util.UiTimer
import ai.kilocode.client.util.UiTimerSource
import ai.kilocode.client.util.UiTimers
import ai.kilocode.client.util.edtLater as edt
import ai.kilocode.rpc.dto.AgentsDto
import ai.kilocode.rpc.dto.BackgroundJobDto
import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.ConfigWarningDto
import ai.kilocode.rpc.dto.EditorContextDto
import ai.kilocode.rpc.dto.PartDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.KiloCliExit
import ai.kilocode.rpc.dto.KiloWorkspaceStatusDto
import ai.kilocode.rpc.dto.LoadErrorDto
import ai.kilocode.rpc.dto.MessageDto
import ai.kilocode.rpc.dto.MessageErrorDto
import ai.kilocode.rpc.dto.MessageTimeDto
import ai.kilocode.rpc.dto.HostedSystemEventDto
import ai.kilocode.rpc.dto.MessageWithPartsDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.ProfileStatusDto
import ai.kilocode.rpc.dto.PermissionAlwaysRulesDto
import ai.kilocode.rpc.dto.PermissionReplyDto
import ai.kilocode.rpc.dto.PermissionRequestDto
import ai.kilocode.rpc.dto.PermissionRuleDecisionDto
import ai.kilocode.rpc.dto.PromptDto
import ai.kilocode.rpc.dto.PromptPartDto
import ai.kilocode.rpc.dto.ProvidersDto
import ai.kilocode.rpc.dto.QuestionReplyDto
import ai.kilocode.rpc.dto.QuestionRequestDto
import ai.kilocode.rpc.dto.SessionActivityDto
import ai.kilocode.rpc.dto.SessionActivityKindDto
import ai.kilocode.rpc.dto.SessionDto
import ai.kilocode.rpc.dto.SessionStatusDto
import ai.kilocode.rpc.dto.SessionVisibilityDto
import ai.kilocode.rpc.dto.SessionVisibilityStatusDto
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionPlaces
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.actionSystem.IdeActions
import ai.kilocode.log.ChatLogSummary
import ai.kilocode.log.KiloLog
import com.intellij.openapi.util.Disposer
import com.intellij.util.concurrency.annotations.RequiresEdt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch
import java.awt.Component
import java.nio.file.Path

/**
 * Session lifecycle orchestrator for a single session.
 *
 * Accepts an optional [ref] — if non-null, loads that session immediately.
 * If null, lazily creates a session on the first [prompt] call. This ensures
 * event subscription happens before the prompt is sent, eliminating races.
 *
 * Owns [SessionModel] — the single source of truth for session content and
 * state. UIs observe model changes via [SessionModelEvent] on [model].
 * Lifecycle events (app/workspace state, view switching) are published
 * via [SessionControllerEvent] to registered listeners.
 */
class SessionController(
  parent: Disposable,
  ref: SessionRef? = null,
  private val sessions: KiloSessionService,
  private val workspace: Workspace,
  private val app: KiloAppService,
  private val cs: CoroutineScope,
  private val comp: Component? = null,
  private val flushMs: Long = EVENT_FLUSH_MS,
  private val condense: Boolean = true,
  private val displayMs: Long = DISPLAY_DELAY_MS,
  private val revertTimeoutMs: Long = REVERT_TIMEOUT_MS,
  private val open: (SessionRef) -> Unit = {},
  private val beforeUpdate: () -> Boolean = { false },
  private val afterUpdate: (Boolean) -> Unit = {},
  private val loaded: (Boolean) -> Unit = {},
  private val openProfileAction: () -> Unit = {},
  // Hosted surfaces start blank and create their Cloud session from the first prompt. The flag
  // applies before any ref exists; [create] owns the Cloud start call and null means local create.
  private val hosted: Boolean = false,
  private val create: (suspend (PromptDto) -> SessionRef?)? = null,
  private val created: (SessionRef) -> Unit = {},
  private val telemetry: (String, Map<String, String>) -> Unit = { event, props -> Telemetry.send(event, props) },
  private val notify: (String, String) -> Unit = { title, body -> KiloNotifications.error(title, body) },
  private val notifyInfo: (String, String) -> Unit = { title, body -> KiloNotifications.info(title, body) },
  private val notifyAction: (String, String?, String, () -> Unit) -> Unit = { title, body, label, action ->
    KiloNotifications.warning(title, body, label, action)
  },
  private val timers: UiTimerSource = UiTimers,
  private val log: KiloLog = LOG,
) : Disposable {

    private data class OrganizationTarget(val org: String?)
    /**
     * An answer that asked the CLI for a new session: [session] asked and [question] is the answered request.
     * [time] is the local clock, used only for the handoff window. [since] is the asking session's newest
     * positive CLI timestamp, the anchor for the "created after the answer" check, and is null when the CLI
     * has stamped that session with nothing usable: the creation check is then skipped and only the
     * directory, root, not-the-asking-session and child gates remain. No client clock is ever compared with
     * a CLI one, so a client and a backend on different hosts are never compared.
     */
    private data class Followup(val dir: String, val time: Long, val session: String?, val question: String, val since: Double?)
    /** [submitted] is the message the create call itself delivered; every other dispatch still sends. */
    private data class Created(val id: String, val submitted: String? = null)
    private data class Pref(val agent: String?, val model: String?, val variants: List<String>, val variant: String?, val reset: Boolean)
    private data class RevertOp(val key: Long)
    private data class Dispatch(
        val kind: String,
        val source: String,
        val text: String,
        val props: Map<String, String>,
        val start: String,
        val exists: Boolean,
    )

    companion object {
        private val LOG = KiloLog.create(SessionController::class.java)
        internal const val RECENT_LIMIT = 5
        internal const val DISPLAY_DELAY_MS = 1_000L
        internal const val REVERT_TIMEOUT_MS = 30_000L
        internal const val HOSTED_UNKNOWN_GRACE_MS = 2_000L
        /** Retryable history failures deferred while the sandbox boots before the error card shows. */
        internal const val HOSTED_DEFERRAL_LIMIT = 15
        private const val FOLLOWUP_TTL_MS = 30_000L
        private const val FOLLOWUP_NEW_SESSION = "Start new session"
    }

    init {
        Disposer.register(parent, this)
    }

    val model = SessionModel()

    private val listeners = mutableListOf<SessionControllerListener>()
    private var ref: SessionRef? = ref
    private val sid: String? get() = (ref as? SessionRef.Local)?.id ?: (ref as? SessionRef.Hosted)?.id
    // Hosted behavior must apply to a blank hosted panel before its Cloud session exists.
    private val isHosted: Boolean get() = hosted || ref is SessionRef.Hosted
    private val directory: String get() = (ref as? SessionRef.Hosted)?.workspaceKey ?: workspace.directory
    private val updates = SessionUpdateQueue(
      parent,
      cs,
      comp,
      flushMs,
      ::handle,
      condense,
      ref != null,
      ::handleHidden,
    ) { sid ?: ref?.key ?: "pending" }

    private var disposed = false
    private var enhancement = 0L
    private val enhancements = mutableMapOf<Long, (Result<String>) -> Unit>()
    private var partType: String? = null
    private var tool: String? = null
    private var eventJob: Job? = null
    private var backgroundJobsJob: Job? = null
    private var backgroundJobsRaw: List<BackgroundJobDto> = emptyList()
    private var drainJob: Job? = null
    private var revertJob: Job? = null
    private var revertOp: RevertOp? = null
    private var revertSeq = 0L
    private var revertWatchdog: UiTimer? = null
    // While a revert is in flight, turn/status transitions are deferred here instead of dropped,
    // then reconciled when the operation releases so an underlying server turn is not lost.
    private var revertDeferred: SessionState? = null
    private var creating: CompletableDeferred<Created?>? = null
    private var initial: PromptDto? = null
    private val pending = LinkedHashMap<String, Permission>()
    private val childJobs: MutableMap<String, Job> = mutableMapOf()
    private val childIds: MutableSet<String> = mutableSetOf()
    private val childParts: MutableMap<PartKey, String> = mutableMapOf()
    private var sessionLoadState: SessionLoadState = SessionLoadState.Idle
    private var hostedToken: SessionLoadState.Loading? = null
    private var hostedStarted = false
    private var hostedRetryToken: SessionLoadState.Loading? = null
    private var lastReadiness = HostedReadiness.Unknown
    private var hostedDeferrals = 0
    private var hostedFallback: UiTimer? = null
    // The app-readiness observed on the previous AppChanged tick. Recovery requires both a later
    // non-READY -> READY edge and a READY observed before that edge: restored tabs commonly see
    // DISCONNECTED -> READY on their initial connection, which history recovery already covers.
    private var lastAppStatus: KiloAppStatusDto? = null
    private var seenReady = false
    private var lastScope: Pair<String?, String?>? = null
    private var seenScope = false
    // Whether a READY workspace has been seen, and the previous workspace status. A later
    // non-READY -> READY edge means the CLI reconnected, so recents that failed or went stale during
    // the gap must be refetched even though they already reached a terminal state.
    private var seenWorkspaceReady = false
    private var lastWorkspaceStatus: KiloWorkspaceStatusDto? = null
    // Bumped whenever a live prompt event or local resolution is handled. recoverPending snapshots
    // this before its suspending REST calls and discards the result if it changed before the EDT
    // commit, so a stale reconnect snapshot cannot overwrite or resurrect a fresher prompt state.
    private var promptRevision = 0L
    private var reconnectRecoveryJob: Job? = null
    // Convergence recoveries (activity mismatch, stuck-busy watchdog), separate from the reconnect
    // path above so a reconnect pass is never cancelled by a routine convergence probe.
    private var promptRecoveryJob: Job? = null
    // The last (activity kind, promptRevision) an activity-mismatch probe was started for, so the
    // same unchanged signal cannot refetch repeatedly.
    private var activityProbe: Pair<SessionActivityKindDto, Long>? = null
    private var recentsState: RecentsState = RecentsState.Idle
    private var recentsSnapshot: List<SessionDto> = emptyList()
    private var viewState: SessionControllerEvent.ViewChanged? = null
    private var connectionState: SessionControllerEvent.ConnectionChanged? = null
    private var connectionTargetState: SessionControllerEvent.ConnectionChanged? = null
    private val connectionDelay = DelayedState(displayMs, timers)
    private var acctState: SessionControllerEvent.AccountOverlayChanged =
        SessionControllerEvent.AccountOverlayChanged.Hide
    private var acctAllowed = false
    private var lastProfile: ProfileDto? = null
    private var target: OrganizationTarget? = null
    private var loginRetry: PromptDto? = null

    /** A rejected login whose account is still held; cleared once that account reads signed out. */
    private var stale = false
    private var followup: Followup? = null
    private var agentTime: Double? = null
    private var prefModel: String? = null
    private var prefAgent: String? = null
    private var prefOverride = false
    private var prefVariantKey: String? = null
    private var prefVariant: String? = null
    private var modelTime: Double? = null
    // A Stop this UI asked for, so the abort it produces reads as "Stopped" rather than a failure.
    // Reset on every turn open: the flag describes one cancellation, not the session.
    private var stopRequested = false
    // Why the CLI cancelled the current turn, when it told us. Races the abort it explains, so the
    // reason may land before or after the error and both orders have to end up in the same place.
    private var cancelReason: String? = null
    private val snapshots = mutableMapOf<PartKey, String>()
    private var replay: MutableList<ChatEventDto>? = null
    private var epoch = 0L
    private var hydration: Job? = null
    // Latest visibility decision fetch; older responses and timers are dropped by sequence.
    private var visibilitySeq = 0L
    private var visibilityTimer: UiTimer? = null

    val ready: Boolean get() = model.isReady()
    val automatic: Boolean get() = workspace.state.value.automatic(app.state.value)
    val autoApprove: Boolean get() = automatic && KiloPluginSettings.getAutoApprove()
    val restriction: String?
        get() {
            val policy = workspace.state.value.policy
            val global = app.state.value.policy
            return policy.problem() ?: global.problem() ?: when {
                policy.disableAutoApprove || global.disableAutoApprove -> KiloBundle.message("policy.automatic")
                !policy.unrestricted || !global.unrestricted -> KiloBundle.message("policy.unrestricted")
                else -> null
            }
        }
    internal val blank: Boolean get() = ref == null && model.isEmpty() && !model.showSession
    internal val id: String? get() = sid
    internal val sessionDirectory: String get() = model.session?.directory ?: (ref as? SessionRef.Local)?.session?.directory ?: directory
    internal val refKey: String? get() = ref?.key
    internal val refType: SessionRef.Type? get() = ref?.type
    internal fun recents(): List<SessionDto> = recentsSnapshot

    fun openSession(session: SessionDto) {
        assertEdt()
        open(SessionRef.Local(session))
    }

    fun openSession(ref: SessionRef) {
        assertEdt()
        open(ref)
    }

    fun addListener(parent: Disposable, listener: SessionControllerListener) {
        if (disposed) return
        listeners.add(listener)
        Disposer.register(parent) { listeners.remove(listener) }
        replay(listener)
    }

    internal fun snapshotState(): ControllerStateSnapshot {
        assertEdt()
        return ControllerStateSnapshot(
            showSession = model.showSession,
            viewState = viewState,
            connectionState = connectionState,
            connectionTargetState = connectionTargetState,
            refKey = ref?.key,
            refType = ref?.type?.name,
            sessionLoadState = sessionLoadState.toString(),
            recentsState = recentsState.toString(),
        )
    }

    internal fun flushEvents() {
        assertEdt()
        if (disposed) return
        updates.requestFlush(true)
    }

    fun enhancePrompt(text: String, complete: (Result<String>) -> Unit) {
        assertEdt()
        if (disposed) {
            complete(Result.failure(CancellationException("Session controller disposed")))
            return
        }
        val id = ++enhancement
        enhancements[id] = complete
        capture("Prompt Enhance Clicked", mapOf("textLength" to bucket(text)))
        cs.launch {
            val result = try {
                Result.success(sessions.enhancePrompt(directory, text))
            } catch (e: CancellationException) {
                Result.failure(e)
            } catch (e: Exception) {
                Result.failure(e)
            }
            edt {
                val callback = enhancements.remove(id) ?: return@edt
                result.onSuccess {
                    capture("Prompt Enhanced", mapOf("textLength" to bucket(text)))
                }.onFailure { e ->
                    if (e !is CancellationException) {
                        capture("Session Error", mapOf("context" to "enhance-prompt", "errorClass" to e::class.java.name))
                    }
                }
                callback(result)
            }
        }
    }

    /** Display the prompt already submitted by Cloud workspace/session creation without resending it. */
    @RequiresEdt
    fun seedHostedPrompt(prompt: PromptDto) {
        if (ref !is SessionRef.Hosted) return
        val id = prompt.messageID ?: return
        if (model.message(id) != null) return
        initial = prompt
        addOptimistic(prompt)
        showSession()
    }

    @RequiresEdt
    private fun restoreInitial() {
        val prompt = initial ?: return
        val id = prompt.messageID ?: return
        if (model.message(id) == null) addOptimistic(prompt)
        else if (!model.isOptimistic(id)) initial = null
    }

    // Keep the durable handoff's correlation optional for ordinary prompt callers.
    @Suppress("LongParameterList")
    fun prompt(
        text: String,
        files: List<PromptPartDto> = emptyList(),
        editorContext: EditorContextDto? = null,
        select: PromptSelection? = null,
        injectedTitle: String? = null,
        messageID: String? = null,
    ) {
        assertEdt()
        val start = sid ?: ref?.key ?: "pending"
        val exists = sid != null
        val hosted = isHosted
        val messageID = messageID ?: if (hosted) hostedMessageID() else null
        val dto = promptDto(text, files, editorContext, select, injectedTitle).let {
            if (messageID != null) it.copy(messageID = messageID) else it
        }
        val props = promptProps(files)
        LOG.debug { "${ChatLogSummary.sid(start)} ${ChatLogSummary.prompt(dto)} ${ChatLogSummary.dir(directory)}" }
        dispatch(Dispatch("prompt", "user", text, props, start, exists), if (hosted) dto else null) { id ->
            sessions.prompt(id, directory, dto)
        }
    }

    fun command(
        command: String,
        args: String,
        files: List<PromptPartDto> = emptyList(),
        select: PromptSelection? = null,
        messageID: String? = null,
    ) {
        assertEdt()
        if (hosted && ref == null) {
            notifyInfo(
                KiloBundle.message("hosted.workspace.session.untitled"),
                KiloBundle.message("hosted.workspace.dialog.prompt.required"),
            )
            return
        }
        val start = sid ?: ref?.key ?: "pending"
        val exists = sid != null
        val dto = promptDto("", files, select = select).copy(messageID = messageID)
        val props = promptProps(files)
        LOG.debug { "${ChatLogSummary.sid(start)} kind=command command=$command args=${args.length} ${ChatLogSummary.dir(directory)}" }
        dispatch(Dispatch("command", "command", args, props, start, exists)) { id ->
            sessions.command(id, directory, command, args, dto)
        }
    }

    private fun dispatch(data: Dispatch, optimistic: PromptDto? = null, send: suspend (String) -> Unit) {
        assertEdt()
        if (revertOp != null) return
        if (isHosted) promptRevision++
        // New work, so the previous cancellation is settled. Turn open clears this too, but a send that
        // never reaches a turn would otherwise leave a stale Stop suppressing the next explanation.
        stopRequested = false
        cancelReason = null
        val props = data.props + if (data.kind == "command") slashProps() else emptyMap()
        capture("Conversation Send Clicked", sessionProps(sid ?: ref?.key) + mapOf(
            "source" to data.source,
            "hasExistingSession" to data.exists.toString(),
            "textLength" to bucket(data.text),
        ) + props)
        showSession()
        optimistic?.let(::addOptimistic)
        val pending = sid?.let { CompletableDeferred(Created(it)) } ?: session(optimistic)
        cs.launch {
            try {
                val created = pending.await() ?: return@launch
                // A dispatch that joined an in-flight hosted create still owns its own prompt; only
                // the message the start call carried is already on the server.
                if (created.submitted == null || created.submitted != optimistic?.messageID) send(created.id)
                capture("Conversation Message", sessionProps(created.id) + mapOf("source" to data.source, "hasExistingSession" to data.exists.toString()) + props)
                LOG.debug { "${ChatLogSummary.sid(created.id)} kind=${data.kind} dispatched=true" }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                capture("Session Error", sessionProps(sid ?: ref?.key ?: data.start) + mapOf("context" to data.kind, "errorClass" to e::class.java.name))
                LOG.warn("${ChatLogSummary.sid(sid ?: ref?.key ?: data.start)} kind=${data.kind} dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
                edt {
                    if (disposed) return@edt
                    updateModel {
                        optimistic?.messageID?.let(model::removeOptimistic)
                        model.setState(e.promptError())
                    }
                }
            }
        }
    }

    private fun Exception.promptError() = SessionState.Error(
        message ?: KiloBundle.message("session.error.prompt"),
        policy = this is MessageErrorDto.Refusal && error.policy,
    )

    private fun addOptimistic(prompt: PromptDto) {
        val id = prompt.messageID ?: return
        val sessionID = sid.orEmpty()
        val dto = MessageDto(
            id = id,
            sessionID = sessionID,
            role = "user",
            time = MessageTimeDto(System.currentTimeMillis().toDouble()),
            agent = prompt.agent,
            providerID = prompt.providerID,
            modelID = prompt.modelID,
        )
        val parts = prompt.parts.mapIndexedNotNull { index, part ->
            val text = part.text
            if (part.type != "text" || text == null) null else PartDto(
                id = "prt_optimistic_${id}_$index",
                sessionID = sessionID,
                messageID = id,
                type = "text",
                text = text,
            )
        }
        model.addOptimisticUser(dto, parts)
    }

    private fun session(prompt: PromptDto?): CompletableDeferred<Created?> {
        assertEdt()
        val pending = creating
        if (pending != null) return pending
        val next = CompletableDeferred<Created?>()
        creating = next
        cs.launch {
            try {
                next.complete(createSession(prompt))
            } catch (e: Exception) {
                next.completeExceptionally(e)
            } finally {
                edt {
                    if (creating === next) creating = null
                }
            }
        }
        return next
    }

    private suspend fun createSession(prompt: PromptDto?): Created? {
        if (isHosted) {
            val starter = create ?: throw IllegalStateException(KiloBundle.message("hosted.workspace.session.failed"))
            val request = prompt ?: throw IllegalStateException(KiloBundle.message("hosted.workspace.session.failed"))
            // The manager contract has no local fallback: a hosted surface without a Cloud start is a bug.
            val hosted = starter(request) ?: throw IllegalStateException(KiloBundle.message("hosted.workspace.session.failed"))
            runEdt {
                if (disposed) return@runEdt
                ref = hosted
                // The Cloud start call already submitted this prompt; keep it visible across the
                // subscription's replay without sending it twice.
                initial = prompt
                hostedStarted = true
                updateModel { model.setHostedTitle((hosted as? SessionRef.Hosted)?.title) }
                showSession()
                refreshVisibility()
            }
            if (disposed) return null
            runEdt {
                if (disposed) return@runEdt
                subscribeEvents()
                created(hosted)
            }
            LOG.info("${ChatLogSummary.sid(hosted.id)} kind=session hosted=true created=true")
            return Created(hosted.id, submitted = prompt.messageID)
        }
        val session = sessions.create(directory)
        runEdt {
            if (disposed) return@runEdt
            ref = SessionRef.Local(session)
            setRecentSessionsState(RecentsState.Idle)
            updateModel {
                model.setSession(session)
            }
            refreshVisibility()
        }
        if (disposed) return null
        val meta = if (LOG.isDebugEnabled) ChatLogSummary.dir(directory) else "kind=session"
        LOG.info("${ChatLogSummary.sid(session.id)} kind=session $meta created=true")
        capture("Task Created", sessionProps(session.id) + mapOf("source" to "jetbrains"))
        runEdt {
            if (disposed) return@runEdt
            subscribeEvents()
            created(SessionRef.Local(session))
        }
        return Created(session.id)
    }

    fun abort() {
        assertEdt()
        LOG.debug { "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=abort" }
        if (revertOp != null) {
            cancelRevert()
            return
        }
        val id = sid ?: return
        stopRequested = true
        updateModel { (childIds + id).forEach(::purgePending) }
        capture("Session Stop Clicked", sessionProps(id))
        cs.launch {
            try {
                sessions.abort(id, directory)
                capture("Session Stopped", sessionProps(id))
                LOG.debug { "${ChatLogSummary.sid(id)} kind=abort ok=true" }
            } catch (e: Exception) {
                capture("Session Error", sessionProps(id) + mapOf("context" to "abort", "errorClass" to e::class.java.name))
                LOG.warn("${ChatLogSummary.sid(id)} kind=abort dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
            }
        }
    }

    @RequiresEdt
    fun setAutoApprove(value: Boolean) {
        assertEdt()
        if (!automatic) return
        KiloPluginSettings.setAutoApprove(value)
        capture("Auto Approve Toggled", mapOf("enabled" to value.toString()))
        if (!value) {
            drainJob?.cancel()
            drainJob = null
            return
        }
        val current = model.state
        // Reconcile ordinary requests from Core, but keep human-only cards even if the drain fails.
        pending.entries.removeIf { !it.value.manual }
        val skip = if (current is SessionState.AwaitingPermission) {
            approve(current.permission)
            setOf(current.permission.id)
        } else {
            emptySet()
        }
        drainAutoApprove(skip)
    }

    /**
     * Turns the session's public share link on or off.
     *
     * [done] runs on the EDT with the new URL when sharing succeeded, a null URL when unsharing
     * succeeded, and a non-null error otherwise. The CLI maps every refusal (no Kilo credentials,
     * `share` disabled by config) to a bare HTTP 500, so the error cannot be classified here.
     */
    fun setShare(on: Boolean, done: (String?, Throwable?) -> Unit) {
        assertEdt()
        val id = sid ?: return
        val dir = sessionDirectory
        cs.launch {
            try {
                val session = if (on) sessions.shareSession(id, dir) else sessions.unshareSession(id, dir)
                capture("Session Share Changed", sessionProps(id) + mapOf("shared" to on.toString()))
                LOG.info("${ChatLogSummary.sid(id)} kind=share on=$on ok=true")
                edt {
                    if (disposed) return@edt
                    model.setSession(session)
                    done(session.share?.url, null)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                capture("Session Error", sessionProps(id) + mapOf("context" to "share", "errorClass" to e::class.java.name))
                LOG.warn("${ChatLogSummary.sid(id)} kind=share on=$on dir=${ChatLogSummary.dir(dir)} failed message=${e.message}", e)
                edt {
                    if (disposed) return@edt
                    done(null, e)
                }
            }
        }
    }

    fun compact() {
        assertEdt()
        val id = sid ?: return
        if (revertOp != null || model.state.isBusy()) return
        if (model.isEmpty()) return
        val parsed = model.model?.let(::parseModel) ?: return
        val sel = ModelSelectionDto(parsed.first, parsed.second)
        LOG.debug { "${ChatLogSummary.sid(id)} kind=compact model=${sel.providerID}/${sel.modelID}" }
        cs.launch {
            try {
                sessions.compact(id, directory, sel)
                capture("Context Condensed", sessionProps(id) + mapOf("provider" to sel.providerID, "modelId" to sel.modelID))
                LOG.debug { "${ChatLogSummary.sid(id)} kind=compact ok=true" }
            } catch (e: Exception) {
                capture("Session Error", sessionProps(id) + mapOf("context" to "compact", "errorClass" to e::class.java.name))
                LOG.warn("${ChatLogSummary.sid(id)} kind=compact dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
                edt {
                    updateModel {
                        model.setState(SessionState.Error(e.message ?: KiloBundle.message("session.error.compact")))
                    }
                }
            }
        }
    }

    fun revert(message: String, part: String? = null) {
        assertEdt()
        val id = sid
        if (id == null) {
            LOG.info(
                "${ChatLogSummary.sid(ref?.key ?: "pending")} kind=revert ignored=no-session " +
                    "message=$message part=${part ?: "none"}",
            )
            return
        }
        val state = model.state
        if (revertOp != null) return
        val busy = state.isBusy()
        LOG.info(
            "${ChatLogSummary.sid(id)} kind=revert clicked=true message=$message " +
                "part=${part ?: "none"} busy=$busy",
        )
        val op = beginReverting(
            KiloBundle.message("session.status.rollingback"),
            SessionState.Reverting.Kind.ROLLBACK,
            message,
        ) ?: return
        // Marked here rather than beside the abort below: the abort's error event can arrive before a
        // hop back onto the EDT would, and an unmarked abort reads as a cancellation we did not ask for.
        if (busy) stopRequested = true
        revertJob = cs.launch {
            try {
                if (busy) {
                    LOG.info("${ChatLogSummary.sid(id)} kind=revert abort=true reason=busy")
                    sessions.abort(id, directory)
                    LOG.info("${ChatLogSummary.sid(id)} kind=revert abort=true ok=true")
                }
                sessions.revert(id, directory, message, part)
                capture("Session Rollback", sessionProps(id))
                synchronizeFromDisk(id, "revert")
                LOG.info("${ChatLogSummary.sid(id)} kind=revert ok=true")
                edt { clearReverting(op) }
            } catch (e: CancellationException) {
                edt { cancelReverting(op) }
            } catch (e: Exception) {
                capture("Session Error", sessionProps(id) + mapOf("context" to "revert", "errorClass" to e::class.java.name))
                LOG.warn("${ChatLogSummary.sid(id)} kind=revert dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
                edt { failReverting(op, e) }
            }
        }
    }

    /**
     * Continues a failed turn: re-runs the loop for the last user message, changing nothing else.
     *
     * The prompt reuses the original user message id and sends no parts, so the CLI rewrites that one
     * message in place and starts a fresh assistant message under it. Consequences that matter:
     * - no message is appended, so no synthetic "continue" turn shows up in the chat, and an empty part
     *   list leaves the original prompt text in place — the CLI only writes the parts it is given;
     * - the model, agent, and effort currently picked are what the continued turn runs with (see
     *   [retryPromptCurrent]), so switching model and pressing Retry switches model;
     * - the failed assistant message stays as history. The CLI removes it itself when it produced
     *   nothing but turn scaffolding (`KiloSessionPrompt.recoverFailedAssistant`), and keeps it when it
     *   emitted text or ran tools — that record is what explains file changes still on disk.
     *
     * Deliberately no revert: a revert without a partID widens server-side to the *preceding user
     * message*, and `SessionRevert.cleanup` then drops that message and everything after it on the next
     * prompt. When the failure hit a session's first turn, that erased the whole transcript and left the
     * replay with an empty prompt. Continuing gives up the workspace restore the revert used to do, which
     * is the right trade: rolling a whole run's edits back behind a Retry button is both surprising and
     * unrecoverable once cleanup clears the revert marker.
     */
    fun retry() {
        assertEdt()
        val id = sid ?: return
        val target = retryTarget() ?: return
        LOG.info("${ChatLogSummary.sid(id)} kind=retry clicked=true message=${target.assistant ?: "none"}")
        capture(
            "Session Retry",
            sessionProps(id) + mapOf("tail" to if (target.assistant != null) "assistant" else "user"),
        )
        // Hand off to the running turn before the RPC resolves. SessionOutcomeView is bound to the
        // session state, so this is also what dismisses the error card, and a busy state is what stops a
        // second click from reaching retryTarget.
        model.setState(SessionState.Busy(KiloBundle.message("session.status.considering")))
        cs.launch {
            try {
                sessions.prompt(id, directory, target.prompt)
                LOG.info("${ChatLogSummary.sid(id)} kind=retry ok=true")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                capture("Session Error", sessionProps(id) + mapOf("context" to "retry", "errorClass" to e::class.java.name))
                LOG.warn("${ChatLogSummary.sid(id)} kind=retry dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
                edt {
                    if (disposed) return@edt
                    model.setState(e.promptError())
                }
            }
        }
    }

    /** Whether a failed Cloud preparation can be retried by replaying the last user prompt. */
    @RequiresEdt
    fun canRetryPreparation(failure: HostedSystemEventDto? = null): Boolean {
        if (ref !is SessionRef.Hosted || sid == null || revertOp != null) return false
        val state = model.state
        val latest = model.messages().lastOrNull { it.info.role == "user" }?.info
        if (failure != null) {
            if (failure.sessionID != sid || !state.showsPreparation(failure, latest)) return false
        } else if (state.isBusy() || state is SessionState.LoginRequired) return false
        return preparationPrompt() != null
    }

    /** Whether the current failed Cloud prompt can be sent again with a fresh message identity. */
    @RequiresEdt
    fun canRetryTerminal(): Boolean {
        if (ref !is SessionRef.Hosted || sid == null || revertOp != null) return false
        val tail = model.messages().lastOrNull() ?: return false
        return tail.info.role == "user" && tail.terminal?.status == "failed" && canRetryPreparation()
    }

    @RequiresEdt
    fun retryTerminal() {
        assertEdt()
        if (!canRetryTerminal()) return
        val prompt = preparationPrompt() ?: return
        resend(prompt, KiloBundle.message("session.status.considering"), "message")
    }

    /**
     * Retry Cloud workspace preparation. Cloud retries preparation when a prompt is submitted, so
     * replay the last user text with a fresh canonical message ID. The optimistic prompt is dropped
     * first; a prompt already returned by Cloud stays in the transcript.
     */
    fun retryPreparation(failure: HostedSystemEventDto? = null) {
        assertEdt()
        if (!canRetryPreparation(failure)) return
        val prompt = preparationPrompt() ?: return
        resend(prompt, KiloBundle.message("hosted.workspace.preparation.retrying"), "preparation")
    }

    private fun resend(prompt: PromptDto, status: String, kind: String) {
        val id = sid ?: return
        promptRevision++
        initial = null
        val tail = model.messages().lastOrNull { it.info.role == "user" }
        val tailOptimistic = tail?.let { model.isOptimistic(it.info.id) } == true
        tail?.let { model.removeOptimistic(it.info.id) }
        addOptimistic(prompt)
        LOG.info("${ChatLogSummary.sid(id)} kind=retry hosted=$kind")
        model.setState(SessionState.Busy(status))
        cs.launch {
            try {
                sessions.prompt(id, directory, prompt)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                LOG.warn("${ChatLogSummary.sid(id)} kind=retry hosted=$kind failed message=${e.message}", e)
                edt {
                    if (disposed) return@edt
                    // Keep the replacement prompt when the removed tail was optimistic. Otherwise
                    // the failed retry would erase the only user text and disable further retries.
                    if (!tailOptimistic) prompt.messageID?.let(model::removeOptimistic)
                    model.setState(e.promptError())
                }
            }
        }
    }

    private fun preparationPrompt(): PromptDto? {
        val msg = model.messages().lastOrNull { it.info.role == "user" } ?: return null
        val parts = msg.parts.values.filterIsInstance<Text>().mapNotNull { text ->
            text.content.toString().takeIf { it.isNotBlank() }?.let { PromptPartDto(type = "text", text = it) }
        }
        if (parts.isEmpty()) return null
        return PromptDto(
            parts = parts,
            messageID = hostedMessageID(),
            providerID = msg.info.providerID,
            modelID = msg.info.modelID,
            agent = msg.info.agent,
        )
    }

    /** Whether the error card should offer Retry. Gates the action so it is never painted as a no-op. */
    @RequiresEdt
    fun canRetry(): Boolean = retryTarget() != null

    /** Retry a failed history load without replaying the last prompt. */
    @RequiresEdt
    fun canRetryLoad(): Boolean =
        (model.state as? SessionState.Error)?.retryable == true && sid != null && !disposed

    @RequiresEdt
    fun retryLoad() {
        assertEdt()
        if (!canRetryLoad()) return
        val token = SessionLoadState.Loading()
        startSessionLoading(token)
        loadSession(token)
    }

    /** Only an explicit upstream 5xx or the live-runtime code is a booting sandbox; anything else is real. */
    private fun retryableHosted(e: Exception): Boolean {
        val raw = e.message.orEmpty()
        val status = Regex("""HTTP (\d{3})""").find(raw)?.groupValues?.get(1)?.toIntOrNull()
        return (status != null && status >= 500) || raw.contains("KILO_LIVE_RUNTIME_UNAVAILABLE")
    }

    private fun historyError(target: SessionRef, e: Exception): SessionState.Error {
        val raw = e.message.orEmpty().ifBlank { KiloBundle.message("history.error.local") }
        if (target !is SessionRef.Hosted) return SessionState.Error(raw)
        val status = Regex("""HTTP (\d{3})""").find(raw)?.groupValues?.get(1)?.toIntOrNull()
        val message = when {
            status == 503 || status == 502 || status == 504 || raw.contains("KILO_LIVE_RUNTIME_UNAVAILABLE") ->
                KiloBundle.message("hosted.session.error.unavailable")
            status == 404 || raw.contains("not found", ignoreCase = true) ->
                KiloBundle.message("hosted.session.error.missing")
            else -> KiloBundle.message("hosted.session.error.load")
        }
        return SessionState.Error(
            message = message,
            retryable = status == null || status >= 500,
            dismissible = status != null && status in 400..499,
        )
    }

    /**
     * The failed tail turn to continue, or null when retry does not apply: no session, an operation
     * already in flight, a busy session, a turn that did not fail, or a tail that is neither the last user
     * message nor the assistant that failed answering it.
     */
    private fun retryTarget(): RetryTarget? {
        assertEdt()
        if (sid == null) return null
        if (revertOp != null) return null
        if (model.state.isBusy()) return null
        val tail = model.messages().lastOrNull() ?: return null
        val err = tail.info.error
        val state = model.state
        val failed = when {
            // A user stop also lands an errored tail (MessageAbortedError), and it is not a failure.
            // A stop the user never asked for is: `error()` promoted it to SessionState.Error, so
            // follow the state the transcript is already showing rather than the error name alone.
            err != null -> !err.aborted || state is SessionState.Error
            // A turn that completed cleanly is not retryable even when a session-level error arrives
            // afterwards: continuing it would ask the model to redo work it already delivered.
            tail.info.role == "assistant" && tail.info.time.completed != null -> false
            else -> state is SessionState.Error ||
                (state is SessionState.TurnEnded && state.outcome == Outcome.FAILED)
        }
        if (!failed) return null
        val prompt = retryPromptCurrent() ?: return null
        // The failure hit before the assistant message existed — model resolution and provider
        // credentials are checked ahead of it — so the user turn is the tail and there is no failed
        // assistant to continue past.
        if (tail.info.id == prompt.messageID) return RetryTarget(null, prompt)
        if (tail.info.role != "assistant") return null
        if (tail.info.parentID != prompt.messageID) return null
        return RetryTarget(tail.info.id, prompt)
    }

    private data class RetryTarget(val assistant: String?, val prompt: PromptDto)

    fun deleteQueuedMessage(message: String) {
        assertEdt()
        val id = sid ?: return
        cs.launch {
            try {
                val ok = sessions.deleteMessage(id, directory, message)
                if (!ok) {
                    capture("Session Error", sessionProps(id) + mapOf("context" to "delete-message", "errorClass" to "DeleteMiss"))
                    LOG.warn("${ChatLogSummary.sid(id)} kind=deleteMessage missed message=$message")
                    return@launch
                }
                capture("Conversation Queued Message Removed", sessionProps(id))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                capture("Session Error", sessionProps(id) + mapOf("context" to "delete-message", "errorClass" to e::class.java.name))
                LOG.warn("${ChatLogSummary.sid(id)} kind=deleteMessage failed message=${e.message}", e)
            }
        }
    }

    fun unrevert() {
        assertEdt()
        val id = sid ?: return
        if (revertOp != null) return
        val op = beginReverting(
            KiloBundle.message("session.status.redoing"),
            SessionState.Reverting.Kind.REDO,
        ) ?: return
        revertJob = cs.launch {
            try {
                sessions.unrevert(id, directory)
                capture("Session Unrevert", sessionProps(id))
                synchronizeFromDisk(id, "unrevert")
                edt { clearReverting(op) }
            } catch (e: CancellationException) {
                edt { cancelReverting(op) }
            } catch (e: Exception) {
                capture("Session Error", sessionProps(id) + mapOf("context" to "unrevert", "errorClass" to e::class.java.name))
                LOG.warn("${ChatLogSummary.sid(id)} kind=unrevert dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
                edt { failReverting(op, e) }
            }
        }
    }

    fun redo() {
        assertEdt()
        val mark = model.revert() ?: return
        val msgs = model.messages().toList()
        val pos = msgs.indexOfFirst { it.info.id == mark.messageID }
        if (pos < 0) {
            sid?.let { capture("Session Redo", sessionProps(it)) }
            unrevert()
            return
        }
        val next = msgs.drop(pos + 1).firstOrNull { it.info.role == "user" }
        if (next == null) {
            sid?.let { capture("Session Redo", sessionProps(it)) }
            unrevert()
            return
        }
        sid?.let { capture("Session Redo", sessionProps(it)) }
        redoTo(next.info.id)
    }

    private fun redoTo(message: String) {
        assertEdt()
        val id = sid ?: return
        val state = model.state
        if (revertOp != null) return
        val busy = state.isBusy()
        val op = beginReverting(
            KiloBundle.message("session.status.redoing"),
            SessionState.Reverting.Kind.REDO,
            message,
        ) ?: return
        if (busy) stopRequested = true
        revertJob = cs.launch {
            try {
                if (busy) {
                    LOG.info("${ChatLogSummary.sid(id)} kind=redo abort=true reason=busy")
                    sessions.abort(id, directory)
                    LOG.info("${ChatLogSummary.sid(id)} kind=redo abort=true ok=true")
                }
                sessions.revert(id, directory, message, null)
                synchronizeFromDisk(id, "redo")
                edt { clearReverting(op) }
            } catch (e: CancellationException) {
                edt { cancelReverting(op) }
            } catch (e: Exception) {
                edt { failReverting(op, e) }
            }
        }
    }

    fun redoAll() {
        assertEdt()
        sid?.let { capture("Session Redo All", sessionProps(it)) }
        unrevert()
    }

    fun cancelRevert() {
        assertEdt()
        if (revertOp == null) return
        LOG.info("${ChatLogSummary.sid(sid ?: "?")} kind=revert cancelRequested=true")
        sid?.let { capture("Session Revert Cancel Requested", sessionProps(it)) }
        val state = model.state
        if (state is SessionState.Reverting) {
            model.setState(state.copy(text = KiloBundle.message("session.status.operation.finishing")))
        }
        revertJob?.cancel()
    }

    private fun synchronizeFromDisk(id: String, kind: String) {
        ApplicationManager.getApplication().invokeLater {
            runCatching {
                val action = ActionManager.getInstance().getAction(IdeActions.ACTION_SYNCHRONIZE)
                if (action == null) {
                    LOG.info("${ChatLogSummary.sid(id)} kind=$kind sync=synchronize skipped=no-action")
                    return@invokeLater
                }
                ActionManager.getInstance().tryToExecute(action, null, comp, ActionPlaces.UNKNOWN, true)
                LOG.info("${ChatLogSummary.sid(id)} kind=$kind sync=synchronize ok=true")
            }.onFailure { err ->
                LOG.warn("${ChatLogSummary.sid(id)} kind=$kind sync=synchronize failed message=${err.message}", err)
            }
        }
    }

    @RequiresEdt
    fun retryConnection() {
        assertEdt()
        LOG.debug {
            "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=connection-retry " +
                "app=${model.app.status} workspace=${model.workspace.status}"
        }
        capture("Connection Retry Clicked", connectionProps())
        setConnectionTargetState(SessionControllerEvent.ConnectionChanged.ShowConnecting)
        setVisibleConnectionState(SessionControllerEvent.ConnectionChanged.ShowConnecting)
        // App retry policy is backend-owned and may escalate from lightweight refresh to restart.
        if (model.app.status != KiloAppStatusDto.READY) {
            app.retryAsync()
            return
        }
        if (!model.app.policy.available) {
            cs.launch {
                val result = runCatching { app.retry() }
                // An unchanged policy doesn't emit another app snapshot, even on a failed refresh.
                edt { if (!disposed) syncConnectionState() }
                result.onFailure { err ->
                    if (err !is Exception || err is CancellationException) throw err
                    LOG.warn("Policy retry failed", err)
                }
            }
            return
        }
        // Pure workspace failures stay scoped to workspace reload.
        val state = model.workspace
        if (!state.policy.available || state.warnings.isNotEmpty() || state.status == KiloWorkspaceStatusDto.ERROR) {
            workspace.reload()
        }
    }

    /**
     * Switch this session's mode.
     *
     * Stays entirely client-side. The pick lives on [SessionModel.agent] for this session and in
     * [KiloPluginSettings] as the mode the next new session opens with, and it reaches the CLI only
     * as [PromptDto.agent] on each turn. It must never be written to the CLI's global config: the
     * CLI disposes every instance it holds when that file changes, which cancels every running turn
     * in every worktree. `NewWorktreeDialog` reached the same conclusion for its own picker.
     */
    fun selectAgent(name: String) {
        assertEdt()
        LOG.debug { "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=config agent=$name" }
        agentTime = null
        modelTime = null
        prefModel = null
        prefAgent = null
        prefOverride = false
        prefVariantKey = null
        prefVariant = null
        KiloPluginSettings.setAgent(name)
        fire(SessionControllerEvent.WorkspaceReady) {
            model.agent = name
            syncModelSelection()
        }
        capture("Mode Switched", sessionProps() + mapOf("agent" to name))
    }

    fun selectModel(provider: String, id: String) {
        assertEdt()
        if (isHosted && provider != KILO_PROVIDER) return
        LOG.debug { "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=config model=$provider/$id" }
        val agent = model.agent ?: return
        val key = "$provider/$id"
        if (item(key) == null && model.workspace.providers != null) return
        modelTime = null
        prefModel = key
        prefAgent = agent
        prefOverride = true
        prefVariantKey = null
        prefVariant = null
        fire(SessionControllerEvent.WorkspaceReady) {
            selectResolvedModel(key)
            model.modelOverride = model.defaultModel != model.model
        }
        capture("Model Selected", sessionProps() + mapOf("agent" to agent, "provider" to provider, "modelId" to id, "isOverride" to "true"))
    }

    /**
     * Reset this mode back to its computed default.
     *
     * Also forgets the persisted per-agent pick in the CLI's shared model state. That pick outranks
     * every config default in [resolveSessionModel], so clearing only the in-session fields left it
     * on disk and the next mode switch or new session resurrected it — the reset looked like it had
     * worked until the picker reverted on its own.
     */
    fun clearModelOverride() {
        assertEdt()
        val agent = model.agent ?: return
        LOG.debug { "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=config model-reset agent=$agent" }
        prefVariantKey = null
        prefVariant = null
        if (app.models.value.model.containsKey(agent)) app.clearModel(agent)
        val auto = resolvedDefaultModel(agent)?.key
        prefModel = auto
        prefAgent = agent
        prefOverride = false
        fire(SessionControllerEvent.WorkspaceReady) {
            selectResolvedModel(auto)
            model.modelOverride = false
        }
        capture("Model Override Cleared", sessionProps() + mapOf("agent" to agent))
    }

    fun selectVariant(value: String) {
        assertEdt()
        if (isHosted) return
        val key = model.model ?: return
        if (value !in model.variants) return
        LOG.debug { "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=config variant=$key/$value" }
        prefVariantKey = key
        prefVariant = value
        model.variant = value
        capture("Reasoning Variant Selected", sessionProps() + mapOf("model" to key, "variant" to value))
    }

    /**
     * Seeds this session's agent / model / reasoning from an initial [select] (New Worktree flow),
     * mirroring VS Code's setSessionAgent + setSessionModel + variant seeding. Attaching the pick to
     * the first prompt alone only affects that one turn; setting it as the session's preferred
     * selection makes the pickers and every later turn use it too, and survives the later
     * workspace-ready model resolution because [prefAgent] / [prefModel] / [prefVariant] win in
     * [syncModelSelection].
     */
    fun applySelection(select: PromptSelection) {
        assertEdt()
        val agent = select.agent ?: return
        fire(SessionControllerEvent.WorkspaceReady) {
            model.agent = agent
            val provider = select.provider
            val id = select.model
            if (provider != null && id != null) {
                val key = "$provider/$id"
                prefAgent = agent
                prefModel = key
                prefOverride = true
                prefVariantKey = key
                prefVariant = select.variant
            } else {
                prefOverride = false
                prefVariantKey = null
                prefVariant = null
            }
            syncModelSelection()
            model.refreshHeader()
        }
    }

    // ------ permission / question resolution ------

    @RequiresEdt
    fun replyPermission(requestId: String, reply: PermissionReplyDto, rules: PermissionAlwaysRulesDto? = null) {
        assertEdt()
        val permission = (model.state as? SessionState.AwaitingPermission)?.permission
            ?.takeIf { it.id == requestId }
            ?.takeUnless { it.manual && it.state == PermissionRequestState.RESPONDING } ?: return
        if (!permission.accepts(reply, rules != null, automatic)) {
            updatePermission(requestId, PermissionRequestState.ERROR, KiloBundle.message("session.permission.refused"))
            return
        }
        promptRevision++
        val context = "${ChatLogSummary.sid(permission.sessionId)} kind=permission rid=$requestId reply=${reply.reply}"
        LOG.debug { context }
        updatePermission(requestId, PermissionRequestState.RESPONDING)
        cs.launch {
            try {
                if (rules != null) {
                    sessions.savePermissionRules(requestId, directory, rules)
                    workspace.refreshConfigFiles()
                }
                sessions.replyPermission(requestId, directory, reply)
                capture("Approval Answered", sessionProps() + mapOf(
                    "requestId" to requestId,
                    "tool" to permission.name,
                    "reply" to reply.reply,
                    "hasRules" to (rules != null).toString(),
                    "hasDiffs" to permission.meta.fileDiffs.isNotEmpty().toString(),
                    "diffCount" to permission.meta.fileDiffs.size.toString(),
                ))
                LOG.debug { "$context ok=true" }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                capture("Session Error", sessionProps() + mapOf("context" to "permission", "errorClass" to e::class.java.name))
                LOG.warn("$context failed", e)
                edt {
                    updatePermission(
                        requestId,
                        PermissionRequestState.ERROR,
                        e.message ?: KiloBundle.message("session.permission.error"),
                    )
                }
            }
        }
    }

    @RequiresEdt
    private fun approve(permission: Permission) {
        assertEdt()
        // Enqueue human prompts synchronously so back-to-back requests retain their arrival order.
        if (!autoApprove || permission.manual) {
            show(permission)
            return
        }
        val current = model.state
        if (current !is SessionState.AwaitingQuestion &&
            (current !is SessionState.AwaitingPermission || current.permission.id == permission.id)
        ) {
            updateModel { model.setState(SessionState.Busy(KiloBundle.message("session.status.considering"))) }
        }
        cs.launch {
            val card = attempt(permission, "single") ?: return@launch
            edt { if (!disposed && (card.sessionId == sid || card.sessionId in childIds)) show(card) }
        }
    }

    @RequiresEdt
    private fun drainAutoApprove(skip: Set<String> = emptySet()) {
        assertEdt()
        val id = sid ?: return
        val ids = (childIds + id).toSet()
        drainJob?.cancel()
        drainJob = cs.launch {
            try {
                val permissions = sessions.pendingPermissions(directory).filter { it.sessionID in ids && it.id !in skip }
                if (permissions.isEmpty()) return@launch
                val cards = replyAll(permissions)
                runEdt {
                    if (disposed) return@runEdt
                    if (cards.isNotEmpty()) {
                        updateModel {
                            cards.forEach(::enqueue)
                            if (model.state !is SessionState.AwaitingPermission && model.state !is SessionState.AwaitingQuestion) {
                                promote()
                            }
                        }
                        return@runEdt
                    }
                    val current = model.state
                    // A card in `skip` was handled synchronously by the caller (approve() either
                    // replied to it — already Busy — or re-showed a sensitive card we must keep).
                    // Never transition it to Busy here or the preserved sensitive card vanishes
                    // with no reply path left.
                    if (current is SessionState.AwaitingPermission &&
                        !current.permission.manual && permissions.any { it.id == current.permission.id }
                    ) {
                        model.setState(SessionState.Busy(KiloBundle.message("session.status.considering")))
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                LOG.warn("${ChatLogSummary.sid(id)} kind=permission-auto-drain dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
            }
        }
    }

    /** Keep every unanswered card in request order, including refusals and mid-drain opt-outs. */
    private suspend fun replyAll(permissions: List<PermissionRequestDto>) =
        permissions.mapNotNull { attempt(toPermission(it, isHosted), "drain") }

    private suspend fun attempt(permission: Permission, source: String): Permission? {
        if (!autoApprove || permission.manual) return permission
        return try {
            sessions.replyPermission(permission.id, directory, PermissionReplyDto("once"))
            capture("Permission Auto Approved", sessionProps(permission.sessionId) + mapOf(
                "tool" to permission.name,
                "source" to source,
            ))
            null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("${ChatLogSummary.sid(permission.sessionId)} kind=permission-auto rid=${permission.id} failed", e)
            permission.copy(
                state = PermissionRequestState.ERROR,
                message = e.message ?: KiloBundle.message("session.permission.error"),
            )
        }
    }

    @RequiresEdt
    private fun updatePermission(id: String, state: PermissionRequestState, message: String? = null) {
        assertEdt()
        val current = (model.state as? SessionState.AwaitingPermission)?.permission
        val perm = pending[id] ?: current?.takeIf { it.id == id } ?: return
        val next = perm.copy(state = state, message = message ?: perm.message)
        pending[id] = next
        if (current?.id == id) updateModel { model.setState(SessionState.AwaitingPermission(next)) }
    }

    @RequiresEdt
    private fun updateQuestion(id: String, state: QuestionRequestState, message: String? = null) {
        assertEdt()
        val current = model.state
        if (current !is SessionState.AwaitingQuestion) return
        if (current.question.id != id) return
        val q = current.question
        updateModel { model.setState(SessionState.AwaitingQuestion(q.copy(state = state, message = message))) }
    }

    fun replyQuestion(requestId: String, answers: QuestionReplyDto, options: List<List<String>> = answers.answers) {
        assertEdt()
        promptRevision++
        updateQuestion(requestId, QuestionRequestState.RESPONDING)
        LOG.debug { "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=question rid=$requestId answers=${answers.answers.size}" }
        val current = model.state
        val asking = sid
        followup = if (current is SessionState.AwaitingQuestion
            && current.question.id == requestId
            && options.any { labels -> labels.any { it.trim() == FOLLOWUP_NEW_SESSION } }
        ) {
            // The anchor is the asking session's newest positive CLI timestamp, so the creation check stays on
            // the CLI's clock. A CLI that has stamped nothing usable leaves it null and the creation check is
            // skipped; the local answer time only bounds the handoff window and is never compared.
            val known = model.session
            val time = System.currentTimeMillis()
            val since = known?.time?.let { stamp ->
                stamp.updated.takeIf { it > 0.0 } ?: stamp.created.takeIf { it > 0.0 }
            }
            Followup(directory, time, asking, requestId, since)
        } else null
        val follow = followup != null
        cs.launch {
            try {
                sessions.replyQuestion(requestId, directory, answers)
                capture("Question Answered", sessionProps() + mapOf(
                    "requestId" to requestId,
                    "answerCount" to answers.answers.size.toString(),
                    "hasFollowupNewSession" to follow.toString(),
                ))
                LOG.debug { "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=question rid=$requestId ok=true" }
            } catch (e: Exception) {
                edt { followup = null }
                LOG.warn("${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=question rid=$requestId answers=${answers.answers.size} dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
                edt { updateQuestion(requestId, QuestionRequestState.ERROR, e.message ?: KiloBundle.message("session.question.error")) }
            }
        }
    }

    fun rejectQuestion(requestId: String) {
        assertEdt()
        promptRevision++
        updateQuestion(requestId, QuestionRequestState.RESPONDING)
        followup = null
        LOG.debug { "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=question rid=$requestId rejected=true" }
        cs.launch {
            try {
                sessions.rejectQuestion(requestId, directory)
                capture("Question Rejected", sessionProps() + mapOf("requestId" to requestId))
                LOG.debug { "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=question rid=$requestId ok=true" }
            } catch (e: Exception) {
                LOG.warn("${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=question rid=$requestId rejected=true dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
                edt { updateQuestion(requestId, QuestionRequestState.ERROR, e.message ?: KiloBundle.message("session.question.error")) }
            }
        }
    }

    init {
        (ref as? SessionRef.Local)?.session?.let { model.setSession(it) }
        when (val item = ref) {
            is SessionRef.Cloud -> {
                val token = SessionLoadState.Loading()
                startSessionLoading(token)
                importCloud(item.id, token)
            }
            is SessionRef.Local -> {
                val token = SessionLoadState.Loading()
                startSessionLoading(token)
                loadSession(token)
                subscribeEvents()
            }
            is SessionRef.Hosted -> {
                val token = SessionLoadState.Loading()
                hostedToken = token
                scheduleHostedFallback()
                subscribeEvents()
            }
            null -> Unit
        }

        model.addListener(this) { event ->
            LOG.debug { "session=${sid ?: ref?.key ?: "pending"} model: $event" }
        }

        // The Agent Manager badges a worktree row from the backend's global activity map, which the
        // transcript never consumes. A `question.asked` the per-session stream dropped (the backend
        // flow has no replay) leaves the badge showing while the session stays Busy forever. Probe
        // the authoritative pending-prompt endpoints whenever the backend says this session waits
        // but the model does not.
        cs.launch {
            sessions.activity.collect { map ->
                edt {
                    if (disposed) return@edt
                    reconcilePrompt(map)
                }
            }
        }

        app.connect()
        cs.launch {
            app.state.collect { state ->
                if (state.status == KiloAppStatusDto.READY) app.fetchVersionAsync()
                fire(SessionControllerEvent.AppChanged) {
                    // Read/write lastAppStatus here, not in the collect body: this closure always
                    // runs on the EDT (now or via invokeLater), the same thread recoverOnReconnect
                    // reads sid/sessionLoadState/promptRevision from, so the edge detection can't
                    // race a later AppChanged tick jumping the queue.
                    val prevStatus = lastAppStatus
                    lastAppStatus = state.status
                    if (state.status == KiloAppStatusDto.READY && seenReady && prevStatus != KiloAppStatusDto.READY) {
                        recoverOnReconnect()
                    }
                    if (state.status == KiloAppStatusDto.READY) seenReady = true
                    val scope = state.profile?.let { it.email to it.currentOrgId }
                    val switched = seenScope && lastScope != scope
                    lastScope = scope
                    seenScope = true
                    val refreshed = model.app.policy != state.policy
                    model.app = state
                    model.version = app.version
                    if (state.profile == null) stale = false
                    if (model.state is SessionState.LoginRequired && state.profile != null && !stale) {
                        resumeAfterLogin()
                    }
                    syncModelSelection()
                    syncConnectionState(refreshed)
                    if (refreshed || prevStatus != state.status || switched) refreshVisibility()
                    refreshAccountOverlay()
                }
            }
        }

        cs.launch {
            app.models.drop(1).collect {
                fire(SessionControllerEvent.WorkspaceReady) {
                    syncModelSelection()
                }
            }
        }

        cs.launch {
            workspace.state.collect { state ->
                val prevStatus = lastWorkspaceStatus
                lastWorkspaceStatus = state.status
                fire(SessionControllerEvent.WorkspaceChanged) {
                    val refreshed = model.workspace.policy != state.policy || model.workspace.status != state.status
                    model.workspace = state
                    syncConnectionState(refreshed)
                    if (refreshed) refreshVisibility()

                    if (state.status != KiloWorkspaceStatusDto.READY) return@fire

                    model.agents = state.agents?.agents?.map {
                        AgentItem(
                            it.name,
                            agentTitle(it.name, it.displayName),
                            it.description,
                            it.deprecated == true,
                        )
                    } ?: emptyList()

                    model.models = state.providers?.let { providers ->
                        providers.providers
                            .filter { it.id == KILO_PROVIDER || it.id in providers.connected }
                            .filter { !isHosted || it.id == KILO_PROVIDER }
                            .flatMap { provider ->
                                provider.models.map { (id, info) ->
                                    ModelItem(
                                        id = id,
                                        display = info.name,
                                        provider = provider.id,
                                        providerName = provider.name,
                                        inputPrice = info.inputPrice,
                                        outputPrice = info.outputPrice,
                                        contextLength = info.contextLength,
                                        releaseDate = info.releaseDate,
                                        latest = info.latest,
                                        recommendedIndex = info.recommendedIndex,
                                        free = info.free,
                                        byok = info.byok,
                                        variants = info.variants,
                                        limit = info.limit?.let { ModelLimitItem(it.context, it.input, it.output) },
                                        cost = info.cost,
                                        capabilities = info.capabilities,
                                        options = info.options,
                                        autoRouting = info.autoRouting,
                                        terminalBench = info.terminalBench,
                                        reasoning = info.reasoning,
                                        attachment = info.attachment,
                                        mayTrainOnYourPrompts = info.mayTrainOnYourPrompts,
                                    )
                                }
                            }
                    } ?: emptyList()

                    if (this@SessionController.model.agent == null) {
                        this@SessionController.model.agent = seedAgent(state.agents)
                    }
                    syncModelSelection()
                    model.refreshHeader()
                }

                if (state.status == KiloWorkspaceStatusDto.READY) {
                    // A READY after an earlier READY that followed a non-READY status is a reconnect:
                    // force a refetch so a recents load that failed during the outage is retried.
                    val recovered = seenWorkspaceReady && prevStatus != null && prevStatus != KiloWorkspaceStatusDto.READY
                    seenWorkspaceReady = true
                    fire(SessionControllerEvent.WorkspaceReady)
                    edt {
                        if (canUseRecents()) refreshRecents(force = recovered)
                    }
                }
            }
        }

        // Sessions started elsewhere — another editor tab, or another project frame opened on this
        // same directory — only reach the empty state through the CLI's event stream.
        cs.launch {
            sessions.changes
                .filter { it.directory == directory }
                .collect {
                    edt {
                        if (canUseRecents()) refreshRecents(force = true)
                    }
                }
        }
    }

    private fun loadSession(token: SessionLoadState.Loading) {
        val target = ref ?: return
        val id = target.id
        val revision = promptRevision
        val generation = epoch
        cs.launch {
            try {
                val session = (target as? SessionRef.Local)?.session
                    ?: runCatching { sessions.get(id, directory) }.getOrNull()
                val items = sessions.messages(id, directory)
                LOG.debug { "${ChatLogSummary.sid(id)} ${ChatLogSummary.history(items)}" }
                val discovered = children(items)
                runEdt {
                    if (disposed) return@runEdt
                    if (sid != id) return@runEdt
                    if (ref is SessionRef.Hosted && epoch != generation) return@runEdt
                    updateModel {
                        snapshots.clear()
                        childParts.clear()
                        childParts.putAll(discovered)
                        this@SessionController.model.loadHistory(items)
                        syncHistoryAgent(items)
                        if (session != null) this@SessionController.model.setSession(session)
                        restoreInitial()
                    }
                    refreshVisibility()
                }
                recoverPending(id, revision)
                seedRevertDiff(id)
                runEdt {
                    if (disposed) return@runEdt
                    if (sid != id) return@runEdt
                    for (child in discovered.values.toSet()) trackChild(child)
                    if (model.isEmpty() && model.state is SessionState.Idle) {
                        setControllerViewState(SessionControllerEvent.ViewChanged.ShowEmpty)
                    } else {
                        showSession()
                    }
                    loaded(!model.isEmpty())
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                LOG.warn("${ChatLogSummary.sid(id)} kind=history dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
                edt {
                    if (disposed) return@edt
                    if (sid != id) return@edt
                    if (target is SessionRef.Hosted) {
                        if (epoch != generation) return@edt
                        if (promptRevision != revision) return@edt
                        // The sandbox may still be booting: keep the preparation progress and load
                        // again when Cloud reports ready instead of showing "not available". The
                        // fallback timer bounds the wait so a readiness that never settles still ends
                        // in the retryable error card rather than an indefinite Loading.
                        if (retryableHosted(e) && lastReadiness != HostedReadiness.Ready &&
                            hostedDeferrals < HOSTED_DEFERRAL_LIMIT
                        ) {
                            hostedDeferrals++
                            hostedToken = token
                            hostedStarted = false
                            scheduleHostedFallback()
                            return@edt
                        }
                    }
                    updateModel {
                        model.setState(historyError(target, e))
                    }
                    showSession()
                    loaded(false)
                }
            } finally {
                edt {
                    if (disposed) return@edt
                    if (sessionLoadState != token) return@edt
                    setSessionLoadState(SessionLoadState.Idle)
                }
                updates.holdFlush(false)
                updates.requestFlush(true)
            }
        }
    }

    /** Hosted history stays deferred until Cloud reports preparation complete or readiness is unknown. */
    @RequiresEdt
    internal fun hostedPreparation(readiness: HostedReadiness) {
        assertEdt()
        if (disposed || ref !is SessionRef.Hosted) return
        val previous = lastReadiness
        lastReadiness = readiness
        if (hostedStarted) {
            // A load that raced the sandbox can fail with a retryable 5xx; load again once Cloud is
            // ready instead of leaving the error on top of a workspace that just came up.
            if (readiness == HostedReadiness.Ready && previous != HostedReadiness.Ready && canRetryLoad()) {
                retryHosted()
            }
            return
        }
        when (readiness) {
            HostedReadiness.Ready -> loadHosted()
            HostedReadiness.Preparing,
            HostedReadiness.Failed -> cancelHostedFallback()
            HostedReadiness.Unknown -> scheduleHostedFallback()
        }
    }

    @RequiresEdt
    private fun retryHosted() {
        val token = hostedRetryToken ?: return
        hostedStarted = true
        startSessionLoading(token)
        loadSession(token)
    }

    @RequiresEdt
    private fun scheduleHostedFallback() {
        if (hostedFallback?.isRunning() == true) return
        hostedFallback = timers.timer(HOSTED_UNKNOWN_GRACE_MS.toInt(), repeats = false) {
            hostedFallback = null
            if (!disposed) loadHosted()
        }.also { it.start() }
    }

    @RequiresEdt
    private fun cancelHostedFallback() {
        hostedFallback?.stop()
        hostedFallback = null
    }

    @RequiresEdt
    private fun loadHosted() {
        if (hostedStarted) return
        val token = hostedToken ?: return
        cancelHostedFallback()
        hostedToken = null
        hostedRetryToken = token
        hostedStarted = true
        startSessionLoading(token)
        loadSession(token)
    }

    private fun importCloud(id: String, token: SessionLoadState.Loading) {
        val revision = promptRevision
        cs.launch {
            try {
                val session = sessions.importCloudSession(id, directory)
                val items = sessions.messages(session.id, directory)
                LOG.debug { "${ChatLogSummary.sid(session.id)} ${ChatLogSummary.history(items)}" }
                val discovered = children(items)
                runEdt {
                    if (disposed) return@runEdt
                    ref = SessionRef.Local(session)
                    setRecentSessionsState(RecentsState.Idle)
                    updateModel {
                        snapshots.clear()
                        this@SessionController.model.loadHistory(items)
                        syncHistoryAgent(items)
                        this@SessionController.model.setSession(session)
                    }
                    refreshVisibility()
                }
                recoverPending(session.id, revision)
                seedRevertDiff(session.id)
                runEdt {
                    if (disposed) return@runEdt
                    subscribeEvents()
                    childParts.clear()
                    childParts.putAll(discovered)
                    for (child in discovered.values.toSet()) trackChild(child)
                    if (model.isEmpty() && model.state is SessionState.Idle) {
                        setControllerViewState(SessionControllerEvent.ViewChanged.ShowEmpty)
                    } else {
                        showSession()
                    }
                    loaded(!model.isEmpty())
                }
            } catch (e: Exception) {
                LOG.warn("${ChatLogSummary.sid(id)} kind=cloud-import dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
                edt {
                    if (disposed) return@edt
                    updateModel {
                        model.setState(SessionState.Error(e.message ?: KiloBundle.message("history.error.cloud")))
                    }
                    showSession()
                    loaded(false)
                }
            } finally {
                edt {
                    if (disposed) return@edt
                    if (sessionLoadState != token) return@edt
                    setSessionLoadState(SessionLoadState.Idle)
                }
                updates.holdFlush(false)
                updates.requestFlush(true)
            }
        }
    }

    /**
     * Seed [SessionModel.diff] when opening a reverted session. The rolled-back file list in
     * [ai.kilocode.client.session.ui.RevertBanner] falls back to `model.diff` when the CLI does not
     * attach a diff to the revert marker. On a live revert a `session.diff` event seeds that; on
     * reload nothing does, so fetch the persisted session diff once here. Skipped for sessions
     * without a revert or once a diff is already present (e.g. a concurrent `session.diff` event).
     */
    private suspend fun seedRevertDiff(id: String) {
        var fetch = false
        runEdt { fetch = !disposed && sid == id && model.revert() != null && model.diff.isEmpty() }
        if (!fetch) return
        val diffs = runCatching { sessions.diff(id, directory) }.getOrNull()?.takeIf { it.isNotEmpty() } ?: return
        runEdt {
            if (disposed || sid != id) return@runEdt
            if (model.revert() == null || model.diff.isNotEmpty()) return@runEdt
            updateModel { model.setDiff(diffs) }
        }
    }

    private fun startSessionLoading(token: SessionLoadState.Loading) {
        assertEdt()
        setSessionLoadState(token)
        model.setState(SessionState.Loading)
        if (!model.showSession) setControllerViewState(SessionControllerEvent.ViewChanged.ShowProgress)
    }

    @RequiresEdt
    private fun subscribeEvents() {
        assertEdt()
        val id = sid ?: return
        LOG.debug { "${ChatLogSummary.sid(id)} kind=subscription subscribe=true" }
        cancelSubscriptions()
        eventJob = cs.launch {
            try {
                sessions.events(id, directory).collect { event ->
                    if (!matchesSession(event, id)) {
                        logEvent(id, "pass=false", event)
                        return@collect
                    }
                    logEvent(id, "pass=true", event)
                    updates.enqueue(event)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log.warn("${ChatLogSummary.sid(id)} kind=subscription route=controller-events failed message=${e.message}", e)
            } finally {
                LOG.debug { "${ChatLogSummary.sid(id)} kind=subscription subscribe=false" }
            }
        }
        backgroundJobsJob = cs.launch {
            try {
                sessions.backgroundJobs(id, directory).collect { jobs ->
                    edt {
                        if (disposed || sid != id) return@edt
                        updateModel { applyBackgroundJobs(jobs) }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log.warn("${ChatLogSummary.sid(id)} kind=subscription route=background-jobs failed message=${e.message}", e)
            }
        }
    }

    @RequiresEdt
    private fun subscribeChild(child: String) {
        assertEdt()
        if (childJobs.containsKey(child)) return
        LOG.debug { "${ChatLogSummary.sid(sid ?: "pending")} kind=child-subscription child=$child subscribe=true" }
        val job = cs.launch {
            try {
                sessions.events(child, directory).collect { event ->
                    if (!isChildEvent(event, child)) return@collect
                    LOG.debug { "${ChatLogSummary.sid(sid ?: "pending")} kind=child-event child=$child ${ChatLogSummary.eventBody(event)}" }
                    updates.enqueue(event)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log.warn("${ChatLogSummary.sid(sid ?: "pending")} kind=child-subscription child=$child failed message=${e.message}", e)
            } finally {
                LOG.debug { "${ChatLogSummary.sid(sid ?: "pending")} kind=child-subscription child=$child subscribe=false" }
            }
        }
        childJobs[child] = job
    }

    @RequiresEdt
    private fun trackChild(child: String) {
        assertEdt()
        if (!childIds.add(child)) return
        subscribeChild(child)
        cs.launch { seedChild(child) }
        cs.launch { recoverChildPermissions(child) }
    }

    @RequiresEdt
    private fun trackChild(key: PartKey, child: String) {
        assertEdt()
        childParts[key] = child
        trackChild(child)
    }

    @RequiresEdt
    private fun untrackChild(key: PartKey) {
        assertEdt()
        val child = childParts.remove(key) ?: return
        if (child in childParts.values) return
        childIds.remove(child)
        childJobs.remove(child)?.cancel()
        // A sub-agent that finished/was cancelled with an unanswered permission would otherwise leave
        // a queue entry that a later promote() surfaces as a live card for a session that no longer exists.
        purgePending(child)
    }

    @RequiresEdt
    private fun untrackChildren(messageId: String) {
        assertEdt()
        childParts.keys.filter { it.messageId == messageId }.forEach(::untrackChild)
    }

    @RequiresEdt
    private fun cancelSubscriptions() {
        assertEdt()
        eventJob?.cancel()
        eventJob = null
        backgroundJobsJob?.cancel()
        backgroundJobsJob = null
        backgroundJobsRaw = emptyList()
        childJobs.values.forEach { it.cancel() }
        childJobs.clear()
        childIds.clear()
        childParts.clear()
        pending.clear()
    }

    /** Apply a fresh background-jobs list from the CLI. Must run inside [updateModel]. */
    @RequiresEdt
    private fun applyBackgroundJobs(jobs: List<BackgroundJobDto>) {
        backgroundJobsRaw = jobs
        reapplyBackgroundAgents()
    }

    /**
     * Re-derive [SessionModel.backgroundAgents] from the last jobs list and the current pending
     * permissions. Called both when a fresh jobs list arrives and whenever [pending] changes for a
     * child session — the backend's job-list poll only re-emits when the *job* itself changes, not
     * when a permission is asked or answered, so a "needs input" badge would otherwise go stale
     * until the next unrelated job transition.
     *
     * Only permission waits are tracked: child *questions* are not routed through [pending] at all
     * (see [isChildEvent]), so a child awaiting a question does not yet surface "needs input" here.
     */
    @RequiresEdt
    private fun reapplyBackgroundAgents() {
        val id = sid ?: return
        val waiting = pending.values.mapTo(mutableSetOf()) { it.sessionId }
        model.setBackgroundAgents(BackgroundAgents.rows(backgroundJobsRaw, id, waiting))
    }

    /** Cancel one background subagent job and its child session tree. */
    @RequiresEdt
    fun cancelBackgroundAgent(job: String) {
        assertEdt()
        val dir = directory
        cs.launch {
            try {
                sessions.cancelBackgroundJob(job, dir)
                capture("Background Agent Stopped", mapOf("job" to job))
            } catch (e: Exception) {
                LOG.warn("${ChatLogSummary.sid(sid ?: "pending")} kind=background-agent cancel=true job=$job failed message=${e.message}", e)
            }
        }
    }

    /** Hide terminal background-agent rows locally without deleting their sessions or job records. */
    @RequiresEdt
    fun clearBackgroundAgents(jobs: Set<String>) {
        assertEdt()
        if (jobs.isEmpty()) return
        updateModel { model.clearBackgroundAgents(jobs) }
    }

    /**
     * Continue foreground task [job] (its child session id) in the background. Returns immediately;
     * the strip picks up the promoted job on the next background-jobs poll. Surfaces a notification
     * when the CLI's background-subagent kill switch is off, since the caller cannot tell from a
     * fire-and-forget UI click.
     */
    @RequiresEdt
    fun promoteBackgroundAgent(job: String) {
        assertEdt()
        val dir = directory
        cs.launch {
            val promoted = try {
                sessions.promoteBackgroundJob(job, dir)
            } catch (e: Exception) {
                LOG.warn("${ChatLogSummary.sid(sid ?: "pending")} kind=background-agent promote=true job=$job failed message=${e.message}", e)
                false
            }
            if (promoted) {
                capture("Background Agent Promoted", mapOf("job" to job))
                return@launch
            }
            edt {
                if (disposed) return@edt
                notifyInfo(
                    KiloBundle.message("session.header.agents.disabledTitle"),
                    KiloBundle.message("session.header.agents.disabledMessage"),
                )
            }
        }
    }

    private suspend fun recoverChildPermissions(child: String) {
        try {
            val permissions = sessions.pendingPermissions(directory).filter { it.sessionID == child }
            if (permissions.isEmpty()) return
            LOG.debug { "${ChatLogSummary.sid(sid ?: "pending")} kind=child-recovery child=$child permissions=${permissions.size}" }
            val cards = replyAll(permissions)
            if (cards.isEmpty()) return
            runEdt {
                if (disposed) return@runEdt
                if (child !in childIds) return@runEdt
                cards.forEach(::enqueue)
                if (model.state !is SessionState.AwaitingPermission && model.state !is SessionState.AwaitingQuestion) {
                    updateModel { promote() }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("${ChatLogSummary.sid(sid ?: "pending")} kind=child-recovery child=$child dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
        }
    }

    private suspend fun seedChild(child: String) {
        try {
            val items = sessions.messages(child, directory)
            runEdt {
                if (disposed) return@runEdt
                if (child !in childIds) return@runEdt
                updateModel {
                    for (msg in items) {
                        if (msg.info.role != "assistant") continue
                        for (part in msg.parts) {
                            if (part.type == "tool") model.upsertChildTool(child, part, replace = false)
                        }
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("${ChatLogSummary.sid(sid ?: "pending")} kind=child-history child=$child dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
        }
    }

    /**
     * Recover pending prompts after a backend reconnect (a non-READY -> READY app-state edge for an
     * already-loaded local session). Mirrors the reconnect recovery VS Code performs on SSE
     * reconnect: the backend's SSE/chat event streams have no replay, so a `question.asked` (or
     * `permission.asked`) lost during the reconnect gap would otherwise leave the session looking
     * busy forever even though the CLI's pending-list endpoints still report it.
     */
    @RequiresEdt
    private fun recoverOnReconnect() {
        val id = sid ?: return
        refreshVisibility()
        if (sessionLoadState !is SessionLoadState.Idle) return
        val revision = promptRevision
        reconnectRecoveryJob?.cancel()
        reconnectRecoveryJob = cs.launch { recoverPending(id, revision, trigger = "reconnect") }
    }

    /**
     * Re-read Core's scoped decision for showing dollar amounts. Amounts stay hidden while the
     * decision is unknown, restricted, unavailable or expired; a visible decision refreshes at its
     * expiry instead of trusting it past then.
     */
    @RequiresEdt
    private fun refreshVisibility() {
        assertEdt()
        val seq = ++visibilitySeq
        visibilityTimer?.stop()
        visibilityTimer = null
        val id = sid
        if (id == null) {
            model.setDollarsVisible(false)
            return
        }
        model.setDollarsVisible(false)
        val dir = directory
        cs.launch {
            val result = runCatching { sessions.visibility(id, dir) }.getOrElse { e ->
                if (e is CancellationException) throw e
                LOG.warn("${ChatLogSummary.sid(id)} kind=visibility failed message=${e.message}")
                SessionVisibilityDto(SessionVisibilityStatusDto.UNAVAILABLE)
            }
            edt { applyVisibility(seq, id, result) }
        }
    }

    @RequiresEdt
    private fun applyVisibility(seq: Long, id: String, result: SessionVisibilityDto) {
        if (disposed || visibilitySeq != seq || sid != id) return
        val now = timers.now()
        val expires = result.expiresAt?.takeIf { result.status == SessionVisibilityStatusDto.VISIBLE }
        val visible = result.status == SessionVisibilityStatusDto.VISIBLE && (expires == null || expires > now)
        model.setDollarsVisible(visible)
        if (!visible || expires == null) return
        val wait = (expires - now).coerceIn(1L, Int.MAX_VALUE.toLong())
        visibilityTimer = timers.timer(wait.toInt(), repeats = false) {
            if (!disposed && visibilitySeq == seq && sid == id) refreshVisibility()
        }.also { it.start() }
    }

    /**
     * Converge a session whose backend activity says it is waiting for a prompt the transcript is
     * not showing. The Agent Manager badge and the transcript read the same backend event stream,
     * but only the badge keeps a collector alive for the whole session, so a `question.asked` the
     * per-session subscription missed shows the badge and leaves the session Busy forever. Only
     * probes when the model is not already showing a prompt, and only once per (kind, revision) so
     * an unchanged signal cannot refetch. Runs on the EDT.
     */
    @RequiresEdt
    private fun reconcilePrompt(map: Map<String, SessionActivityDto>) {
        val id = sid ?: return
        val dto = map[id] ?: return
        if (!waiting(dto.kind)) return
        if (reconcilable()) return logProbe("activity", dto.kind, "state")
        if (sessionLoadState !is SessionLoadState.Idle) return logProbe("activity", dto.kind, "loading")
        val key = dto.kind to promptRevision
        if (activityProbe == key) return
        activityProbe = key
        // Capture the revision on the EDT, like recoverOnReconnect: reading it inside the
        // coroutine would let the debounce key and the guard token diverge.
        val revision = promptRevision
        LOG.info("${ChatLogSummary.sid(id)} kind=prompt-reconcile trigger=activity activity=${dto.kind} state=${model.state::class.simpleName} action=recover")
        promptRecoveryJob?.cancel()
        promptRecoveryJob = cs.launch { recoverPending(id, revision, trigger = "activity") }
    }

    /** True when the transcript already shows something the backend activity map only mirrors. */
    @RequiresEdt
    private fun reconcilable(): Boolean = when (model.state) {
        is SessionState.AwaitingQuestion,
        is SessionState.AwaitingPermission,
        is SessionState.Reverting,
        is SessionState.LoginRequired -> true
        else -> false
    }

    private fun waiting(kind: SessionActivityKindDto): Boolean =
        kind == SessionActivityKindDto.QUESTION ||
            kind == SessionActivityKindDto.PLAN ||
            kind == SessionActivityKindDto.PERMISSION

    private fun logProbe(trigger: String, activity: SessionActivityKindDto, reason: String) {
        LOG.debug { "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} kind=prompt-reconcile trigger=$trigger activity=$activity state=${model.state::class.simpleName} action=skip reason=$reason" }
    }

    /** Prompt delivery is rare and high-signal, so log it at INFO; everything else stays on DEBUG. */
    private fun logEvent(id: String, tag: String, event: ChatEventDto) {
        if (promptEvent(event)) LOG.info("${ChatLogSummary.sid(id)} $tag ${ChatLogSummary.eventBody(event)}")
        else LOG.debug { "${ChatLogSummary.sid(id)} $tag ${ChatLogSummary.eventBody(event)}" }
    }

    /** Rehydrate pending permissions/questions and current session status after history load or reconnect. */
    private suspend fun recoverPending(
        id: String,
        revision: Long,
        trigger: String = "history",
        resolved: Set<String> = emptySet(),
    ) {
        val generation = epoch
        try {
            val permissions = sessions.pendingPermissions(directory).filter { it.sessionID == id && it.id !in resolved }
            val questions = sessions.pendingQuestions(directory).filter { it.sessionID == id && it.id !in resolved }
            val status = sessions.statuses.value[id]
            val current = withContext(Dispatchers.Main) {
                !disposed && sid == id && promptRevision == revision && epoch == generation
            }
            if (!current) return
            val queue = replyAll(permissions)
            if (permissions.isNotEmpty() && queue.isEmpty()) {
                runEdt {
                    if (disposed) return@runEdt
                    if (sid != id) return@runEdt
                    if (promptRevision != revision) return@runEdt
                    if (epoch != generation) return@runEdt
                    model.setState(SessionState.Busy(KiloBundle.message("session.status.considering")))
                }
                return
            }
            // An "idle" status is still a status. It means no live work, not "nothing to recover", so it
            // must not shadow the transcript: a session reopened after a failed turn is idle on the
            // server and would otherwise recover as if it had never failed.
            val live = liveStatus(status)
            val branch = when {
                permissions.isNotEmpty() -> "permission"
                questions.isNotEmpty() -> "question"
                live != null -> "status"
                else -> "outcome"
            }
            LOG.debug {
                "${ChatLogSummary.sid(id)} kind=recovery trigger=$trigger permissions=${permissions.size} questions=${questions.size} status=${status?.type ?: "none"} branch=$branch"
            }
            runEdt {
                if (disposed) return@runEdt
                if (sid != id) return@runEdt
                // A live permission/question ask, reply, or rejection landed after this snapshot was
                // taken but before this commit — the model already reflects the fresher truth, so
                // applying the stale snapshot now could only overwrite it (e.g. Busy over a newly
                // asked question) or resurrect something already answered/rejected. Discard instead.
                if (promptRevision != revision || epoch != generation) {
                    LOG.debug { "${ChatLogSummary.sid(id)} kind=recovery trigger=$trigger stale=true" }
                    return@runEdt
                }
                updateModel {
                    pending.entries.removeIf { it.value.sessionId == id }
                    if (ref is SessionRef.Hosted &&
                        (model.state is SessionState.AwaitingPermission || model.state is SessionState.AwaitingQuestion)) {
                        model.setState(SessionState.Idle)
                    }
                    if (queue.isNotEmpty()) {
                        queue.forEach(::enqueue)
                        promote()
                    } else if (questions.isNotEmpty()) {
                        model.setState(SessionState.AwaitingQuestion(toQuestion(questions.last())))
                    } else if (live != null) {
                        // A convergence probe must not reset a more specific busy label (one set on
                        // PartUpdated) back to "Considering next steps…"; it only needs to surface a
                        // prompt, and the status is already correct when the model is Busy.
                        if (!(live is SessionState.Busy && model.state is SessionState.Busy)) model.setState(live)
                    } else {
                        if (ref is SessionRef.Hosted && (model.state is SessionState.Busy ||
                            model.state is SessionState.AwaitingPermission || model.state is SessionState.AwaitingQuestion)) {
                            model.setState(pending.values.firstOrNull()?.let { SessionState.AwaitingPermission(it) }
                                ?: SessionState.Idle)
                        }
                        seedOutcome()
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("${ChatLogSummary.sid(id)} kind=recovery trigger=$trigger dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
        }
    }

    /**
     * The state a snapshot status implies, or null when it reports no live work.
     *
     * Used only during recovery — does not apply the live-event clobbering guard for "busy" because no
     * more-specific state has arrived yet. Returning null for idle/unknown hands the decision to
     * [seedOutcome], so a reopened session can still show how its last turn ended.
     */
    private fun liveStatus(dto: SessionStatusDto?): SessionState? {
        if (dto == null) return null
        LOG.debug { "${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} evt=session.status ${ChatLogSummary.status(dto)}" }
        return when (dto.type) {
            "busy" -> SessionState.Busy(KiloBundle.message("session.status.considering"))
            "retry" -> SessionState.Retry(
                message = dto.message ?: "",
                attempt = dto.attempt ?: 0,
                next = dto.next ?: 0L,
            )
            "offline" -> SessionState.Offline(
                message = dto.message ?: "",
                requestId = dto.requestID ?: "",
            )
            else -> null  // idle or unknown — the transcript decides
        }
    }

    private fun seedOutcome() {
        val tail = model.messages().lastOrNull { it.info.role == "assistant" } ?: return
        val err = tail.info.error
        if (err == null) {
            val ended = TurnOutcome.incomplete(tail.info.finish) ?: return
            model.setState(SessionState.TurnEnded(ended, tail.info.finish))
            return
        }
        if (err.aborted) {
            model.setState(SessionState.TurnEnded(Outcome.INTERRUPTED))
            return
        }
        model.setState(SessionState.Error(err.message ?: err.type, err.type))
    }

    private fun handle(event: ChatEventDto) {
        if (event is ChatEventDto.Resnapshot && ref is SessionRef.Hosted) {
            resnapshot(event.phase)
            return
        }
        replay?.let {
            it.add(event)
            return
        }
        if (ref is SessionRef.Hosted) promptRevision++
        LOG.debug { ChatLogSummary.event(event) }
        when (event) {
            is ChatEventDto.MessageUpdated -> {
                if (event.info.id == initial?.messageID) initial = null
                val added = model.upsertMessage(event.info)
                syncMessagePrefs(event.info)
                if (added) showSession()
            }

            is ChatEventDto.PartUpdated -> {
                if (childIds.contains(event.sessionID)) {
                    if (event.part.type == "tool") model.upsertChildTool(event.sessionID, event.part)
                    return
                }
                partType = event.part.type
                tool = event.part.tool
                val key = PartKey(event.part.messageID, event.part.id)
                val prev = content(event.part.messageID, event.part.id)
                val child = childID(event.part)
                val old = childParts[key]
                if (old != null && old != child) untrackChild(key)
                model.updateContent(event.part.messageID, event.part)
                val next = content(event.part.messageID, event.part.id)
                if (next != null && next != prev) {
                    snapshots[key] = next
                } else {
                    snapshots.remove(key)
                }
                val s = model.state
                if (s is SessionState.Busy || s is SessionState.Retry || s is SessionState.Offline) {
                    model.setState(SessionState.Busy(status()))
                }
                if (child != null) trackChild(key, child)
            }

            is ChatEventDto.PartDelta -> {
                if (event.field == "text") {
                    val delta = glue(event.messageID, event.partID, event.delta)
                    if (delta.isNotEmpty()) model.appendDelta(event.messageID, event.partID, delta)
                }
            }

            is ChatEventDto.PartRemoved -> {
                if (childIds.contains(event.sessionID)) {
                    model.removeChildTool(event.sessionID, event.partID)
                    return
                }
                val key = PartKey(event.messageID, event.partID)
                snapshots.remove(key)
                untrackChild(key)
                model.removeContent(event.messageID, event.partID)
            }

            is ChatEventDto.TurnOpen -> {
                partType = null
                tool = null
                stopRequested = false
                cancelReason = null
                if (revertOp != null) {
                    revertDeferred = SessionState.Busy(KiloBundle.message("session.status.considering"))
                    return
                }
                model.setState(SessionState.Busy(KiloBundle.message("session.status.considering")))
            }

            is ChatEventDto.TurnClose -> {
                partType = null
                tool = null
                if (revertOp != null) {
                    revertDeferred = SessionState.Idle
                    return
                }
                // The turn is done, so any still-queued permission for it is a ghost the CLI abandoned
                // server-side without a reply event — drop it before deciding whether to keep a card.
                purgePending(event.sessionID)
                // Keep pending questions visible for follow-up flows that arrive just before close.
                val current = model.state
                if (current is SessionState.AwaitingQuestion) return
                if (current is SessionState.AwaitingPermission) return
                if (current is SessionState.LoginRequired) return
                if (current is SessionState.Error && event.reason != "completed") return
                val finish = model.messages().lastOrNull { it.info.role == "assistant" }?.info?.finish
                val ended = if (current is SessionState.Error) null else TurnOutcome.classify(event.reason, finish)
                val detail = event.error?.trim()?.takeIf { it.isNotEmpty() && ended == Outcome.FAILED }
                if (event.reason == "completed") {
                    capture("Task Completed", sessionProps(event.sessionID) + mapOf("finish" to (finish ?: "none")))
                }
                when {
                    ended != null -> model.setState(SessionState.TurnEnded(ended, finish, detail))
                    event.reason == "completed" -> {
                        model.setState(SessionState.Idle)
                    }
                    current is SessionState.Busy || current is SessionState.Retry || current is SessionState.Offline -> model.setState(SessionState.Idle)
                }
            }

            is ChatEventDto.SessionCreated -> adoptFollowup(event.info)

            is ChatEventDto.Error -> {
                if (event.error?.aborted != true || unrequested(event.error)) {
                    capture("Session Error", sessionProps(event.sessionID) + mapOf("context" to "event", "errorClass" to (event.error?.type ?: "unknown")))
                }
                error(event, true)
            }

            is ChatEventDto.MessageRemoved -> {
                snapshots.keys.removeAll { it.messageId == event.messageID }
                untrackChildren(event.messageID)
                model.removeMessage(event.messageID)
            }

            is ChatEventDto.MessageTerminal -> model.setTerminal(event)

            is ChatEventDto.PermissionAsked -> {
                asked(event)
            }

            is ChatEventDto.PermissionReplied -> {
                replied(event)
            }

            is ChatEventDto.QuestionAsked -> {
                asked(event)
            }

            is ChatEventDto.QuestionReplied -> {
                replied(event)
            }

            is ChatEventDto.QuestionRejected -> {
                rejected(event)
            }

            is ChatEventDto.SessionStatusChanged -> {
                status(event.status)
            }

            is ChatEventDto.SessionUpdated -> model.setSession(event.session)

            is ChatEventDto.SessionIdle -> {
                idle()
            }

            is ChatEventDto.SessionQueueChanged -> updateModel { model.setQueued(event.queued.toSet()) }

            is ChatEventDto.SessionCompacted -> {
                capture("Context Condensed", sessionProps(event.sessionID))
                model.markCompacted()
            }
            is ChatEventDto.SessionDiffChanged -> model.setDiff(event.diff)
            is ChatEventDto.TodoUpdated -> model.setTodos(event.todos)
            is ChatEventDto.SessionInterrupted -> interrupted(event)
            is ChatEventDto.Resnapshot -> Unit
        }
    }

    /** Commit a materialized hosted replay at its fence, before applying the buffered live tail. */
    @RequiresEdt
    private fun resnapshot(phase: String) {
        val target = ref as? SessionRef.Hosted ?: return
        val id = target.id
        if (phase == "start") {
            epoch++
            promptRevision++
            hydration?.cancel()
            hydration = null
            updates.holdFlush(false)
            replay = mutableListOf()
            return
        }
        if (hydration?.isActive == true) return
        val events = replay
        if (events != null) {
            replay = null
            val messages = linkedMapOf<String, MessageDto>()
            val parts = linkedMapOf<PartKey, PartDto>()
            events.forEach { event ->
                when (event) {
                    is ChatEventDto.MessageUpdated -> messages[event.info.id] = event.info
                    is ChatEventDto.PartUpdated -> parts[PartKey(event.part.messageID, event.part.id)] = event.part
                    is ChatEventDto.MessageRemoved -> {
                        messages.remove(event.messageID)
                        parts.keys.removeIf { it.messageId == event.messageID }
                    }
                    is ChatEventDto.PartRemoved -> parts.remove(PartKey(event.messageID, event.partID))
                    else -> Unit
                }
            }
            val items = messages.values.sortedBy { it.time.created }.map { message ->
                MessageWithPartsDto(message, parts.filterKeys { it.messageId == message.id }.values.toList())
            }
            snapshots.clear()
            pending.entries.removeIf { it.value.sessionId == id }
            childParts.clear()
            childParts.putAll(children(items))
            model.loadHistory(items)
            restoreInitial()
            events.filterIsInstance<ChatEventDto.MessageTerminal>().forEach(model::setTerminal)
            syncHistoryAgent(items)
            events.filterIsInstance<ChatEventDto.SessionDiffChanged>().lastOrNull()?.let { model.setDiff(it.diff) }
            events.filterIsInstance<ChatEventDto.TodoUpdated>().lastOrNull()?.let { model.setTodos(it.todos) }
            val dto = events.filterIsInstance<ChatEventDto.SessionStatusChanged>().lastOrNull()
            if (dto != null) status(dto.status)
            val permissions = linkedMapOf<String, PermissionRequestDto>()
            val questions = linkedMapOf<String, QuestionRequestDto>()
            val resolved = mutableSetOf<String>()
            events.forEach { event ->
                when (event) {
                    is ChatEventDto.PermissionAsked -> {
                        resolved.remove(event.request.id)
                        permissions[event.request.id] = event.request
                    }
                    is ChatEventDto.PermissionReplied -> {
                        permissions.remove(event.requestID)
                        resolved.add(event.requestID)
                    }
                    is ChatEventDto.QuestionAsked -> {
                        resolved.remove(event.request.id)
                        questions[event.request.id] = event.request
                    }
                    is ChatEventDto.QuestionReplied -> {
                        questions.remove(event.requestID)
                        resolved.add(event.requestID)
                    }
                    is ChatEventDto.QuestionRejected -> {
                        questions.remove(event.requestID)
                        resolved.add(event.requestID)
                    }
                    else -> Unit
                }
            }
            // Replay must never auto-approve historical requests; only the successful live probe may do that.
            permissions.values.map { toPermission(it, isHosted) }.forEach(::enqueue)
            if (questions.isNotEmpty()) model.setState(SessionState.AwaitingQuestion(toQuestion(questions.values.last())))
            else if (permissions.isNotEmpty()) promote()
            events.filterIsInstance<ChatEventDto.SessionUpdated>().lastOrNull()?.let { model.setSession(it.session) }
            if (sessionLoadState is SessionLoadState.Loading) setSessionLoadState(SessionLoadState.Idle)
            showSession()
            refreshVisibility()
            promptRevision++
            val revision = promptRevision
            cs.launch { recoverPending(id, revision, "hosted-fence", resolved) }
            return
        }
        val generation = ++epoch
        val revision = promptRevision
        replay = mutableListOf()
        updates.holdFlush(true)
        hydration = cs.launch {
            try {
                val session = runCatching { sessions.get(id, directory) }.getOrNull()
                val items = sessions.messages(id, directory)
                runEdt {
                    if (disposed) return@runEdt
                    if (sid != id) return@runEdt
                    if (generation != epoch) return@runEdt
                    val tail = replay.orEmpty().toList()
                    replay = null
                    updateModel {
                        snapshots.clear()
                        this@SessionController.model.loadHistory(items)
                        restoreInitial()
                        if (session != null) this@SessionController.model.setSession(session)
                        tail.forEach(::handle)
                    }
                    showSession()
                    refreshVisibility()
                }
                recoverPending(id, revision, "hosted-reconnect")
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                LOG.warn("${ChatLogSummary.sid(id)} kind=hosted-resnapshot failed message=${e.message}", e)
            } finally {
                runEdt {
                    if (generation == epoch) {
                        val tail = replay.orEmpty().toList()
                        replay = null
                        if (!disposed) updateModel { tail.forEach(::handle) }
                        updates.holdFlush(false)
                        updates.requestFlush(true)
                    }
                }
            }
        }
    }

    private fun glue(messageId: String, partId: String, delta: String): String {
        if (delta.isEmpty()) return delta
        val key = PartKey(messageId, partId)
        val cur = snapshots[key] ?: return delta
        val span = (minOf(cur.length, delta.length) downTo 1)
            .firstOrNull { n -> cur.regionMatches(cur.length - n, delta, 0, n) } ?: 0
        if (span == delta.length) {
            snapshots.remove(key)
            return ""
        }
        snapshots.remove(key)
        return delta.substring(span)
    }

    private fun content(messageId: String, partId: String): String? = when (val content = model.content(messageId, partId)) {
        is Text -> content.content.toString()
        is Reasoning -> content.content.toString()
        else -> null
    }

    private fun handleHidden(event: ChatEventDto): Boolean {
        return when (event) {
            is ChatEventDto.Error,
            is ChatEventDto.MessageTerminal,
            is ChatEventDto.SessionInterrupted,
            is ChatEventDto.PermissionAsked,
            is ChatEventDto.PermissionReplied,
            is ChatEventDto.QuestionAsked,
            is ChatEventDto.QuestionReplied,
            is ChatEventDto.QuestionRejected,
            is ChatEventDto.SessionStatusChanged,
            is ChatEventDto.SessionUpdated,
            is ChatEventDto.SessionIdle,
            is ChatEventDto.SessionQueueChanged -> {
                edt {
                    if (disposed) return@edt
                    updateModel {
                        if (ref is SessionRef.Hosted) handle(event) else handleMetadata(event)
                    }
                }
                true
            }
            else -> false
        }
    }

    private fun handleMetadata(event: ChatEventDto) {
        if (promptEvent(event)) LOG.info("${ChatLogSummary.sid(sid ?: ref?.key ?: "pending")} evt=${ChatLogSummary.eventBody(event)}")
        else LOG.debug { ChatLogSummary.event(event) }
        when (event) {
            is ChatEventDto.Error -> error(event, false)
            is ChatEventDto.SessionInterrupted -> interrupted(event)
            is ChatEventDto.PermissionAsked -> asked(event)
            is ChatEventDto.PermissionReplied -> replied(event)
            is ChatEventDto.QuestionAsked -> asked(event)
            is ChatEventDto.QuestionReplied -> replied(event)
            is ChatEventDto.QuestionRejected -> rejected(event)
            is ChatEventDto.SessionStatusChanged -> status(event.status)
            is ChatEventDto.SessionUpdated -> model.setSession(event.session)
            is ChatEventDto.SessionIdle -> idle()
            is ChatEventDto.SessionQueueChanged -> model.setQueued(event.queued.toSet())
            else -> Unit
        }
    }

    private fun error(event: ChatEventDto.Error, reveal: Boolean) {
        partType = null
        tool = null
        val err = event.error
        val signedOut = isSignedOut(err)
        if (signedOut || isPaidModelAuthRequired(err)) {
            loginRetry = retryPrompt()
            if (reveal) showSession()
            capture("Account Overlay Shown", sessionProps(event.sessionID) + mapOf(
                "surface" to "session",
                "reason" to loginReason(signedOut),
            ))
            if (signedOut) {
                // The account still held looks signed in, so User Profile would offer no login and
                // the next app update would resend into the same rejection. Re-read it, and hold
                // the resume until it has cleared.
                stale = model.app.profile != null
                app.refreshProfileAsync()
            }
            val key = if (signedOut) "session.login.signedOut.description" else "session.login.required.description"
            model.setState(SessionState.LoginRequired(KiloBundle.message(key), signedOut))
            return
        }
        if (err != null && err.aborted) {
            if (stopRequested) return
            surfaceCancelled(event.sessionID, err.type)
            return
        }
        val msg = err?.message ?: err?.type ?: KiloBundle.message("session.error.unknown")
        model.setState(SessionState.Error(msg, err?.type, policy = err?.policy == true))
    }

    /**
     * Whether an abort arrived that this UI never asked for.
     *
     * The CLI cannot tell us: it reports a Stop and a server-side cancellation with the same
     * `MessageAbortedError`, so only the client knows whether it pressed Stop. Everything else —
     * a config reload disposing instances, a session deleted elsewhere, another editor aborting the
     * same session — lands here and has to be explained rather than passed off as the user's doing.
     */
    private fun unrequested(err: MessageErrorDto?): Boolean = err != null && err.aborted && !stopRequested

    /**
     * Report a cancellation nobody in this UI asked for.
     *
     * Uses [SessionState.Error] rather than an interrupted outcome so the transcript prints the reason
     * and offers Retry: the turn lost its work, which is a failure however politely the CLI phrased it.
     * The balloon is for the case that caused this to exist — a session cancelled in a worktree the
     * user is not currently looking at, which the transcript alone can never tell them about.
     */
    private fun surfaceCancelled(session: String?, kind: String) {
        val reason = cancelReason
        val text = cancelledMessage(reason)
        LOG.warn("${ChatLogSummary.sid(session ?: sid ?: "?")} kind=cancelled requested=false reason=${reason ?: "unknown"}")
        model.setState(SessionState.Error(text, kind))
        notify(KiloBundle.message("session.cancelled.title"), text)
    }

    private fun cancelledMessage(reason: String?): String = when (reason) {
        ChatEventDto.SessionInterrupted.RELOAD -> KiloBundle.message("session.cancelled.reload")
        else -> KiloBundle.message("session.cancelled.unknown")
    }

    /**
     * Record why the CLI stopped this turn, and re-label an already-visible cancellation.
     *
     * This races the abort it explains — the CLI publishes the cancellation before it finishes
     * disposing, and the disposal event that names the cause can land on either side of it. Handling
     * both orders here keeps the reason out of the ordering's hands.
     */
    private fun interrupted(event: ChatEventDto.SessionInterrupted) {
        if (cancelReason == event.reason) return
        cancelReason = event.reason
        val current = model.state
        // Only a cancellation already on screen needs relabelling, and only [surfaceCancelled] puts the
        // abort's name on an error state — a provider failure carries its own reason and keeps it.
        if (current !is SessionState.Error) return
        if (current.kind != MessageErrorDto.ABORTED) return
        model.setState(SessionState.Error(cancelledMessage(event.reason), current.kind))
    }

    private fun asked(event: ChatEventDto.PermissionAsked) {
        promptRevision++
        approve(toPermission(event.request, isHosted))
        reapplyBackgroundAgents()
    }

    private fun replied(event: ChatEventDto.PermissionReplied) {
        promptRevision++
        val current = model.state
        val front = current is SessionState.AwaitingPermission && current.permission.id == event.requestID
        pending.remove(event.requestID)
        reapplyBackgroundAgents()
        // Front card resolved: advance to the next queued permission, else resume Busy.
        if (front) {
            model.setState(afterResolve())
            return
        }
        // A queued (non-front) permission or an unrelated prompt is active: leave it in place.
        if (current is SessionState.AwaitingPermission || current is SessionState.AwaitingQuestion) return
        // Otherwise (busy/idle/etc.) only surface a still-queued permission; never force Busy.
        promote()
    }

    private fun asked(event: ChatEventDto.QuestionAsked) {
        promptRevision++
        model.setState(SessionState.AwaitingQuestion(toQuestion(event.request)))
    }

    private fun replied(event: ChatEventDto.QuestionReplied) {
        promptRevision++
        val current = model.state
        if (current is SessionState.AwaitingQuestion && current.question.id == event.requestID) {
            model.setState(afterResolve())
        }
    }

    private fun rejected(event: ChatEventDto.QuestionRejected) {
        promptRevision++
        val current = model.state
        if (current is SessionState.AwaitingQuestion && current.question.id == event.requestID) {
            model.setState(afterResolve(idle = true))
        }
    }

    private fun afterResolve(idle: Boolean = false): SessionState {
        return pending.values.firstOrNull()?.let { SessionState.AwaitingPermission(it) }
            ?: if (idle) SessionState.Idle else SessionState.Busy(KiloBundle.message("session.status.considering"))
    }

    @RequiresEdt
    private fun enqueue(perm: Permission) {
        // Core can upgrade a pending request in place. A late machine refusal must not undo it.
        if (pending[perm.id]?.manual == true && !perm.manual) return
        pending[perm.id] = perm
        val current = model.state as? SessionState.AwaitingPermission ?: return
        if (current.permission.id == perm.id && current.permission.approvalKey != perm.approvalKey) {
            model.setState(SessionState.AwaitingPermission(perm))
        }
    }

    private fun promote() {
        val perm = pending.values.firstOrNull() ?: return
        model.setState(SessionState.AwaitingPermission(perm))
    }

    /**
     * Queue [perm] and surface it if no card/question is already up. Wrapped in updateModel so the
     * transcript's bottom-follow is preserved (permission cards live inside the scroll pane), and
     * kept synchronous so callers on the EDT enqueue in arrival (FIFO) order.
     */
    @RequiresEdt
    private fun show(perm: Permission) = updateModel {
        enqueue(perm)
        if (model.state !is SessionState.AwaitingPermission && model.state !is SessionState.AwaitingQuestion) {
            promote()
        }
    }

    /**
     * Drop queued permissions for [session] and clear/re-promote the visible card when it belonged to
     * one of them. The CLI deletes an outstanding permission server-side on turn interruption without
     * emitting permission.replied (`Permission.ask` cleans up in `Effect.ensuring`), so on TurnClose /
     * idle / child untrack a still-queued entry is a ghost that would otherwise resurface on the next
     * promote() and fail to reply with NotFoundError.
     */
    @RequiresEdt
    private fun purgePending(session: String?) {
        if (session == null) return
        val removed = pending.entries.removeIf { it.value.sessionId == session }
        if (!removed) return
        reapplyBackgroundAgents()
        val current = model.state
        if (current is SessionState.AwaitingPermission && current.permission.sessionId == session) {
            model.setState(afterResolve(idle = true))
        }
    }

    private fun status(dto: SessionStatusDto) {
        if (revertOp != null) {
            revertDeferred = when (dto.type) {
                "idle" -> SessionState.Idle
                "busy" -> SessionState.Busy(KiloBundle.message("session.status.considering"))
                "retry" -> SessionState.Retry(dto.message ?: "", dto.attempt ?: 0, dto.next ?: 0L)
                "offline" -> SessionState.Offline(dto.message ?: "", dto.requestID ?: "")
                else -> revertDeferred
            }
            return
        }
        val state = when (dto.type) {
            "idle" -> {
                val current = model.state
                if (current is SessionState.Error
                    || current is SessionState.TurnEnded
                    || current is SessionState.LoginRequired
                    || current is SessionState.Reverting
                    || current is SessionState.AwaitingQuestion
                ) return
                purgePending(sid)
                // purgePending may promote a still-queued permission from another (unpurged) child
                // session; mirror idle() and leave that card in place rather than clobbering it with Idle.
                if (model.state is SessionState.AwaitingPermission) return
                SessionState.Idle
            }
            "busy" -> when (model.state) {
                is SessionState.Loading,
                is SessionState.Idle,
                is SessionState.Error,
                is SessionState.TurnEnded ->
                    SessionState.Busy(KiloBundle.message("session.status.considering"))
                else -> return // already in a more specific phase
            }
            "retry" -> SessionState.Retry(
                message = dto.message ?: "",
                attempt = dto.attempt ?: 0,
                next = dto.next ?: 0L,
            )
            "offline" -> SessionState.Offline(
                message = dto.message ?: "",
                requestId = dto.requestID ?: "",
            )
            else -> return
        }
        model.setState(state)
    }

    private fun beginReverting(text: String, kind: SessionState.Reverting.Kind, message: String? = null): RevertOp? {
        assertEdt()
        if (revertOp != null) return null
        val op = RevertOp(++revertSeq)
        revertOp = op
        // Start with no deferred state; only turn/status transitions that actually arrive while the
        // revert is held are recorded, so an aborted turn releases to Idle and a still-active turn
        // (e.g. one that opened after the busy check) releases back to Busy.
        revertDeferred = null
        model.setState(SessionState.Reverting(text, kind, message))
        startRevertWatchdog(op)
        return op
    }

    private fun startRevertWatchdog(op: RevertOp) {
        assertEdt()
        stopRevertWatchdog()
        val ms = revertTimeoutMs.coerceIn(1, Int.MAX_VALUE.toLong()).toInt()
        revertWatchdog = timers.timer(ms, repeats = false) { onRevertTimeout(op) }.also { it.start() }
    }

    private fun stopRevertWatchdog() {
        revertWatchdog?.stop()
        revertWatchdog = null
    }

    private fun onRevertTimeout(op: RevertOp) {
        assertEdt()
        if (revertOp?.key != op.key) return
        LOG.warn("${ChatLogSummary.sid(sid ?: "?")} kind=revert timeout=true after=${revertTimeoutMs}ms")
        stopRevertWatchdog()
        sid?.let { capture("Session Revert Timeout", sessionProps(it)) }
        revertJob?.cancel()
        failReverting(op, RuntimeException(KiloBundle.message("session.error.revert.timeout")))
    }

    private fun clearReverting(op: RevertOp) {
        assertEdt()
        if (revertOp?.key != op.key) return
        stopRevertWatchdog()
        revertJob = null
        revertOp = null
        reconcileReverting()
    }

    private fun cancelReverting(op: RevertOp) {
        assertEdt()
        if (revertOp?.key != op.key) return
        stopRevertWatchdog()
        revertJob = null
        revertOp = null
        reconcileReverting()
    }

    // Release the revert lock back to whatever turn/status transition arrived while it was held,
    // so an underlying server turn is restored instead of leaving an idle prompt over an active turn.
    private fun reconcileReverting() {
        assertEdt()
        val next = revertDeferred ?: SessionState.Idle
        revertDeferred = null
        if (model.state is SessionState.Reverting) model.setState(next)
    }

    private fun failReverting(op: RevertOp, e: Exception) {
        assertEdt()
        if (revertOp?.key != op.key) return
        stopRevertWatchdog()
        revertJob = null
        revertOp = null
        // A failed revert surfaces the error explicitly; drop any deferred turn state.
        revertDeferred = null
        model.setState(SessionState.Error(e.message ?: KiloBundle.message("session.error.unknown")))
    }

    private fun idle() {
        if (revertOp != null) {
            revertDeferred = SessionState.Idle
            return
        }
        // An idle session cannot have a live permission outstanding — purge any ghost left by an
        // abort/error that originated on the server or another client (local abort() already clears).
        purgePending(sid)
        // Treat session.idle as an explicit signal to return to Idle.
        // Only apply if we're not in a more specific non-terminal state.
        val current = model.state
        if (current !is SessionState.Error
            && current !is SessionState.TurnEnded
            && current !is SessionState.AwaitingPermission
            && current !is SessionState.AwaitingQuestion
            && current !is SessionState.LoginRequired
            && current !is SessionState.Reverting
        ) {
            model.setState(SessionState.Idle)
        }
    }

    /**
     * Replays the last user message with the agent/model recorded on it.
     *
     * Login resume needs exactly this: the user authenticated for the model that demanded it, so
     * resuming must use that model rather than whatever is selected now.
     */
    private fun retryPrompt(): PromptDto? {
        val msg = model.messages().lastOrNull { it.info.role == "user" } ?: return null
        if (ref is SessionRef.Hosted) return null
        return PromptDto(
            parts = emptyList(),
            messageID = msg.info.id,
            providerID = msg.info.providerID,
            modelID = msg.info.modelID,
            agent = msg.info.agent,
            variant = model.variant?.takeIf { it in model.variants },
            noReply = false,
        )
    }

    /**
     * Like [retryPrompt], but honours the *current* model/agent/effort selection.
     *
     * A turn usually fails because of the model it ran with — missing credentials, provider overload,
     * context limit — so switching model or effort and pressing Retry has to pick that change up.
     * Resolution mirrors [promptDto]; the recorded values are only a fallback for when no selection has
     * resolved yet.
     */
    private fun retryPromptCurrent(): PromptDto? {
        val base = retryPrompt() ?: return null
        val sel = model.model?.let(::parseModel)
        return base.copy(
            providerID = sel?.first ?: base.providerID,
            modelID = sel?.second ?: base.modelID,
            agent = model.agent ?: base.agent,
        )
    }

    private fun resumeAfterLogin() {
        assertEdt()
        val retry = loginRetry
        loginRetry = null
        if (retry == null) {
            model.setState(SessionState.Idle)
            return
        }
        val id = sid
        if (id == null) {
            model.setState(SessionState.Idle)
            return
        }
        model.setState(SessionState.Busy(KiloBundle.message("session.status.considering")))
        cs.launch {
            try {
                sessions.prompt(id, directory, retry)
                LOG.debug { "${ChatLogSummary.sid(id)} kind=login-resume dispatched=true" }
            } catch (e: Exception) {
                LOG.warn("${ChatLogSummary.sid(id)} kind=login-resume dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
                edt {
                    if (disposed) return@edt
                    model.setState(e.promptError())
                }
            }
        }
    }

    private fun promptDto(
        text: String,
        files: List<PromptPartDto> = emptyList(),
        editorContext: EditorContextDto? = null,
        select: PromptSelection? = null,
        injectedTitle: String? = null,
    ): PromptDto {
        val sel = model.model?.let(::parseModel)
        val provider = select?.provider ?: sel?.first
        val modelId = select?.model ?: sel?.second
        val agent = select?.agent ?: model.agent
        // An explicit variant comes from the dialog before the model catalog is loaded, so it can't
        // be validated against model.variants yet; only the fallback is filtered.
        val variant = select?.variant ?: model.variant?.takeIf { it in model.variants }
        val parts = buildList {
            text.takeIf { it.isNotBlank() }?.let {
                add(PromptPartDto(type = "text", text = it, injectedTitle = injectedTitle))
            }
            addAll(files)
        }
        return PromptDto(
            parts = parts,
            providerID = provider,
            modelID = modelId,
            agent = agent,
            variant = if (isHosted) null else variant,
            editorContext = if (isHosted) null else editorContext,
        )
    }

    private fun syncModelSelection() {
        val agent = model.agent ?: return
        val providers = model.workspace.providers
        val state = app.models.value
        val cfg = model.app.config
        val auto = resolvedDefaultModel(agent)?.key
        val preferred = messageSelection(agent)
        val selected = preferred?.key ?: resolveSessionModel(
            providers = providers,
            agent = agent,
            state = state,
            config = cfg,
            default = auto?.let(::modelSelection),
        )?.key
        model.defaultModel = auto
        selectResolvedModel(selected)
        model.modelOverride = (preferred == null || prefOverride) && selected != auto
    }

    private fun resolvedDefaultModel(agent: String): ModelSelectionDto? {
        val first = model.models.firstOrNull()?.let { ModelSelectionDto(it.provider, it.id) }
        return resolveSessionDefaultModel(
            providers = model.workspace.providers,
            agent = agent,
            state = app.models.value,
            config = model.app.config,
            ready = model.app.status == KiloAppStatusDto.READY,
            first = first,
        )
    }

    private fun selectResolvedModel(key: String?) {
        if (isHosted) {
            val selected = key?.takeIf { it.startsWith("$KILO_PROVIDER/") && item(it) != null }
                ?: model.models.firstOrNull { it.id == "kilo-auto/free" }?.key
                ?: model.models.firstOrNull()?.key
            model.model = selected
            model.variants = emptyList()
            model.variant = null
            model.refreshHeader()
            return
        }
        model.model = key
        val item = key?.let(::item)
        model.variants = item?.variants ?: emptyList()
        val pref = prefVariant?.takeIf { prefVariantKey == key }
        val configured = model.agent?.let { model.app.config?.agent?.get(it) }
            ?.takeIf { it.model == key }?.variant
        val saved = key?.let { app.models.value.variant[it] }
        model.variant = pref?.takeIf { it in model.variants }
            ?: configured?.takeIf { it in model.variants }
            ?: saved?.takeIf { it in model.variants }
            ?: model.variants.firstOrNull()
        model.refreshHeader()
    }

    private fun item(key: String): ModelItem? = model.models.firstOrNull { it.key == key }

    private fun messageSelection(agent: String): ModelSelectionDto? {
        if (prefAgent != null && prefAgent != agent) return null
        return validModelSelection(model.workspace.providers, prefModel?.let(::modelSelection))
    }

    private fun handle(events: List<ChatEventDto>) {
        updateModel {
            for (event in events) handle(event)
        }
    }

    private fun adoptFollowup(session: SessionDto) {
        assertEdt()
        val item = followup ?: return
        if (System.currentTimeMillis() - item.time > FOLLOWUP_TTL_MS) {
            followup = null
            return
        }
        if (pathKey(item.dir) != pathKey(session.directory)) return
        // The created-session payload carries no creator, so the handoff binds to what it does carry: the
        // session this answer produced is a root session of the answered question's directory, created
        // after the answer. The anchor is a CLI stamp and may be absent, and a candidate whose own created
        // time is unstamped (0.0, the CLI's unknown sentinel) cannot be ordered against it: either case
        // skips the comparison, leaving the directory, root, not-the-asking-session and child gates.
        // A candidate that does not qualify leaves the arming in place, so the intended session still
        // opens when it arrives.
        if (session.id == item.session) return
        if (session.parentID != null) return
        if (session.id in childIds) return
        val since = item.since
        if (since != null && session.time.created > 0.0 && session.time.created < since) return
        followup = null
        LOG.debug { "${ChatLogSummary.sid(session.id)} kind=followup adopt=true rid=${item.question}" }
        open(SessionRef.Local(session))
    }

    /**
     * Mode a session with no history of its own opens in.
     *
     * The last mode the picker selected wins, so switching mode still sticks across new sessions and
     * IDE restarts without the CLI's global config — the write that used to provide this also tore
     * down every instance the CLI held. Falls back to the CLI default when the remembered mode is
     * gone (renamed, hidden, or removed from a different config).
     */
    private fun seedAgent(agents: AgentsDto?): String? {
        return resolveSessionAgent(agents, KiloPluginSettings.getAgent())
    }

    private fun syncHistoryAgent(items: List<MessageWithPartsDto>) {
        val before = model.prefs()
        val agent = items
            .map { it.info }
            .filter { messageAgent(it) != null }
            .maxByOrNull { it.time.created }
        val msg = items
            .map { it.info }
            .filter { it.role == "user" && messageModel(it) != null }
            .maxByOrNull { it.time.created }
        agentTime = agent?.time?.created
        modelTime = msg?.time?.created
        messageAgent(agent)?.let { model.agent = it }
        prefModel = messageModel(msg)
        prefAgent = messageAgent(msg) ?: model.agent
        prefOverride = false
        syncModelSelection()
        if (model.prefs() != before) fire(SessionControllerEvent.WorkspaceReady)
    }

    private fun syncMessagePrefs(info: MessageDto) {
        val before = model.prefs()
        val agent = messageAgent(info)
        val prior = agentTime
        if (agent != null && (info.time.created >= (prior ?: Double.NEGATIVE_INFINITY))) {
            agentTime = info.time.created
            model.agent = agent
        }
        val key = messageModel(info)
        val last = modelTime
        if (info.role == "user" && key != null && (info.time.created >= (last ?: Double.NEGATIVE_INFINITY))) {
            val owner = agent ?: model.agent
            prefOverride = prefOverride && prefModel == key && (prefAgent == null || prefAgent == owner)
            modelTime = info.time.created
            prefModel = key
            prefAgent = agent ?: model.agent
        }
        syncModelSelection()
        if (model.prefs() != before) fire(SessionControllerEvent.WorkspaceReady)
    }

    private fun messageAgent(info: MessageDto?): String? {
        val agent = info?.agent?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (model.agents.isNotEmpty() && model.agents.none { it.name == agent }) return null
        return agent
    }

    private fun messageModel(info: MessageDto?): String? {
        val msg = info ?: return null
        val provider = msg.providerID?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val id = msg.modelID?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val key = "$provider/$id"
        if (item(key) == null && model.workspace.providers != null) return null
        return key
    }

    private fun SessionModel.prefs(): Pref = Pref(agent, model, variants, variant, modelOverride)

    private fun updateModel(block: () -> Unit) {
        assertEdt()
        if (disposed) return
        val follow = beforeUpdate()
        block()
        afterUpdate(follow)
    }

    private fun showSession() {
        assertEdt()
        if (!model.showSession) {
            setControllerViewState(SessionControllerEvent.ViewChanged.ShowSession)
        }
    }

    private fun status(): String = when (partType) {
        "reasoning" -> KiloBundle.message("session.status.thinking")
        "text" -> KiloBundle.message("session.status.writing")
        "tool" -> when (tool) {
            "task" -> KiloBundle.message("session.status.delegating")
            "todowrite", "todoread" -> KiloBundle.message("session.status.planning")
            "read" -> KiloBundle.message("session.status.gathering")
            "glob", "grep", "list" -> KiloBundle.message("session.status.searching.codebase")
            "webfetch", "websearch", "codesearch" -> KiloBundle.message("session.status.searching.web")
            "edit", "write" -> KiloBundle.message("session.status.editing")
            "bash" -> KiloBundle.message("session.status.commands")
            else -> KiloBundle.message("session.status.considering")
        }
        else -> KiloBundle.message("session.status.considering")
    }

    fun selectOrganization(org: String?) {
        assertEdt()
        val next = OrganizationTarget(org)
        if (target != null) return
        target = next
        refreshAccountOverlay()
        cs.launch {
            try {
                val result = app.setOrganization(org)
                if (result.superseded) {
                    edt {
                        if (disposed || target != next) return@edt
                        target = null
                        refreshAccountOverlay()
                    }
                    return@launch
                }
                val error = result.error
                if (error != null) {
                    capture("Account Connect Failed", mapOf("stage" to "organization", "errorClass" to accountErrorToken(error)))
                    LOG.warn("account switch failed org=$org resource=${error.resource} status=${error.status}")
                    edt {
                        if (disposed) return@edt
                        target = null
                        refreshAccountOverlay()
                        // The switch finished, so reverting the picker is right; without this the
                        // overlay would quietly show the previous account with no way to find out why.
                        // A refused switch carries its own reason and shows that instead.
                        reportSwitchFailure(error.takeIf { it.resource == "organization" }?.detail)
                    }
                    return@launch
                }
                capture("Organization Switched", mapOf("target" to if (org == null) "personal" else "organization"))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                capture("Account Connect Failed", mapOf("stage" to "organization", "errorClass" to e::class.java.name))
                LOG.warn("account switch failed org=$org message=${e.message}", e)
                edt {
                    if (disposed) return@edt
                    target = null
                    refreshAccountOverlay()
                }
            }
        }
    }

    /**
     * Report an organization switch whose follow-up account read did not complete.
     *
     * The switch itself finished, so the previous account stays on screen. The balloon names that
     * outcome and its action opens the page that can re-read the details.
     */
    private fun reportSwitchFailure(detail: String? = null) {
        notifyAction(
            detail ?: KiloBundle.message("profile.notice.switchUnavailable"),
            null,
            KiloBundle.message("profile.action.accountSettings"),
        ) {
            // The balloon outlives the click by design; a controller disposed in between must not
            // open the page for a session that is gone.
            if (!disposed) openProfile()
        }
    }

    fun openProfile() {
        assertEdt()
        capture("Profile Settings Opened", mapOf("surface" to "session_overlay"))
        openProfileAction()
    }

    private fun capture(event: String, props: Map<String, String> = emptyMap()) {
        telemetry(event, props)
    }

    private fun sessionProps(id: String? = sid): Map<String, String> = buildMap {
        id?.let { put("sessionId", it) }
        if (ApplicationManager.getApplication().isDispatchThread) {
            model.agent?.let { put("agent", it) }
            model.model?.let { put("model", it) }
        }
    }

    private fun promptProps(files: List<PromptPartDto> = emptyList()): Map<String, String> = buildMap {
        model.agent?.let { put("agent", it) }
        model.model?.let { key ->
            put("model", key)
            parseModel(key)?.let { sel ->
                put("provider", sel.first)
                put("modelId", sel.second)
            }
        }
        model.variant?.takeIf { it in model.variants }?.let { put("variant", it) }
        // Synthetic parts (e.g. the editor-selection grounding marker) are hidden scaffolding the
        // user never attached, so they must not inflate attachment/mention telemetry.
        val attachments = files.filterNot { it.synthetic == true }
        if (attachments.isNotEmpty()) {
            put("attachmentCount", attachments.size.toString())
            put("mediaAttachmentCount", attachments.count { it.mime?.startsWith("image/") == true || it.mime == "application/pdf" }.toString())
        }
        val mentions = attachments.filter { it.source?.text?.value?.startsWith("@") == true }
        if (mentions.isNotEmpty()) {
            val resources = mentions.count { it.source?.path == "git-changes" }
            put("hasMentions", "true")
            put("mentionCount", mentions.size.toString())
            put("fileMentionCount", (mentions.size - resources).toString())
            put("resourceMentionCount", resources.toString())
        }
    }

    private fun slashProps() = mapOf("hasSlashCommand" to "true", "slashCommandType" to "server")

    private fun bucket(text: String): String = when (text.length) {
        0 -> "empty"
        in 1..80 -> "short"
        in 81..500 -> "medium"
        else -> "long"
    }

    private fun connectionProps(): Map<String, String> = buildMap {
        put("appStatus", model.app.status.name)
        put("workspaceStatus", model.workspace.status.name)
        model.app.error?.let { put("appError", bucketError(it)) }
        model.workspace.error?.let { put("workspaceError", bucketError(it)) }
        put("warningCount", model.workspace.warnings.size.toString())
    }

    private fun bucketError(text: String): String = when {
        text.isBlank() -> "empty"
        text.contains("timed out", ignoreCase = true) -> "timeout"
        text.contains("not connected", ignoreCase = true) -> "not_connected"
        text.contains("connection", ignoreCase = true) -> "connection"
        text.contains("http", ignoreCase = true) -> "http"
        else -> "other"
    }

    fun dismissLoginRequired() {
        assertEdt()
        val current = model.state as? SessionState.LoginRequired
        loginRetry = null
        if (current != null) {
            capture("Account Overlay Dismissed", sessionProps() + mapOf(
                "surface" to "session",
                "reason" to loginReason(current.signedOut),
            ))
            updateModel { model.setState(SessionState.Idle) }
        }
    }

    /**
     * Clears a standalone error card (one with no transcript tail to Retry -- see [canRetry] /
     * [retryTarget]) back to idle. Without this, a send that failed before any message was
     * created (a rejected attachment, or a prompt_async send that failed asynchronously) has no
     * action that ever dismisses it: it just sits there until the next unrelated state change.
     */
    fun dismissError() {
        assertEdt()
        if (model.state !is SessionState.Error) return
        updateModel { model.setState(SessionState.Idle) }
    }

    private fun accountSnapshot(): SessionControllerEvent.AccountOverlaySnapshot {
        val state = model.app
        val prof = state.profile
        val pending = prof == null && state.progress?.profile == ProfileStatusDto.PENDING
        val current = when {
            prof != null -> prof
            pending -> lastProfile
            else -> null
        }
        if (prof != null) {
            lastProfile = prof
            if (target?.org == prof.currentOrgId) target = null
        }
        if (!pending && prof == null) {
            lastProfile = null
            target = null
        }
        return SessionControllerEvent.AccountOverlaySnapshot(
            status = state.status,
            profile = current,
            transient = pending,
            switching = target != null,
            targetOrgId = target?.org,
        )
    }

    private fun showAccountOverlay() {
        acctAllowed = true
        setAccountOverlayState(SessionControllerEvent.AccountOverlayChanged.Show(accountSnapshot()))
    }

    private fun hideAccountOverlay() {
        acctAllowed = false
        setAccountOverlayState(SessionControllerEvent.AccountOverlayChanged.Hide)
    }

    private fun refreshAccountOverlay() {
        if (!acctAllowed) return
        setAccountOverlayState(SessionControllerEvent.AccountOverlayChanged.Show(accountSnapshot()))
    }

    private fun setAccountOverlayState(event: SessionControllerEvent.AccountOverlayChanged) {
        if (acctState == event) return
        fire(event) {
            acctState = event
        }
    }

    private fun refreshRecents(force: Boolean = false) {
        assertEdt()
        if (!canUseRecents()) return
        if (recentsState is RecentsState.Loading) return
        if (recentsState is RecentsState.Loaded && !force) return
        val state = RecentsState.Loading()
        setRecentSessionsState(state)
        cs.launch {
            try {
                val items = sessions.recent(directory, RECENT_LIMIT)
                edt {
                    if (!canUseRecents()) return@edt
                    if (recentsState != state) return@edt
                    setRecentSessionsState(RecentsState.Loaded)
                    if (!canUseRecents()) return@edt
                    publishRecents(items)
                }
            } catch (e: Exception) {
                LOG.warn("kind=session-recent dir=${ChatLogSummary.dir(directory)} failed message=${e.message}", e)
                edt {
                    if (!canUseRecents()) return@edt
                    if (recentsState != state) return@edt
                    // Failed, not Loaded: a later refresh (e.g. after the CLI reconnects) must retry
                    // instead of assuming the empty snapshot is final.
                    setRecentSessionsState(RecentsState.Failed)
                    if (!canUseRecents()) return@edt
                    publishRecents(emptyList())
                }
            }
        }
    }

    private fun publishRecents(items: List<SessionDto>) {
        assertEdt()
        recentsSnapshot = items
        fire(SessionControllerEvent.RecentsChanged)
        setControllerViewState(SessionControllerEvent.ViewChanged.ShowEmpty)
    }

    private fun canUseRecents(): Boolean {
        assertEdt()
        if (disposed) return false
        if (ref != null) return false
        if (sessionLoadState !is SessionLoadState.Idle) return false
        return !model.showSession
    }

    private fun setControllerViewState(event: SessionControllerEvent.ViewChanged) {
        assertEdt()
        if (disposed) return
        // A late empty history load must not re-show the empty screen after a prompt opened the
        // transcript.
        if (event is SessionControllerEvent.ViewChanged.ShowEmpty && model.showSession) return
        if (event is SessionControllerEvent.ViewChanged.ShowSession) openLocal()
        if (viewState == event) return
        fire(event) {
            viewState = event
            if (event is SessionControllerEvent.ViewChanged.ShowSession) {
                model.showSession = true
                setSessionLoadState(SessionLoadState.Idle)
                setRecentSessionsState(RecentsState.Idle)
            }
        }
        when (event) {
            is SessionControllerEvent.ViewChanged.ShowEmpty -> showAccountOverlay()
            is SessionControllerEvent.ViewChanged.ShowProgress -> hideAccountOverlay()
            is SessionControllerEvent.ViewChanged.ShowSession -> hideAccountOverlay()
        }
    }

    private fun openLocal() {
        val session = model.session ?: return
        open(SessionRef.Local(session))
    }

    private fun setConnectionTargetState(event: SessionControllerEvent.ConnectionChanged) {
        assertEdt()
        if (disposed) return
        connectionTargetState = event
        val state = event
        if (event is SessionControllerEvent.ConnectionChanged.Hide || event is SessionControllerEvent.ConnectionChanged.ShowWarning) {
            setVisibleConnectionState(event)
            return
        }
        if (connectionState == event) {
            return
        }
        connectionDelay.run(event, { if (connectionTargetState == state) state else resolveConnectionState() }) {
            if (!disposed) setVisibleConnectionState(it)
        }
    }

    private fun setVisibleConnectionState(event: SessionControllerEvent.ConnectionChanged) {
        assertEdt()
        if (disposed) return
        if (connectionState == event) return
        if (connectionState == null && event is SessionControllerEvent.ConnectionChanged.Hide) {
            connectionState = event
            return
        }
        fire(event) {
            connectionState = event
        }
    }

    @RequiresEdt
    private fun syncConnectionState(refreshed: Boolean = false) {
        assertEdt()
        // Only transient admission failures clear on a confirmed refresh. Never erase historical
        // tool failures or automatically resubmit a rejected operation.
        val recovered = refreshed && model.app.policy.available && model.workspace.policy.available
        if (recovered && model.isReady() && (model.state as? SessionState.Error)?.policy == true) dismissError()
        setConnectionTargetState(resolveConnectionState())
    }

    private fun setSessionLoadState(state: SessionLoadState) {
        assertEdt()
        sessionLoadState = state
    }

    private fun setRecentSessionsState(state: RecentsState) {
        assertEdt()
        recentsState = state
    }

    private fun resolveConnectionState(): SessionControllerEvent.ConnectionChanged {
        assertEdt()
        val app = model.app
        val workspace = model.workspace

        if (app.status == KiloAppStatusDto.ERROR && app.errors.any { it.resource == "connection" && it.status == KiloCliExit.MOVED_TO_V2 }) {
            return SessionControllerEvent.ConnectionChanged.ShowError(
                KiloBundle.message("session.connection.movedToV2"),
                app.errors.toErrorText() ?: app.error,
                restore = true,
            )
        }

        if (app.status == KiloAppStatusDto.ERROR) {
            return SessionControllerEvent.ConnectionChanged.ShowError(
                KiloBundle.message("session.connection.error.app"),
                app.errors.toErrorText() ?: app.error,
            )
        }

        if (app.status == KiloAppStatusDto.DOWNLOADING) {
            return SessionControllerEvent.ConnectionChanged.ShowDownloading(
                app.downloadPercent ?: 0,
                app.downloadVersion,
                app.downloadPlatform,
            )
        }

        if (workspace.status == KiloWorkspaceStatusDto.ERROR) {
            return SessionControllerEvent.ConnectionChanged.ShowError(
                KiloBundle.message("session.connection.error.workspace"),
                workspace.errors.toErrorText() ?: workspace.error,
                "workspace",
            )
        }

        if (workspace.status == KiloWorkspaceStatusDto.UNSUPPORTED) {
            return SessionControllerEvent.ConnectionChanged.ShowError(
                KiloBundle.message("session.connection.unsupported"),
                unsupported(workspace.error, directory),
                "workspace",
            )
        }

        if (workspace.status == KiloWorkspaceStatusDto.MISSING) {
            return SessionControllerEvent.ConnectionChanged.ShowError(
                KiloBundle.message("session.connection.missing"),
                KiloBundle.message("session.connection.missing.detail", workspace.error ?: directory),
                "workspace",
            )
        }

        if (app.status == KiloAppStatusDto.READY && workspace.status == KiloWorkspaceStatusDto.READY) {
            val problem = workspace.policy.problem() ?: app.policy.problem()
            if (problem != null) {
                return SessionControllerEvent.ConnectionChanged.ShowWarning(KiloBundle.message("policy.title"), problem)
            }
            if (workspace.warnings.isEmpty()) return SessionControllerEvent.ConnectionChanged.Hide
            return SessionControllerEvent.ConnectionChanged.ShowWarning(
                summary(workspace.warnings.size),
                workspace.warnings.toWarningText(),
            )
        }

        return SessionControllerEvent.ConnectionChanged.ShowConnecting
    }

    private fun fire(event: SessionControllerEvent, before: (() -> Unit)? = null) {
        LOG.debug { "session=${sid ?: ref?.key ?: "pending"} controller: $event" }
        val application = ApplicationManager.getApplication()
        if (application.isDispatchThread) {
            if (disposed) return
            before?.invoke()
            for (l in listeners) l.onEvent(event)
            return
        }
        application.invokeLater {
            if (disposed) return@invokeLater
            before?.invoke()
            for (l in listeners) l.onEvent(event)
        }
    }

    private fun replay(listener: SessionControllerListener) {
        if (disposed) return
        val app = ApplicationManager.getApplication()
        val block: () -> Unit = {
            if (!disposed) {
                viewState?.let(listener::onEvent)
                listener.onEvent(acctState)
                connectionState?.let(listener::onEvent)
            }
        }
        if (app.isDispatchThread) {
            if (disposed) return
            block()
            return
        }
        app.invokeLater {
            if (disposed) return@invokeLater
            block()
        }
    }

    private fun assertEdt() {
        check(ApplicationManager.getApplication().isDispatchThread) { "SessionController state must be accessed on EDT" }
    }

    private fun runEdt(block: () -> Unit) {
        val application = ApplicationManager.getApplication()
        if (application.isDispatchThread) {
            block()
            return
        }
        application.invokeAndWait(block)
    }

    override fun dispose() {
        runEdt {
            if (disposed) return@runEdt
            disposed = true
            replay = null
            hydration?.cancel()
            hydration = null
            visibilityTimer?.stop()
            visibilityTimer = null
            cancelHostedFallback()
            connectionDelay.dispose()
            cancelSubscriptions()
            promptRecoveryJob?.cancel()
            promptRecoveryJob = null
            reconnectRecoveryJob?.cancel()
            reconnectRecoveryJob = null
            drainJob?.cancel()
            drainJob = null
            revertWatchdog?.stop()
            revertWatchdog = null
            revertJob?.cancel()
            revertJob = null
            revertOp = null
            revertDeferred = null
            val callbacks = enhancements.values.toList()
            enhancements.clear()
            cs.cancel()
            val result = Result.failure<String>(CancellationException("Session controller disposed"))
            callbacks.forEach { it(result) }
        }
    }

    override fun toString(): String {
        val out = mutableListOf<String>()
        val body = model.toString().trim()
        if (body.isNotEmpty()) out.add(body)
        if (out.isNotEmpty()) out.add("")
        out.add(statusLine())
        return out.joinToString("\n")
    }

    private fun statusLine(): String {
        val out = mutableListOf<String>()
        model.agent?.takeIf { it.isNotBlank() }?.let { out.add("[$it]") }
        model.model?.takeIf { it.isNotBlank() }?.let { out.add("[$it]") }

        if (!ready) {
            out.add("[app: ${model.app.status}]")
            out.add("[workspace: ${model.workspace.status}]")
            return out.joinToString(" ")
        }

        when (val state = model.state) {
            is SessionState.Idle -> out.add("[idle]")
            is SessionState.Loading -> out.add("[loading]")
            is SessionState.Busy -> {
                out.add("[busy]")
                out.add("[${state.text.toDumpText()}]")
            }
            is SessionState.Reverting -> {
                out.add("[reverting]")
                out.add("[${state.text.toDumpText()}]")
            }
            is SessionState.AwaitingQuestion -> out.add("[awaiting-question]")
            is SessionState.AwaitingPermission -> out.add("[awaiting-permission]")
            is SessionState.Retry -> {
                out.add("[retry]")
                state.message.takeIf { it.isNotBlank() }?.let { out.add("[$it]") }
            }
            is SessionState.Offline -> {
                out.add("[offline]")
                state.message.takeIf { it.isNotBlank() }?.let { out.add("[$it]") }
            }
            is SessionState.Error -> {
                out.add("[error]")
                out.add("[${state.message}]")
            }
            is SessionState.TurnEnded -> {
                out.add("[${state.outcome.name.lowercase()}]")
                state.detail?.takeIf { it.isNotBlank() }?.let { out.add("[$it]") }
            }
            is SessionState.LoginRequired -> {
                out.add("[login-required]")
                out.add("[${state.message}]")
            }
        }

        return out.joinToString(" ")
    }
}

/** Extracts the child session ID from a task tool part's metadata, or null if not a task part. */
private fun childID(part: PartDto): String? {
    if (part.type != "tool" || part.tool != "task") return null
    return part.metadata["sessionId"]
}

private data class PartKey(val messageId: String, val partId: String)

private fun children(items: List<MessageWithPartsDto>): Map<PartKey, String> = buildMap {
    for (msg in items) {
        for (part in msg.parts) {
            childID(part)?.let { put(PartKey(msg.info.id, part.id), it) }
        }
    }
}

/** Returns true when [event] should be routed from a child subscription. */
private fun isChildEvent(event: ChatEventDto, child: String): Boolean = when (event) {
    is ChatEventDto.PartUpdated -> event.sessionID == child
    is ChatEventDto.PartRemoved -> event.sessionID == child
    is ChatEventDto.PermissionAsked -> event.sessionID == child
    is ChatEventDto.PermissionReplied -> event.sessionID == child
    else -> false
}

/** Returns true when [event]'s sessionID matches [id] (or event has no sessionID, like Error). */
private fun matchesSession(event: ChatEventDto, id: String): Boolean = when (event) {
    is ChatEventDto.MessageUpdated -> event.sessionID == id
    is ChatEventDto.PartUpdated -> event.sessionID == id
    is ChatEventDto.PartDelta -> event.sessionID == id
    is ChatEventDto.PartRemoved -> event.sessionID == id
    is ChatEventDto.TurnOpen -> event.sessionID == id
    is ChatEventDto.TurnClose -> event.sessionID == id
    is ChatEventDto.SessionCreated -> true
    is ChatEventDto.Error -> event.sessionID == null || event.sessionID == id
    is ChatEventDto.MessageRemoved -> event.sessionID == id
    is ChatEventDto.MessageTerminal -> event.sessionID == id
    is ChatEventDto.PermissionAsked -> event.sessionID == id
    is ChatEventDto.PermissionReplied -> event.sessionID == id
    is ChatEventDto.QuestionAsked -> event.sessionID == id
    is ChatEventDto.QuestionReplied -> event.sessionID == id
    is ChatEventDto.QuestionRejected -> event.sessionID == id
    is ChatEventDto.SessionStatusChanged -> event.sessionID == id
    is ChatEventDto.SessionUpdated -> event.sessionID == id
    is ChatEventDto.SessionIdle -> event.sessionID == id
    is ChatEventDto.SessionInterrupted -> event.sessionID == id
    is ChatEventDto.SessionQueueChanged -> event.sessionID == id
    is ChatEventDto.SessionCompacted -> event.sessionID == id
    is ChatEventDto.SessionDiffChanged -> event.sessionID == id
    is ChatEventDto.TodoUpdated -> event.sessionID == id
    is ChatEventDto.Resnapshot -> event.sessionID == id
}

/** Returns true for the rare prompt events whose delivery is worth logging at INFO. */
private fun promptEvent(event: ChatEventDto): Boolean = when (event) {
    is ChatEventDto.PermissionAsked,
    is ChatEventDto.PermissionReplied,
    is ChatEventDto.QuestionAsked,
    is ChatEventDto.QuestionReplied,
    is ChatEventDto.QuestionRejected -> true
    else -> false
}

private fun summary(count: Int): String {
    val base = KiloBundle.message("session.connection.warning.config")
    if (count <= 1) return base
    return "$base ($count)"
}

private fun unsupported(reason: String?, directory: String): String {
    val detail = when (reason) {
        "devcontainer_virtual_filesystem" -> KiloBundle.message("session.connection.unsupported.devcontainer")
        "wsl_virtual_filesystem" -> KiloBundle.message("session.connection.unsupported.wsl")
        "invalid_virtual_path" -> KiloBundle.message("session.connection.unsupported.invalid")
        else -> KiloBundle.message("session.connection.unsupported.unknown")
    }
    val path = KiloBundle.message("session.connection.unsupported.path", directory)
    val options = KiloBundle.message("session.connection.unsupported.options")
    return "$path\n\n$detail\n\n$options"
}

/**
 * An explicit agent / provider / model / reasoning selection to attach to a single prompt. Used by
 * the New Worktree flow so the first turn runs with the mode and model picked in the dialog rather
 * than whatever the freshly-opened session resolves as its default.
 */
data class PromptSelection(
    val agent: String? = null,
    val provider: String? = null,
    val model: String? = null,
    val variant: String? = null,
)

private fun parseModel(value: String): Pair<String, String>? {
    val slash = value.indexOf('/')
    if (slash <= 0 || slash >= value.length - 1) return null
    return value.substring(0, slash) to value.substring(slash + 1)
}

private fun pathKey(value: String): String = runCatching {
    Path.of(value).normalize().toString().trimEnd('/', '\\')
}.getOrElse {
    value.replace('\\', '/').trimEnd('/')
}

private sealed interface RecentsState {
    data object Idle : RecentsState
    data class Loading(val id: Any = Any()) : RecentsState
    data object Loaded : RecentsState
    // The last fetch failed. Unlike Loaded this does not short-circuit a non-forced refresh, so the
    // next workspace-ready (or session change) retries instead of leaving the list permanently empty.
    data object Failed : RecentsState
}

private sealed interface SessionLoadState {
    data object Idle : SessionLoadState
    data class Loading(val id: Any = Any()) : SessionLoadState
}

internal data class ControllerStateSnapshot(
    val showSession: Boolean,
    val viewState: SessionControllerEvent.ViewChanged?,
    val connectionState: SessionControllerEvent.ConnectionChanged?,
    val connectionTargetState: SessionControllerEvent.ConnectionChanged?,
    val refKey: String?,
    val refType: String?,
    val sessionLoadState: String,
    val recentsState: String,
)

private fun List<LoadErrorDto>.toErrorText(): String? {
    val out = mapNotNull { it.toDetailLine() }
    if (out.isEmpty()) return null
    return out.joinToString("\n")
}

private fun List<ConfigWarningDto>.toWarningText(): String? {
    val out = mapNotNull { it.toDetailLine() }
    if (out.isEmpty()) return null
    return out.joinToString("\n\n")
}

private fun LoadErrorDto.toDetailLine(): String? {
    val detail = detail?.trim()?.ifEmpty { null } ?: return null
    if (resource == "connection") return detail
    return "$resource: $detail"
}

private fun ConfigWarningDto.toDetailLine(): String {
    val head = "$path: $message"
    val tail = detail?.trim()?.ifEmpty { null } ?: return head
    return "$head\n$tail"
}

private fun toPermission(dto: PermissionRequestDto, hosted: Boolean): Permission {
    val ref = dto.tool?.let { ToolCallRef(it.messageID, it.callID) }
    val state = dto.metadata["state"]?.takeIf { dto.managed == null && dto.approval == null }?.let { raw ->
        PermissionRequestState.values().firstOrNull { item -> item.name.equals(raw, ignoreCase = true) }
    } ?: PermissionRequestState.PENDING
    val diffs = dto.fileDiffs.map {
        PermissionFileDiff(
            file = it.file,
            patch = it.patch,
            before = it.before,
            after = it.after,
            additions = it.additions,
            deletions = it.deletions,
        )
    }
    val file = dto.filePath
        ?: dto.metadata["filepath"]
        ?: dto.metadata["filePath"]
        ?: dto.metadata["file"]
        ?: dto.metadata["path"]
    val patterns = dto.rules.ifEmpty { dto.always }
    val rules = dto.ruleDecisions.map { it.toRuleCandidate() }
        .ifEmpty { patterns.map { PermissionRuleCandidate(it) } }
    return Permission(
        id = dto.id,
        sessionId = dto.sessionID,
        name = dto.permission,
        patterns = dto.patterns,
        always = dto.always,
        meta = PermissionMeta(
            command = dto.command ?: dto.metadata["command"],
            rules = patterns,
            ruleDecisions = rules,
            diff = dto.metadata["diff"],
            filePath = file,
            fileDiff = diffs.firstOrNull(),
            fileDiffs = diffs,
            raw = dto.metadata,
            skillCommands = dto.skillCommands,
        ),
        message = dto.message ?: dto.metadata["message"],
        tool = ref,
        state = state,
        hosted = hosted,
        managed = dto.managed,
        approval = dto.approval,
    )
}

private fun PermissionRuleDecisionDto.toRuleCandidate(): PermissionRuleCandidate {
    val next = decision.toPermissionRuleDecision()
    val default = defaultDecision.toPermissionRuleDecision()
    return PermissionRuleCandidate(pattern, next, default)
}

private fun String.toPermissionRuleDecision(): PermissionRuleDecision {
    return when (lowercase()) {
        "approved", "allow" -> PermissionRuleDecision.APPROVED
        "denied", "deny" -> PermissionRuleDecision.DENIED
        else -> PermissionRuleDecision.PENDING
    }
}

private fun toQuestion(dto: QuestionRequestDto): Question {
    val ref = dto.tool?.let { ToolCallRef(it.messageID, it.callID) }
    val items = dto.questions.map {
        QuestionItem(
            question = it.question,
            header = it.header,
            options = it.options.map { opt ->
                QuestionOption(
                    label = opt.label,
                    description = opt.description,
                    labelKey = opt.labelKey,
                    descriptionKey = opt.descriptionKey,
                    mode = opt.mode,
                )
            },
            multiple = it.multiple,
            custom = it.custom,
            questionKey = it.questionKey,
            headerKey = it.headerKey,
        )
    }
    return Question(id = dto.id, items = items, tool = ref, blocking = dto.blocking)
}

private fun String.toDumpText(): String {
    val text = lowercase()
        .replace("\u2026", "")
        .replace("…", "")
        .replace(Regex("[^a-z0-9]+"), " ")
        .trim()
    return text
}
