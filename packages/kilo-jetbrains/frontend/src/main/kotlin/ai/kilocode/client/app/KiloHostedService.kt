package ai.kilocode.client.app

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.log.KiloLog
import ai.kilocode.rpc.KiloHostedRpcApi
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedDeleteResultDto
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedMutationResultDto
import ai.kilocode.rpc.dto.HostedProviderDto
import ai.kilocode.rpc.dto.HostedIDs
import ai.kilocode.rpc.dto.HostedStartSessionDto
import ai.kilocode.rpc.dto.HostedSystemEventDto
import ai.kilocode.rpc.dto.HostedAgentDto
import ai.kilocode.rpc.dto.HostedWorkspaceDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesRefreshDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangeFileResultDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRequestDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffFileResultDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceRefDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceSessionDto
import ai.kilocode.rpc.dto.HostedWorkspaceStatusDto
import ai.kilocode.rpc.dto.PromptDto
import ai.kilocode.rpc.dto.PromptPartDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.ProfileStatusDto
import ai.kilocode.client.session.history.resolveGitRemoteUrl
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.util.registry.Registry
import com.intellij.openapi.util.registry.RegistryValue
import com.intellij.openapi.util.registry.RegistryValueListener
import fleet.rpc.client.durable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.awt.EventQueue
import kotlin.coroutines.suspendCoroutine

enum class HostedReadiness { Unknown, Preparing, Ready, Failed }

internal data class HostedScope(val account: String, val organizationID: String?)

internal fun KiloAppStateDto.hostedScope(): HostedScope? {
    if (status != KiloAppStatusDto.READY || progress?.profile == ProfileStatusDto.NOT_LOGGED_IN) return null
    val profile = profile ?: return null
    if (profile.email.isBlank() || profile.currentOrgId?.isBlank() == true) return null
    if (profile.currentOrgId == null && !profile.hasPersonalAccount) return null
    return HostedScope(profile.email, profile.currentOrgId)
}

private fun KiloAppStateDto.hostedPersonalAccount(): String? =
    hostedScope()?.takeIf { it.organizationID == null }?.account

/**
 * Project-level hosted Cloud workspace discovery.
 *
 * Workspace reads run through the local CLI Session Host only. Discovery is passive: it
 * never starts compute and never wakes a sleeping workspace. Rows appear automatically when the
 * experimental gate is enabled and the CLI reports an authenticated hosted provider.
 */
