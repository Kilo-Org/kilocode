package ai.kilocode.backend.workspace

import ai.kilocode.backend.app.KiloAppState
import ai.kilocode.backend.app.KiloBackendSessionManager
import ai.kilocode.backend.app.SseEvent
import ai.kilocode.log.KiloLog
import ai.kilocode.jetbrains.api.client.DefaultApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.SharedFlow
import okhttp3.OkHttpClient
import java.io.IOException
import java.nio.file.Files
import java.nio.file.InvalidPathException
import java.nio.file.Path
import java.util.concurrent.ConcurrentHashMap

/**
 * Manages [KiloBackendWorkspace] instances by directory path.
 *
 * **Not an IntelliJ service** — owned by [KiloBackendAppService] which
 * calls [start] after [KiloAppState.Ready] and [stop] on disconnect.
 *
 * Workspaces are created on demand via [get] — the first call for a
 * directory creates the workspace and triggers data loading. Subsequent
 * calls return the cached instance. Worktree directories are just
 * another path — no special handling needed.
 */
class KiloBackendWorkspaceManager(
    private val cs: CoroutineScope,
    private val sessions: KiloBackendSessionManager,
    private val log: KiloLog,
) {
    private val workspaces = ConcurrentHashMap<String, KiloBackendWorkspace>()

    private var api: DefaultApi? = null
    private var http: OkHttpClient? = null
    private var port = 0
    private var events: SharedFlow<SseEvent>? = null

    /**
     * Activate with a connected API client and SSE stream.
     * Called by [KiloBackendAppService] after [KiloAppState.Ready].
     * Clears any stale workspaces from a previous connection.
     */
    fun start(api: DefaultApi, http: OkHttpClient, port: Int, events: SharedFlow<SseEvent>) {
        stop()
        this.api = api
        this.http = http
        this.port = port
        this.events = events
        log.info("Workspace manager started")
    }

    /**
     * Deactivate all workspaces. Called by [KiloBackendAppService] on disconnect.
     */
    fun stop() {
        workspaces.values.forEach { it.stop() }
        workspaces.clear()
        api = null
        http = null
        port = 0
        events = null
        log.info("Workspace manager stopped")
    }

    fun reload() = workspaces.values.forEach { it.reload() }

    /**
     * Get or create a workspace for a directory.
     * The workspace loads data immediately upon creation.
     */
    fun get(dir: String): KiloBackendWorkspace {
        val client = api ?: throw IllegalStateException("Workspace manager not started")
        val http = http ?: throw IllegalStateException("Workspace manager not started")
        val ev = events!!
        return workspaces.computeIfAbsent(dir) { d ->
            log.info("Creating workspace for $d")
            KiloBackendWorkspace(d, cs, client, http, port, ev, sessions, log).also { it.load() }
        }
    }

    /**
     * Remove any cached workspace whose directory resolves to the same real path as [dir].
     * Callers pass git porcelain paths, while workspaces are often keyed by the resolved
     * (`toRealPath`) path or the IDE base path, so an exact-string match would miss the entry
     * and leave a deleted worktree cached as Ready — still producing backend errors.
     */
    fun remove(dir: String) {
        val target = canonicalDirectory(dir) ?: return
        workspaces.keys.filter { canonicalDirectory(it) == target }.forEach { key ->
            log.info("Removing cached workspace for $key")
            workspaces.remove(key)?.stop()
        }
    }
}

private val caseInsensitivePaths =
    System.getProperty("os.name").lowercase().let { it.contains("mac") || it.contains("win") }

/**
 * Resolve a directory path for identity comparisons.
 *
 * Resolves the full real path when it exists, including symlinked leaves, and otherwise resolves
 * the deepest existing ancestor so a deleted worktree path still matches its workspace. Paths are
 * folded to lowercase on case-insensitive platforms because IDE, git, and CLI paths can differ in
 * casing there. Returns null for malformed paths.
 */
internal fun canonicalDirectory(dir: String): String? {
    val path = try {
        Path.of(dir).toAbsolutePath().normalize()
    } catch (_: InvalidPathException) {
        return null
    }
    val resolved = try {
        if (Files.exists(path)) path.toRealPath() else resolveAncestor(path)
    } catch (_: IOException) {
        path
    } catch (_: SecurityException) {
        path
    }
    val text = resolved.toString()
    return if (caseInsensitivePaths) text.lowercase() else text
}

/** Resolve the deepest existing ancestor of [path] and re-append the missing tail. */
private fun resolveAncestor(path: Path): Path {
    var cursor: Path? = path
    val tail = ArrayDeque<Path>()
    while (cursor != null && !Files.exists(cursor)) {
        cursor.fileName?.let(tail::addFirst)
        cursor = cursor.parent
    }
    val base = cursor?.toRealPath() ?: return path
    return tail.fold(base) { acc, part -> acc.resolve(part) }
}

/** Whether two paths name the same directory, resolving symlinked leaves and comparing by platform case rules. */
internal fun sameDirectory(a: String?, b: String?): Boolean {
    if (a == null || b == null) return false
    val left = canonicalDirectory(a) ?: return false
    val right = canonicalDirectory(b) ?: return false
    return left == right
}
