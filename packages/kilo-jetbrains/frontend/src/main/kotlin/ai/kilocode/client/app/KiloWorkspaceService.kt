@file:Suppress("UnstableApiUsage")

package ai.kilocode.client.app

import ai.kilocode.rpc.KiloWorkspaceRpcApi
import ai.kilocode.rpc.dto.ConfigTargetDto
import ai.kilocode.rpc.dto.ConfigDto
import ai.kilocode.rpc.dto.ConfigPatchDto
import ai.kilocode.rpc.dto.DiffFileDto
import ai.kilocode.rpc.dto.FileSearchResultDto
import ai.kilocode.rpc.dto.KiloWorkspaceStateDto
import ai.kilocode.rpc.dto.KiloWorkspaceStatusDto
import ai.kilocode.rpc.dto.LoadErrorDto
import ai.kilocode.rpc.dto.ModelsWorkspaceDto
import ai.kilocode.rpc.dto.SetupScriptTargetDto
import ai.kilocode.rpc.dto.WorkspaceFileDto
import ai.kilocode.client.util.edt
import com.intellij.ide.ActivityTracker
import com.intellij.openapi.components.Service
import ai.kilocode.log.KiloLog
import com.intellij.platform.project.ProjectId
import com.intellij.util.concurrency.annotations.RequiresBackgroundThread
import fleet.rpc.client.durable
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * App-level service that manages [Workspace] instances keyed by directory.
 *
 * Multiple projects sharing the same directory share the same [Workspace]
 * and its state flow. Directory resolution handles split-mode where the
 * frontend sees a synthetic path that must be resolved to the real path
 * on the backend host.
 */