@Service(Service.Level.PROJECT)
class KiloHostedService internal constructor(
    private val cs: CoroutineScope,
    private val rpc: KiloHostedRpcApi?,
    private val app: KiloAppService? = null,
    private val gate: () -> Boolean = { Registry.`is`("kilo.cloudWorkspaces.enabled", true) },
    private val log: KiloLog = LOG,
    private val repo: (String) -> String? = ::resolveGitRemoteUrl,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    constructor(project: Project, cs: CoroutineScope) : this(cs, null, service<KiloAppService>()) {
        Registry.get("kilo.cloudWorkspaces.enabled").addListener(object : RegistryValueListener {
            override fun afterValueChanged(value: RegistryValue) {
                refresh(requestedDir ?: project.basePath.orEmpty())
            }
        }, project)
    }

    companion object {
        private val LOG = KiloLog.create(KiloHostedService::class.java)
        private const val WATCH_LIMIT = 50
        private const val STATUS_CONCURRENCY = 8
        private const val INITIAL_BACKOFF_MS = 1_000L
        private const val MAX_BACKOFF_MS = 10_000L
        private const val PROMPT_LIMIT = 16
    }

    data class HostedState(
        val enabled: Boolean = false,
        val loading: Boolean = false,
        val items: List<HostedWorkspaceDto> = emptyList(),
        val providers: List<HostedProviderDto> = emptyList(),
        val signedOut: Boolean = false,
        val statuses: Map<String, HostedWorkspaceStatusDto> = emptyMap(),
        val preparations: Map<String, HostedSystemEventDto> = emptyMap(),
        val cursor: String? = null,
        val error: String? = null,
        val repositoryUrl: String? = null,
    ) {
        /** Only the current preparation is visible; completed details remain in the cache. */
        fun preparation(session: String): HostedSystemEventDto? = preparations[session]?.takeIf {
            it.cloudStatus == "preparing" && failure(session) == null && it.action != "attempt_completed"
        }

        fun failure(session: String): HostedSystemEventDto? = preparations[session]?.takeIf {
            it.cloudStatus == "error" || it.action == "attempt_failed" || it.failure != null
        }

        fun readiness(session: String): HostedReadiness = when {
            preparations[session] == null -> HostedReadiness.Unknown
            failure(session) != null -> HostedReadiness.Failed
            preparation(session) != null -> HostedReadiness.Preparing
            else -> HostedReadiness.Ready
        }

        /**
         * Readiness for a session whose workspace compute is still booting. Starting or setting up
         * counts as Preparing so the editor keeps showing progress instead of surfacing a
         * "not available" history error before the sandbox can answer.
         */
        fun readiness(ref: HostedWorkspaceRefDto, session: String): HostedReadiness {
            val own = readiness(session)
            if (own == HostedReadiness.Failed) return own
            return when (presentation(ref)?.computeStatus) {
                null, "starting", "setting_up", "loading" -> HostedReadiness.Preparing
                // An active sandbox with no preparation record for this session is not preparing:
                // treating it as Unknown would leave the "Preparing Cloud workspace" footer stuck on
                // sessions that were created after the workspace came up.
                else -> if (own == HostedReadiness.Unknown) HostedReadiness.Ready else own
            }
        }

        /** Preparation is presentation only; native idle never changes canonical compute state. */
        fun presentation(ref: HostedWorkspaceRefDto): HostedWorkspaceStatusDto? {
            val status = statuses[ref.key]
            val starting = preparations.values.any {
                HostedIDs.parseSession(it.sessionID)?.let { id ->
                    id.first == ref.providerID && id.second == ref.workspaceID
                } == true && preparation(it.sessionID) != null
            }
            if (!starting) {
                val failed = preparations.values.any {
                    HostedIDs.parseSession(it.sessionID)?.let { id ->
                        id.first == ref.providerID && id.second == ref.workspaceID
                    } == true && failure(it.sessionID) != null
                }
                if (failed && status == null) return HostedWorkspaceStatusDto(ref, "active", "failed", "", 0.0)
                if (failed && status?.computeStatus in setOf("starting", "setting_up")) {
                    return status?.copy(computeStatus = "failed")
                }
                return status
            }
            if (status == null) return HostedWorkspaceStatusDto(ref, "active", "starting", "", 0.0)
            return when (status.computeStatus) {
                "sleeping", "unknown", "stopped" -> status.copy(computeStatus = "starting")
                // Compute is up but the workspace is still running its setup command, so the chat is
                // not usable yet. Presentation-only: canonical compute status stays active.
                "active", "running" -> status.copy(computeStatus = "setting_up")
                else -> status
            }
        }
    }

    private val _state = MutableStateFlow(HostedState())
    val state: StateFlow<HostedState> = _state.asStateFlow()

    private val _refreshes = MutableStateFlow(0L)
    val refreshes: StateFlow<Long> = _refreshes.asStateFlow()

    @Volatile private var generation = 0L
    @Volatile private var epoch = 0L
    private val statusLimit = Semaphore(STATUS_CONCURRENCY)
    @Volatile private var requestedDir: String? = null
    @Volatile private var queued: String? = null
    private val refreshLock = Any()
    // Test seams: run between admission and publication, and before a queued write.
    internal var beforeAdmissionPublish: (() -> Unit)? = null
    internal var beforeQueueCommit: (() -> Unit)? = null
    internal var beforeDrain: (() -> Unit)? = null
    internal var afterDrainCheck: ((Boolean) -> Unit)? = null
    internal var afterQueueCommit: (() -> Unit)? = null
    internal var onWatchInstalled: ((String) -> Unit)? = null
    internal var afterWatchEvent: (() -> Unit)? = null
    internal var beforeFoldPublish: (() -> Unit)? = null
    internal var beforeReconcile: (() -> Unit)? = null
    internal var afterInvalidation: (() -> Unit)? = null
    private val lock = Any()
    private class Watch(val ref: HostedWorkspaceRefDto, val session: String) {
        var owners = 0
        var discovered = false
        var job: Job? = null
        var lifecycle: HostedSystemEventDto? = null
        var progress: HostedSystemEventDto? = null
        var detail: HostedSystemEventDto? = null
        var closed = false
        val retired = mutableSetOf<String>()
    }
    private val watches = mutableMapOf<String, Watch>()
    private val retired = mutableMapOf<String, Set<String>>()
    private val revisions = mutableMapOf<String, Long>()
    private val reloads = mutableSetOf<String>()
    private val prompts = object : java.util.LinkedHashMap<String, PromptDto>(PROMPT_LIMIT, 0.75f, false) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, PromptDto>?) = size > PROMPT_LIMIT
    }

    init {
        if (app != null) {
            cs.launch {
                var ready = false
                var context: String? = null
                app.state.collect { state ->
                    if (!gate() || state.progress?.profile == ProfileStatusDto.NOT_LOGGED_IN) {
                        // Invalidate and publish under the same lock as refresh admission:
                        // otherwise a refresh paused before publishing could resurrect
                        // `loading` after this signed-out state and strand the next sign-in.
                        // clear() is bookkeeping outside the lock so it cannot block admission
                        // on the watch lock or watch-job cancellation.
                        synchronized(refreshLock) {
                            ++generation
                            queued = null
                            _state.value = HostedState(enabled = gate(), signedOut = gate())
                            afterInvalidation?.invoke()
                        }
                        clear()
                        ready = false
                        context = null
                    }
                    val now = state.status == KiloAppStatusDto.READY &&
                        state.progress?.profile != ProfileStatusDto.NOT_LOGGED_IN
                    val identity = state.profile?.let { "${it.email}\u0000${it.currentOrgId}" }
                    if (now && (!ready || identity != context)) {
                        if (identity != context && context != null) {
                            ++generation
                            clear()
                            _state.value = HostedState(enabled = gate(), repositoryUrl = _state.value.repositoryUrl)
                        } else if (!ready && context != null) {
                            _state.update { it.copy(loading = false) }
                        }
                        requestedDir?.let { refresh(it) }
                    }
                    ready = now
                    if (now) context = identity
                }
            }
        }
    }

    /** Whether the experimental Cloud workspace surface is enabled in this IDE. */
    fun enabled(): Boolean = gate()

    internal fun canCreateWorkspace(): Boolean = enabled() && !_state.value.repositoryUrl.isNullOrBlank()

    /**
     * Reloads workspaces for [directory]'s repository. A no-op while the gate is off.
     */
    fun refresh(directory: String) {
        if (!gate()) {
            synchronized(refreshLock) {
                ++generation
                queued = null
            }
            clear()
            _state.value = HostedState(enabled = false)
            return
        }
        // One admission decision under the lock: a request cannot be split around
        // a test seam, cannot replace a newer directory, and a run that drains
        // cannot miss a request queued at the same time.
        val run = synchronized(refreshLock) {
            if (requestedDir == directory && _state.value.loading) {
                beforeQueueCommit?.invoke()
                queued = directory
                afterQueueCommit?.invoke()
                null
            } else {
                admit(directory)
            }
        } ?: return
        launch(directory, run)
    }

    /** Reserves a run for [directory]. The caller holds [refreshLock]. */
    private fun admit(directory: String): Long {
        requestedDir = directory
        queued = null
        val next = ++generation
        beforeAdmissionPublish?.invoke()
        _state.update { current ->
            if (next != generation) current
            else current.copy(enabled = true, loading = true, error = null)
        }
        _refreshes.value = next
        return next
    }

    private fun launch(directory: String, run: Long) {
        cs.launch { discover(directory, run) }
    }

    private suspend fun discover(directory: String, run: Long) {
        try {
            val remote = withContext(Dispatchers.IO) { repo(directory) }
            if (run != generation) return
            if (remote == null) {
                clear()
                _state.value = HostedState(enabled = true, error = "No repository remote")
                return
            }
            _state.update { it.copy(repositoryUrl = remote) }
            log.info("hosted workspace discovery started")
            val items = mutableListOf<HostedWorkspaceDto>()
            val seen = mutableSetOf<String?>()
            var cursor: String? = null
            var providers: List<HostedProviderDto> = emptyList()
            var signedOut = false
            do {
                if (run != generation) return
                if (!seen.add(cursor)) {
                    log.warn("hosted workspace discovery stopped after repeated cursor")
                    cursor = null
                    break
                }
                val result = call { workspaces(remote, cursor, null) }
                providers = result.providers
                signedOut = result.signedOut
                items += result.items
                cursor = result.cursor
            } while (cursor != null)
            if (run != generation) return
            val unique = dedupe(items)
            _state.update { current ->
                if (run != generation) return@update current
                HostedState(
                    enabled = true,
                    loading = !signedOut,
                    items = unique,
                    providers = providers,
                    signedOut = signedOut,
                    statuses = if (signedOut) emptyMap() else current.statuses.filterKeys { key ->
                        unique.any { it.ref.key == key }
                    },
                    preparations = if (signedOut) emptyMap() else current.preparations.filterKeys { key ->
                        unique.any { key.startsWith(it.ref.key + ":") }
                    },
                    cursor = cursor,
                    repositoryUrl = remote,
                )
            }
            beforeReconcile?.invoke()
            reconcile(unique, signedOut, run)
            if (!signedOut) refreshStatuses(unique, run)
            if (run != generation) return
            _state.update { if (run == generation) it.copy(loading = false) else it }
            log.info("hosted workspace discovery completed workspaces=${unique.size} signedOut=$signedOut")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (run != generation) return
            log.warn("hosted workspace discovery failed message=${e.message}", e)
            _state.update { it.copy(loading = false, error = e.message ?: "Cloud workspaces unavailable") }
        } finally {
            beforeDrain?.invoke()
            finish(run)
        }
    }

    /**
     * Replays a refresh requested while this run was in flight. The dequeue and the
     * replacement admission are one step under the lock, so a newer request cannot be
     * overwritten by an older replay. The new run is launched after the lock is released.
     */
    private fun finish(run: Long) {
        val next = synchronized(refreshLock) {
            if (run != generation) return@synchronized null
            val pending = queued ?: return@synchronized null
            queued = null
            pending to admit(pending)
        }
        afterDrainCheck?.invoke(next != null)
        if (next == null) return
        launch(next.first, next.second)
    }

    /** Loads the next workspace page, if the provider returned one. */
    fun loadMore() {
        val current = _state.value
        val cursor = current.cursor ?: return
        val repo = current.repositoryUrl ?: return
        if (!current.enabled || current.loading) return
        val run = generation
        _state.update { it.copy(loading = true, error = null) }
        cs.launch {
            try {
                val page = call { workspaces(repo, cursor, null) }
                if (run != generation) return@launch
                _state.update { it.copy(
                    loading = false,
                    items = dedupe(it.items + page.items),
                    providers = page.providers,
                    signedOut = page.signedOut,
                    statuses = if (page.signedOut) emptyMap() else it.statuses,
                    preparations = if (page.signedOut) emptyMap() else it.preparations,
                    cursor = page.cursor,
                ) }
                reconcile(_state.value.items, page.signedOut, run)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (run != generation) return@launch
                _state.update { it.copy(loading = false, error = e.message ?: "Cloud workspaces unavailable") }
            } finally {
                finish(run)
            }
        }
    }

    /** Registers a state listener on [parent]; the collector uses the service scope. */
    fun observe(parent: Disposable, listener: (HostedState) -> Unit) {
        val job = cs.launch { state.collect { listener(it) } }
        Disposer.register(parent) { job.cancel() }
    }

    /**
     * Fetches one workspace and folds it back into the discovery list, so the tree row, the editor,
     * and the tab title all read the same Cloud-generated session titles and branch without waiting
     * for the next full discovery pass.
     */
    suspend fun workspace(ref: HostedWorkspaceRefDto): HostedWorkspaceDto {
        val revision = revision(ref)
        val dto = call { workspace(ref, null, null) }
        _state.update { current ->
            if (revision != revision(ref) || current.items.none { it.ref == ref }) current
            else current.copy(items = current.items.map { if (it.ref == ref) dto else it })
        }
        return dto
    }

    suspend fun profiles(): HostedWorkspaceProfileListDto = try {
        call { workspaceProfiles(null) }.also {
            log.info(
                "hosted profiles loaded count=${it.items.size} personalDefault=${it.personalDefaultProfileID} " +
                    "organizationDefault=${it.organizationDefaultProfileID} " +
                    "effectiveDefault=${it.effectiveDefaultProfileID} failure=${it.error?.code}",
            )
            log.info(
                "hosted profile owners " + it.items.joinToString { profile -> "${profile.id}=${profile.ownerType}" },
            )
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        HostedWorkspaceProfileListDto(error = failure(e, "Cloud profiles unavailable"))
    }

    internal fun inOrganization(account: String?, org: String?): Boolean =
        account != null && org != null && inScope(HostedScope(account, org))

    internal suspend fun repositories(request: HostedWorkspaceRepositoryRequestDto): HostedWorkspaceRepositoryPageDto = try {
        call {
            if (inOrganization(request.account, request.organizationID)) workspaceRepositories(request)
            else HostedWorkspaceRepositoryPageDto(failure = scopeFailure())
        }.let { page ->
            if (inOrganization(request.account, request.organizationID)) page
            else HostedWorkspaceRepositoryPageDto(failure = scopeFailure())
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        HostedWorkspaceRepositoryPageDto(failure = failure(e, "Cloud repository catalog unavailable"))
    }

    internal suspend fun environments(request: HostedWorkspaceEnvironmentRequestDto): HostedWorkspaceEnvironmentPageDto = try {
        call {
            if (inEnvironmentScope(request)) workspaceEnvironments(request)
            else HostedWorkspaceEnvironmentPageDto(failure = scopeFailure())
        }.let { page ->
            if (inEnvironmentScope(request)) page
            else HostedWorkspaceEnvironmentPageDto(failure = scopeFailure())
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        HostedWorkspaceEnvironmentPageDto(failure = failure(e, "Cloud environment catalog unavailable"))
    }

    private fun inEnvironmentScope(request: HostedWorkspaceEnvironmentRequestDto): Boolean =
        if (request.primaryRepo.isBlank()) false
        else if (request.organizationID == null) inPersonal(request.account)
        else inOrganization(request.account, request.organizationID)

    internal fun inPersonal(account: String?): Boolean =
        account != null && gate() && app?.state?.value?.hostedPersonalAccount() == account

    private fun inScope(scope: HostedScope): Boolean = gate() && app?.state?.value?.hostedScope() == scope

    suspend fun create(request: HostedCreateWorkspaceDto): HostedMutationResultDto {
        if (request.environment != null && request.additionalRepositoryIDs.isNotEmpty()) {
            return HostedMutationResultDto(
                failure = HostedFailureDto(
                    "hosted_workspace_environment_repository_conflict",
                    "hosted_workspace_environment_repository_conflict",
                ),
            )
        }
        val run = epoch
        val selected = request.additionalRepositoryIDs.isNotEmpty() || request.environment != null
        fun active() = when {
            request.personal -> inPersonal(request.account)
            selected || request.account != null -> inOrganization(request.account, request.organizationID)
            else -> true
        }
        return try {
            val result = call {
                if (!active()) {
                    HostedMutationResultDto(failure = scopeFailure())
                } else createWorkspace(request)
            }
            if (!active()) {
                return HostedMutationResultDto(failure = scopeFailure())
            }
            result.also { seed(it, request.prompt, request.agent, request.messageID, run) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            HostedMutationResultDto(failure = failure(e, "Cloud workspace creation failed"))
        }
    }

    suspend fun start(
        ref: HostedWorkspaceRefDto,
        request: HostedStartSessionDto,
    ): HostedMutationResultDto {
        val run = epoch
        return try {
            call { startWorkspaceSession(ref, request) }
                .also { seed(it, request.prompt, request.agent, request.messageID, run) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            HostedMutationResultDto(failure = failure(e, "Cloud session start failed"))
        }
    }

    /** The create API already submitted this prompt; seed the editor without sending it twice. */
    fun takePrompt(session: String): PromptDto? = synchronized(lock) { prompts.remove(session) }

    private fun seed(result: HostedMutationResultDto, text: String, agent: HostedAgentDto, message: String, run: Long) = synchronized(lock) {
        if (text.isBlank()) return@synchronized
        val session = result.session ?: return@synchronized
        if (result.failure != null || run != epoch || !gate()) return@synchronized
        prompts[session.id] = PromptDto(
            parts = listOf(PromptPartDto(type = "text", text = text)),
            messageID = result.messageID ?: message,
            agent = agent.mode,
            providerID = agent.model.substringBefore('/'),
            modelID = agent.model.substringAfter('/'),
            variant = agent.variant,
        )
    }

    suspend fun delete(ref: HostedWorkspaceRefDto): HostedDeleteResultDto = try {
        call { deleteWorkspace(ref, null) }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        HostedDeleteResultDto(ref, failure = failure(e, "Cloud workspace deletion failed"))
    }

    /** All root sessions in one workspace, optionally reusing an already fetched first page. */
    suspend fun sessions(
        ref: HostedWorkspaceRefDto,
        first: HostedWorkspaceDto? = null,
    ): List<HostedWorkspaceSessionDto> {
        require(first == null || first.ref == ref)
        val out = first?.sessions?.toMutableList() ?: mutableListOf()
        val seen = mutableSetOf<String?>()
        var cursor = first?.sessionCursor
        if (first != null && cursor == null) return dedupeSessions(out)
        do {
            if (!seen.add(cursor)) {
                log.warn("hosted session discovery stopped after repeated cursor workspace=${ref.key}")
                break
            }
            val result = call { workspace(ref, cursor, null) }
            out += result.sessions
            cursor = result.sessionCursor
        } while (cursor != null)
        return dedupeSessions(out)
    }

    suspend fun status(ref: HostedWorkspaceRefDto): HostedWorkspaceStatusDto {
        val run = generation
        val revision = revision(ref)
        val fresh = call { workspaceStatus(ref, null) }
        if (fresh.ref != ref || !fresh.observedAt.isFinite() || fresh.observedAt < 0) {
            log.warn("hosted workspace status rejected workspace=${ref.key}")
            return _state.value.statuses[ref.key] ?: HostedWorkspaceStatusDto(ref, "active", "unknown", "", 0.0)
        }
        if (run != generation || revision != revision(ref) || !gate() || _state.value.signedOut) return fresh
        _state.update { current ->
            if (revision != revision(ref)) return@update current
            val old = current.statuses[ref.key]
            val next = when {
                old == null || fresh.observedAt > old.observedAt -> fresh
                fresh.observedAt == old.observedAt -> fresh.copy(
                    computeStatus = old.computeStatus,
                    computeDetail = old.computeDetail,
                )
                else -> old
            }
            current.copy(statuses = current.statuses + (ref.key to next))
        }
        return _state.value.statuses[ref.key] ?: fresh
    }

    /** Retires one workspace's hosted feeds before [reconnect] constructs replacement subscriptions. */
    fun reloading(ref: HostedWorkspaceRefDto): Boolean = synchronized(lock) { ref.key in reloads }

    fun reload(ref: HostedWorkspaceRefDto, close: () -> (suspend () -> Unit) = { { } }, reconnect: () -> Unit): Job? {
        val jobs = synchronized(lock) {
            if (!reloads.add(ref.key)) return null
            revisions[ref.key] = (revisions[ref.key] ?: 0L) + 1L
            val keys = watches.filterValues { it.ref == ref }.keys
            keys.mapNotNull { key ->
                retired.remove(key)
                watches.remove(key)?.job?.also { it.cancel() }
            }.also {
                prompts.keys.removeIf { it.startsWith(ref.key + ":") }
            }
        }
        val closed = try {
            close()
        } catch (e: Exception) {
            synchronized(lock) { reloads.remove(ref.key) }
            throw e
        }
        _state.update { current ->
            current.copy(
                statuses = current.statuses - ref.key,
                preparations = current.preparations.filterKeys { !it.startsWith(ref.key + ":") },
            )
        }
        return cs.launch {
            var ready = false
            try {
                closed()
                jobs.joinAll()
                ready = true
            } finally {
                withContext(NonCancellable) {
                    onEdt {
                        synchronized(lock) { reloads.remove(ref.key) }
                        if (ready && gate() && !_state.value.signedOut) reconnect() else Unit
                    }
                }
            }
        }
    }

    private suspend fun onEdt(action: () -> Unit) {
        if (ApplicationManager.getApplication() != null) {
            withContext(Dispatchers.Main) { action() }
            return
        }
        suspendCoroutine<Unit> { continuation ->
            EventQueue.invokeLater { continuation.resumeWith(runCatching(action)) }
        }
    }

    private fun revision(ref: HostedWorkspaceRefDto): Long = synchronized(lock) {
        revisions[ref.key] ?: 0L
    }

    /**
     * Passive workspace PR evidence. A transport failure is not evidence of "no PR": callers keep
     * whatever badge they already had. Cloud only clears on the explicit `no_pr` state.
     */
    suspend fun pullRequest(ref: HostedWorkspaceRefDto): HostedWorkspacePullRequestDto = try {
        call { workspacePullRequest(ref, null) }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        log.warn("hosted workspace pull request read failed workspace=${ref.key}", e)
        HostedWorkspacePullRequestDto(ref, "unreachable", null)
    }

    /** Explicit observation refresh, using the core's throttle, retry, and cached-evidence rules. */
    suspend fun refreshPullRequest(ref: HostedWorkspaceRefDto): HostedWorkspacePullRequestDto = try {
        call { refreshWorkspacePullRequest(ref, null) }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        log.warn("hosted workspace pull request refresh failed workspace=${ref.key}", e)
        HostedWorkspacePullRequestDto(ref, "unreachable", null)
    }

    suspend fun workspaceChanges(ref: HostedWorkspaceRefDto): HostedWorkspaceChangesDto =
        diff { workspaceChanges(ref, it) }

    suspend fun refreshWorkspaceChanges(ref: HostedWorkspaceRefDto): HostedWorkspaceChangesRefreshDto =
        diff { refreshWorkspaceChanges(ref, it) }

    suspend fun workspaceChangeFile(
        ref: HostedWorkspaceRefDto,
        path: String,
        scope: String?,
        expectedRevision: Long,
    ): HostedWorkspaceChangeFileResultDto =
        diff { workspaceChangeFile(ref, path, scope, expectedRevision, it) }

    suspend fun workspacePullRequestDiff(ref: HostedWorkspaceRefDto): HostedWorkspacePullRequestDiffDto =
        diff { workspacePullRequestDiff(ref, it) }

    suspend fun workspacePullRequestDiffFile(
        ref: HostedWorkspaceRefDto,
        path: String,
        expectedHeadSha: String,
    ): HostedWorkspacePullRequestDiffFileResultDto =
        diff { workspacePullRequestDiffFile(ref, path, expectedHeadSha, it) }

    /** Shares a session feed with passive discovery and releases it with the consumer. */
    fun observe(ref: HostedWorkspaceRefDto, session: String, parent: Disposable): Disposable {
        val key = HostedIDs.session(ref.providerID, ref.workspaceID, session)
        val item = synchronized(lock) {
            if (gate() && !_state.value.signedOut && ref.key !in reloads) {
                watch(ref, session).also { it.owners++ }
            } else null
        }
        val owner = Disposable {
            synchronized(lock) {
                if (item != null && watches[key] === item) {
                    item.owners--
                    prune(key, item)
                }
            }
        }
        Disposer.register(parent, owner)
        return owner
    }

    private fun reconcile(items: List<HostedWorkspaceDto>, signedOut: Boolean, run: Long) = synchronized(lock) {
        // A discovery that resumed after sign-out or a newer refresh must not install watches.
        if (run != generation) return@synchronized
        if (signedOut || !gate()) {
            clear()
            return@synchronized
        }
        val keys = items.mapTo(mutableSetOf()) { it.ref.key }
        retired.keys.removeAll { key -> items.none { key.startsWith(it.ref.key + ":") } }
        watches.toMap().forEach { (key, item) ->
            item.discovered = false
            if (item.ref.key !in keys) {
                watches.remove(key)
                item.job?.cancel()
            }
        }
        items.take(WATCH_LIMIT).forEach { ws ->
            if (ws.ref.key in reloads) return@forEach
            ws.sessions.maxByOrNull { it.updated }?.let { watch(ws.ref, it.nativeSessionID).discovered = true }
        }
        watches.toMap().forEach { (key, item) -> prune(key, item) }
    }

    private fun watch(ref: HostedWorkspaceRefDto, session: String): Watch {
        check(ref.key !in reloads) { "Cloud workspace is reloading: ${ref.key}" }
        val key = HostedIDs.session(ref.providerID, ref.workspaceID, session)
        return watches.getOrPut(key) {
            onWatchInstalled?.invoke(key)
            Watch(ref, session).also { item ->
                item.retired += retired[key].orEmpty()
                _state.value.preparations[key]?.let { cached ->
                    item.progress = cached.takeIf { it.kind == "preparing" || it.action == "attempt_failed" }
                    item.lifecycle = cached.takeIf { it.kind == "cloud.status" }
                    item.closed = cached.cloudStatus != "preparing"
                }
                item.job = cs.launch {
                    var failures = 0
                    while (true) {
                        try {
                            // The durable boundary must include collection, not just Flow acquisition.
                            call { systemEvents(ref, session, null).collect { event ->
                                failures = 0
                                synchronized(lock) {
                                    if (watches[key] === item && event.sessionID == key && gate() && !_state.value.signedOut) fold(item, event)
                                    afterWatchEvent?.invoke()
                                }
                            } }
                            failures = 0
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            failures++
                            val msg = "hosted system observation failed session=$key attempt=$failures"
                            if (failures == 1) log.warn(msg, e) else log.debug { "$msg message=${e.message}" }
                        }
                        val backoff = (INITIAL_BACKOFF_MS * (1L shl (failures - 1).coerceIn(0, 4)))
                            .coerceAtMost(MAX_BACKOFF_MS)
                        pause(backoff)
                    }
                }
            }
        }
    }

    private suspend fun refreshStatuses(items: List<HostedWorkspaceDto>, run: Long) = coroutineScope {
        items.map { ws ->
            async {
                if (run != generation) return@async
                val revision = revision(ws.ref)
                if (reloading(ws.ref)) return@async
                val status = runCatching { statusLimit.withPermit { status(ws.ref) } }.getOrElse {
                    if (it is CancellationException) throw it
                    log.warn("hosted workspace status unavailable workspace=${ws.ref.key}", it)
                    HostedWorkspaceStatusDto(ws.ref, ws.deletionState, "unavailable", "", 0.0)
                }
                if (run != generation || revision != revision(ws.ref) || reloading(ws.ref)) return@async
                _state.update { current ->
                    if (run != generation || revision != revision(ws.ref) || reloading(ws.ref)) return@update current
                    if (current.signedOut || current.items.none { it.ref == ws.ref }) return@update current
                    val live = current.statuses[ws.ref.key]
                    val next = if (live != null && live.observedAt >= status.observedAt) live else status
                    current.copy(statuses = current.statuses + (ws.ref.key to next))
                }
            }
        }.awaitAll()
    }

    private fun prune(key: String, item: Watch) {
        if (item.discovered || item.owners > 0) return
        watches.remove(key)
        item.job?.cancel()
    }

    private fun clear() = synchronized(lock) {
        epoch++
        watches.values.forEach { it.job?.cancel() }
        watches.clear()
        retired.clear()
        revisions.clear()
        reloads.clear()
        prompts.clear()
    }

    private fun fold(item: Watch, event: HostedSystemEventDto) {
        if (_state.value.signedOut) return
        if (!event.observedAt.isFinite() || event.observedAt < 0) return
        val ref = item.ref
        val old = _state.value.preparations[event.sessionID]
        val preparation = when (event.kind) {
            "cloud.status" -> {
                val lifecycle = item.lifecycle
                if (event.cloudStatus == null || (lifecycle != null && event.observedAt > 0 &&
                    lifecycle.observedAt > event.observedAt)) return
                if (event.observedAt > 0 && (item.progress?.observedAt ?: 0.0) > event.observedAt) return
                item.lifecycle = event.copy(observedAt = event.observedAt.takeIf { it > 0 }
                    ?: lifecycle?.observedAt ?: 0.0)
                val terminalProgress = item.progress?.action in setOf("attempt_completed", "attempt_failed")
                if (event.cloudStatus == "preparing" && terminalProgress &&
                    !(event.observedAt > 0 && event.observedAt > (item.progress?.observedAt ?: 0.0))) return
                if (event.cloudStatus == "preparing" &&
                    (old?.cloudStatus == "error" || terminalProgress)) {
                    item.progress?.attemptID?.let { item.retired += it }
                    item.progress = null
                    item.detail = null
                    item.closed = false
                    event
                } else if (event.cloudStatus == "error") {
                    item.closed = true
                    val failed = (old ?: event).copy(
                        action = "attempt_failed", cloudStatus = "error",
                        failure = event.failure ?: old?.failure,
                        observedAt = maxOf(event.observedAt, old?.observedAt ?: 0.0),
                    )
                    item.progress = failed
                    failed
                } else {
                    item.closed = event.cloudStatus != "preparing" && item.progress != null
                    old?.copy(
                        cloudStatus = if (old.cloudStatus == "error") "error" else event.cloudStatus,
                        message = event.message ?: old.message,
                    ) ?: event
                }
            }
            "preparing" -> run {
                val progress = item.progress
                val distinct = event.attemptID != null && event.attemptID != progress?.attemptID
                val failed = event.action == "attempt_failed" || event.failure != null || event.step == "failed"
                val terminal = failed || event.action == "attempt_completed" ||
                    (event.attemptID == null && event.step == "ready")
                if (event.attemptID?.let { it in item.retired } == true) return
                if (distinct && progress != null && event.observedAt > 0 && progress.observedAt > event.observedAt) return
                val revision = event.revision
                val previous = progress?.revision
                val finished = !distinct && progress?.action in setOf("attempt_completed", "attempt_failed")
                if (finished && progress?.action == "attempt_failed" && failed &&
                    (event.attemptID == progress.attemptID || progress.attemptID == null)) {
                    // Cloud replays the terminal attempt before its independently versioned steps.
                    // Older command snapshots can enrich the error, but cannot reopen the attempt.
                    val detail = item.detail
                    val version = detail?.revision
                    val same = event.stepID?.let { it == detail?.stepID }
                        ?: (event.step == detail?.step && event.stepKind == detail?.stepKind)
                    val specific = event.stepKind == "setup_command" && detail?.stepKind != "setup_command"
                    if (event.detail != null && (detail?.detail == null || specific ||
                        (same && (revision == null || version == null || revision >= version)))) {
                        item.detail = event
                    }
                    val newer = if (revision != null && previous != null) revision >= previous
                        else event.observedAt >= progress.observedAt
                    val latest = (if (newer) event else progress).copy(
                        action = "attempt_failed",
                        attemptID = progress.attemptID ?: event.attemptID,
                        triggerMessageID = event.triggerMessageID ?: progress.triggerMessageID,
                        failure = progress.failure ?: event.failure,
                        observedAt = maxOf(event.observedAt, progress.observedAt),
                        revision = if (revision != null && previous != null) maxOf(revision, previous)
                            else revision ?: previous,
                    )
                    item.progress = latest
                    val display = item.detail ?: old ?: latest
                    return@run display.copy(
                        action = "attempt_failed", cloudStatus = "error", failure = latest.failure,
                        detail = display.detail ?: old?.detail ?: latest.detail,
                        observedAt = latest.observedAt, revision = latest.revision,
                        attemptID = latest.attemptID, triggerMessageID = latest.triggerMessageID,
                    )
                }
                if (!distinct && progress != null) {
                    if (finished && terminal && !(progress.action == "attempt_failed" && failed &&
                        progress.failure == null && event.failure != null && revision == previous)) return
                    if (revision != null && previous != null) {
                        if (revision < previous) return
                        // An attempt snapshot precedes its latest step at the same revision.
                        if (revision == previous && !terminal &&
                            (event.step == null || item.detail?.revision == revision)) return
                    } else if (event.observedAt > 0 && progress.observedAt > event.observedAt) return
                }
                if (distinct) {
                    progress?.attemptID?.let { item.retired += it }
                    item.detail = null
                    item.closed = false
                }
                if (!finished && (progress == null || distinct ||
                    (revision != null && previous != null && revision > previous) ||
                    event.observedAt > progress.observedAt ||
                    (revision == null && previous == null && event.observedAt == 0.0))) item.closed = false
                if (!finished || terminal) {
                    item.progress = event.copy(
                        action = if (failed) "attempt_failed" else event.action,
                        observedAt = event.observedAt.takeIf { it > 0 }
                            ?: progress?.observedAt?.takeIf { !distinct } ?: 0.0,
                        attemptID = event.attemptID ?: progress?.attemptID,
                        triggerMessageID = event.triggerMessageID ?: progress?.triggerMessageID?.takeIf { !distinct },
                        revision = revision ?: previous?.takeIf { !distinct },
                    )
                }
                if (event.step != null &&
                    !(item.detail?.stepKind == "setup_command" && event.stepKind != "setup_command")) {
                    item.detail = event.copy(
                        message = event.message ?: item.detail?.message?.takeIf { item.detail?.step == event.step },
                    )
                }
                val latest = item.progress ?: event
                val display = item.detail ?: latest
                val closed = terminal || finished || (item.closed && !distinct)
                display.copy(
                    action = if (terminal || finished) latest.action else display.action,
                    message = latest.message?.takeIf { latest.action == "attempt_failed" } ?: display.message,
                    cloudStatus = when {
                        terminal || finished -> if (latest.action == "attempt_failed" || latest.step == "failed" || latest.failure != null) "error" else "ready"
                        closed -> item.lifecycle?.cloudStatus ?: "idle"
                        else -> "preparing"
                    },
                    observedAt = latest.observedAt,
                    attemptID = latest.attemptID,
                    revision = latest.revision,
                    failure = latest.failure ?: display.failure,
                    triggerMessageID = latest.triggerMessageID ?: display.triggerMessageID,
                )
            }
            else -> null
        }
        beforeFoldPublish?.invoke()
        _state.update { current ->
            if (current.signedOut) return@update current
            val status = current.statuses[ref.key] ?: HostedWorkspaceStatusDto(ref, "active", "unknown", "", 0.0)
            val sandbox = event.sandboxStatus?.takeIf { event.kind == "cloud.sandbox.status" }
            val next = if (sandbox != null && event.observedAt >= status.observedAt) {
                status.copy(
                    computeStatus = sandbox,
                    computeDetail = event.sandboxDetail ?: status.computeDetail,
                    observedAt = event.observedAt,
                )
            } else status
            current.copy(statuses = current.statuses + (ref.key to next), preparations =
                if (preparation != null) current.preparations + (event.sessionID to preparation) else current.preparations)
        }
        if (preparation?.cloudStatus == "error" && preparation != old) {
            val code = preparation.failure?.takeIf { it.matches(Regex("[a-z][a-z0-9_]{0,63}")) } ?: "unknown"
            log.warn("hosted preparation failed code=$code step=${preparation.step}")
        }
        retired[event.sessionID] = item.retired.toSet()
    }

    private suspend fun <T> diff(block: suspend KiloHostedRpcApi.(String?) -> T): T {
        val message = "Cloud comparison is unavailable"
        val state = app?.state?.value
        check(state == null || state.status == KiloAppStatusDto.READY && state.profile != null &&
            state.progress?.profile != ProfileStatusDto.NOT_LOGGED_IN) { message }
        val profile = state?.profile
        // Keep the captured scope and revalidate it whenever durable retries the callback.
        return call {
            check(gate() && !_state.value.signedOut) { message }
            val state = app?.state?.value
            check(state == null || state.status == KiloAppStatusDto.READY && state.profile != null &&
                state.progress?.profile != ProfileStatusDto.NOT_LOGGED_IN &&
                state.profile?.email == profile?.email && state.profile?.currentOrgId == profile?.currentOrgId) { message }
            block(profile?.currentOrgId)
        }
    }

    private suspend fun <T> call(block: suspend KiloHostedRpcApi.() -> T): T {
        val api = rpc
        return if (api != null) block(api) else durable { block(KiloHostedRpcApi.getInstance()) }
    }

    private fun failure(e: Exception, message: String) =
        HostedFailureDto("unavailable", message, retryable = true).also {
            log.warn("hosted request failed: $message", e)
        }

    private fun scopeFailure() = HostedFailureDto("scope_changed", KiloBundle.message("hosted.workspace.create.scopeChanged"))

    private fun dedupe(items: List<HostedWorkspaceDto>): List<HostedWorkspaceDto> {
        val seen = LinkedHashMap<String, HostedWorkspaceDto>()
        items.forEach { seen[it.ref.key] = it }
        return seen.values.toList()
    }

    private fun dedupeSessions(items: List<HostedWorkspaceSessionDto>): List<HostedWorkspaceSessionDto> {
        val seen = LinkedHashMap<String, HostedWorkspaceSessionDto>()
        items.forEach { seen[it.id] = it }
        return seen.values.toList()
    }
}
