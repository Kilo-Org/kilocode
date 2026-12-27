package ai.kilocode.backend.app

import ai.kilocode.backend.cli.KiloCliDataParser
import ai.kilocode.jetbrains.api.client.DefaultApi
import ai.kilocode.jetbrains.api.infrastructure.ClientException
import ai.kilocode.jetbrains.api.model.SessionHostWorkspace
import ai.kilocode.jetbrains.api.model.SessionHostWorkspaceStatus
import ai.kilocode.log.ChatLogSummary
import ai.kilocode.log.KiloLog
import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.DiffFileDto
import ai.kilocode.rpc.dto.HostedAgentDto
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedDeleteResultDto
import ai.kilocode.rpc.dto.HostedDeletionDto
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedIDs
import ai.kilocode.rpc.dto.HostedMutationResultDto
import ai.kilocode.rpc.dto.HostedProfileDefaultDto
import ai.kilocode.rpc.dto.HostedProviderDto
import ai.kilocode.rpc.dto.HostedStartSessionDto
import ai.kilocode.rpc.dto.HostedSystemEventDto
import ai.kilocode.rpc.dto.HostedWorkspaceDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesRefreshDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangeFileResultDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRequestDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffFileResultDto
import ai.kilocode.rpc.dto.HostedWorkspaceListDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceRefDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceSessionDto
import ai.kilocode.rpc.dto.HostedWorkspaceStatusDto
import ai.kilocode.rpc.dto.MessageWithPartsDto
import ai.kilocode.rpc.dto.PermissionReplyDto
import ai.kilocode.rpc.dto.PermissionRequestDto
import ai.kilocode.rpc.dto.PromptDto
import ai.kilocode.rpc.dto.QuestionReplyDto
import ai.kilocode.rpc.dto.QuestionRequestDto
import ai.kilocode.rpc.dto.SessionDto
import ai.kilocode.rpc.dto.SessionStatusDto
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources
import java.io.IOException
import java.net.HttpURLConnection.HTTP_CONFLICT
import java.util.concurrent.ConcurrentHashMap

/**
 * Local gateway for hosted Cloud workspaces and sessions.
 *
 * The IDE never talks to Cloud. This manager drives the local `kilo serve` Session Host control
 * routes, mints opaque attachments, and sends the native allowlist through those attachments. The
 * provider credential, origin, and native directory stay inside the CLI.
 *
 * **Not an IntelliJ service** — owned by [KiloBackendAppService], started after the CLI is ready and
 * stopped with it. Attachments are in-memory and never survive a CLI restart.
 */