@Service(Service.Level.APP)
class KiloWorkspaceService internal constructor(
    private val cs: CoroutineScope,
    private val rpc: KiloWorkspaceRpcApi?,
) {
    /** Platform constructor — resolves RPC from the service container. */
    constructor(cs: CoroutineScope) : this(cs, null)

    companion object {
        private val LOG = KiloLog.create(KiloWorkspaceService::class.java)
        private val INIT = KiloWorkspaceStateDto(KiloWorkspaceStatusDto.PENDING)
    }

    private val workspaces = ConcurrentHashMap<String, Workspace>()
    internal val localConfig = ConcurrentHashMap<String, ConfigTargetDto>()
    internal val setupScript = ConcurrentHashMap<String, SetupScriptTargetDto>()
    private val pendingLocal = ConcurrentHashMap.newKeySet<String>()
    private val pendingSetupScript = ConcurrentHashMap.newKeySet<String>()
    private val pendingGlobal = AtomicBoolean(false)

    @Volatile
    internal var globalConfig: ConfigTargetDto? = null
        private set

    // ------ RPC helpers ------

    private suspend fun <T> call(block: suspend KiloWorkspaceRpcApi.() -> T): T {
        val api = rpc
        return if (api != null) block(api) else durable { block(KiloWorkspaceRpcApi.getInstance()) }
    }

    private fun <T> stream(block: suspend KiloWorkspaceRpcApi.() -> Flow<T>): Flow<T> = flow {
        val api = rpc
        if (api != null) block(api).collect { emit(it) }
        else durable { block(KiloWorkspaceRpcApi.getInstance()).collect { emit(it) } }
    }

    // ------ Public API ------

    /**
     * Get or create a [Workspace] for [directory].
     *
     * Synchronous — returns immediately. The workspace's [Workspace.state]
     * flow starts streaming lazily when first collected. Multiple callers
     * for the same directory share the same instance.
     */
    fun workspace(directory: String): Workspace {
        val workspace = workspaces.getOrPut(directory) {
            LOG.info("Creating workspace for $directory")
            val state = stream { state(directory) }
                .stateIn(cs, SharingStarted.Eagerly, INIT)
            Workspace(directory, state, { reload(directory) }) { refreshConfigFiles(directory) }
        }
        // Refresh on every workspace access so config actions reflect file system changes.
        refreshLocalConfigTarget(directory)
        refreshGlobalConfigTarget()
        return workspace
    }

    suspend fun config(directory: String): ConfigDto? {
        return try {
            call { config(directory) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("Workspace config load failed for directory=$directory", e)
            null
        }
    }

    fun updateConfigAsync(directory: String, patch: ConfigPatchDto, done: (ConfigDto?) -> Unit): Job = cs.launch {
        val config = try {
            call { updateConfig(directory, patch) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("Workspace config update failed for directory=$directory", e)
            null
        }
        done(config)
    }

    /**
     * Resolve the real project directory from a hint path.
     *
     * In split-mode the frontend sees a synthetic path (e.g.
     * `/home/.cache/JetBrains/RemoteDev/...`). The backend resolves
     * it to the actual project root on the host.
     */
    suspend fun resolveProjectDirectory(projectId: ProjectId?, hint: String): String =
        resolveProjectDirectoryOrNull(projectId, hint) ?: hint

    /**
     * Resolves the real project directory, or null when the backend could not be reached or returned
     * nothing. Unlike [resolveProjectDirectory] this does not fall back to [hint], so callers that
     * cache the result (e.g. [ProjectRoot]) can retry later instead of caching the synthetic
     * frontend path forever.
     */
    suspend fun resolveProjectDirectoryOrNull(projectId: ProjectId?, hint: String): String? {
        return try {
            val resolved = call { resolveProjectDirectory(projectId, hint) }.takeIf { it.isNotBlank() }
            LOG.info("Resolved project directory: projectId=$projectId hint=$hint -> $resolved")
            resolved
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("Failed to resolve directory for hint=$hint", e)
            null
        }
    }

    /** Resolve [hint] to an existing backend directory, or null when the backend cannot validate it. */
    suspend fun resolveDirectoryOrNull(projectId: ProjectId?, hint: String): String? {
        return try {
            call { resolveDirectory(projectId, hint) }?.takeIf { it.isNotBlank() }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("Failed to resolve directory for hint=$hint", e)
            null
        }
    }

    /** Trigger a full reload of workspace data for [directory]. */
    fun reload(directory: String) {
        cs.launch {
            try {
                call { reload(directory) }
            } catch (e: Exception) {
                LOG.warn("workspace reload failed for $directory", e)
            }
        }
    }

    suspend fun reloadCoreSettings(directory: String): CoreReloadResult = try {
        if (call { reloadCoreSettings(directory) }) CoreReloadResult.SUCCESS else CoreReloadResult.BUSY
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        LOG.warn("Core settings reload failed for directory=$directory", e)
        CoreReloadResult.FAILED
    }

    fun reloadCoreSettings(directory: String, done: (CoreReloadResult) -> Unit = {}): Job = cs.launch {
        val result = reloadCoreSettings(directory)
        edt { done(result) }
    }

    suspend fun models(directory: String): ModelsWorkspaceDto {
        return try {
            call { this.models(directory) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("models settings lookup failed for directory=$directory", e)
            ModelsWorkspaceDto(errors = listOf(LoadErrorDto(resource = "models", detail = e.message)))
        }
    }

    suspend fun files(directory: String, path: String): List<WorkspaceFileDto> {
        return try {
            call { files(directory, path) }
        } catch (e: Exception) {
            LOG.warn("workspace file lookup failed for directory=$directory path=$path", e)
            emptyList()
        }
    }

    suspend fun searchFiles(directory: String, query: String, limit: Int = 50): FileSearchResultDto {
        LOG.debug { "workspace file search directory=$directory query=$query limit=$limit" }
        return try {
            call { searchFiles(directory, query, limit) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("workspace file search failed for directory=$directory query=$query", e)
            FileSearchResultDto()
        }
    }

    suspend fun gitChanges(directory: String): String? {
        return try {
            call { gitChanges(directory) }
        } catch (e: Exception) {
            LOG.warn("git changes lookup failed for directory=$directory", e)
            null
        }
    }

    /**
     * Committed branch changes vs the worktree's base branch (or the default-branch merge-base when
     * no base is recorded). Errors propagate so the diff editor can surface a retry (a swallowed
     * failure is indistinguishable from "no changes"); pass [patches] = false on the badge path to
     * fetch stats only and skip materializing patch text.
     */
    @RequiresBackgroundThread
    suspend fun branchDiff(directory: String, patches: Boolean = true): List<DiffFileDto> =
        call { branchDiff(directory, patches) }

    @RequiresBackgroundThread
    suspend fun localDiff(directory: String, patches: Boolean = true): List<DiffFileDto> =
        call { localDiff(directory, patches) }

    @RequiresBackgroundThread
    suspend fun branchName(directory: String): String? {
        return try {
            call { branchName(directory) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("branch name lookup failed for directory=$directory", e)
            null
        }
    }

    suspend fun openPath(directory: String, path: String, line: Int? = null, column: Int? = null, endLine: Int? = null): Boolean {
        val match = files(directory, path).firstOrNull() ?: return false
        return try {
            call { openFile(match.path, line, column, endLine) }
        } catch (e: Exception) {
            LOG.warn("workspace file open failed for path=${match.path}", e)
            false
        }
    }

    suspend fun openFile(path: String, line: Int? = null, column: Int? = null, endLine: Int? = null): Boolean {
        return try {
            call { openFile(path, line, column, endLine) }
        } catch (e: Exception) {
            LOG.warn("workspace file open failed for path=$path", e)
            false
        }
    }

    suspend fun localConfigTarget(directory: String): ConfigTargetDto? {
        return try {
            val target = call { this.localConfigTarget(directory) }
            localConfig[directory] = target
            target
        } catch (e: Exception) {
            LOG.warn("local config lookup failed for directory=$directory", e)
            localConfig[directory]
        }
    }

    suspend fun globalConfigTarget(): ConfigTargetDto? {
        return try {
            val target = call { this.globalConfigTarget() }
            globalConfig = target
            target
        } catch (e: Exception) {
            LOG.warn("global config lookup failed", e)
            globalConfig
        }
    }

    fun refreshLocalConfigTarget(directory: String): Job? {
        if (!pendingLocal.add(directory)) return null

        return cs.launch {
            try {
                localConfigTarget(directory)
            } finally {
                pendingLocal.remove(directory)
                ActivityTracker.getInstance().inc()
            }
        }
    }

    fun refreshGlobalConfigTarget(): Job? {
        if (!pendingGlobal.compareAndSet(false, true)) return null

        return cs.launch {
            try {
                globalConfigTarget()
            } finally {
                pendingGlobal.set(false)
                ActivityTracker.getInstance().inc()
            }
        }
    }

    fun refreshConfigFiles(directory: String): Job {
        return cs.launch {
            try {
                call { refreshConfigFiles(directory) }
                localConfigTarget(directory)
                globalConfigTarget()
            } catch (e: Exception) {
                LOG.warn("config file refresh failed for directory=$directory", e)
            } finally {
                ActivityTracker.getInstance().inc()
            }
        }
    }

    fun openLocalConfig(directory: String, done: (Boolean) -> Unit) {
        cs.launch {
            val ok = try {
                call { this.openLocalConfig(directory) }
            } catch (e: Exception) {
                LOG.warn("local config open failed for directory=$directory", e)
                false
            }
            done(ok)
        }
    }

    fun openGlobalConfig(done: (Boolean) -> Unit) {
        cs.launch {
            val ok = try {
                call { this.openGlobalConfig() }
            } catch (e: Exception) {
                LOG.warn("global config open failed", e)
                false
            }
            done(ok)
        }
    }

    suspend fun setupScriptTarget(directory: String): SetupScriptTargetDto? {
        return try {
            val target = call { this.setupScriptTarget(directory) }
            setupScript[directory] = target
            target
        } catch (e: Exception) {
            LOG.warn("setup script lookup failed for directory=$directory", e)
            setupScript[directory]
        }
    }

    fun refreshSetupScriptTarget(directory: String): Job? {
        if (!pendingSetupScript.add(directory)) return null

        return cs.launch {
            try {
                setupScriptTarget(directory)
            } finally {
                pendingSetupScript.remove(directory)
                ActivityTracker.getInstance().inc()
            }
        }
    }

    fun openSetupScript(directory: String, done: (Boolean) -> Unit) {
        cs.launch {
            val ok = try {
                call { this.openSetupScript(directory) }
            } catch (e: Exception) {
                LOG.warn("setup script open failed for directory=$directory", e)
                false
            }
            done(ok)
        }
    }

    /**
     * Resolves the setup script for [directory] and invokes [found] with it on the EDT, but only
     * when one is actually configured. Silent no-op otherwise, matching VS Code's behavior of doing
     * nothing when a worktree has no setup script.
     */
    fun ifSetupScriptExists(directory: String, found: (SetupScriptTargetDto) -> Unit): Job = cs.launch {
        val target = setupScriptTarget(directory)?.takeIf { it.exists } ?: return@launch
        edt { found(target) }
    }

}

enum class CoreReloadResult {
    SUCCESS,
    BUSY,
    FAILED,
}