class KiloBackendHostedManager(
    private val cs: CoroutineScope,
    private val log: KiloLog,
) {
    companion object {
        private const val WORKSPACE_LIMIT = "50"
        private const val SESSION_LIMIT = "50"
        private const val MAX_BACKOFF_MS = 10_000L
        private const val INITIAL_BACKOFF_MS = 500L
        private const val OUTPUT_LIMIT = 65_536
        private const val ATTEMPT_LIMIT = 2
        internal const val COLLECTOR_CAPACITY = 128
        private val MODEL = Regex("[a-zA-Z0-9._/\\-:~]{1,255}")
        private val AGENT = Regex("[a-z][a-z0-9-]{0,49}")
        private val MESSAGE = Regex("msg_[0-9a-f]{12}[0-9A-Za-z]{14}")
        private val GITHUB = Regex("[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+")
        private val UUID = Regex("[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
        private const val MAX_REPOSITORY_ID = 9_007_199_254_740_991L
        private const val ENVIRONMENT_PAGE_LIMIT = 50
        private const val UNSUPPORTED = "hosted_workspace_repository_unsupported"
        private const val ACCESS_DENIED = "hosted_workspace_repository_access_denied"
        private const val CATALOG_UNAVAILABLE = "hosted_workspace_repository_catalog_unavailable"
        private const val ENVIRONMENT_UNSUPPORTED = "hosted_workspace_environment_unsupported"
        private const val ENVIRONMENT_CATALOG_UNAVAILABLE = "hosted_workspace_environment_catalog_unavailable"
        private const val ENVIRONMENT_CONFLICT = "hosted_workspace_environment_repository_conflict"
        private val ENVIRONMENT_PLATFORMS = setOf("github", "gitlab", "bitbucket")
        private val SCOPE_ERRORS = setOf("organization_sign_in_required", "organization_mismatch")
        private val REPOSITORY_ERRORS = mapOf(
            "hosted_workspace_repository_scope_required" to 400,
            "hosted_workspace_repository_duplicate" to 400,
            "hosted_workspace_repository_path_conflict" to 400,
            ACCESS_DENIED to 403,
            "hosted_workspace_repository_unavailable" to 404,
            "hosted_workspace_repository_integration_ambiguous" to 409,
            CATALOG_UNAVAILABLE to 503,
            UNSUPPORTED to 503,
        )
        private val ENVIRONMENT_ERRORS = mapOf(
            "hosted_workspace_environment_draft" to setOf(400),
            "hosted_workspace_environment_incompatible" to setOf(400),
            ENVIRONMENT_UNSUPPORTED to setOf(400, 503),
            ENVIRONMENT_CONFLICT to setOf(400),
            "hosted_workspace_environment_foreign" to setOf(403),
            "hosted_workspace_environment_revoked" to setOf(404),
            "hosted_workspace_environment_stale" to setOf(409),
            "hosted_workspace_environment_catalog_unavailable" to setOf(503),
            "session_create_intent_conflict" to setOf(409),
        )
        private val CREATE_CONFLICTS = setOf("creation_in_progress", "operation_key_reuse_mismatch", "session_create_intent_conflict")
    }

    private class Attachment(
        val id: String,
        val session: String,
        val native: String,
        val ref: HostedWorkspaceRefDto,
        val providerID: String,
        val organizationID: String?,
        @Volatile var expiresAt: Long,
    ) {
        var events: Job? = null
        var system: Job? = null
        var recovery: Job? = null
        @Volatile var invalid = false
    }

    private class Continuity {
        var retainers = 0
        var subscribers = 0
        var calls = 0
        var organizationID: String? = null
        var snapshot = false
        var generation: String? = null
        val revision = java.util.concurrent.atomic.AtomicLong()
        private val replay = linkedMapOf<Triple<String, String?, String?>, HostedSystemEventDto>()
        private val attempts = linkedMapOf<String, Double>()
        private val collectors = mutableSetOf<Collector>()

        val retained: Boolean get() = retainers > 0
        val unused: Boolean get() = retainers == 0 && subscribers == 0 && calls == 0

        @Synchronized
        fun subscribe(collector: Collector) {
            replay.values.forEach(collector::offer)
            collectors.add(collector)
        }

        @Synchronized
        fun unsubscribe(collector: Collector) {
            collectors.remove(collector)
            collector.close()
        }

        @Synchronized
        fun publish(event: HostedSystemEventDto) {
            val attempt = event.attemptID
            if (event.kind == "preparing" && attempt != null) {
                if (attempt !in attempts && attempts.size == ATTEMPT_LIMIT) {
                    val oldest = attempts.entries.first()
                    // Cloud replays every attempt before its independent steps. An evicted
                    // historical step must not displace the current attempt's diagnostics.
                    if (event.observedAt > 0 && oldest.value > event.observedAt) return
                    attempts.remove(oldest.key)
                    replay.keys.removeAll { it.second == oldest.key }
                }
                attempts[attempt] = maxOf(attempts[attempt] ?: 0.0, event.observedAt)
            }
            // Keep the latest envelope for every attempt/step, not the last N events globally.
            val step = event.stepID ?: event.step?.takeUnless { event.action?.startsWith("attempt_") == true }
            val key = Triple(event.kind, event.attemptID, step)
            val previous = replay[key]
            val failed = event.action in setOf("failed", "step_failed", "attempt_failed")
            val before = previous?.revision
            val revision = event.revision
            if (event.kind == "preparing") {
                if (previous?.action in setOf("failed", "step_failed", "attempt_failed") && !failed) return
                if (before != null && revision != null) {
                    if (before > revision) return
                    if (before == revision && event.action == "step_output") return
                }
            }
            val value = if (event.kind == "preparing" && step != null) {
                val output = when {
                    event.action == "step_started" -> event.output
                    event.action == "step_output" && event.output != null -> previous?.output.orEmpty() + event.output
                    event.output != null -> event.output
                    else -> previous?.output
                }
                val bytes = output?.toByteArray(Charsets.UTF_8)
                var offset = ((bytes?.size ?: 0) - OUTPUT_LIMIT).coerceAtLeast(0)
                // A byte-tail cut may land inside a UTF-8 code point.
                while (bytes?.getOrNull(offset)?.toInt()?.and(0xC0) == 0x80) offset++
                val tail = bytes?.decodeToString(startIndex = offset)
                event.copy(
                    stepKind = event.stepKind ?: previous?.stepKind,
                    output = tail,
                    outputTruncated = event.outputTruncated || (bytes?.size ?: 0) > OUTPUT_LIMIT ||
                        (event.action != "step_started" && (event.output == null || event.action == "step_output") &&
                            previous?.outputTruncated == true),
                    detail = if (!failed || tail == null || tail.isEmpty()) event.detail else {
                        val header = event.detail?.removeSuffix(event.output?.let { "\n$it" }.orEmpty())
                            ?: previous?.detail?.removeSuffix(previous.output?.let { "\n$it" }.orEmpty())
                            ?: "${event.message ?: previous?.message ?: "Preparation step"} failed"
                        "$header\n$tail"
                    },
                )
            } else event
            replay.remove(key)
            replay[key] = value
            collectors.forEach { it.offer(value) }
        }

        @Synchronized
        fun close() {
            val channels = collectors.toList()
            collectors.clear()
            replay.clear()
            attempts.clear()
            channels.forEach { it.close() }
        }
    }

    internal class Collector {
        private val queue = ArrayDeque<HostedSystemEventDto>()
        private val wake = Channel<Unit>(Channel.CONFLATED)
        private var closed = false

        @Synchronized
        fun offer(event: HostedSystemEventDto) {
            if (closed) return
            if (event.action == "step_output") {
                val step = event.stepID ?: event.step
                val index = queue.indexOfLast {
                    it.action == "step_output" && it.attemptID == event.attemptID && (it.stepID ?: it.step) == step
                }
                if (index >= 0) {
                    queue[index] = event
                    wake.trySend(Unit)
                    return
                }
            }
            queue.addLast(event)
            while (queue.size > COLLECTOR_CAPACITY) {
                val index = queue.indexOfFirst {
                    it.action == "step_output" || (it.kind == "preparing" && !terminal(it))
                }
                // The bound is hard even when every queued event is protected. Keep the newest
                // event by evicting the oldest protected one once no coalescible event remains.
                queue.removeAt(if (index >= 0) index else 0)
            }
            wake.trySend(Unit)
        }

        suspend fun receive(): HostedSystemEventDto? {
            while (true) {
                synchronized(this) {
                    if (queue.isNotEmpty()) return queue.removeAt(0)
                    if (closed) return null
                }
                wake.receive()
            }
        }

        @Synchronized
        fun close() {
            closed = true
            wake.trySend(Unit)
        }

        private fun terminal(event: HostedSystemEventDto): Boolean =
            event.failure != null ||
                event.action in setOf("failed", "step_failed", "attempt_failed", "attempt_completed") ||
                (event.kind == "cloud.status" && event.cloudStatus == "error")
    }

    private class HostedHttpException(val code: Int, message: String) : RuntimeException(message)
    private class Resnapshot : RuntimeException()

    private val json = Json { ignoreUnknownKeys = true }
    private val media = "application/json".toMediaType()
    private val lock = Mutex()
    private val attachments = ConcurrentHashMap<String, Attachment>()
    private val continuity = ConcurrentHashMap<String, Continuity>()
    private var lifecycle: CoroutineScope? = null
    private val sessions = ConcurrentHashMap<String, HostedWorkspaceSessionDto>()
    private val permissionOwner = ConcurrentHashMap<String, String>()
    private val questionOwner = ConcurrentHashMap<String, String>()

    private val _statuses = MutableStateFlow<Map<String, SessionStatusDto>>(emptyMap())
    val statuses: StateFlow<Map<String, SessionStatusDto>> = _statuses.asStateFlow()

    private var api: DefaultApi? = null
    private var http: OkHttpClient? = null
    private var base: String? = null
    private var chat: KiloBackendChatManager? = null
    private var statusJob: Job? = null

    @Volatile
    private var started = false

    // start/stop/close are serialized on the manager monitor: the app service calls them from the
    // app load coroutine (a CLI restart) and from sign-out/shutdown at the same time, and an
    // interleaved pair would leave `started` true with null transport fields.
    @Synchronized
    fun start(api: DefaultApi, http: OkHttpClient, port: Int, chat: KiloBackendChatManager) {
        val endpoint = "http://127.0.0.1:$port"
        val changed = started && (this.api !== api || this.http !== http || base != endpoint || this.chat !== chat)
        val previous = this.api
        this.api = api
        this.http = http
        this.base = endpoint
        this.chat = chat
        if (started && !changed) return
        if (started) rebind(previous)
        started = true
        begin(chat)
        log.info("Hosted session manager started")
    }

    private fun begin(chat: KiloBackendChatManager) {
        statusJob?.cancel()
        statusJob = null
        lifecycle?.cancel()
        lifecycle = null
        lifecycle = CoroutineScope(cs.coroutineContext + SupervisorJob(cs.coroutineContext[Job]))
        statusJob = lifecycle!!.launch(start = CoroutineStart.UNDISPATCHED) {
            chat.events.collect { event ->
                when (event) {
                    is ChatEventDto.SessionStatusChanged -> if (HostedIDs.isSession(event.sessionID)) {
                        _statuses.update { it + (event.sessionID to event.status) }
                    }
                    is ChatEventDto.SessionIdle -> if (HostedIDs.isSession(event.sessionID)) {
                        _statuses.update { it + (event.sessionID to SessionStatusDto("idle")) }
                    }
                    // Local sessions get `busy` from the server's session.status stream; the Cloud
                    // session host only reliably emits the turn lifecycle. Derive the same status
                    // from it so the shared statuses map — and every running indicator built on it
                    // (tree row, session rows, tab) — treats a Cloud turn exactly like a local one.
                    is ChatEventDto.TurnOpen -> if (HostedIDs.isSession(event.sessionID)) {
                        _statuses.update { it + (event.sessionID to SessionStatusDto("busy")) }
                    }
                    is ChatEventDto.TurnClose -> if (HostedIDs.isSession(event.sessionID)) {
                        _statuses.update { current ->
                            if (current[event.sessionID]?.type == "busy") current + (event.sessionID to SessionStatusDto("idle"))
                            else current
                        }
                    }
                    is ChatEventDto.PermissionAsked -> if (HostedIDs.isSession(event.sessionID)) {
                        permissionOwner[event.request.id] = event.sessionID
                    }
                    is ChatEventDto.QuestionAsked -> if (HostedIDs.isSession(event.sessionID)) {
                        questionOwner[event.request.id] = event.sessionID
                    }
                    is ChatEventDto.PermissionReplied -> permissionOwner.remove(event.requestID)
                    is ChatEventDto.QuestionReplied -> questionOwner.remove(event.requestID)
                    is ChatEventDto.QuestionRejected -> questionOwner.remove(event.requestID)
                    else -> Unit
                }
            }
        }
        // A restart calls stop() first, which keeps retained owners but closes transports; a context
        // reset drops them. Either way, reattach whatever continuity is present.
        continuity.entries.forEach { restore(it.key, it.value) }
    }

    /**
     * Stops a CLI transport without forgetting live ownership. RPC collectors survive a backend
     * restart, so continuity retainers and subscribers must survive too; [start] reattaches them to
     * the replacement transport. Cached transcript/status data is dropped and rebuilt from the new
     * CLI. Use [reset] only when ownership itself is gone.
     */
    @Synchronized
    fun stop() {
        if (!started && attachments.isEmpty()) return
        started = false
        rebind(api)
        sessions.clear()
        permissionOwner.clear()
        questionOwner.clear()
        _statuses.value = emptyMap()
        api = null
        http = null
        base = null
        chat = null
        log.info("Hosted session manager stopped")
    }

    /**
     * Starts a fresh hosted context: attachments, retained owners and statuses are dropped. When the
     * manager is running it keeps serving on the same transport; when it is not, the observation
     * still lands, so the next [start] finds no retained owners to restore.
     *
     * The whole reset is serialized on [lock], which [ensure] holds across the attach call, so a reset
     * cannot interleave with an attach that is already installing an attachment. It is also
     * serialized on the manager monitor, against [start], [stop] and [close], so the `started` and
     * `chat` it reads cannot change under it: a reset racing a stop leaves nothing for the next
     * [start] to restore.
     */
    suspend fun resetContext() = lock.withLock {
        synchronized(this@KiloBackendHostedManager) {
            reset(detach = true)
            val chat = this.chat
            if (started && chat != null) begin(chat)
        }
    }

    /** Recreates retired leases without forgetting the live frontend owners that must receive them. */
    suspend fun rebindContext() = lock.withLock {
        synchronized(this@KiloBackendHostedManager) {
            rebind(api)
            sessions.clear()
            val chat = this.chat
            if (started && chat != null) begin(chat)
        }
    }

    /** Full teardown for application disposal, where no RPC collector can survive the service. */
    @Synchronized
    fun close() {
        started = false
        reset(detach = true)
        api = null
        http = null
        base = null
        chat = null
    }

    /** The workspace marker used as the directory for hosted session RPC calls. */
    fun directory(id: String): String? =
        HostedIDs.parseSession(id)?.let { (provider, workspace, _) -> HostedIDs.workspace(provider, workspace) }

    // ------ discovery ------

    suspend fun providers(): List<HostedProviderDto> = withContext(Dispatchers.IO) {
        val raw = get("/kilocode/session-host/provider", "providers") ?: return@withContext emptyList()
        val items = runCatching {
            json.parseToJsonElement(raw).jsonObject["providers"]?.jsonArray ?: return@runCatching emptyList()
        }.getOrElse {
            log.warn("hosted providers parse failed message=${it.message}")
            return@withContext emptyList()
        }
        items.mapNotNull { item ->
            val obj = item.jsonObject
            val id = obj.string("id") ?: return@mapNotNull null
            val availability = obj["availability"]?.jsonObject
            val state = availability?.string("state")
            val available = state == "available"
            HostedProviderDto(
                id = id,
                default = obj["default"]?.jsonPrimitive?.contentOrNull == "true",
                available = available,
                reason = availability?.string("reason"),
                message = availability?.string("message"),
            )
        }
    }

    suspend fun workspaces(repositoryUrl: String?, cursor: String?, organizationID: String?): HostedWorkspaceListDto =
        withContext(Dispatchers.IO) {
            val page = requireApi().sessionHostListWorkspaces(
                limit = WORKSPACE_LIMIT,
                sessionLimit = SESSION_LIMIT,
                cursor = cursor,
                repositoryUrl = repositoryUrl,
                organizationID = organizationID,
            )
            val items = page.items.map { dto(it) }
            items.forEach { dto ->
                dto.sessions.forEach { sessions[it.id] = it }
            }
            val providers = providers()
            HostedWorkspaceListDto(
                items = items,
                cursor = page.cursor,
                providers = providers,
                signedOut = providers.any { !it.available && it.reason == "signed_out" },
            )
        }

    suspend fun workspace(ref: HostedWorkspaceRefDto, sessionCursor: String?, organizationID: String?): HostedWorkspaceDto =
        withContext(Dispatchers.IO) {
            val workspace = readWorkspace(ref, sessionCursor, organizationID)
            workspace.sessions.forEach { sessions[it.id] = it }
            workspace
        }

    private suspend fun readWorkspace(ref: HostedWorkspaceRefDto, cursor: String?, organizationID: String?): HostedWorkspaceDto =
        dto(requireApi().sessionHostGetWorkspace(
            providerID = ref.providerID,
            workspaceID = ref.workspaceID,
            sessionLimit = SESSION_LIMIT,
            sessionCursor = cursor,
            organizationID = organizationID,
        ))

    suspend fun workspaceStatus(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspaceStatusDto =
        withContext(Dispatchers.IO) {
            dto(requireApi().sessionHostGetWorkspaceStatus(ref.providerID, ref.workspaceID, organizationID), ref)
        }

    suspend fun workspaceProfiles(organizationID: String?): HostedWorkspaceProfileListDto =
        withContext(Dispatchers.IO) {
            val path = buildString {
                append("/kilocode/session-host/workspace/profiles")
                organizationID?.let { append("?organizationID=").append(encode(it)) }
            }
            val response = control("GET", path, null)
            if (response.code !in 200..299) {
                return@withContext HostedWorkspaceProfileListDto(error = failure(response, "profile list"))
            }
            val root = parse(response.body) ?: return@withContext HostedWorkspaceProfileListDto(
                error = HostedFailureDto("invalid_response", "Cloud profiles unavailable", retryable = true),
            )
            val personal = root["personalProfiles"]?.jsonArray.orEmpty().mapNotNull { profile(it.jsonObject) }
            val organization = root["organizationProfiles"]?.jsonArray.orEmpty().mapNotNull { profile(it.jsonObject) }
            val items = if (personal.isNotEmpty() || organization.isNotEmpty()) {
                personal + organization
            } else {
                root["items"]?.jsonArray.orEmpty().mapNotNull { profile(it.jsonObject) }
            }
            HostedWorkspaceProfileListDto(
                items = items,
                personalDefaultProfileID = root.string("personalDefaultProfileID"),
                organizationDefaultProfileID = root.string("organizationDefaultProfileID"),
                effectiveDefaultProfileID = root.string("effectiveDefaultProfileID"),
            )
        }

    suspend fun workspaceRepositories(request: HostedWorkspaceRepositoryRequestDto): HostedWorkspaceRepositoryPageDto =
        withContext(Dispatchers.IO) {
            val pin = request.integrationID
            val page = request.page ?: 1
            if (!UUID.matches(request.organizationID) || !GITHUB.matches(request.primaryRepo) ||
                pin != null && !UUID.matches(pin) || page !in 1..100 || page > 1 && pin == null
            ) {
                return@withContext HostedWorkspaceRepositoryPageDto(failure = repositoryScopeFailure())
            }
            val path = buildString {
                append("/kilocode/session-host/workspace/repositories?organizationID=").append(encode(request.organizationID))
                append("&primaryRepo=").append(encode(request.primaryRepo))
                pin?.let { append("&integrationID=").append(encode(it)) }
                request.page?.let { append("&page=").append(it) }
            }
            val response = control("GET", path, null)
            if (response.code !in 200..299) {
                return@withContext HostedWorkspaceRepositoryPageDto(failure = repositoryFailure(response, "repository catalog"))
            }
            val root = parse(response.body) ?: return@withContext invalidRepositoryPage()
            if (root["hostedAdditionalRepositoriesVersion"] != JsonPrimitive(1)) {
                return@withContext HostedWorkspaceRepositoryPageDto(failure = HostedFailureDto(UNSUPPORTED, "Repository selection is unavailable"))
            }
            val wire = try {
                json.decodeFromJsonElement<RepositoryPage>(root)
            } catch (_: SerializationException) {
                return@withContext invalidRepositoryPage()
            }
            if (!UUID.matches(wire.integrationID) || pin != null && wire.integrationID != pin ||
                wire.nextPage?.let { it !in (page + 1)..100 } == true || wire.repositories.size > 100 ||
                wire.repositories.any { it.id !in 1L..MAX_REPOSITORY_ID || !GITHUB.matches(it.fullName) }
            ) {
                return@withContext invalidRepositoryPage()
            }
            HostedWorkspaceRepositoryPageDto(
                wire.repositories.map { HostedWorkspaceRepositoryDto(it.id, it.fullName, it.isPrivate) },
                wire.integrationID,
                wire.nextPage,
            )
        }

    suspend fun workspaceEnvironments(request: HostedWorkspaceEnvironmentRequestDto): HostedWorkspaceEnvironmentPageDto =
        withContext(Dispatchers.IO) {
            val page = request.page ?: 1
            val organizationID = request.organizationID
            if (organizationID != null && !UUID.matches(organizationID) || !GITHUB.matches(request.primaryRepo) ||
                page !in 1..100
            ) {
                return@withContext HostedWorkspaceEnvironmentPageDto(failure = environmentScopeFailure())
            }
            val path = buildString {
                append("/kilocode/session-host/workspace/environments?")
                if (organizationID != null) append("organizationID=").append(encode(organizationID))
                else append("personal=true")
                append("&primaryRepo=").append(encode(request.primaryRepo))
                request.page?.let { append("&page=").append(it) }
            }
            val response = control("GET", path, null)
            if (response.code !in 200..299) {
                return@withContext HostedWorkspaceEnvironmentPageDto(
                    failure = environmentFailure(response, "environment catalog"),
                )
            }
            val root = parse(response.body) ?: return@withContext invalidEnvironmentPage()
            if (root["hostedEnvironmentsVersion"] != JsonPrimitive(1)) {
                return@withContext HostedWorkspaceEnvironmentPageDto(
                    failure = HostedFailureDto(ENVIRONMENT_UNSUPPORTED, "Environment selection is unavailable"),
                )
            }
            val wire = try {
                json.decodeFromJsonElement<EnvironmentPage>(root)
            } catch (_: SerializationException) {
                return@withContext invalidEnvironmentPage()
            }
            val nextValid = wire.nextPage?.let { it in (page + 1)..100 } ?: true
            val valid = wire.environments.size <= ENVIRONMENT_PAGE_LIMIT && nextValid &&
                wire.environments.map { it.id.lowercase() }.distinct().size == wire.environments.size &&
                wire.environments.all { environment ->
                    UUID.matches(environment.id) && environment.name.isNotBlank() && environment.name.length <= 200 &&
                        (environment.description == null || environment.description.length <= 1000) &&
                        environment.configurationRevision in 1L..MAX_REPOSITORY_ID &&
                        environment.repositories.isNotEmpty() &&
                        environment.repositories.all { repository ->
                            repository.platform in ENVIRONMENT_PLATFORMS && repository.repoFullName.isNotBlank() &&
                                repository.repoFullName.length <= 500
                        } &&
                        environment.repositories.map { it.platform to it.repoFullName.lowercase() }.distinct().size ==
                        environment.repositories.size
                }
            if (!valid) return@withContext invalidEnvironmentPage()
            HostedWorkspaceEnvironmentPageDto(
                environments = wire.environments.map { environment ->
                    HostedWorkspaceEnvironmentDto(
                        id = environment.id,
                        name = environment.name,
                        description = environment.description,
                        configurationRevision = environment.configurationRevision,
                        repositories = environment.repositories.map {
                            HostedWorkspaceEnvironmentRepositoryDto(it.platform, it.repoFullName)
                        },
                    )
                },
                nextPage = wire.nextPage,
            )
        }

    suspend fun workspacePullRequest(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspacePullRequestDto = pullRequest(http, base, ref, organizationID, refresh = false)

    suspend fun refreshWorkspacePullRequest(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspacePullRequestDto = pullRequest(http, base, ref, organizationID, refresh = true)

    suspend fun workspaceChanges(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspaceChangesDto =
        HostedDiffTransport(http, base).workspaceChanges(ref, organizationID)

    suspend fun refreshWorkspaceChanges(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspaceChangesRefreshDto = HostedDiffTransport(http, base).refreshWorkspaceChanges(ref, organizationID)

    suspend fun workspaceChangeFile(
        ref: HostedWorkspaceRefDto,
        path: String,
        scope: String?,
        expectedRevision: Long,
        organizationID: String?,
    ): HostedWorkspaceChangeFileResultDto =
        HostedDiffTransport(http, base).workspaceChangeFile(ref, path, scope, expectedRevision, organizationID)

    suspend fun workspacePullRequestDiff(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedWorkspacePullRequestDiffDto = HostedDiffTransport(http, base).workspacePullRequestDiff(ref, organizationID)

    suspend fun workspacePullRequestDiffFile(
        ref: HostedWorkspaceRefDto,
        path: String,
        expectedHeadSha: String,
        organizationID: String?,
    ): HostedWorkspacePullRequestDiffFileResultDto =
        HostedDiffTransport(http, base).workspacePullRequestDiffFile(ref, path, expectedHeadSha, organizationID)

    suspend fun setPersonalDefaultProfile(profileID: String, organizationID: String?): HostedProfileDefaultDto =
        withContext(Dispatchers.IO) {
            val body = buildJsonObject {
                put("id", profileID)
                organizationID?.let { put("organizationID", it) }
            }.toString()
            val response = control("POST", "/kilocode/session-host/workspace/profiles/personal-default", body)
            if (response.code !in 200..299) {
                return@withContext HostedProfileDefaultDto(failure = failure(response, "set default profile"))
            }
            val root = parse(response.body)
                ?: return@withContext HostedProfileDefaultDto(
                    failure = HostedFailureDto("invalid_response", "Cloud profile default unavailable", retryable = true),
                )
            HostedProfileDefaultDto(success = root["success"]?.jsonPrimitive?.booleanOrNull == true)
        }

    private fun profile(obj: JsonObject): HostedWorkspaceProfileDto? {
        val id = obj.string("id") ?: return null
        return HostedWorkspaceProfileDto(
            id = id,
            name = obj.string("name") ?: id,
            description = obj["description"]?.jsonPrimitive?.contentOrNull,
            ownerType = obj.string("ownerType"),
            isPersonalDefault = obj["isPersonalDefault"]?.jsonPrimitive?.booleanOrNull == true,
            isOrganizationDefault = obj["isOrganizationDefault"]?.jsonPrimitive?.booleanOrNull == true,
            isDefault = obj["isDefault"]?.jsonPrimitive?.booleanOrNull == true,
        )
    }

    internal suspend fun createWorkspace(
        request: HostedCreateWorkspaceDto,
        scope: () -> HostedFailureDto? = { null },
    ): HostedMutationResultDto =
        withContext(Dispatchers.IO) {
            scope()?.let { return@withContext HostedMutationResultDto(failure = it) }
            val additional = request.additionalRepositoryIDs.isNotEmpty()
            val environment = request.environment
            if (environment != null && additional) {
                return@withContext HostedMutationResultDto(failure = environmentConflictFailure())
            }
            val selected = additional || environment != null
            if (additional && (request.organizationID?.let(UUID::matches) != true ||
                    request.integrationID?.let(UUID::matches) != true || request.repository.type != "github" ||
                    request.repository.repo?.let(GITHUB::matches) != true)
            ) {
                return@withContext HostedMutationResultDto(failure = repositoryScopeFailure())
            }
            if (environment != null && (request.repository.type != "github" ||
                    request.repository.repo?.let(GITHUB::matches) != true)
            ) {
                return@withContext HostedMutationResultDto(failure = environmentScopeFailure())
            }
            if (environment != null && (!UUID.matches(environment.id) ||
                    environment.configurationRevision !in 1L..MAX_REPOSITORY_ID)
            ) {
                return@withContext HostedMutationResultDto(
                    failure = HostedFailureDto("invalid_request", "Cloud environment selection is invalid"),
                )
            }
            val body = createBody(request)
            val response = control("POST", "/kilocode/session-host/workspace", body)
            scope()?.let { return@withContext HostedMutationResultDto(failure = it) }
            if (response.code !in 200..299) {
                if (!selected) return@withContext mutationFailure(response, "create workspace")
                val failure = if (environment != null) environmentFailure(response, "create workspace")
                else repositoryFailure(response, "create workspace")
                return@withContext HostedMutationResultDto(failure = failure)
            }
            val result = parseResult(response.body, request.messageID)
            if (result == null) {
                if (!selected) return@withContext mutationFailure(response, "create workspace")
                return@withContext HostedMutationResultDto(
                    failure = HostedFailureDto("invalid_response", "Cloud did not confirm creation", retryable = true),
                )
            }
            val ref = HostedWorkspaceRefDto(result.provider, result.workspace)
            val workspace = runCatching { readWorkspace(ref, null, request.organizationID) }.getOrElse {
                if (it is CancellationException) throw it
                null
            } ?: HostedWorkspaceDto(ref)
            scope()?.let { return@withContext HostedMutationResultDto(failure = it) }
            workspace.sessions.forEach { sessions[it.id] = it }
            val session = workspacesession(ref, result.session, workspace)
            HostedMutationResultDto(
                workspace = workspace,
                session = session,
                messageID = result.messageID,
                replayed = result.replayed,
            )
        }

    suspend fun startWorkspaceSession(
        ref: HostedWorkspaceRefDto,
        request: HostedStartSessionDto,
    ): HostedMutationResultDto = withContext(Dispatchers.IO) {
        val body = startBody(request)
        val response = control(
            "POST",
            "/kilocode/session-host/workspace/${encode(ref.providerID)}/${encode(ref.workspaceID)}/session",
            body,
        )
        if (response.code !in 200..299) return@withContext mutationFailure(response, "start session")
        val result = parseResult(response.body, request.messageID)
            ?: return@withContext mutationFailure(response, "start session")
        val workspace = runCatching { workspace(ref, null, request.organizationID) }.getOrElse {
            if (it is CancellationException) throw it
            null
        } ?: HostedWorkspaceDto(ref)
        HostedMutationResultDto(
            workspace = workspace,
            session = workspacesession(ref, result.session, workspace),
            messageID = result.messageID,
            replayed = result.replayed,
        )
    }

    suspend fun deleteWorkspace(
        ref: HostedWorkspaceRefDto,
        organizationID: String?,
    ): HostedDeleteResultDto = withContext(Dispatchers.IO) {
        val path = buildString {
            append("/kilocode/session-host/workspace/${encode(ref.providerID)}/${encode(ref.workspaceID)}")
            organizationID?.let { append("?organizationID=").append(encode(it)) }
        }
        val response = control("DELETE", path, null)
        if (response.code !in 200..299) {
            // Cloud already removed the workspace, so local attachments and statuses are stale.
            if (response.code == 404) {
                disposeWorkspace(ref)
                return@withContext HostedDeleteResultDto(ref, success = true)
            }
            return@withContext HostedDeleteResultDto(ref, failure = failure(response, "delete workspace"))
        }
        val root = parse(response.body)
        val success = root?.get("success")?.jsonPrimitive?.contentOrNull == "true"
        if (!success) {
            // The request may have been dispatched before Cloud returned an unreadable body.
            disposeWorkspace(ref)
            return@withContext HostedDeleteResultDto(
                ref,
                failure = HostedFailureDto("invalid_response", "Cloud did not confirm deletion", retryable = true),
            )
        }
        disposeWorkspace(ref)
        HostedDeleteResultDto(ref, success = true)
    }

    suspend fun systemEvents(ref: HostedWorkspaceRefDto, native: String, organizationID: String?): Flow<HostedSystemEventDto> {
        val composite = HostedIDs.session(ref.providerID, ref.workspaceID, native)
        return flow {
            // Register before ensure() can start the passive feed. Slow RPC collectors must not
            // drop a preparation failure or prevent another session's replay from progressing.
            val collector = Collector()
            val state = lock.withLock {
                continuity.computeIfAbsent(composite) { Continuity() }.also {
                    it.subscribe(collector)
                    it.subscribers++
                    it.organizationID = organizationID
                }
            }
            try {
                ensure(composite, organizationID)
                while (true) {
                    val event = collector.receive() ?: break
                    emit(event)
                }
            } finally {
                withContext(kotlinx.coroutines.NonCancellable) {
                    lock.withLock {
                        state.unsubscribe(collector)
                        state.subscribers--
                        if (continuity[composite] === state && state.subscribers == 0) {
                            attachments[composite]?.let { attachment ->
                                attachment.system?.cancel()
                                attachment.system = null
                            }
                        }
                        discard(composite, state)
                    }
                }
            }
        }
    }

    // ------ hosted session routing ------

    fun isHosted(id: String): Boolean = HostedIDs.isSession(id)

    suspend fun get(id: String, organizationID: String?): SessionDto = withContext(Dispatchers.IO) {
        val (provider, workspace, native) = parse(id)
        val marker = HostedIDs.workspace(provider, workspace)
        val cached = sessions[id] ?: runCatching {
            val dto = workspace(HostedWorkspaceRefDto(provider, workspace), null, organizationID)
            dto.sessions.firstOrNull { it.nativeSessionID == native }
        }.getOrElse {
            if (it is CancellationException) throw it
            null
        }
        HostedEventMapper.session(
            composite = id,
            directory = marker,
            title = cached?.title,
            created = cached?.created ?: 0.0,
            updated = cached?.updated ?: cached?.created ?: 0.0,
        )
    }

    suspend fun messages(id: String, organizationID: String?): List<MessageWithPartsDto> =
        attached(id, organizationID) { attachment ->
            val raw = get(
                "/session/${attachment.native}/message?workspace=${encode(attachment.id)}",
                "messages",
                strict = true,
            ) ?: error("Hosted messages response missing")
            HostedEventMapper.messages(KiloCliDataParser.parseMessages(raw), id)
        }

    suspend fun prompt(id: String, organizationID: String?, prompt: PromptDto) {
        validate(prompt)
        attached(id, organizationID) { attachment ->
            val body = KiloCliDataParser.buildPromptJson(prompt)
            post(
                "/session/${attachment.native}/prompt_async?workspace=${encode(attachment.id)}",
                body,
                "prompt",
            )
        }
    }

    suspend fun command(id: String, organizationID: String?, command: String, arguments: String, prompt: PromptDto) {
        validate(prompt, command = true)
        require(command.length in 1..256) { "Hosted command must contain between 1 and 256 characters" }
        require(arguments.length <= 10_000) { "Hosted command arguments exceed 10000 characters" }
        val raw = KiloCliDataParser.buildCommandJson(command, arguments, prompt)
        val body = if (prompt.messageID == null) raw else {
            JsonObject(json.parseToJsonElement(raw).jsonObject + ("messageID" to JsonPrimitive(prompt.messageID))).toString()
        }
        attached(id, organizationID) { attachment ->
            post(
                "/session/${attachment.native}/command?workspace=${encode(attachment.id)}",
                body,
                "command",
            )
        }
    }

    private fun validate(prompt: PromptDto, command: Boolean = false) {
        require(prompt.editorContext == null) { "Hosted input does not support editor context" }
        require(prompt.variant == null) { "Hosted input does not support model variants" }
        require(prompt.noReply == null) { "Hosted input does not support noReply" }
        require((prompt.providerID == null) == (prompt.modelID == null)) { "Hosted model requires both provider and model IDs" }
        require(prompt.providerID == null || prompt.providerID == "kilo") { "Hosted input only supports the Kilo provider" }
        require(prompt.modelID?.let(MODEL::matches) != false) { "Invalid hosted model ID" }
        require(!command || prompt.modelID == null || "kilo/${prompt.modelID}".length <= 256) { "Hosted command model exceeds 256 characters" }
        require(prompt.agent?.let(AGENT::matches) != false) { "Invalid hosted agent slug" }
        require(prompt.messageID?.let(MESSAGE::matches) != false) { "Invalid hosted message ID" }
        prompt.parts.forEach { part ->
            require(part.type == "text" && part.text != null) { "Hosted input only supports text parts" }
            require(part.synthetic == null && part.source == null && part.url == null && part.mime == null && part.filename == null) {
                "Hosted text parts do not support synthetic or file metadata"
            }
        }
        if (command) return
        require(prompt.parts.isNotEmpty() && prompt.parts.sumOf { it.text.orEmpty().length.toLong() } in 1..100_000) {
            "Hosted prompt must contain between 1 and 100000 text characters"
        }
    }

    suspend fun abort(id: String, organizationID: String?) {
        attached(id, organizationID) { attachment ->
            post("/session/${attachment.native}/abort?workspace=${encode(attachment.id)}", "", "abort")
            refresh(attachment)
        }
    }

    suspend fun diff(id: String, organizationID: String?): List<DiffFileDto> =
        attached(id, organizationID) { attachment ->
            val files = requireApi().sessionDiff(
                sessionID = attachment.native,
                workspace = attachment.id,
            )
            files.mapNotNull { file ->
                val path = file.file ?: return@mapNotNull null
                DiffFileDto(path, file.additions.toInt(), file.deletions.toInt(), file.patch, file.status?.value)
            }
        }

    suspend fun pendingPermissions(directory: String, organizationID: String?): List<PermissionRequestDto> {
        val (provider, workspace) = HostedIDs.parseWorkspace(directory) ?: throw IllegalArgumentException("Not a hosted workspace")
        val ref = HostedWorkspaceRefDto(provider, workspace)
        return withContext(Dispatchers.IO) {
            val candidates = attachments.values.filter { it.ref == ref }
            check(candidates.isNotEmpty()) { "No hosted session attachment for pendingPermissions" }
            candidates.flatMap { candidate ->
                attached(candidate.session, organizationID) { attachment ->
                    val raw = get("/permission?workspace=${encode(attachment.id)}", "pendingPermissions", strict = true)
                        ?: throw IllegalStateException("Missing pendingPermissions response")
                    val requests = pending(raw, "pendingPermissions", KiloCliDataParser::parsePermissionRequests)
                        .map { it.copy(sessionID = attachment.session) }
                    permissionOwner.entries.removeIf { it.value == attachment.session }
                    requests.forEach { request ->
                        permissionOwner[request.id] = attachment.session
                    }
                    requests
                }
            }
        }
    }

    suspend fun pendingQuestions(directory: String, organizationID: String?): List<QuestionRequestDto> {
        val (provider, workspace) = HostedIDs.parseWorkspace(directory) ?: throw IllegalArgumentException("Not a hosted workspace")
        val ref = HostedWorkspaceRefDto(provider, workspace)
        return withContext(Dispatchers.IO) {
            val candidates = attachments.values.filter { it.ref == ref }
            check(candidates.isNotEmpty()) { "No hosted session attachment for pendingQuestions" }
            candidates.flatMap { candidate ->
                attached(candidate.session, organizationID) { attachment ->
                    val raw = get("/question?workspace=${encode(attachment.id)}", "pendingQuestions", strict = true)
                        ?: throw IllegalStateException("Missing pendingQuestions response")
                    val requests = pending(raw, "pendingQuestions", KiloCliDataParser::parseQuestionRequests)
                        .map { it.copy(sessionID = attachment.session) }
                    questionOwner.entries.removeIf { it.value == attachment.session }
                    requests.forEach { request ->
                        questionOwner[request.id] = attachment.session
                    }
                    requests
                }
            }
        }
    }

    private fun <T> pending(raw: String, op: String, parser: (String) -> List<T>): List<T> {
        val array = json.parseToJsonElement(raw) as? JsonArray
            ?: throw IllegalArgumentException("Invalid $op response: expected an array")
        return array.map { entry ->
            val parsed = parser(JsonArray(listOf(entry)).toString())
            require(parsed.size == 1) { "Invalid $op response entry" }
            parsed.single()
        }
    }

    suspend fun replyPermission(
        requestId: String,
        directory: String,
        organizationID: String?,
        reply: PermissionReplyDto,
    ): Boolean {
        val session = permissionOwner[requestId] ?: findOwner(requestId, directory, question = false)
        // The hosted transport accepts the decision and its message only; the human-answered flag is
        // a local CLI field with no hosted equivalent, and sending it would be rejected.
        val body = KiloCliDataParser.buildPermissionReplyJson(reply.copy(interactive = false))
        if (session != null) {
            return attached(session, organizationID) { attachment ->
                post("/permission/$requestId/reply?workspace=${encode(attachment.id)}", body, "replyPermission")
            }
        }
        return postToWorkspace(directory, "/permission/$requestId/reply", body, "replyPermission", organizationID)
    }

    suspend fun replyQuestion(
        requestId: String,
        directory: String,
        organizationID: String?,
        answers: QuestionReplyDto,
    ) {
        val session = questionOwner[requestId] ?: findOwner(requestId, directory, question = true)
        val body = KiloCliDataParser.buildQuestionReplyJson(answers)
        if (session != null) {
            attached(session, organizationID) { attachment ->
                post("/question/$requestId/reply?workspace=${encode(attachment.id)}", body, "replyQuestion")
            }
            return
        }
        postToWorkspace(directory, "/question/$requestId/reply", body, "replyQuestion", organizationID)
    }

    suspend fun rejectQuestion(requestId: String, directory: String, organizationID: String?) {
        val session = questionOwner[requestId] ?: findOwner(requestId, directory, question = true)
        if (session != null) {
            attached(session, organizationID) { attachment ->
                post("/question/$requestId/reject?workspace=${encode(attachment.id)}", "{}", "rejectQuestion")
            }
            return
        }
        postToWorkspace(directory, "/question/$requestId/reject", "{}", "rejectQuestion", organizationID)
    }

    // ------ attachments and streams ------

    suspend fun retain(id: String, organizationID: String?) {
        parse(id)
        val state = lock.withLock {
            continuity.computeIfAbsent(id) { Continuity() }.also {
                it.retainers++
                it.organizationID = organizationID
            }
        }
        try {
            ensure(id, organizationID)
        } catch (err: CancellationException) {
            withContext(kotlinx.coroutines.NonCancellable) {
                lock.withLock {
                    state.retainers--
                    discard(id, state)
                }
            }
            throw err
        } catch (err: Exception) {
            // A cold/transient attach failure must not tear down the caller's live subscription:
            // SessionController logs a failed events flow and never resubscribes. Keep the retained
            // owner and let restore() retry, then start the native loop once the attachment exists.
            log.warn("hosted retention deferred session=${ChatLogSummary.sid(id)} message=${err.message}", err)
            restore(id, state)
        }
    }

    /** Releases one native transcript stream owner while leaving passive system observation intact. */
    suspend fun release(id: String) = withContext(kotlinx.coroutines.NonCancellable) {
        lock.withLock {
            val state = continuity[id] ?: return@withLock
            if (state.retainers == 0) return@withLock
            state.retainers--
            if (state.retainers > 0) return@withLock
            attachments[id]?.let { attachment ->
                attachment.events?.cancel()
                attachment.events = null
            }
            permissionOwner.entries.removeIf { it.value == id }
            questionOwner.entries.removeIf { it.value == id }
            _statuses.update { it - id }
            discard(id, state)
        }
    }

    private suspend fun ensure(id: String, organizationID: String?, expected: Attachment? = null): Attachment =
        (lifecycle ?: throw IllegalStateException("Hosted session manager not started")).async {
        val (provider, workspace, native) = parse(id)
        lock.withLock {
            check(started) { "Hosted session manager not started" }
            if (expected != null && attachments[id] !== expected) {
                return@withLock attachments[id] ?: throw CancellationException("Hosted attachment released")
            }
            val state = continuity.computeIfAbsent(id) { Continuity() }
            val existing = attachments[id]
            // expiresAt describes the provider descriptor, not the opaque CLI attachment lease.
            // Each lease serves the organization it was minted for, so a call for another
            // organization mints its own lease.
            if (existing != null && !existing.invalid && existing.organizationID == organizationID) {
                if (state.retained && existing.events == null) startNative(existing)
                if (state.subscribers > 0 && existing.system == null) startSystem(existing)
                return@withLock existing
            }
            val attached = withContext(Dispatchers.IO) {
                requireApi().sessionHostAttach(provider, native, organizationID)
            }
            val expires = if (attached.expiresAt < 1_000_000_000_000.0) {
                (attached.expiresAt * 1000).toLong()
            } else {
                attached.expiresAt.toLong()
            }
            val attachment = Attachment(
                id = attached.attachmentID,
                session = id,
                native = native,
                ref = HostedWorkspaceRefDto(provider, workspace),
                providerID = provider,
                organizationID = organizationID,
                expiresAt = expires,
            )
            attachments[id] = attachment
            startStreams(attachment)
            if (existing != null) close(existing, recovery = expected == null)
            if (state.unused) {
                attachments.remove(id, attachment)
                continuity.remove(id, state)
                close(attachment)
                throw CancellationException("Hosted attachment released")
            }
            log.info("hosted attach session=${ChatLogSummary.sid(id)} attachment=${attachment.id} expiresAt=$expires")
            attachment
        }
    }.await()

    private suspend fun <T> attached(id: String, organizationID: String?, block: suspend (Attachment) -> T): T {
        val (provider, workspace, _) = parse(id)
        val state = lock.withLock {
            continuity.computeIfAbsent(id) { Continuity() }.also {
                it.calls++
                it.organizationID = organizationID
            }
        }
        try {
            var failure: Throwable? = null
            repeat(2) { attempt ->
                val attachment = ensure(id, organizationID)
                try {
                    return block(attachment)
                } catch (e: HostedHttpException) {
                    failure = e
                    if (attempt == 0 && (e.code == 404 || e.code == 410)) {
                        log.info("hosted attachment expired session=${ChatLogSummary.sid(id)} code=${e.code} reattach=true")
                        attachment.invalid = true
                        return@repeat
                    }
                    throw e
                } catch (e: ClientException) {
                    failure = e
                    if (attempt == 0 && e.statusCode in setOf(404, 410)) {
                        attachment.invalid = true
                        return@repeat
                    }
                    throw e
                }
            }
            throw failure ?: IllegalStateException("Hosted session call failed for $provider/$workspace")
        } finally {
            withContext(kotlinx.coroutines.NonCancellable) {
                lock.withLock {
                    state.calls--
                    discard(id, state)
                }
            }
        }
    }

    private fun startStreams(attachment: Attachment) {
        if (continuity[attachment.session]?.retained == true) startNative(attachment)
        if ((continuity[attachment.session]?.subscribers ?: 0) > 0) startSystem(attachment)
    }

    private fun startNative(attachment: Attachment) {
        if (attachment.events?.isActive == true) return
        attachment.events = lifecycle?.launch(Dispatchers.IO) { eventLoop(attachment) }
    }

    private fun startSystem(attachment: Attachment) {
        if (attachment.system?.isActive == true) return
        attachment.system = lifecycle?.launch(Dispatchers.IO) { systemLoop(attachment) }
    }

    private fun recover(attachment: Attachment) {
        synchronized(attachment) {
            if (attachment.recovery?.isActive == true) return
            attachment.invalid = true
            attachment.recovery = lifecycle?.launch(Dispatchers.IO) {
                var backoff = INITIAL_BACKOFF_MS
                while (started && attachments[attachment.session] === attachment) {
                    try {
                        ensure(attachment.session, attachment.organizationID, expected = attachment)
                        return@launch
                    } catch (err: CancellationException) {
                        throw err
                    } catch (err: Exception) {
                        log.warn("hosted reattach failed session=${ChatLogSummary.sid(attachment.session)} message=${err.message}")
                    }
                    delay(backoff)
                    backoff = (backoff * 2).coerceAtMost(MAX_BACKOFF_MS)
                }
            }
        }
    }

    private fun restore(id: String, state: Continuity) {
        lifecycle?.launch(Dispatchers.IO) {
            var backoff = INITIAL_BACKOFF_MS
            while (started && continuity[id] === state && !state.unused && attachments[id] == null) {
                try {
                    ensure(id, state.organizationID)
                    return@launch
                } catch (err: CancellationException) {
                    throw err
                } catch (err: Exception) {
                    log.warn("hosted reconnect failed session=${ChatLogSummary.sid(id)} message=${err.message}")
                }
                delay(backoff)
                backoff = (backoff * 2).coerceAtMost(MAX_BACKOFF_MS)
            }
        }
    }

    private suspend fun eventLoop(attachment: Attachment) {
        var backoff = INITIAL_BACKOFF_MS
        val state = continuity[attachment.session] ?: return
        while (started && attachments[attachment.session] === attachment) {
            val normalizer = KiloCliDataParser.ChatEventNormalizer()
            val projector = HostedConversationProjector()
            val opened = stream(
                "/event?workspace=${encode(attachment.id)}",
                onOpen = {
                    state.snapshot = true
                    chat?.publishAwait(ChatEventDto.Resnapshot(attachment.session, phase = "start"))
                    backoff = INITIAL_BACKOFF_MS
                },
            ) { type, data ->
                if (attachments[attachment.session] !== attachment) return@stream
                val obj = json.parseToJsonElement(data) as? JsonObject
                val payload = obj?.get("payload") as? JsonObject ?: obj
                val kind = payload?.string("type") ?: type ?: KiloCliDataParser.extractEventType(data)
                if (kind == "kilo.native.resnapshot") {
                    state.snapshot = true
                    throw Resnapshot()
                }
                if (kind == "kilo.native.fence") {
                    val props = payload?.get("properties") as? JsonObject
                    if (state.snapshot && (props?.get("snapshotComplete") as? JsonPrimitive)?.contentOrNull == "true") {
                        state.generation = (props["generation"] as? JsonPrimitive)?.contentOrNull
                        refresh(attachment)
                        if (attachments[attachment.session] !== attachment) return@stream
                        projector.finishReplay(attachment.native).forEach {
                            chat?.publishAwait(HostedEventMapper.event(it, attachment.session, attachment.ref.key))
                        }
                        state.snapshot = false
                        chat?.publishAwait(ChatEventDto.Resnapshot(attachment.session))
                    }
                    return@stream
                }
                val parsed = if (HostedConversationProjector.owns(kind)) {
                    runCatching {
                        // A per-session feed must never carry another session's transcript; the
                        // composite rewrite in HostedEventMapper would otherwise relabel it.
                        val frame = obj?.let { (it["payload"] as? JsonObject) ?: it }
                        val frameSession = (frame?.get("properties") as? JsonObject)?.get("sessionID")?.jsonPrimitive?.contentOrNull
                        if (frameSession != null && frameSession != attachment.native) emptyList()
                        else projector.project(kind, obj ?: JsonObject(emptyMap()), replay = state.snapshot)
                    }.getOrElse {
                        log.warn("hosted conversation projection failed kind=$kind message=${it.message}")
                        emptyList()
                    }
                } else runCatching { normalizer.parse(kind, data) }.getOrElse {
                    log.warn("hosted event parse failed kind=$kind message=${it.message}")
                    null
                }
                if (parsed == null) {
                    if (kind != "server.heartbeat" && kind != "unknown") {
                        log.warn("hosted event dropped kind=$kind session=${ChatLogSummary.sid(attachment.session)}")
                    }
                    return@stream
                }
                parsed.forEach { event ->
                    val mapped = HostedEventMapper.event(event, attachment.session, attachment.ref.key)
                    if (mapped is ChatEventDto.SessionStatusChanged || mapped is ChatEventDto.SessionIdle) state.revision.incrementAndGet()
                    chat?.publishAwait(mapped)
                }
            }
            if (!started || attachments[attachment.session] !== attachment) return
            if (opened in setOf(404, 410)) {
                recover(attachment)
                return
            }
            if (opened !in 200..299) backoff = (backoff * 2).coerceAtMost(MAX_BACKOFF_MS)
            delay(backoff)
        }
    }

    private suspend fun systemLoop(attachment: Attachment) {
        var backoff = INITIAL_BACKOFF_MS
        while (started && attachments[attachment.session] === attachment) {
            val opened = stream("/cloud-agent/event?workspace=${encode(attachment.id)}") { type, data ->
                val event = runCatching { HostedSystemEventParser.parse(attachment.session, attachment.native, type, data) }
                    .onFailure { log.warn("hosted system event parse failed message=${it.message}") }
                    .getOrNull()
                if (event == null) {
                    log.debug { "hosted system event ignored session=${attachment.session} type=${type ?: "message"}" }
                    return@stream
                }
                log.debug {
                    "hosted system event session=${attachment.session} kind=${event.kind} " +
                        "action=${event.action} attempt=${event.attemptID} revision=${event.revision}"
                }
                lock.withLock {
                    if (attachments[attachment.session] === attachment) continuity[attachment.session]?.publish(event)
                }
            }
            if (!started || attachments[attachment.session] !== attachment) return
            if (opened in setOf(404, 410)) {
                recover(attachment)
                return
            }
            backoff = if (opened in 200..299) INITIAL_BACKOFF_MS else (backoff * 2).coerceAtMost(MAX_BACKOFF_MS)
            delay(backoff)
        }
    }

    /**
     * Consume callbacks in wire order, including the status read at the snapshot fence. A bounded
     * overflow closes the stream so the next full snapshot recovers rather than losing live events.
     */
    private suspend fun stream(
        path: String,
        onOpen: suspend () -> Unit = {},
        onEvent: suspend (String?, String) -> Unit,
    ): Int {
        val client = http ?: return 0
        val url = base ?: return 0
        val source = java.util.concurrent.atomic.AtomicReference<EventSource?>(null)
        data class Frame(val type: String?, val data: String?)
        val frames = Channel<Frame>(256)
        val code = java.util.concurrent.atomic.AtomicInteger()
        val factory = EventSources.createFactory(
            client.newBuilder()
                .callTimeout(0, java.util.concurrent.TimeUnit.MILLISECONDS)
                .readTimeout(0, java.util.concurrent.TimeUnit.MILLISECONDS)
                .build(),
        )
        val listener = object : EventSourceListener() {
            override fun onOpen(eventSource: EventSource, response: okhttp3.Response) {
                source.set(eventSource)
                code.set(response.code)
                log.debug { "hosted stream connected path=$path code=${response.code}" }
                frames.trySend(Frame(null, null))
            }

            override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
                if (frames.trySend(Frame(type, data)).isFailure) {
                    frames.close()
                    eventSource.cancel()
                }
            }

            override fun onClosed(eventSource: EventSource) {
                frames.close()
            }

            override fun onFailure(eventSource: EventSource, t: Throwable?, response: okhttp3.Response?) {
                if (t != null) log.debug { "hosted stream closed path=$path message=${t.message}" }
                response?.let { code.set(it.code) }
                frames.close()
            }
        }
        val eventSource = factory.newEventSource(Request.Builder().url("$url$path").build(), listener)
        return try {
            for (frame in frames) {
                try {
                    if (frame.data == null) onOpen() else onEvent(frame.type, frame.data)
                } catch (err: CancellationException) {
                    throw err
                } catch (_: Resnapshot) {
                    return code.get()
                } catch (err: Exception) {
                    log.warn("hosted stream event failed path=$path message=${err.message}")
                }
            }
            code.get()
        } finally {
            (source.get() ?: eventSource).cancel()
        }
    }

    private fun close(
        attachment: Attachment,
        detach: Boolean = true,
        recovery: Boolean = true,
        client: DefaultApi? = api,
    ) {
        attachment.events?.cancel()
        attachment.system?.cancel()
        if (recovery) attachment.recovery?.cancel()
        attachment.events = null
        attachment.system = null
        attachment.recovery = null
        if (detach && client != null) {
            cs.launch(Dispatchers.IO) {
                runCatching { client.sessionHostDetach(attachment.id) }
                    .onFailure { log.debug { "hosted detach failed attachment=${attachment.id} message=${it.message}" } }
            }
        }
    }

    private fun discard(id: String, state: Continuity) {
        if (!state.unused || continuity[id] !== state) return
        attachments.remove(id)?.let { close(it) }
        continuity.remove(id, state)
        state.close()
        _statuses.update { it - id }
    }

    private fun reset(detach: Boolean, client: DefaultApi? = api) {
        statusJob?.cancel()
        statusJob = null
        attachments.values.forEach { close(it, detach, client = client) }
        attachments.clear()
        continuity.values.forEach { it.close() }
        continuity.clear()
        lifecycle?.cancel()
        lifecycle = null
        sessions.clear()
        permissionOwner.clear()
        questionOwner.clear()
        _statuses.value = emptyMap()
    }

    private fun rebind(client: DefaultApi?) {
        statusJob?.cancel()
        statusJob = null
        lifecycle?.cancel()
        lifecycle = null
        attachments.values.forEach { close(it, client = client) }
        attachments.clear()
    }

    // ------ helpers ------

    private data class Result(
        val provider: String,
        val workspace: String,
        val session: String,
        val messageID: String,
        val replayed: Boolean,
    )

    @Serializable
    private data class RepositoryPage(
        val integrationID: String,
        val repositories: List<Repository>,
        val nextPage: Int? = null,
    )

    @Serializable
    private data class Repository(val id: Long, val fullName: String, @SerialName("private") val isPrivate: Boolean)

    @Serializable
    private data class EnvironmentPage(
        val environments: List<EnvironmentSummary>,
        val nextPage: Int? = null,
    )

    @Serializable
    private data class EnvironmentSummary(
        val id: String,
        val name: String,
        val description: String?,
        val configurationRevision: Long,
        val repositories: List<EnvironmentRepository>,
    )

    @Serializable
    private data class EnvironmentRepository(val platform: String, val repoFullName: String)

    private fun invalidRepositoryPage() = HostedWorkspaceRepositoryPageDto(
        failure = HostedFailureDto("invalid_response", "Cloud returned an invalid repository page", retryable = true),
    )

    private fun invalidEnvironmentPage() = HostedWorkspaceEnvironmentPageDto(
        failure = HostedFailureDto("invalid_response", "Cloud returned an invalid environment page", retryable = true),
    )

    private fun repositoryScopeFailure() = HostedFailureDto(
        "hosted_workspace_repository_scope_required", "An organization, GitHub primary, and pinned integration for subsequent pages or create are required",
    )

    private fun environmentScopeFailure() = HostedFailureDto(
        "hosted_workspace_environment_scope_required",
        "An explicit Cloud scope and GitHub primary repository are required to load environments",
    )

    private fun environmentConflictFailure() = HostedFailureDto(
        ENVIRONMENT_CONFLICT, ENVIRONMENT_CONFLICT,
    )

    private fun createBody(request: HostedCreateWorkspaceDto): String = buildJsonObject {
        putJsonObject("repository") {
            put("type", request.repository.type)
            when (request.repository.type) {
                "github" -> put("repo", request.repository.repo ?: request.repository.url.orEmpty())
                else -> put("url", request.repository.url ?: request.repository.repo.orEmpty())
            }
            request.repository.branch?.takeIf { it.isNotBlank() }?.let { put("branch", it) }
        }
        request.profileID?.let { putJsonObject("profile") { put("id", it) } }
        request.environment?.let { environment ->
            putJsonObject("environment") {
                put("id", environment.id)
                put("configurationRevision", environment.configurationRevision)
            }
        }
        if (request.prompt.isNotBlank()) {
            put("prompt", request.prompt)
            put("messageID", request.messageID)
        }
        putJsonObject("agent") {
            put("mode", request.agent.mode)
            put("model", request.agent.model)
            request.agent.variant?.takeIf { it.isNotBlank() }?.let { put("variant", it) }
        }
        put("operationKey", request.operationKey)
        request.organizationID?.takeIf { it.isNotBlank() }?.let { put("organizationID", it) }
        if (request.personal) put("personal", true)
        if (request.additionalRepositoryIDs.isNotEmpty()) {
            put("additionalRepositoryIDs", JsonArray(request.additionalRepositoryIDs.map { JsonPrimitive(it) }))
            put("integrationID", request.integrationID)
        }
    }.toString()

    private fun startBody(request: HostedStartSessionDto): String = buildJsonObject {
        put("prompt", request.prompt)
        putJsonObject("agent") {
            put("mode", request.agent.mode)
            put("model", request.agent.model)
            request.agent.variant?.takeIf { it.isNotBlank() }?.let { put("variant", it) }
        }
        put("operationKey", request.operationKey)
        put("messageID", request.messageID)
        request.organizationID?.takeIf { it.isNotBlank() }?.let { put("organizationID", it) }
    }.toString()

    private fun parseResult(raw: String?, messageID: String): Result? {
        val root = parse(raw) ?: return null
        val workspace = root["workspace"] as? JsonObject ?: return null
        val session = root["session"] as? JsonObject ?: return null
        val provider = workspace.wireString("providerID") ?: return null
        val workspaceID = workspace.wireString("workspaceID") ?: return null
        val sessionID = session.wireString("sessionID") ?: return null
        return Result(
            provider = provider,
            workspace = workspaceID,
            session = sessionID,
            messageID = root.wireString("messageID") ?: messageID,
            replayed = (root["replayed"] as? JsonPrimitive)?.contentOrNull == "true",
        )
    }

    private fun workspacesession(
        ref: HostedWorkspaceRefDto,
        native: String,
        workspace: HostedWorkspaceDto,
    ): HostedWorkspaceSessionDto =
        workspace.sessions.firstOrNull { it.nativeSessionID == native }
            ?: HostedWorkspaceSessionDto(
                id = HostedIDs.session(ref.providerID, ref.workspaceID, native),
                nativeSessionID = native,
            )

    private fun mutationFailure(response: Control, op: String): HostedMutationResultDto =
        HostedMutationResultDto(failure = failure(response, op))

    private fun repositoryFailure(response: Control, op: String): HostedFailureDto {
        val root = parse(response.body)
        val message = root?.wireString("message")
        val code = root?.wireString("code")
        val retryable = (root?.get("retryable") as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull
        if (response.code == 409 && code != null && code in CREATE_CONFLICTS && message != null && retryable != null) {
            return HostedFailureDto(code, message.take(300), retryable)
        }
        // The pinned CLI uses kind/message for repository reasons, with the 404 message nested in data.
        val reason = sequenceOf(root?.wireString("kind"), message, (root?.get("data") as? JsonObject)?.wireString("message"))
            .filterNotNull().firstOrNull { REPOSITORY_ERRORS[it] == response.code }
        if (reason != null) return HostedFailureDto(reason, reason, retryable = reason == CATALOG_UNAVAILABLE)
        val scope = response.code == 400 && root?.wireString("kind") in SCOPE_ERRORS
        return failure(if (scope) response else response.copy(body = null), op)
    }

    private fun environmentFailure(response: Control, op: String): HostedFailureDto {
        val root = parse(response.body)
        val message = root?.wireString("message")
        val code = root?.wireString("code")
        val retryable = (root?.get("retryable") as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull
        if (response.code == 409 && code != null && code in CREATE_CONFLICTS && message != null && retryable != null) {
            return HostedFailureDto(code, message.take(300), retryable)
        }
        val reason = sequenceOf(root?.wireString("kind"), message, (root?.get("data") as? JsonObject)?.wireString("message"))
            .filterNotNull().firstOrNull { response.code in ENVIRONMENT_ERRORS[it].orEmpty() }
        if (reason != null) {
            return HostedFailureDto(reason, reason, retryable = reason == ENVIRONMENT_CATALOG_UNAVAILABLE)
        }
        val scope = response.code == 400 && root?.wireString("kind") in SCOPE_ERRORS
        return failure(if (scope) response else response.copy(body = null), op)
    }

    private fun JsonObject.wireString(name: String): String? =
        (this[name] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotBlank() }

    private fun failure(response: Control, op: String): HostedFailureDto {
        val root = parse(response.body)
        val code = root?.wireString("kind")?.takeIf { response.code == 400 && it in SCOPE_ERRORS } ?: when (response.code) {
            400 -> "invalid_request"
            401 -> "signed_out"
            402 -> "payment_required"
            404 -> "not_found"
            409 -> "conflict"
            502 -> "invalid_response"
            503 -> "unavailable"
            else -> if (response.code >= 500) "unavailable" else "rejected"
        }
        val message = root?.wireString("message")
            ?: root?.wireString("code")
            ?: "$op failed: HTTP ${response.code}"
        log.warn("hosted $op failed status=${response.code} code=$code")
        return HostedFailureDto(
            code = code,
            message = message.take(300),
            retryable = response.code == 502 || response.code == 503 || response.code >= 500,
        )
    }

    private fun parse(raw: String?): JsonObject? =
        raw?.let { runCatching { json.parseToJsonElement(it).jsonObject }.getOrNull() }

    private data class Control(val code: Int, val body: String?)

    private fun control(method: String, path: String, body: String?): Control {
        val client = http ?: throw IllegalStateException("Hosted session manager not started")
        val url = base ?: throw IllegalStateException("Hosted session manager not started")
        val builder = Request.Builder().url("$url$path")
        when (method) {
            "GET" -> builder.get()
            "DELETE" -> builder.delete()
            else -> builder.method(method, body.orEmpty().toRequestBody(media))
        }
        return try {
            client.newCall(builder.build()).execute().use { response ->
                Control(response.code, response.body?.string())
            }
        } catch (e: IOException) {
            log.warn("hosted $method request failed", e)
            Control(503, null)
        }
    }

    private suspend fun disposeWorkspace(ref: HostedWorkspaceRefDto) {
        lock.withLock {
            val ids = attachments.entries.filter { it.value.ref == ref }.map { it.key }
            ids.forEach { id ->
                attachments[id]?.let { attachment ->
                    attachment.invalid = true
                    attachment.events?.cancel()
                    attachment.system?.cancel()
                    attachment.recovery?.cancel()
                }
                attachments.remove(id)
                continuity.remove(id)?.close()
                sessions.remove(id)
            }
            _statuses.update { statuses -> statuses.filterKeys { id ->
                HostedIDs.parseSession(id)?.let { it.first != ref.providerID || it.second != ref.workspaceID } ?: true
            } }
        }
    }


    private suspend fun refresh(attachment: Attachment) {
        val state = continuity[attachment.session] ?: return
        val revision = state.revision.get()
        try {
            val raw = withContext(Dispatchers.IO) {
                get("/session/status?workspace=${encode(attachment.id)}", "statuses")
            } ?: return
            val status = (json.parseToJsonElement(raw) as? JsonObject)?.get(attachment.native) as? JsonObject ?: return
            if (attachments[attachment.session] !== attachment || state.revision.get() != revision) return
            val parsed = KiloCliDataParser.parseStatus(status)
            _statuses.update { it + (attachment.session to parsed) }
            chat?.publishAwait(ChatEventDto.SessionStatusChanged(attachment.session, parsed))
        } catch (err: CancellationException) {
            throw err
        } catch (err: HostedHttpException) {
            recover(attachment)
        } catch (err: Exception) {
            log.warn("hosted status refresh failed session=${ChatLogSummary.sid(attachment.session)} message=${err.message}")
        }
    }

    private fun parse(id: String): Triple<String, String, String> =
        HostedIDs.parseSession(id) ?: throw IllegalArgumentException("Not a hosted session id")

    private fun findOwner(requestId: String, directory: String, question: Boolean): String? {
        val owner = if (question) questionOwner else permissionOwner
        owner[requestId]?.let { return it }
        if (!HostedIDs.isWorkspace(directory)) return null
        return attachments.values.firstOrNull { it.ref.key == directory }?.session
    }

    private suspend fun postToWorkspace(
        directory: String,
        path: String,
        body: String,
        op: String,
        organizationID: String?,
    ): Boolean {
        val ref = HostedWorkspaceRefDto.parse(directory) ?: throw IllegalArgumentException("Not a hosted workspace")
        val candidate = attachments.values.firstOrNull { it.ref == ref }?.session
        if (candidate != null) {
            return attached(candidate, organizationID) { attachment ->
                post("$path?workspace=${encode(attachment.id)}", body, op)
            }
        }
        throw IllegalStateException("No hosted session attachment for $op")
    }

    private fun get(path: String, op: String, strict: Boolean = false): String? {
        val client = http ?: if (strict) throw IllegalStateException("Hosted session manager not started") else return null
        val url = base ?: if (strict) throw IllegalStateException("Hosted session manager not started") else return null
        val request = Request.Builder().url("$url$path").get().build()
        return client.newCall(request).execute().use { response ->
            val raw = response.body?.string()
            if (!response.isSuccessful) {
                if (strict || response.code in setOf(404, 410)) throw HostedHttpException(response.code, "$op failed: HTTP ${response.code}")
                log.warn("hosted $op failed: HTTP ${response.code}")
                return null
            }
            raw ?: if (strict) throw IllegalStateException("Missing $op response") else null
        }
    }

    private fun post(path: String, body: String, op: String): Boolean {
        val client = http ?: throw IllegalStateException("Hosted session manager not started")
        val url = base ?: throw IllegalStateException("Hosted session manager not started")
        val request = Request.Builder()
            .url("$url$path")
            .post(body.toRequestBody(media))
            .build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                val raw = response.body?.string()
                if (response.code in setOf(404, 410)) {
                    throw HostedHttpException(response.code, "$op failed: HTTP ${response.code}")
                }
                log.warn("hosted $op failed: HTTP ${response.code}")
                if (response.code == HTTP_CONFLICT) refused(raw)
                throw RuntimeException("$op failed: HTTP ${response.code}${raw?.let { ": ${it.take(200)}" }.orEmpty()}")
            }
            return !path.startsWith("/permission/") || response.body.string().trim() == "true"
        }
    }

    private fun requireApi(): DefaultApi =
        api ?: throw IllegalStateException("Hosted session manager not started")

    private fun encode(value: String): String = java.net.URLEncoder.encode(value, "UTF-8")

    private fun dto(model: SessionHostWorkspace): HostedWorkspaceDto {
        val ref = HostedWorkspaceRefDto(model.id.providerID, model.id.workspaceID)
        return HostedWorkspaceDto(
            ref = ref,
            name = model.name,
            repositoryUrl = model.repository.url,
            branch = model.repository.branch,
            profileID = model.profileID,
            deletionState = model.deletionState.value,
            created = model.created,
            updated = model.updated,
            lastActivity = model.lastActivity,
            sessions = model.sessions.map { session ->
                HostedWorkspaceSessionDto(
                    id = HostedIDs.session(ref.providerID, ref.workspaceID, session.id.sessionID),
                    nativeSessionID = session.id.sessionID,
                    title = session.title,
                    createdOnPlatform = session.createdOnPlatform,
                    created = session.created,
                    updated = session.updated,
                )
            },
            sessionCursor = model.cursor,
        )
    }

    private fun dto(model: SessionHostWorkspaceStatus, ref: HostedWorkspaceRefDto): HostedWorkspaceStatusDto =
        HostedWorkspaceStatusDto(
            ref = ref,
            deletionState = model.deletionState.value,
            computeStatus = model.compute.status.value,
            computeDetail = model.compute.detailCode.value,
            observedAt = model.observedAt ?: 0.0,
            estimatedSleepAt = model.compute.estimatedSleepAt,
            activeSessionCount = model.activity.activeSessionCount.toInt(),
            hasActiveTurn = model.activity.hasActiveTurn,
            wakeAvailable = model.wakeOnInput.available,
            wakeBlockedReason = model.wakeOnInput.blockedReason?.value,
            rateMicrodollarsPerHour = model.billing.rate?.estimatedHourlyMicrodollars,
            billingBlocked = model.billing.blocked,
            deletion = HostedDeletionDto(
                started = model.deletion.started,
                completed = model.deletion.completed,
                startedAt = model.deletion.startedAt,
                phase = model.deletion.phase.value,
                sessionCount = model.deletion.sessionCount.toInt(),
                runtimeLocationCount = model.deletion.runtimeLocationCount.toInt(),
                completedRuntimeLocationCount = model.deletion.completedRuntimeLocationCount.toInt(),
                remainingRuntimeLocationCount = model.deletion.remainingRuntimeLocationCount.toInt(),
            ),
        )

    private fun JsonObject.string(name: String): String? =
        this[name]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
}
