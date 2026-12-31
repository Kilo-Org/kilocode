package ai.kilocode.backend.rpc

import ai.kilocode.backend.app.ForkHandoff
import ai.kilocode.backend.app.KiloBackendAppService
import ai.kilocode.backend.diff.GIT_COMMAND_TIMEOUT_MS
import ai.kilocode.backend.diff.GIT_PRUNE_TIMEOUT_MS
import ai.kilocode.backend.diff.GIT_WRITE_TIMEOUT_MS
import ai.kilocode.backend.diff.GitComparison
import ai.kilocode.backend.diff.runGitCommand
import ai.kilocode.backend.worktree.WorktreeTrash
import ai.kilocode.log.KiloLog
import ai.kilocode.rpc.KiloWorktreeRpcApi
import ai.kilocode.rpc.foreignPr
import ai.kilocode.rpc.parsePrUrl
import ai.kilocode.rpc.parseRepoSlug
import ai.kilocode.rpc.dto.BranchStatusDto
import ai.kilocode.rpc.dto.CreateWorktreeRequestDto
import ai.kilocode.rpc.dto.CreateWorktreeResultDto
import ai.kilocode.rpc.dto.GhAvailability
import ai.kilocode.rpc.dto.GhChecks
import ai.kilocode.rpc.dto.GhChecksDto
import ai.kilocode.rpc.dto.GhCommentsDto
import ai.kilocode.rpc.dto.GhMerge
import ai.kilocode.rpc.dto.GhReview
import ai.kilocode.rpc.dto.GhState
import ai.kilocode.rpc.dto.MoveProgressDto
import ai.kilocode.rpc.dto.MoveStage
import ai.kilocode.rpc.dto.RemoveWorktreeResultDto
import ai.kilocode.rpc.dto.RenameWorktreeResultDto
import ai.kilocode.rpc.dto.WorktreeBranchesDto
import ai.kilocode.rpc.dto.WorktreeDirtyDto
import ai.kilocode.rpc.dto.WorktreeDirtyListDto
import ai.kilocode.rpc.dto.WorktreeDto
import ai.kilocode.rpc.dto.WorktreeListDto
import ai.kilocode.rpc.dto.WorktreePrDto
import ai.kilocode.rpc.dto.WorktreePrListDto
import ai.kilocode.rpc.dto.WorktreeStatsDto
import ai.kilocode.rpc.dto.WorktreeStatsListDto
import ai.kilocode.rpc.dto.orphans.OrphanDto
import ai.kilocode.rpc.dto.orphans.OrphanKind
import ai.kilocode.rpc.dto.orphans.OrphanRemoveResultDto
import ai.kilocode.rpc.dto.orphans.RemoveOrphansResultDto
import ai.kilocode.jetbrains.api.model.KilocodeRemoveSnapshotRequest
import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.execution.configurations.GeneralCommandLine.ParentEnvironmentType
import com.intellij.execution.process.CapturingProcessHandler
import com.intellij.ide.actions.RevealFileAction
import com.intellij.ide.impl.OpenProjectTask
import com.intellij.ide.impl.ProjectUtil
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.EDT
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.project.ProjectManager
import com.intellij.openapi.util.io.FileUtil
import com.intellij.openapi.wm.IdeFocusManager
import com.intellij.openapi.wm.WindowManager
import com.intellij.util.concurrency.annotations.RequiresEdt
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.awt.Frame
import java.io.IOException
import java.net.URLEncoder
import java.nio.file.FileVisitResult
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.SimpleFileVisitor
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.BasicFileAttributes
import java.util.concurrent.ConcurrentHashMap

class KiloWorktreeRpcApiImpl(
    // Resolved once at construction, matching every other worktree-scoped service accessed through
    // this class. Null exactly when there is no IntelliJ Application to resolve it from (a plain unit
    // test, same as every `service<...>()` call this file already makes) — every caller below treats
    // that as "nothing is ever being removed via the fast path", not as an error.
    private val trash: WorktreeTrash? = defaultTrash(),
) : KiloWorktreeRpcApi {

    companion object {
        internal val LOG = KiloLog.create(KiloWorktreeRpcApiImpl::class.java)
        private const val GH_PROBE_TTL = 300_000L
        private const val GH_STATUS_TTL = 3_000L
        // A spent budget lasts until GitHub's window rolls over, so re-probing on the ordinary cadence
        // would spend calls confirming a state that cannot have changed. Long enough to stop the churn,
        // short enough to notice the reset without waiting out a poll interval.
        private const val GH_LIMIT_TTL = 60_000L
        private const val PR_TTL = 90_000L
        // A timed-out fan-out established nothing about these pull requests, so it must not be served
        // as an answer for a full [PR_TTL] — doing that republished one `gh` overrun as a fresh verdict
        // for up to a minute and a half after `gh` was demonstrably healthy again, which is what made
        // the banner reappear on its own. Deliberately not zero: a spent entry is what stops the other
        // attached projects, all polling the same root, from each paying their own fan-out the moment
        // one of them times out. Sized below the frontend's own PR_THROTTLE floor so it can absorb that
        // burst without ever surviving to the next poll.
        private const val PR_TIMEOUT_TTL = 15_000L
        // The rename+prune path returns long before this ever matters; it only bounds the fallback
        // `git worktree remove --force`, which recursively deletes the checkout synchronously and
        // therefore needs far more headroom than the default query timeout.
        private const val REMOVE_TIMEOUT_MS = 600_000
        // Total git/gh processes this service will run at once for one repository. Each poll used to
        // create its own Semaphore(4), so stats + dirty + PR polls could fan out three times that.
        private const val PROCESS_BUDGET = 4
        // Above this, a caller waiting on the per-repo mutation lock is worth a log line — most waits
        // are a few ms and would just be noise.
        private const val LOCK_WAIT_LOG_THRESHOLD_MS = 200L
        private const val GIT_METADATA_FILE = "kilo-agent-manager-metadata.json"

        private fun defaultTrash(): WorktreeTrash? {
            if (ApplicationManager.getApplication() == null) return null
            return service<WorktreeTrash>()
        }
    }

    /** Shared across every polling path in this service; see [parallel]. */
    private val budget = Semaphore(PROCESS_BUDGET)
    private data class PrSnapshot(val excluded: Set<String>, val result: WorktreePrListDto)
    private val prs = ConcurrentHashMap<String, Timed<PrSnapshot>>()
    private val branches = ConcurrentHashMap<String, Timed<BranchStatusDto>>()
    private val resolver = PrResolver(gh = { dir, args, ms -> runGh(dir, args, ms) }, git = ::runGit)
    private val ghLock = Any()
    // Serializes the git-mutating operations (create/import/remove/rename/adopt/reorder/session-list)
    // for one repository, keyed by its main worktree's real path, so concurrent calls cannot interleave
    // `worktree list` / `remove` / `branch -D` / `worktree prune` or race the read-modify-write of
    // `.kilo/jetbrains.json`. Read paths (list/stats/dirty/prStatus/branchStatus/ghStatus/sessionList)
    // are deliberately never locked — they must not queue behind a slow mutation.
    private val locks = ConcurrentHashMap<String, Mutex>()
    @Volatile
    private var ghProbe: Timed<GhAvailability>? = null
    @Volatile
    private var ghCache: Timed<GhAvailability>? = null

    override suspend fun list(directory: String): WorktreeListDto = withContext(Dispatchers.IO) {
        val base = Path.of(directory).normalize()
        // Same reconcile the stats/dirty polls use, so the rows and their status can never disagree
        // about which worktrees exist.
        val reconciled = reconcile(base) ?: return@withContext WorktreeListDto()
        val alive = reconciled.items
        val store = worktreeNameStore(alive)
        val state = store?.let { syncWorktreeState(it, worktreePaths(alive), livePaths(alive)) } ?: WorktreeState()
        val named = overlayWorktreeNames(alive, state.names)
        // Cheap and non-blocking: sweeps orphaned `.kilo-delete-*` directories left by an interrupted
        // delete (this plugin's or the VS Code extension's) every time the list is polled, so they do
        // not require a fresh remove() to be cleaned up.
        alive.firstOrNull { it.main }?.let {
            trash?.sweep(Path.of(it.path).normalize().resolve(".kilo").resolve("worktrees").normalize())
        }
        WorktreeListDto(orderWorktrees(named, state.worktreeOrder), orphans = reconciled.orphans)
    }

    override suspend fun open(directory: String): Boolean {
        val dir = Path.of(directory).normalize()
        val exists = withContext(Dispatchers.IO) { Files.isDirectory(dir) }
        if (!exists) {
            LOG.warn("worktree open skipped, not a directory: $directory")
            return false
        }
        // If the worktree already has an open project frame, just focus it -- never enter the open
        // pipeline. forceOpenInNewFrame skips the platform's "already open -> focus" guard, so the
        // focus guard must run first. If nothing is open, always open a separate frame.
        val focused = withContext(Dispatchers.EDT) { focusIfOpen(dir) }
        if (focused) {
            LOG.info("worktree open (backend): focused already-open frame dir=$dir")
            return true
        }
        LOG.info("worktree open (backend): opening dir=$dir newFrame=true")
        val opts = OpenProjectTask.build().withForceOpenInNewFrame(true)
        val project = ProjectUtil.openOrImportAsync(dir, opts)
        LOG.info("worktree open (backend) requested: dir=$dir newFrame=true opened=${project?.name}")
        return true
    }

    /**
     * Focuses the frame of an already-open project whose base directory is [dir], mirroring the
     * platform window switcher (com.intellij.openapi.wm.impl.ProjectWindowAction). Returns false when
     * no open project matches, so the caller can open it. Matches with [ProjectUtil.isSameProject]
     * (symlink/case aware via the filesystem) and a path-string fallback.
     */
    @RequiresEdt
    private fun focusIfOpen(dir: Path): Boolean {
        val target = dir.toString()
        val project: Project = ProjectManager.getInstance().openProjects.firstOrNull {
            ProjectUtil.isSameProject(dir, it) || FileUtil.pathsEqual(it.basePath, target) || FileUtil.pathsEqual(it.presentableUrl, target)
        } ?: run {
            LOG.info("worktree focus (backend): no open project for $dir")
            return false
        }
        val frame = WindowManager.getInstance().getFrame(project) ?: run {
            LOG.info("worktree focus (backend): ${project.name} open but has no frame")
            return true
        }
        val state = frame.extendedState
        if (state and Frame.ICONIFIED != 0) frame.extendedState = state and Frame.ICONIFIED.inv()
        frame.toFront()
        val focus = IdeFocusManager.getGlobalInstance()
        focus.doWhenFocusSettlesDown { frame.mostRecentFocusOwner?.let { focus.requestFocus(it, true) } }
        LOG.info("worktree focus (backend): brought frame to front for ${project.name}")
        return true
    }

    /**
     * Closes and disposes the frame of an already-open project whose base directory is [dir], using
     * the same matching as [focusIfOpen]. A live IDE frame rooted at a worktree being deleted is the
     * most likely source of leftover `.idea`-only directories: the frame keeps rewriting project
     * files into the checkout while it is being renamed/removed out from under it. Returns false
     * when nothing matched, which is also the common case — most deletes target a worktree that was
     * never opened as its own project.
     */
    @RequiresEdt
    private fun closeIfOpen(dir: Path): Boolean {
        val target = dir.toString()
        val project: Project = ProjectManager.getInstance().openProjects.firstOrNull {
            ProjectUtil.isSameProject(dir, it) || FileUtil.pathsEqual(it.basePath, target) || FileUtil.pathsEqual(it.presentableUrl, target)
        } ?: return false
        LOG.info("worktree close (backend): closing frame for ${project.name} dir=$dir")
        val closed = ProjectManager.getInstance().closeAndDispose(project)
        LOG.info("worktree close (backend): closed=$closed dir=$dir")
        return closed
    }

    /**
     * [closeIfOpen], hopping to the EDT first — a no-op outside an IntelliJ Application (a plain
     * unit test, or split-mode's own backend process with no frame to close in the first place).
     */
    private suspend fun closeIfOpenSafe(dir: Path) {
        if (ApplicationManager.getApplication() == null) return
        withContext(Dispatchers.EDT) { closeIfOpen(dir) }
    }

    override suspend fun listBranches(directory: String): WorktreeBranchesDto = withContext(Dispatchers.IO) {
        val base = Path.of(directory).normalize()
        val refs = runGit(base, "for-each-ref", "--format=%(refname:short)", "refs/heads")
        val local = if (!refs.ok) emptyList() else refs.stdout.lines().map { it.trim() }.filter { it.isNotEmpty() }
        val branches = local + originBranches(base).filterNot { it in local }
        val current = runGit(base, "branch", "--show-current").stdout.trim().takeIf { it.isNotEmpty() }
        val remote = runGit(base, "remote", "get-url", "origin")
        val origin = if (remote.ok) parseRepoSlug(remote.stdout) else null
        WorktreeBranchesDto(branches, current, origin)
    }

    private fun originBranches(root: Path): List<String> {
        val refs = runGit(root, "for-each-ref", "--format=%(refname)%09%(symref)", "refs/remotes/origin")
        if (!refs.ok) return emptyList()
        return refs.stdout.lines().mapNotNull { line ->
            val parts = line.split('\t', limit = 2)
            val ref = parts.getOrNull(0)?.trim().orEmpty()
            val symref = parts.getOrNull(1)?.trim().orEmpty()
            if (ref == "refs/remotes/origin/HEAD" || symref.isNotEmpty() || !ref.startsWith("refs/remotes/origin/")) {
                return@mapNotNull null
            }
            ref.removePrefix("refs/remotes/origin/").takeIf { it.isNotBlank() }
        }
    }

    override suspend fun stats(directory: String): WorktreeStatsListDto = withContext(Dispatchers.IO) {
        val root = Path.of(directory).normalize()
        val items = sync(root) ?: return@withContext WorktreeStatsListDto(unavailable = true)
        val fallback = baseBranch(items) ?: "HEAD"
        WorktreeStatsListDto(parallel(items.filter { !it.main }) { item -> statsSafe(item, fallback) })
    }

    /**
     * Uncommitted counts for every working tree of [directory]'s repo, the main checkout included: its
     * own session editor tab shows them in its header, and they are what a move to a worktree carries.
     * Unlike [stats], which compares a worktree against the base branch and so has nothing to say about
     * the checkout that branch lives on, this comparison is local to each working tree.
     */
    override suspend fun dirty(directory: String): WorktreeDirtyListDto = withContext(Dispatchers.IO) {
        val root = Path.of(directory).normalize()
        val items = sync(root) ?: return@withContext WorktreeDirtyListDto(unavailable = true)
        WorktreeDirtyListDto(parallel(items) { item -> dirtySafe(item) })
    }

    /**
     * Lists the managed worktrees of [root] after reconciling git's metadata with the disk, so
     * callers never probe a directory that no longer exists. Returns null when [root] itself is gone
     * or git cannot list.
     *
     * Dropping gone entries from the result is what makes probing safe; the prune is only metadata
     * hygiene. So the prune runs exclusively when a Kilo-managed worktree is the stale one, and a
     * mis-parse can at worst skip it — git re-checks every entry on disk and only ever removes
     * `$GIT_DIR/worktrees` bookkeeping for a checkout it finds missing, never any files, and never a
     * locked worktree (the documented guard for worktrees on unmounted volumes).
     */
    private fun sync(root: Path): List<WorktreeDto>? = reconcile(root)?.items

    /** Managed worktrees of one repository, plus directories nothing claims. */
    internal data class Reconciled(val items: List<WorktreeDto>, val orphans: List<OrphanDto>)

    private fun reconcile(root: Path): Reconciled? {
        if (!Files.isDirectory(root)) {
            LOG.info("worktree sync skipped, directory does not exist: $root")
            return null
        }
        val res = runGit(root, "worktree", "list", "--porcelain")
        if (!res.ok) return null
        val raw = parseWorktreeList(res.stdout)
        val stale = staleWorktrees(raw, trash)
        val all = if (stale.isEmpty()) raw else {
            LOG.info("worktree sync pruning stale managed worktrees: ${stale.joinToString(", ") { it.path }}")
            // Pruning rewrites the same `$GIT_DIR/worktrees` bookkeeping create/import/remove/rename
            // are serialised on, and `git worktree add` registers a worktree before it has finished
            // writing the checkout — so a poll that pruned mid-add would delete the metadata of a
            // worktree being created. The most frequent caller in the backend must not be the one
            // path that skips that mutex.
            val pruned = exclusive(main(raw), "prune") { prune(root) }
            // Not pruning is harmless: the entry is still stale on the next poll, and this pass
            // simply reports what git reported. Waiting for the mutation instead would park every
            // status poll behind a `git worktree add` on a large repository.
            if (pruned == null) raw
            else {
                val again = runGit(root, "worktree", "list", "--porcelain")
                if (!again.ok) return null
                parseWorktreeList(again.stdout)
            }
        }
        val items = withWorktreeBases(live(managedWorktrees(all).filter { Files.isDirectory(Path.of(it.path)) }))
        return Reconciled(items, orphanDirs(all, main(all)))
    }

    /**
     * Adds the saved base branch recorded by the Agent Manager metadata. Worktrees created before
     * that metadata existed get the current main branch as an unconfirmed candidate; the update
     * prompt asks the user to confirm it before merging instead of treating it as the saved base.
     */
    private fun withWorktreeBases(items: List<WorktreeDto>): List<WorktreeDto> {
        val root = items.firstOrNull()?.path?.let { Path.of(it) } ?: return items
        val fallback = baseBranch(items)
        var known: Set<String>? = null
        val remotes = {
            known ?: runGit(root, "remote").stdout.lines()
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .toSet()
                .also { known = it }
        }
        return items.map { item ->
            if (item.main) return@map item
            val meta = readWorktreeMeta(Path.of(item.path), remotes)
            when {
                meta != null -> item.copy(
                    parentBranch = meta.parentBranch,
                    remote = meta.remote,
                    parentBranchRecorded = true,
                )
                fallback != null -> item.copy(parentBranch = fallback, parentBranchRecorded = false)
                else -> item
            }
        }
    }

    private data class WorktreeMeta(val parentBranch: String, val remote: String?)

    private fun readWorktreeMeta(path: Path, remotes: () -> Set<String>): WorktreeMeta? {
        val file = worktreeGitDir(path)?.resolve(GIT_METADATA_FILE) ?: return null
        if (!Files.isRegularFile(file)) return null
        val obj = runCatching { Json.parseToJsonElement(Files.readString(file)) as? JsonObject }.getOrNull() ?: return null
        var branch = obj["parentBranch"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        var remote = obj["remote"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
        if (remote == null) {
            // Older VS Code metadata stored "origin/main" in parentBranch without a remote field.
            // Split only when the prefix is a real remote, so "release/1.0" stays a branch name.
            val slash = branch.indexOf('/')
            if (slash > 0) {
                val prefix = branch.substring(0, slash)
                if (prefix in remotes()) {
                    remote = prefix
                    branch = branch.substring(slash + 1)
                }
            }
        }
        return WorktreeMeta(branch, remote)
    }

    private fun worktreeGitDir(path: Path): Path? {
        val dot = path.resolve(".git")
        if (Files.isDirectory(dot)) return dot
        if (!Files.isRegularFile(dot)) return null
        val pointer = runCatching { Files.readString(dot) }.getOrNull() ?: return null
        val target = pointer.lineSequence().firstOrNull { it.startsWith("gitdir:") }
            ?.removePrefix("gitdir:")
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: return null
        return path.resolve(target).normalize()
    }

    private fun writeWorktreeMeta(path: Path, parentBranch: String, remote: String?) {
        val dir = worktreeGitDir(path) ?: return
        val body = buildJsonObject {
            put("parentBranch", parentBranch)
            if (remote != null) put("remote", remote)
        }
        runCatching { Files.writeString(dir.resolve(GIT_METADATA_FILE), body.toString()) }
            .onFailure { LOG.warn("worktree metadata write failed: path=$path reason=${it.message}") }
    }

    private fun branchRemote(root: Path, branch: String): String? {
        val remote = runGit(root, "config", "--get", "branch.$branch.remote").stdout.trim()
        return remote.takeIf { it.isNotEmpty() && it != "." }
    }

    private data class BranchRef(val name: String, val ref: String, val remote: String?)

    /**
     * Resolves a branch name to its local ref or, when no local branch exists, its remote-tracking
     * ref. Local wins when both exist, and origin is tried first when several remotes carry the name.
     * An exact remote branch name wins over a legacy `<remote>/<branch>` prefix.
     */
    private fun branchRef(root: Path, branch: String): BranchRef? {
        if (runGit(root, "show-ref", "--verify", "--quiet", "refs/heads/$branch").ok) {
            return BranchRef(branch, branch, null)
        }
        val remotes = runGit(root, "remote").stdout.lines().map { it.trim() }.filter { it.isNotEmpty() }
            .let { list -> list.filter { it == "origin" } + list.filter { it != "origin" } }
        for (remote in remotes) {
            if (runGit(root, "show-ref", "--verify", "--quiet", "refs/remotes/$remote/$branch").ok) {
                return BranchRef(branch, "$remote/$branch", remote)
            }
        }
        for (remote in remotes) {
            if (!branch.startsWith("$remote/")) continue
            val name = branch.removePrefix("$remote/")
            if (name.isNotEmpty() && runGit(root, "show-ref", "--verify", "--quiet", "refs/remotes/$remote/$name").ok) {
                return BranchRef(name, "$remote/$name", remote)
            }
        }
        return null
    }

    private fun main(all: List<WorktreeDto>): Path? =
        all.firstOrNull { it.main }?.let { Path.of(it.path).normalize() }

    /**
     * `git worktree prune`, on a budget short enough to bound how long a mutation waits for a poll.
     *
     * See [GIT_PRUNE_TIMEOUT_MS]: this runs holding the repository's mutation lock, so the write
     * budget would let one wedged prune park a user-initiated create for three minutes.
     */
    private fun prune(root: Path): Boolean {
        val res = runGit(root, listOf("worktree", "prune", "-v"), GIT_PRUNE_TIMEOUT_MS)
        if (!res.ok) LOG.warn("worktree prune during sync failed: exit=${res.exit} stderr=${snippet(res.stderr)}")
        if (res.ok && res.stdout.isNotBlank()) LOG.info("worktree sync pruned: ${snippet(res.stdout)}")
        return res.ok
    }

    /**
     * Runs [block] holding this repository's mutation lock, or answers null when a mutation holds it.
     *
     * Keyed exactly like [lock], so a poll and a mutation on the same repository contend on the same
     * mutex. A null [main] means git did not name a main working tree, and a prune needs one.
     */
    private fun <T> exclusive(main: Path?, op: String, block: () -> T): T? {
        val key = (main ?: return null).toString()
        return exclusive(locks.computeIfAbsent(key) { Mutex() }, op, key, block)
    }

    /**
     * Directories under `.kilo/worktrees/` that git does not track.
     *
     * Reported, never removed automatically: a leftover directory can still hold files that exist
     * nowhere else, so deleting one is the user's decision (see [removeOrphans]). They are worth
     * naming because they accumulate silently — an interrupted delete or a hand-removed
     * `.git/worktrees` entry leaves one behind every time.
     *
     * Classified into [OrphanKind.BROKEN] (still holds a `.git` file/dir — an interrupted delete
     * left a real checkout behind) or [OrphanKind.LEFTOVER] (a plain directory, e.g. a hand-removed
     * `.idea`/`.kilo-dev` folder), mirroring the VS Code extension's `worktree-reconcile.ts` so both
     * clients agree on which rows are risky to delete.
     */
    private fun orphanDirs(all: List<WorktreeDto>, base: Path?): List<OrphanDto> {
        val dir = base?.resolve(".kilo")?.resolve("worktrees")?.normalize() ?: return emptyList()
        if (!Files.isDirectory(dir)) return emptyList()
        val tracked = all.map { Path.of(it.path).normalize().toString() }.toSet()
        val orphans = runCatching {
            Files.list(dir).use { stream ->
                stream.filter { Files.isDirectory(it) }
                    .map { it.normalize() }
                    .filter { it.fileName.toString().startsWith(".kilo-delete-").not() }
                    .filter { it.toString() !in tracked }
                    .map { OrphanDto(it.toString(), if (Files.exists(it.resolve(".git"))) OrphanKind.BROKEN else OrphanKind.LEFTOVER) }
                    .toList()
            }
        }.getOrElse { err ->
            LOG.info("worktree orphan scan skipped dir=$dir reason=${err.message}")
            emptyList()
        }
        if (orphans.isNotEmpty()) {
            LOG.info("worktree orphan directories (not removed): ${orphans.joinToString(", ") { it.path }}")
        }
        return orphans
    }

    override suspend fun ghStatus(directory: String, github: Boolean, maxAge: Long?): GhAvailability = withContext(Dispatchers.IO) {
        probeGh(Path.of(directory).normalize(), "rpc", github, maxAge)
    }

    override suspend fun prStatus(
        directory: String,
        maxAge: Long?,
        fresh: List<String>,
        excluded: List<String>,
    ): WorktreePrListDto = withContext(Dispatchers.IO) {
        val now = System.currentTimeMillis()
        val hidden = prPaths(excluded)
        val named = prPaths(fresh) - hidden
        // A caller naming paths knows something about them this cache cannot: it was written before
        // whatever prompted the call. Only the shared list is refused, though — every path it did
        // not name still answers from the resolver's own caches below, which is what makes this
        // cheaper than the `maxAge = 0` it replaces.
        if (named.isEmpty()) {
            prs[directory]?.takeIf {
                it.value.excluded == hidden && usable(it.time, now, prTtl(it.value.result.availability), maxAge)
            }?.let { return@withContext it.value.result }
        }
        fun cache(dto: WorktreePrListDto): WorktreePrListDto {
            prs[directory] = Timed(System.currentTimeMillis(), PrSnapshot(hidden, dto))
            return dto
        }
        val root = Path.of(directory).normalize()
        // A gone directory reports nothing and is not cached, so a real availability problem found
        // from a live directory still reaches the UI.
        if (!Files.isDirectory(root)) {
            LOG.info("pr status skipped, directory does not exist: $root")
            return@withContext WorktreePrListDto()
        }
        // A caller that rejected the cached PR list would not accept a cached availability verdict
        // from the same moment either, so the ceiling carries into the gh probe.
        val available = ghAvailable(root, maxAge = maxAge)
        if (available != GhAvailability.OK) return@withContext cache(WorktreePrListDto(available))
        // Sync the worktree list before the per-worktree lookups so a worktree that was added and
        // then deleted on disk is pruned instead of resolved from a directory that no longer exists.
        // sync() (via live()) already drops anything mid-removal, so prTargets never fans `gh` out
        // into a directory this process is in the middle of deleting.
        val all = sync(root) ?: return@withContext cache(WorktreePrListDto())
        val items = prTargets(all, hidden)
        val base = baseBranch(all)
        var status = GhAvailability.OK
        val data = parallel(items) { item ->
            if (status != GhAvailability.OK) return@parallel null
            val lookup = runCatching { resolver.resolve(item.path, item.branch, base, prAge(item.path, named, maxAge)) }.getOrElse { err ->
                if (err is CancellationException) throw err
                LOG.warn("worktree poll failed: op=pr path=${item.path} message=${err.message}", err)
                return@parallel null
            }
            // The resolver only ever reports UNAUTH or OK; a missing gh/git binary is already
            // caught by the upfront ghAvailable() check before this loop runs.
            if (lookup.availability != GhAvailability.OK) status = lookup.availability
            lookup.pr
        }.filterNotNull()
        cache(WorktreePrListDto(status, if (status == GhAvailability.OK) data else emptyList()))
    }

    override suspend fun branchStatus(directory: String, github: Boolean, maxAge: Long?): BranchStatusDto = withContext(Dispatchers.IO) {
        val now = System.currentTimeMillis()
        // Keyed by directory + mode so flipping the GitHub integration setting cannot serve a
        // cross-mode entry (a disabled-mode entry always has a null pr; an enabled-mode entry may
        // not) for up to PR_TTL after the flip.
        val key = "$directory|$github"
        branches[key]?.takeIf { usable(it.time, now, PR_TTL, maxAge) }?.let { return@withContext it.value }
        val root = Path.of(directory).normalize()
        if (!Files.isDirectory(root)) {
            LOG.info("branch status skipped, directory does not exist: $root")
            return@withContext BranchStatusDto()
        }
        // Not cached — same rule as the missing-directory branch above, so a directory recreated at
        // this path right after a delete finishes is not pinned to an empty answer.
        if (trash?.doomed(directory) == true) {
            LOG.info("worktree poll skipped: op=branch path=$root reason=deleting")
            return@withContext BranchStatusDto()
        }
        val branch = runGit(root, "branch", "--show-current").stdout.trim()
        val worktree = isLinkedWorktree(root)
        val availability = ghAvailable(root, github, maxAge)
        val lookup = if (github && availability == GhAvailability.OK && branch.isNotBlank()) {
            resolver.resolve(directory, branch, baseBranch(root), maxAge)
        } else {
            PrLookup()
        }
        val dto = BranchStatusDto(
            branch = branch,
            worktree = worktree,
            // A PR lookup that hits an auth failure must not be reported as a branch without a PR.
            availability = if (availability == GhAvailability.OK) lookup.availability else availability,
            pr = lookup.pr,
        )
        branches[key] = Timed(System.currentTimeMillis(), dto)
        dto
    }

    /**
     * Every failure path — including a throw from capture, worktree creation bookkeeping, or the
     * optional fork — emits [MoveStage.ERROR] and rolls back a worktree that was already created.
     * The frontend collector has no error handling of its own, so a silent flow completion would
     * leave the Agent Manager row stuck on its last stage forever.
     */
    override suspend fun moveToWorktree(directory: String, sessionId: String?, branch: String): Flow<MoveProgressDto> = flow {
        val base = Path.of(directory).normalize()
        LOG.info("worktree move requested: dir=$base session=$sessionId branch=$branch")
        // Both survive the try so `finally` can drop temp patches and the failure paths can drop a
        // worktree that was already created.
        var snapshot: WorktreeTransfer.Snapshot? = null
        var leftover: WorktreeDto? = null
        try {
            emit(MoveProgressDto(MoveStage.CAPTURING))
            val captured = withContext(Dispatchers.IO) { WorktreeTransfer.capture(base) }.also { snapshot = it }
            emit(MoveProgressDto(MoveStage.CREATING))
            // Not wrapped together with the later rollback()/remove() call below: that call takes its
            // own lock on this same repo, and Mutex is not reentrant, so nesting them would deadlock.
            // Each mutation only needs to be atomic on its own; the two never need to be atomic
            // together.
            val created = withContext(Dispatchers.IO) {
                lock(base, "move-create") { addWorktree(base, branch.trim(), existing = false, baseRef = captured.head) }
            }
            val worktree = created.worktree ?: run {
                emit(MoveProgressDto(MoveStage.ERROR, error = created.error ?: "Failed to create worktree"))
                return@flow
            }
            leftover = worktree
            val target = Path.of(worktree.path).normalize()
            emit(MoveProgressDto(MoveStage.TRANSFERRING))
            val applied = withContext(Dispatchers.IO) { WorktreeTransfer.apply(captured, target) }
            if (!applied.ok) {
                leftover = null
                rollback(directory, worktree, branch, "transfer failure")
                emit(MoveProgressDto(MoveStage.ERROR, error = applied.error ?: "Failed to apply changes to worktree"))
                return@flow
            }
            // A session-less move transfers changes only: nothing to fork, so no FORKING stage.
            val forked = sessionId?.let { id ->
                emit(MoveProgressDto(MoveStage.FORKING))
                withContext(Dispatchers.IO) {
                    val app = service<KiloBackendAppService>()
                    app.sessions.fork(id, worktree.path).also {
                        // Same handoff every fork path records: the session moved directory, and the
                        // copied context still names the old one.
                        ForkHandoff.record(app.chat, it.id, worktree.path)
                    }
                }
            }
            leftover = null
            LOG.info("worktree move done: worktree=${worktree.path} session=${forked?.id}")
            emit(MoveProgressDto(MoveStage.DONE, worktree = worktree, session = forked?.id))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("worktree move failed: dir=$base session=$sessionId branch=$branch", e)
            leftover?.let { rollback(directory, it, branch, "move failure") }
            emit(MoveProgressDto(MoveStage.ERROR, error = e.message ?: "Failed to move session to a worktree"))
        } finally {
            withContext(Dispatchers.IO) { WorktreeTransfer.cleanup(snapshot) }
        }
    }

    /**
     * Drops a worktree created earlier in a failed move so a retry is not blocked by leftovers.
     * Deliberately calls the public [remove] rather than [removeManaged] directly: [remove] takes
     * its own lock on this repo, which is safe here specifically because nothing on this call path
     * is still holding it — the lock taken for the original `addWorktree` call in [moveToWorktree]
     * was released as soon as that call returned.
     */
    private suspend fun rollback(directory: String, worktree: WorktreeDto, branch: String, reason: String) {
        LOG.warn("worktree move: rolling back ${worktree.path} after $reason")
        runCatching { remove(directory, worktree.path, branch, force = true) }
            .onFailure { err -> LOG.warn("worktree move: rollback of ${worktree.path} failed", err) }
    }

    /** Detects a linked (non-primary) worktree: its git-dir differs from the shared common git-dir. */
    private fun isLinkedWorktree(root: Path): Boolean {
        val res = runGit(root, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir")
        if (!res.ok) return false
        val lines = res.stdout.lines().map { it.trim() }.filter { it.isNotEmpty() }
        if (lines.size < 2) return false
        return Path.of(lines[0]).normalize() != Path.of(lines[1]).normalize()
    }

    /** Main working tree for the repo containing [base]; falls back to [base] when git fails. */
    private fun mainWorktree(base: Path): Path {
        val res = runGit(base, "worktree", "list", "--porcelain")
        if (!res.ok) return base
        val main = parseWorktreeList(res.stdout).firstOrNull { it.main } ?: return base
        return Path.of(main.path).normalize()
    }

    /** Branch checked out in the main working tree of the repo containing [root]. */
    private fun baseBranch(root: Path): String? {
        val res = runGit(root, "worktree", "list", "--porcelain")
        if (!res.ok) return null
        return baseBranch(parseWorktreeList(res.stdout))
    }

    /**
     * Drops the PR and branch caches so the next poll reflects a mutation immediately. Entries are
     * keyed by the requesting directory and a mutation can change any repository the backend has
     * answered for, so clear wholesale rather than by key.
     */
    private fun invalidate() {
        prs.clear()
        branches.clear()
        // A PR import is a mutation that gives a checkout the pull request the resolver may have just
        // proven it did not have, and it can leave the head commit alone while doing it (importing onto
        // an already-checked-out head). Nothing else would then dislodge that entry for PR_ABSENT_TTL.
        resolver.clear()
    }

    /**
     * Runs [block] while holding the mutation lock for the repository rooted at [base]'s main
     * worktree. Every discrete git-mutating RPC (create/import/remove/rename/adopt/reorder/session
     * list) goes through this; read paths never do.
     *
     * Deliberately not reentrant-safe: [Mutex] is not reentrant, and nothing here nests two locked
     * calls within one call stack. [rollback] calls the public [remove] specifically *without* this
     * wrapping — [remove] takes its own lock, and an outer lock held across that call would deadlock.
     */
    private suspend fun <T> lock(base: Path, op: String, block: suspend () -> T): T {
        val key = mainWorktree(base).toString()
        val mutex = locks.computeIfAbsent(key) { Mutex() }
        if (mutex.isLocked) {
            val start = System.currentTimeMillis()
            return mutex.withLock {
                val waited = System.currentTimeMillis() - start
                if (waited >= LOCK_WAIT_LOG_THRESHOLD_MS) LOG.info("worktree lock waited: op=$op base=$base ms=$waited")
                block()
            }
        }
        return mutex.withLock { block() }
    }

    /**
     * Drops any worktree currently being removed (see [WorktreeTrash]) so [stats], [dirty],
     * [prStatus], and [list] never fan out into a directory that is disappearing underneath them.
     * A no-op when [trash] is unavailable, which is also the state in which nothing is ever actually
     * mid-removal via the fast path.
     */
    private fun live(items: List<WorktreeDto>): List<WorktreeDto> {
        val t = trash ?: return items
        val (deleting, kept) = items.partition { !it.main && t.doomed(it.path) }
        if (deleting.isNotEmpty()) {
            LOG.info("worktree poll excluded deleting worktrees: ${deleting.joinToString(", ") { it.path }}")
        }
        return kept
    }

    override suspend fun create(directory: String, request: CreateWorktreeRequestDto): CreateWorktreeResultDto =
        withContext(Dispatchers.IO) {
            val base = Path.of(directory).normalize()
            val branch = request.branch.trim()
            if (branch.isEmpty()) return@withContext CreateWorktreeResultDto(error = "Branch name is required")
            lock(base, "create") {
                if (request.existingBranch) {
                    val source = branchRef(base, branch)
                    return@lock addWorktree(
                        base,
                        source?.name ?: branch,
                        existing = true,
                        baseRef = source?.ref ?: branch,
                    )
                }
                val target = request.baseBranch?.trim()?.takeIf { it.isNotEmpty() }
                if (request.fetchBase && target == null) {
                    return@lock CreateWorktreeResultDto(error = "Base branch is required to fetch latest")
                }
                val source = target?.let { branchRef(base, it) }
                if (source?.remote != null) {
                    val remote = source.remote
                    if (request.fetchBase) {
                        val merge = "refs/heads/${source.name}"
                        val fetched = runGit(
                            base,
                            listOf("fetch", "--quiet", "--no-tags", remote, "+$merge:refs/remotes/$remote/${source.name}"),
                            GIT_WRITE_TIMEOUT_MS,
                        )
                        if (!fetched.ok) {
                            LOG.warn("base fetch failed: branch=${source.name} upstream=$remote/${source.name} exit=${fetched.exit} stderr=${fetched.stderr.trim()}")
                            return@lock CreateWorktreeResultDto(error = reason(fetched, "Could not fetch $remote/${source.name}"))
                        }
                    }
                    // Dereference so git does not configure the new branch to track the base.
                    return@lock addWorktree(base, branch, false, "${source.ref}^{commit}", source.name, remote)
                }
                var parent = target
                var parentRemote: String? = null
                val ref = if (request.fetchBase && target != null) {
                    val upstreamRemote = runGit(base, "config", "--get", "branch.$target.remote").stdout.trim()
                    val merge = runGit(base, "config", "--get", "branch.$target.merge").stdout.trim()
                    if (upstreamRemote.isEmpty() || upstreamRemote == "." || !merge.startsWith("refs/heads/")) {
                        return@lock addWorktree(base, branch, false, target, target)
                    }
                    val tracked = merge.removePrefix("refs/heads/")
                    val fetched = runGit(
                        base,
                        listOf("fetch", "--quiet", "--no-tags", upstreamRemote, "+$merge:refs/remotes/$upstreamRemote/$tracked"),
                        GIT_WRITE_TIMEOUT_MS,
                    )
                    if (!fetched.ok) {
                        LOG.warn("base fetch failed: branch=$target upstream=$upstreamRemote/$tracked exit=${fetched.exit} stderr=${fetched.stderr.trim()}")
                        return@lock CreateWorktreeResultDto(error = reason(fetched, "Could not fetch $upstreamRemote/$tracked"))
                    }
                    parent = tracked
                    parentRemote = upstreamRemote
                    "$upstreamRemote/$tracked"
                } else {
                    target
                }
                addWorktree(base, branch, false, ref, parent, parentRemote)
            }
        }

    override suspend fun importPr(directory: String, url: String): CreateWorktreeResultDto =
        withContext(Dispatchers.IO) {
            val base = Path.of(directory).normalize()
            val ref = parsePrUrl(url) ?: return@withContext CreateWorktreeResultDto(error = "Enter a valid GitHub pull request URL")
            // `gh pr view` resolves against the URL's own repo, but every fetch below targets this
            // checkout's local `origin` — so a foreign PR URL either fails obscurely or, if the local
            // origin happens to have a PR sharing that number, silently imports the wrong PR. Catch it
            // before spawning `gh` at all. A null origin (no remote, non-GitHub remote, GitHub
            // Enterprise) skips the guard rather than blocking an import we cannot verify.
            //
            // The comparison is by remote URL, so an origin left stale by a GitHub rename or transfer
            // reads as foreign even though it still reaches the same repository through GitHub's
            // redirect. Resolving the canonical name needs a network round trip on every import to
            // repair one stale remote, so the message names the remote as the other possible cause
            // instead.
            val slug = "${ref.owner}/${ref.repo}"
            val remote = runGit(base, "remote", "get-url", "origin")
            val origin = if (remote.ok) parseRepoSlug(remote.stdout) else null
            if (foreignPr(slug, origin)) {
                LOG.warn("pr import rejected: url=$url pr=$slug origin=$origin")
                return@withContext CreateWorktreeResultDto(
                    error = "This pull request belongs to $slug, but this project's origin is $origin. " +
                        "Open a project on $slug to import it there, or update this project's origin " +
                        "remote if it is out of date.",
                )
            }
            lock(base, "import") {
                when (ghAvailable(base)) {
                    GhAvailability.GIT_MISSING -> return@lock CreateWorktreeResultDto(error = "Git is not installed")
                    GhAvailability.MISSING -> return@lock CreateWorktreeResultDto(error = "GitHub CLI (gh) is not installed")
                    GhAvailability.UNAUTH -> return@lock CreateWorktreeResultDto(error = "GitHub CLI (gh) is not authorized")
                    // Stated rather than attempted: the import runs several gh calls and the first would
                    // fail anyway, so say why instead of leaving a half-made worktree behind.
                    GhAvailability.RATE_LIMITED -> return@lock CreateWorktreeResultDto(
                        error = "GitHub is rate limiting this token. Try again later.",
                    )
                    // Same reasoning as a spent budget: several gh calls follow, and a gh that just
                    // failed to answer within its budget would strand the import part-way.
                    GhAvailability.TIMEOUT -> return@lock CreateWorktreeResultDto(
                        error = "GitHub CLI (gh) did not respond in time. Try again.",
                    )
                    GhAvailability.OK -> Unit
                }
                val fields = "headRefName,title,isCrossRepository,headRepositoryOwner"
                val view = runGh(base, "pr", "view", ref.number.toString(), "--repo", "${ref.owner}/${ref.repo}", "--json", fields)
                if (!view.ok) {
                    LOG.warn("pr import view failed: url=$url exit=${view.exit} stderr=${view.stderr.trim()}")
                    return@lock CreateWorktreeResultDto(error = view.stderr.ifBlank { "gh pr view failed" })
                }
                val head = parsePrHead(view.stdout)
                val branch = prBranchName(head, ref.number)
                // Write budget: `git fetch` talks to the remote, and the read budget turns a slow
                // network into a reported failure.
                val failure = fetchPrBranch({ args -> runGit(base, args, GIT_WRITE_TIMEOUT_MS) }, ref.number, head, branch)
                if (failure != null) {
                    LOG.warn("pr import fetch failed: url=$url exit=${failure.exit} stderr=${failure.stderr.trim()} timeout=${failure.timeout}")
                    return@lock CreateWorktreeResultDto(error = fetchReason(failure, branch))
                }
                addWorktree(base, branch, existing = true, baseRef = null)
            }
        }

    /** Runs `git worktree add` under `<base>/.kilo/worktrees/<slug>` and records list bookkeeping. */
    private fun addWorktree(
        base: Path,
        branch: String,
        existing: Boolean,
        baseRef: String?,
        parentBranch: String? = null,
        parentRemote: String? = null,
    ): CreateWorktreeResultDto {
        val root = mainWorktree(base)
        val storage = root.resolve(".kilo").resolve("worktrees").normalize()
        val parts = branch.split('/')
        if (parts.any { it.isBlank() || it == "." || it == ".." }) return CreateWorktreeResultDto(error = "Invalid branch name")
        val dir = storage.resolve(branch.replace('/', '-')).normalize()
        if (dir.parent != storage) return CreateWorktreeResultDto(error = "Invalid branch name")
        Files.createDirectories(dir.parent)
        val args = buildList {
            addAll(listOf("worktree", "add"))
            if (existing && !baseRef.isNullOrBlank() && baseRef != branch) {
                // A remote-tracking ref cannot be passed to a plain `worktree add`: git checks it
                // out detached instead of creating the local branch the worktree is named after.
                add("--track")
                add("-b")
                add(branch)
                add(dir.toString())
                add(baseRef)
            } else if (existing) {
                add(dir.toString())
                add(branch)
            } else {
                add("-b")
                add(branch)
                add(dir.toString())
                baseRef?.trim()?.takeIf { it.isNotEmpty() }?.let { add(it) }
            }
        }
        LOG.info("worktree add requested: branch=$branch existing=$existing base=${baseRef ?: "(current)"} dir=$dir")
        val res = add(base, args)
        if (!res.ok) {
            LOG.warn("worktree add failed: branch=$branch exit=${res.exit} stderr=${res.stderr.trim()} timeout=${res.timeout}")
            return CreateWorktreeResultDto(error = reason(res, "git worktree add failed"))
        }
        LOG.info("worktree created: branch=$branch dir=$dir")
        invalidate()
        val path = dir.toRealPath().toString()
        val list = runGit(base, "worktree", "list", "--porcelain")
        val items = if (list.ok) managedWorktrees(parseWorktreeList(list.stdout)) else emptyList()
        val parent = if (existing) null else parentBranch ?: baseBranch(items)
        val remote = parentRemote ?: parent?.let { branchRemote(base, it) }
        if (!existing && parent != null) writeWorktreeMeta(Path.of(path), parent, remote)
        val store = worktreeNameStore(items) ?: base.resolve(".kilo").resolve(WORKTREE_NAMES_FILE)
        val paths = worktreePaths(items).ifEmpty { listOf(path) }
        // A branch name can be reused after its worktree was deleted, which reuses this path. Drop any
        // per-path state left from a removal done outside Agent Manager so the new worktree cannot
        // inherit the old label or session-list visibility.
        removeWorktreeState(store, path)
        // The same cleanup covers a removal that did not go through Agent Manager, or an earlier
        // re-home that failed. A newly created directory is a new incarnation and must start with no
        // conversations while any previous ones stay reachable under Local.
        rehomeSessions(path, root.toString())
        prependWorktreeOrder(store, path, paths)
        return CreateWorktreeResultDto(
            worktree = WorktreeDto(
                path,
                dir.fileName.toString(),
                branch,
                path,
                parentBranch = parent,
                remote = remote,
                parentBranchRecorded = !existing && parent != null,
            ),
        )
    }

    override suspend fun remove(directory: String, path: String, branch: String?, force: Boolean): RemoveWorktreeResultDto =
        withContext(Dispatchers.IO) {
            val base = Path.of(directory).normalize()
            val start = System.currentTimeMillis()
            LOG.info("worktree remove requested: path=$path branch=${branch ?: "(none)"} force=$force base=$base")
            lock(base, "remove") {
                val list = runGit(base, "worktree", "list", "--porcelain")
                if (!list.ok) {
                    LOG.warn("worktree remove rejected: reason=list-failed path=$path exit=${list.exit} stderr=${snippet(list.stderr)}")
                    return@lock RemoveWorktreeResultDto(error = list.stderr.ifBlank { "git worktree list failed" })
                }
                val all = parseWorktreeList(list.stdout)
                val items = managedWorktrees(all)
                val main = all.firstOrNull { it.main }
                val storage = main?.let { Path.of(it.path).normalize().resolve(".kilo").resolve("worktrees").normalize() }
                val target = all.firstOrNull {
                    val item = Path.of(it.path).normalize()
                    !it.main && samePath(it.path, path) && item.parent == storage
                }
                if (target == null) {
                    LOG.warn("worktree remove rejected: reason=unmanaged path=$path")
                    return@lock RemoveWorktreeResultDto(error = "Refusing to remove unmanaged worktree: $path")
                }
                // Compare canonical (symlink-resolved) paths: on macOS the temp/repo root is a symlink
                // (/var -> /private/var), so a raw startsWith against normalized porcelain paths would miss
                // a live child and let `git worktree remove --force` delete it recursively.
                val root = realPath(path)
                val nested = all.filter {
                    !it.prunable && Files.isDirectory(Path.of(it.path)) && !samePath(it.path, path) && realPath(it.path).startsWith(root)
                }
                if (nested.isNotEmpty()) {
                    val names = nested.joinToString("\n") { it.path }
                    LOG.warn("worktree remove rejected: reason=nested path=$path blockers=${nested.joinToString(", ") { it.path }}")
                    return@lock RemoveWorktreeResultDto(error = "Delete nested worktrees first:\n$names", nestedPaths = nested.map { it.path })
                }
                val store = worktreeNameStore(items) ?: base.resolve(".kilo").resolve(WORKTREE_NAMES_FILE)
                // A live IDE frame rooted at the worktree keeps rewriting project files into the
                // checkout while it is being renamed/removed underneath it — the most likely source
                // of leftover `.idea`-only directories. Close it before anything else touches disk.
                // No-op outside an IntelliJ Application (a plain unit test): there is no EDT to hop
                // to and nothing could have opened a frame in the first place.
                closeIfOpenSafe(Path.of(target.path))
                trash?.mark(target.path)
                try {
                    removeManaged(base, target, branch, force, store, storage, main?.path, start)
                } finally {
                    trash?.unmark(target.path)
                }
            }
        }

    /**
     * Performs the actual removal of [target], once it has been validated as a managed, non-nested
     * worktree and marked in [WorktreeTrash]. Prefers an atomic rename to a `.kilo-delete-*` sibling
     * so the RPC never blocks on the recursive filesystem delete; falls back to a synchronous
     * `git worktree remove --force` when [trash] is unavailable, the rename fails (e.g. cross-device),
     * or the worktree is locked without [force] — a lock check has to go through git itself so
     * `locked` is reported correctly, and a filesystem rename cannot see or honor a git lock at all.
     */
    private fun removeManaged(
        base: Path,
        target: WorktreeDto,
        branch: String?,
        force: Boolean,
        store: Path,
        storage: Path?,
        root: String?,
        start: Long,
    ): RemoveWorktreeResultDto {
        // Force means the user accepted removing a locked worktree; unlock first so the plain
        // remove succeeds. Unlock fails harmlessly when the tree isn't actually locked.
        if (force) {
            val unlock = runGit(base, "worktree", "unlock", target.path)
            if (!unlock.ok) LOG.info("worktree unlock skipped: path=${target.path} exit=${unlock.exit} stderr=${unlock.stderr.trim()}")
        }
        // Best-effort, before anything touches disk: kill PTYs rooted here and dispose a loaded CLI
        // backend instance for this worktree, so the CLI cannot rewrite `.kilo`/`.opencode` into a
        // path this call is about to rename or delete. Never blocks or fails the removal.
        teardownWorktree(base, target.path)
        val targetPath = Path.of(target.path)
        // Only skip git's own removal when the checkout directory is actually gone. Git also flags a
        // worktree prunable when its admin metadata is stale while the files remain; those must still
        // be deleted so a later create of the same slug is not blocked by leftovers.
        val outcome: Triple<String, CmdOut, Path?> = when {
            !Files.isDirectory(targetPath) -> Triple("prune-only", CmdOut(0, "", ""), null)
            target.locked && !force -> {
                val r = runGit(base, listOf("worktree", "remove", "--force", target.path), REMOVE_TIMEOUT_MS)
                LOG.info("worktree remove git: path=${target.path} exit=${r.exit} ms=${System.currentTimeMillis() - start} timeout=${r.timeout}")
                Triple("git", r, null)
            }
            else -> {
                val temp = trash?.stage(targetPath)
                if (temp != null) {
                    LOG.info("worktree remove staged: path=${target.path} temp=$temp ms=${System.currentTimeMillis() - start}")
                    Triple("rename", CmdOut(0, "", ""), temp)
                } else {
                    LOG.info(
                        "worktree remove fallback: path=${target.path} " +
                            "reason=${if (trash == null) "trash-unavailable" else "rename-failed"}",
                    )
                    val r = runGit(base, listOf("worktree", "remove", "--force", target.path), REMOVE_TIMEOUT_MS)
                    LOG.info("worktree remove git: path=${target.path} exit=${r.exit} ms=${System.currentTimeMillis() - start} timeout=${r.timeout}")
                    Triple("git", r, null)
                }
            }
        }
        val (mode, res, staged) = outcome
        if (!res.ok) {
            val locked = res.stderr.contains("locked working tree", ignoreCase = true)
            LOG.warn(
                "worktree remove failed: path=${target.path} locked=$locked timeout=${res.timeout} " +
                    "exit=${res.exit} stderr=${snippet(res.stderr)}",
            )
            return RemoveWorktreeResultDto(error = reason(res, "git worktree remove failed"), locked = locked)
        }
        // Every successful arm arrives here with no checkout at the registered path — renamed away,
        // deleted by git, or already gone before this call started — so unregistering is always both
        // safe and needed. It has to happen before `branch -D`: git refuses to delete a branch that a
        // registered worktree still has checked out, so pruning afterwards would leave the branch
        // behind (the `git` arm has already unregistered it, making this a no-op there). `--expire now`
        // because the default grace period is three months, which for a checkout that is already gone
        // would mean not pruning it at all. This also clears unrelated dangling entries.
        val prune = runGit(base, "worktree", "prune", "--expire", "now")
        if (!prune.ok) {
            LOG.warn("worktree prune failed: path=${target.path} exit=${prune.exit} stderr=${snippet(prune.stderr)}")
        }
        // Best-effort, mirroring [teardownWorktree] above: the snapshot repository for this worktree
        // is no longer reachable from any live checkout once the prune above lands.
        removeSnapshot(base, target.path)
        // The worktree is gone; a failed branch delete must not fail the removal, only warn.
        branch?.trim()?.takeIf { it.isNotEmpty() }?.let {
            val del = runGit(base, "branch", "-D", it)
            if (!del.ok) LOG.warn("worktree branch delete failed: branch=$it exit=${del.exit} stderr=${del.stderr.trim()}")
        }
        staged?.let { temp -> trash?.reap(temp) { checkReappearance(target.path, temp) } }
        LOG.info("worktree removed: path=${target.path} branch=${branch ?: "(none)"} mode=$mode ms=${System.currentTimeMillis() - start}")
        invalidate()
        removeWorktreeState(store, target.path)
        root?.let { rehomeSessions(target.path, it) }
        runCatching { service<KiloBackendAppService>().workspaces.remove(target.path) }
            .onFailure { err -> LOG.info("workspace cache eviction skipped: path=${target.path} message=${err.message}") }
        storage?.let { trash?.sweep(it) }
        return RemoveWorktreeResultDto(ok = true)
    }

    /**
     * Checks whether [originalPath] exists again once the reap of its staged sibling [temp] has
     * settled, and if so stages and reaps it once more. Bounded to exactly one retry: anything that
     * survives that simply reappears in the next reconcile and therefore in the orphan banner, which
     * is an acceptable outcome for something actively recreating the directory (e.g. a JetBrains dev
     * backend still writing `.kilo-dev` while its own worktree is deleted).
     */
    internal fun checkReappearance(originalPath: String, temp: Path) {
        val original = Path.of(originalPath)
        if (!Files.exists(original)) return
        LOG.warn("worktree reappeared after reap: path=$originalPath temp=$temp — staging once more")
        val retry = trash?.stage(original)
        if (retry != null) {
            trash.reap(retry)
        } else {
            LOG.warn("worktree reappearance retry could not stage: path=$originalPath")
        }
    }

    /**
     * Best-effort CLI call to kill the PTYs rooted in [path] and dispose a loaded backend instance
     * for it, without booting an instance for the directory. Never throws into the caller and never
     * blocks the removal it guards: a CLI that cannot be reached, or a pinned CLI release that
     * predates this endpoint, is exactly the same as "nothing to tear down" from here.
     *
     * Called via a raw HTTP POST rather than the generated [ai.kilocode.jetbrains.api.client.DefaultApi]
     * client: `kilocode.teardownWorktree` is new enough that a plugin pinned to an older CLI release
     * has a client with no matching method at all, and this call must still compile and no-op against
     * that CLI rather than fail to build.
     */
    private fun teardownWorktree(base: Path, path: String) {
        val app = runCatching { service<KiloBackendAppService>() }.getOrNull() ?: return
        val http = app.http ?: return
        val port = app.port
        if (port <= 0) return
        val body = JsonObject(mapOf("worktree" to JsonPrimitive(path))).toString()
        postKilocode(http, port, "kilocode/worktree/teardown", base, body, "teardown")
    }

    /**
     * Best-effort re-home of the removed worktree's sessions to the project root. Sessions are keyed
     * by directory, so leaving them pointed at a deleted directory means the next worktree created at
     * the same path inherits its predecessor's conversations — which is exactly what happens when a
     * generated branch name is reused after the previous PR was merged and its worktree removed.
     *
     * Deletion has already succeeded when this runs, so a CLI that cannot answer only loses the
     * history relocation; it must never turn the removal into a failure.
     */
    private fun rehomeSessions(path: String, root: String) {
        val app = runCatching { service<KiloBackendAppService>() }.getOrNull() ?: return
        val moved = runCatching { app.sessions.rehome(path, root) }
            .onFailure { err -> LOG.info("worktree session rehome skipped: path=$path message=${err.message}") }
            .getOrDefault(0)
        if (moved > 0) LOG.info("worktree sessions moved to root: path=$path root=$root count=$moved")
    }

    /**
     * Best-effort CLI call to remove the snapshot repository for an already-deleted worktree. Uses
     * the generated client because `kilocode.removeSnapshot` predates this feature and is present in
     * every pinned CLI release this plugin supports.
     */
    private fun removeSnapshot(base: Path, path: String) {
        val client = runCatching { service<KiloBackendAppService>().api }.getOrNull() ?: return
        runCatching {
            client.kilocodeRemoveSnapshot(directory = base.toString(), kilocodeRemoveSnapshotRequest = KilocodeRemoveSnapshotRequest(worktree = path))
        }.onFailure { err -> LOG.info("worktree remove-snapshot skipped: path=$path message=${err.message}") }
    }

    private fun postKilocode(http: OkHttpClient, port: Int, path: String, directory: Path, body: String, op: String) {
        try {
            val url = "http://127.0.0.1:$port/$path?directory=${URLEncoder.encode(directory.toString(), "UTF-8")}"
            val req = Request.Builder()
                .url(url)
                .header("Accept", "application/json")
                .post(body.toRequestBody("application/json".toMediaType()))
                .build()
            http.newCall(req).execute().use { res ->
                if (!res.isSuccessful) LOG.info("worktree $op skipped: HTTP ${res.code}")
            }
        } catch (e: Exception) {
            LOG.info("worktree $op skipped: ${e.message}")
        }
    }

    /**
     * Delegates to [ai.kilocode.backend.worktree.orphans.orphanSizes] — a pure filesystem walk with no
     * dependency on this class's worktree machinery, extracted so it can be read and tested on its own.
     * [directory] is unused: sizing has never needed the repository root, only the paths themselves.
     */
    override suspend fun orphanSizes(directory: String, paths: List<String>): Map<String, Long> =
        ai.kilocode.backend.worktree.orphans.orphanSizes(paths)

    /** One orphan path submitted to [removeOrphans], resolved and guard-checked. */
    private data class OrphanTarget(val raw: String, val path: Path, val error: String?)

    override suspend fun removeOrphans(directory: String, paths: List<String>): RemoveOrphansResultDto =
        withContext(Dispatchers.IO) {
            if (paths.isEmpty()) return@withContext RemoveOrphansResultDto()
            val base = Path.of(directory).normalize()
            lock(base, "removeOrphans") {
                // Fail-closed, exactly like `remove()`'s own `git worktree list` re-check: the dialog's
                // selection can be stale by the time delete runs, so every path is re-validated against
                // a fresh scan immediately before it is touched.
                val reconciled = reconcile(base)
                    ?: return@lock RemoveOrphansResultDto(paths.map { OrphanRemoveResultDto(it, false, "git worktree list failed") })
                val freshOrphans = reconciled.orphans.mapTo(HashSet()) { Path.of(it.path).normalize().toString() }
                val managed = reconciled.items.mapTo(HashSet()) { Path.of(it.path).normalize().toString() }
                val main = reconciled.items.firstOrNull { it.main }
                val storage = main?.let { Path.of(it.path).normalize().resolve(".kilo").resolve("worktrees").normalize() }
                val targets = paths.map { raw ->
                    val norm = Path.of(raw).normalize()
                    val error = when {
                        // Checked first so an unrelated path gets the precise reason instead of the
                        // more general "not an orphan" — it was never a candidate at all.
                        storage == null || norm.parent != storage -> "Refusing to remove a path outside managed storage: $raw"
                        // Defense in depth: a registered worktree should never appear in the orphan
                        // list this was validated against, but nothing here should ever point a
                        // filesystem delete at one if it somehow did.
                        norm.toString() in managed -> "Refusing to remove a managed worktree: $raw"
                        norm.toString() !in freshOrphans -> "No longer an orphan directory: $raw"
                        else -> null
                    }
                    if (error != null) LOG.warn("worktree orphan remove rejected: path=$raw reason=$error")
                    OrphanTarget(raw, norm, error)
                }
                val ready = targets.filter { it.error == null }
                // A live IDE frame rooted at an orphan directory (e.g. someone opened a hand-removed
                // worktree's leftover folder directly) would keep rewriting project files into it,
                // the same reason `remove()` closes one before staging.
                ready.forEach { closeIfOpenSafe(it.path) }
                val results = targets.map { target -> target.error?.let { OrphanRemoveResultDto(target.raw, false, it) } ?: removeOrphan(base, target.path) }
                invalidate()
                storage?.let { trash?.sweep(it) }
                RemoveOrphansResultDto(results)
            }
        }

    /**
     * Removes one already-validated orphan directory [target]: CLI teardown, stage-rename +
     * background reap (the same primitive [removeManaged] uses for a managed worktree — orphans are
     * never git-tracked, so no `git worktree` command ever runs against one), CLI snapshot removal,
     * and the same post-reap reappearance guard.
     */
    private fun removeOrphan(base: Path, target: Path): OrphanRemoveResultDto {
        val key = target.toString()
        teardownWorktree(base, key)
        trash?.mark(key)
        try {
            val temp = trash?.stage(target)
            if (temp != null) {
                LOG.info("worktree orphan staged: path=$key temp=$temp")
                trash.reap(temp) { checkReappearance(key, temp) }
            } else {
                val failure = runCatching { deleteOrphanSync(target) }.exceptionOrNull()
                if (failure != null) {
                    LOG.warn("worktree orphan delete failed: path=$key message=${failure.message}", failure)
                    return OrphanRemoveResultDto(key, false, failure.message ?: "delete failed")
                }
                LOG.info(
                    "worktree orphan deleted synchronously: path=$key " +
                        "reason=${if (trash == null) "trash-unavailable" else "rename-failed"}",
                )
            }
        } finally {
            trash?.unmark(key)
        }
        removeSnapshot(base, key)
        LOG.info("worktree orphan removed: path=$key")
        return OrphanRemoveResultDto(key, true)
    }

    /** Synchronous recursive delete, used only when [trash] is unavailable or staging failed. */
    private fun deleteOrphanSync(target: Path) {
        if (!Files.exists(target)) return
        Files.walkFileTree(
            target,
            object : SimpleFileVisitor<Path>() {
                override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult {
                    Files.deleteIfExists(file)
                    return FileVisitResult.CONTINUE
                }

                override fun postVisitDirectory(dir: Path, exc: IOException?): FileVisitResult {
                    Files.deleteIfExists(dir)
                    return FileVisitResult.CONTINUE
                }
            },
        )
    }

    override suspend fun revealPath(path: String): Boolean = withContext(Dispatchers.IO) {
        if (!RevealFileAction.isSupported()) return@withContext false
        val target = Path.of(path).normalize()
        if (!Files.isDirectory(target)) return@withContext false
        runCatching { RevealFileAction.openDirectory(target) }.isSuccess
    }

    override suspend fun rename(directory: String, path: String, name: String): RenameWorktreeResultDto =
        withContext(Dispatchers.IO) {
            val title = name.trim()
            if (title.isEmpty()) return@withContext RenameWorktreeResultDto(error = "Name is required")
            val base = Path.of(directory).normalize()
            lock(base, "rename") {
                val res = runGit(base, "worktree", "list", "--porcelain")
                if (!res.ok) return@lock RenameWorktreeResultDto(error = res.stderr.ifBlank { "git worktree list failed" })
                val items = managedWorktrees(parseWorktreeList(res.stdout))
                val store = worktreeNameStore(items)
                    ?: return@lock RenameWorktreeResultDto(error = "Main worktree not found")
                val target = items.firstOrNull { samePath(it.path, path) && !it.main }
                    ?: return@lock RenameWorktreeResultDto(error = "Worktree not found")
                try {
                    val state = readWorktreeState(store).reconcile(worktreePaths(items), livePaths(items))
                    val names = state.names.toMutableMap()
                    names[target.path] = title
                    writeWorktreeState(store, state.copy(names = names))
                    RenameWorktreeResultDto(worktree = target.copy(name = title))
                } catch (e: Exception) {
                    LOG.warn("worktree rename failed: path=$path message=${e.message}", e)
                    RenameWorktreeResultDto(error = e.message ?: "worktree rename failed")
                }
            }
        }

    override suspend fun adopt(directory: String, path: String, name: String): RenameWorktreeResultDto =
        withContext(Dispatchers.IO) {
            val title = name.trim()
            if (title.isEmpty()) return@withContext RenameWorktreeResultDto()
            val base = Path.of(directory).normalize()
            lock(base, "adopt") {
                val res = runGit(base, "worktree", "list", "--porcelain")
                if (!res.ok) return@lock RenameWorktreeResultDto(error = res.stderr.ifBlank { "git worktree list failed" })
                val items = managedWorktrees(parseWorktreeList(res.stdout))
                val store = worktreeNameStore(items)
                    ?: return@lock RenameWorktreeResultDto(error = "Main worktree not found")
                val target = items.firstOrNull { samePath(it.path, path) && !it.main }
                    ?: return@lock RenameWorktreeResultDto(error = "Worktree not found")
                try {
                    val state = readWorktreeState(store).reconcile(worktreePaths(items), livePaths(items))
                    val names = state.names.toMutableMap()
                    // Only adopt while the worktree is still default. A recorded name means the user (or a
                    // prior adoption) already titled it, so leave it untouched and report a no-op.
                    if (!names[target.path].isNullOrBlank()) return@lock RenameWorktreeResultDto()
                    names[target.path] = title
                    writeWorktreeState(store, state.copy(names = names))
                    LOG.info("worktree name adopted: path=$path name=$title")
                    RenameWorktreeResultDto(worktree = target.copy(name = title))
                } catch (e: Exception) {
                    LOG.warn("worktree adopt failed: path=$path message=${e.message}", e)
                    RenameWorktreeResultDto(error = e.message ?: "worktree adopt failed")
                }
            }
        }

    override suspend fun reorder(directory: String, paths: List<String>): Boolean =
        withContext(Dispatchers.IO) {
            val base = Path.of(directory).normalize()
            lock(base, "reorder") {
                val res = runGit(base, "worktree", "list", "--porcelain")
                if (!res.ok) return@lock false
                val items = managedWorktrees(parseWorktreeList(res.stdout))
                val store = worktreeNameStore(items) ?: return@lock false
                try {
                    val state = readWorktreeState(store)
                    writeWorktreeState(store, state.copy(worktreeOrder = paths).reconcile(worktreePaths(items), livePaths(items)))
                    true
                } catch (e: Exception) {
                    LOG.warn("worktree reorder failed: dir=$directory message=${e.message}", e)
                    false
                }
            }
        }

    override suspend fun sessionList(directory: String): Boolean? =
        withContext(Dispatchers.IO) {
            val base = Path.of(directory).normalize()
            val res = runGit(base, "worktree", "list", "--porcelain")
            if (!res.ok) return@withContext null
            val items = managedWorktrees(parseWorktreeList(res.stdout))
            val store = worktreeNameStore(items) ?: return@withContext null
            val target = items.firstOrNull { samePath(it.path, directory) } ?: return@withContext null
            readWorktreeState(store).sessionList[target.path]
        }

    override suspend fun setSessionList(directory: String, visible: Boolean): Boolean =
        withContext(Dispatchers.IO) {
            val base = Path.of(directory).normalize()
            lock(base, "session-list") {
                val res = runGit(base, "worktree", "list", "--porcelain")
                if (!res.ok) return@lock false
                val items = managedWorktrees(parseWorktreeList(res.stdout))
                val store = worktreeNameStore(items) ?: return@lock false
                val target = items.firstOrNull { samePath(it.path, directory) } ?: return@lock false
                try {
                    val state = readWorktreeState(store).reconcile(worktreePaths(items), livePaths(items))
                    writeWorktreeState(store, state.copy(sessionList = state.sessionList + (target.path to visible)))
                    true
                } catch (e: Exception) {
                    LOG.warn("worktree session list state failed: dir=$directory message=${e.message}", e)
                    false
                }
            }
        }

    private data class Timed<T>(val time: Long, val value: T)

    private fun runGit(base: Path, vararg args: String): CmdOut = runGit(base, args.toList())

    private fun runGit(base: Path, args: List<String>, timeoutMs: Int = GIT_COMMAND_TIMEOUT_MS): CmdOut =
        runGitCommand(base, args, timeoutMs)

    private fun runGh(base: Path, vararg args: String): CmdOut = runGh(base, args.toList())

    private fun runGh(base: Path, args: List<String>, timeoutMs: Int = GH_READ_TIMEOUT_MS): CmdOut {
        return try {
            val cmd = GeneralCommandLine(listOf("gh") + args)
                .withWorkDirectory(base.toFile())
                .withParentEnvironmentType(ParentEnvironmentType.CONSOLE)
            val out = CapturingProcessHandler(cmd).runProcess(timeoutMs)
            if (out.isTimeout) {
                LOG.warn("gh command timed out: dir=$base args=${args.joinToString(" ")} ms=$timeoutMs")
            }
            CmdOut(if (out.isTimeout) -1 else out.exitCode, out.stdout, out.stderr, out.isTimeout)
        } catch (e: Exception) {
            CmdOut(-1, "", e.message ?: "gh failed")
        }
    }

    /**
     * `git worktree add`, with one prune-and-retry when a stale registration is in the way.
     *
     * Runs on the write budget: checking out a working tree is not a metadata query, and the read
     * budget cuts off perfectly healthy adds on large repositories.
     */
    private fun add(base: Path, args: List<String>): CmdOut {
        val first = runGit(base, args, GIT_WRITE_TIMEOUT_MS)
        if (first.ok || !stale(first.stderr)) return first
        val prune = runGit(base, listOf("worktree", "prune"), GIT_WRITE_TIMEOUT_MS)
        if (!prune.ok) LOG.warn("worktree prune before retry failed: exit=${prune.exit} stderr=${prune.stderr.trim()}")
        return runGit(base, args, GIT_WRITE_TIMEOUT_MS)
    }

    private fun stale(text: String): Boolean {
        return text.contains("is already checked out", ignoreCase = true) ||
            text.contains("already used by worktree", ignoreCase = true) ||
            text.contains("missing but already registered worktree", ignoreCase = true)
    }

    /**
     * Run [block] for every item, bounded by one service-wide process budget.
     *
     * The budget is shared across stats, dirty, and PR polling on purpose: those loops run on the
     * same cadence, and a per-call semaphore let them multiply into a process storm where even
     * `git --version` timed out.
     */
    private suspend fun <T, R> parallel(items: List<T>, block: suspend (T) -> R): List<R> = coroutineScope {
        items.map { item -> async { budget.withPermit { block(item) } } }.map { it.await() }
    }

    /**
     * [stats] for one worktree, isolated so a directory that vanished between [sync]'s check and
     * this call (deleted by another process, or mid the fallback `git worktree remove --force`
     * still running in the background) cannot cancel every other worktree's result through
     * [parallel]'s shared [coroutineScope]. See [badDir] for the two exception shapes this expects.
     */
    internal fun statsSafe(item: WorktreeDto, fallback: String): WorktreeStatsDto = runCatching {
        stats(item, fallback)
    }.getOrElse { err ->
        if (err is CancellationException) throw err
        val gone = badDir(err.message.orEmpty())
        if (gone) {
            LOG.info("worktree poll skipped: op=stats path=${item.path} reason=gone")
        } else {
            LOG.warn("worktree poll failed: op=stats path=${item.path} message=${err.message}", err)
        }
        // A directory that is gone has genuinely nothing to report; anything else is unknown, and
        // zeros would read as "clean" in the UI.
        if (gone) WorktreeStatsDto(item.path)
        else WorktreeStatsDto(item.path, unavailable = true, reason = err.message.orEmpty())
    }

    private fun stats(item: WorktreeDto, fallback: String): WorktreeStatsDto {
        val dir = Path.of(item.path).normalize()
        val comparison = GitComparison.open(dir, GitComparison.Mode.Base, fallback) ?: return WorktreeStatsDto(item.path)
        val files = comparison.files(false)
        val counts = comparison.counts()
        return WorktreeStatsDto(
            item.path,
            additions = files.sumOf { it.additions },
            deletions = files.sumOf { it.deletions },
            ahead = counts.second,
            behind = counts.first,
            files = files.size,
            base = comparison.base,
        )
    }

    /** [dirty] for one worktree, isolated the same way [statsSafe] isolates [stats]. */
    internal fun dirtySafe(item: WorktreeDto): WorktreeDirtyDto = runCatching {
        dirty(item)
    }.getOrElse { err ->
        if (err is CancellationException) throw err
        val gone = badDir(err.message.orEmpty())
        if (gone) {
            LOG.info("worktree poll skipped: op=dirty path=${item.path} reason=gone")
        } else {
            LOG.warn("worktree poll failed: op=dirty path=${item.path} message=${err.message}", err)
        }
        if (gone) WorktreeDirtyDto(item.path)
        else WorktreeDirtyDto(item.path, unavailable = true, reason = err.message.orEmpty())
    }

    private fun dirty(item: WorktreeDto): WorktreeDirtyDto {
        val dir = Path.of(item.path).normalize()
        val comparison = GitComparison.open(dir, GitComparison.Mode.Local) ?: return WorktreeDirtyDto(item.path)
        val files = comparison.files(false)
        return WorktreeDirtyDto(
            item.path,
            additions = files.sumOf { it.additions },
            deletions = files.sumOf { it.deletions },
            files = files.size,
            untracked = files.count { it.status == "untracked" },
            unpushed = comparison.unpushed(),
        )
    }

    /**
     * Resolves git/gh availability. When [github] is false, only git presence is checked and `gh`
     * is never spawned — used while the user has turned off the GitHub integration setting.
     */
    private fun ghAvailable(root: Path, github: Boolean = true, maxAge: Long? = null): GhAvailability {
        if (!Files.isDirectory(root)) {
            LOG.info("gh availability skipped dir=$root missing=true")
            return GhAvailability.OK
        }
        val status = probeGh(root, "availability", github, maxAge)
        // A git-only probe can only return GIT_MISSING or OK, so the gh-binary re-check below is
        // unreachable while github is false; the guard documents that explicitly.
        if (!github || status != GhAvailability.MISSING) return status
        val now = System.currentTimeMillis()
        // Installing gh is the transition this long-lived entry hides, so a caller demanding
        // freshness must be able to re-check the binary and not just the auth verdict.
        ghProbe?.takeIf { usable(it.time, now, GH_PROBE_TTL, maxAge) }?.let { return it.value }
        val res = runGh(root, "--version")
        val value = if (res.ok) GhAvailability.OK else GhAvailability.MISSING
        ghProbe = Timed(now, value)
        return value
    }

    /**
     * Resolves git/gh availability. When [github] is false, resolves git presence only and never
     * spawns `gh` or touches [ghCache] (the cache mixes gh-auth verdicts with a boolean this probe
     * would otherwise poison with a git-only "OK").
     */
    private fun probeGh(root: Path, reason: String, github: Boolean = true, maxAge: Long? = null): GhAvailability = synchronized(ghLock) {
        // A stale/removed worktree directory makes the process spawn fail, which would be
        // misreported as GIT_MISSING. Treat a missing directory as "nothing to report" and
        // don't cache it, so the next probe on a real directory still runs.
        if (!Files.isDirectory(root)) {
            LOG.info("gh probe skipped reason=$reason dir=$root missing=true")
            return@synchronized GhAvailability.OK
        }
        // The frontend GhStatusCoordinator only ever probes the main repo root (project.kiloRoot()),
        // which is never doomed itself, so this only matters when the open project *is* a worktree
        // being deleted from another window — but the RPC is directory-scoped, not project-scoped,
        // so it must still be checked here rather than relying on that caller behavior.
        if (trash?.doomed(root.toString()) == true) {
            LOG.info("worktree poll skipped: op=gh path=$root reason=deleting")
            return@synchronized GhAvailability.OK
        }
        val now = System.currentTimeMillis()
        if (github) {
            ghCache?.takeIf { usable(it.time, now, ghTtl(it.value), maxAge) }?.let {
                LOG.info("gh probe cache hit reason=$reason value=${it.value} ageMs=${now - it.time}")
                return@synchronized it.value
            }
        }
        val start = System.currentTimeMillis()
        LOG.info("gh probe start reason=$reason dir=$root github=$github maxAge=${maxAge ?: "default"}")
        val git = runGit(root, "--version")
        if (!git.ok) {
            // The directory can disappear between the check above and the spawn; a failed working
            // directory is not evidence that git is uninstalled, so report nothing in that case.
            if (badDir(git.stderr)) {
                LOG.info("gh probe skipped reason=$reason dir=$root badDir=true stderr=${snippet(git.stderr)}")
                return@synchronized GhAvailability.OK
            }
            val value = GhAvailability.GIT_MISSING
            if (github) ghCache = Timed(System.currentTimeMillis(), value)
            LOG.info("gh probe result reason=$reason value=$value exit=${git.exit} ms=${System.currentTimeMillis() - start} stderr=${snippet(git.stderr)}")
            return@synchronized value
        }
        if (!github) {
            LOG.info("gh probe result reason=$reason value=OK github=false ms=${System.currentTimeMillis() - start}")
            return@synchronized GhAvailability.OK
        }
        val res = runGh(root, "auth", "status")
        val value = if (res.ok) GhAvailability.OK else classifyGhError(res)
        ghCache = Timed(System.currentTimeMillis(), value)
        LOG.info("gh probe result reason=$reason value=$value exit=${res.exit} ms=${System.currentTimeMillis() - start} stderr=${snippet(res.stderr)}")
        value
    }

    /** How long a cached gh verdict may be served. See [GH_LIMIT_TTL] for why one value is special. */
    private fun ghTtl(value: GhAvailability): Long =
        if (value == GhAvailability.RATE_LIMITED) GH_LIMIT_TTL else GH_STATUS_TTL

    /**
     * How long a cached PR list may be served, by the verdict it carries. See [PR_TIMEOUT_TTL] for why
     * a timed-out fan-out is kept far more briefly than an answered one.
     */
    internal fun prTtl(value: GhAvailability): Long =
        if (value == GhAvailability.TIMEOUT) PR_TIMEOUT_TTL else PR_TTL

    private fun snippet(text: String): String {
        return text.trim().replace(Regex("\\s+"), " ").take(180)
    }

    /**
     * Human-readable failure reason for [res]. A timed-out process is reported as such — its stderr
     * is whatever it managed to flush before being killed, usually blank — rather than falling
     * through to [fallback] and reading as an unexplained failure.
     */
    internal fun reason(res: CmdOut, fallback: String): String {
        if (res.timeout) return "timed out"
        return res.stderr.ifBlank { fallback }
    }

    /** Import-specific wording for a failed PR fetch of [branch]. Raw git output stays in the log. */
    internal fun fetchReason(res: CmdOut, branch: String): String {
        if (res.timeout) return "Fetching the pull request timed out. Check your connection and try again."
        if (refConflict(res)) {
            // Only the summary form of the conflict is guaranteed; when git named the blocking ref,
            // say which branch to deal with rather than leaving the user to find it.
            val blocking = conflictBranch(res)
            if (blocking == null || blocking == branch) {
                return "Another branch name blocks \"$branch\". " +
                    "Delete or rename the conflicting branch, then import again."
            }
            return "Another branch named \"$blocking\" blocks \"$branch\". " +
                "Delete or rename that branch, then import again."
        }
        if (res.stderr.contains("find remote ref")) {
            return "This pull request's head is no longer on the remote. Reopen or re-push the branch, then import again."
        }
        val text = snippet(res.stderr)
        return if (text.isBlank()) "Couldn't check out the pull request branch." else "Couldn't check out the pull request branch: $text"
    }

    /**
     * The ref git reported as blocking the fetch, trimmed to a branch-like name, or null when git
     * printed only the summary form. Both namespaces appear here: the tracking fetches collide under
     * `refs/remotes/origin/`, while the cross-repo pull-ref fetch and the closing `branch --force`
     * write `refs/heads/`.
     */
    private fun conflictBranch(res: CmdOut): String? {
        val match = Regex("'([^']+)' exists; cannot create").find(res.stderr) ?: return null
        return match.groupValues[1].removePrefix("refs/remotes/origin/").removePrefix("refs/heads/")
    }

}

/**
 * Whether a cache entry written at [time] may still be served. [maxAge] is the caller's own ceiling
 * on staleness: it can only tighten [ttl], never extend it, so an event-driven request can reject an
 * entry the poll would have accepted while no caller is able to pin stale data in place past the TTL.
 * A [maxAge] of 0 (or below) rejects every entry and forces the work to run.
 */
internal fun usable(time: Long, now: Long, ttl: Long, maxAge: Long?): Boolean {
    val limit = maxAge?.coerceIn(0, ttl) ?: ttl
    return now - time < limit
}

/**
 * True when a command failed because its working directory disappeared out from under it, not
 * because the tool is absent or broken. Covers two distinct message shapes for the same race: the
 * platform's own process-spawn failure (`Cannot start a process, the working directory '...' does
 * not exist`) when the directory is already gone before the process starts, and git's own
 * `fatal: Unable to read current working directory: No such file or directory` when a worktree is
 * renamed or deleted after the process starts but before it calls `getcwd()` — exactly the race a
 * concurrent worktree removal (staged rename, or the synchronous fallback `git worktree remove`)
 * can cause mid-poll.
 */
internal fun badDir(text: String): Boolean {
    val msg = text.lowercase()
    if (msg.contains("working directory") && (msg.contains("does not exist") || msg.contains("not a directory"))) return true
    return msg.contains("unable to read current working directory")
}

/**
 * Runs [block] holding [mutex], or answers null without waiting when something else holds it.
 *
 * The suspending per-repository lock cannot be used from a polling path: a poll that waited would
 * queue behind mutations budgeted in minutes, and it is reached from plain functions. [Mutex.tryLock]
 * gives the mutual exclusion without the wait, and callers treat a refusal as "not this pass" —
 * correct for work that is only ever opportunistic, like pruning stale worktree metadata.
 */
internal fun <T> exclusive(mutex: Mutex, op: String, path: String, block: () -> T): T? {
    if (!mutex.tryLock()) {
        KiloWorktreeRpcApiImpl.LOG.info("worktree poll skipped: op=$op path=$path reason=mutating")
        return null
    }
    return try {
        block()
    } finally {
        mutex.unlock()
    }
}

/**
 * Classifies a failing `gh` command, using the timeout flag rather than guessing from text.
 *
 * A timed-out command has no stderr to classify, so text-only classification fell through to [OK] —
 * which told the probe loop everything was fine and reset its backoff.
 */
internal fun classifyGhError(out: CmdOut): GhAvailability {
    if (out.timeout) return GhAvailability.TIMEOUT
    return classifyGhError(out.stderr.ifBlank { out.stdout })
}

internal fun classifyGhError(text: String): GhAvailability {
    val msg = text.lowercase()
    if (msg.contains("not logged") || msg.contains("gh auth login") || msg.contains("authentication")) return GhAvailability.UNAUTH
    // Only treat process-spawn failures as MISSING. A bare "not found" match would misclassify
    // transient gh auth failures (e.g. a GitHub Enterprise 404 or revoked token) as an uninstalled gh;
    // scope to spawn/shell signals instead.
    if (msg.contains("cannot run program") || msg.contains("no such file") || msg.contains("command not found")) return GhAvailability.MISSING
    // `gh auth status` validates the token against the API, so it is usually the first command to be
    // told the budget is spent. Checked after the auth wordings above: a rate-limited response says
    // nothing about whether the token is valid, so it must not be reported as a login problem.
    if (rateLimited(msg)) return GhAvailability.RATE_LIMITED
    return GhAvailability.OK
}

internal fun parsePr(path: String, raw: String): WorktreePrDto? {
    val obj = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return null
    val number = obj["number"]?.jsonPrimitive?.intOrNull ?: return null
    val url = obj["url"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() } ?: return null
    val title = obj["title"]?.jsonPrimitive?.content?.trim().orEmpty()
    val draft = obj["isDraft"]?.jsonPrimitive?.booleanOrNull == true
    val state = if (draft) GhState.DRAFT else when (obj["state"]?.jsonPrimitive?.content?.uppercase()) {
        "MERGED" -> GhState.MERGED
        "CLOSED" -> GhState.CLOSED
        else -> GhState.OPEN
    }
    return WorktreePrDto(path, number, state, url, title, parseReview(obj), parseChecks(obj), merge = parseMerge(obj))
}

/**
 * Reads GitHub's `mergeable`. Absent, unrequested, and `UNKNOWN` all mean the same thing: nobody has said
 * the branches conflict. They must not collapse into [GhMerge.CLEAN] — GitHub recomputes mergeability after
 * every push and answers `UNKNOWN` until it finishes, so a missing verdict is a verdict not yet given.
 */
internal fun parseMerge(obj: JsonObject): GhMerge = when (obj["mergeable"]?.jsonPrimitive?.contentOrNull?.uppercase()) {
    "CONFLICTING" -> GhMerge.CONFLICTING
    "MERGEABLE" -> GhMerge.CLEAN
    else -> GhMerge.UNKNOWN
}

/**
 * Reads GitHub's `reviewDecision`. Absent when the field was not requested, when the repository asks
 * for no review, or when this `gh` could not answer it — all of which mean "nothing to show".
 */
internal fun parseReview(obj: JsonObject): GhReview {
    return when (obj["reviewDecision"]?.jsonPrimitive?.contentOrNull?.uppercase()) {
        "APPROVED" -> GhReview.APPROVED
        "CHANGES_REQUESTED" -> GhReview.CHANGES_REQUESTED
        "REVIEW_REQUIRED" -> GhReview.PENDING
        else -> GhReview.NONE
    }
}

/**
 * Rolls GitHub's `statusCheckRollup` up into counts and one verdict.
 *
 * A rollup entry is either a check run (`conclusion`, still empty while it runs, plus `status`) or a
 * legacy commit status (`state`), so the verdict is read from whichever the entry carries. Skipped
 * checks are excluded from [GhChecksDto.total] because GitHub does not count them either, and a single
 * failure outranks anything still running: a red build stays red however many jobs are queued behind it.
 */
internal fun parseChecks(obj: JsonObject): GhChecksDto {
    val items = obj["statusCheckRollup"] as? JsonArray ?: return GhChecksDto()
    var total = 0
    var passed = 0
    var failed = 0
    var pending = 0
    for (item in items) {
        val entry = item as? JsonObject ?: continue
        val raw = entry["conclusion"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
            ?: entry["state"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
            ?: entry["status"]?.jsonPrimitive?.contentOrNull
        when (checkState(raw)) {
            CheckState.SKIPPED -> continue
            CheckState.PASSED -> passed++
            CheckState.FAILED -> failed++
            CheckState.PENDING -> pending++
        }
        total++
    }
    val state = when {
        total == 0 -> GhChecks.NONE
        failed > 0 -> GhChecks.FAILED
        pending > 0 -> GhChecks.PENDING
        else -> GhChecks.PASSED
    }
    return GhChecksDto(state, total, passed, failed, pending)
}

/**
 * Reads the pull request's GraphQL node id out of a `gh pr view --json` payload, or an empty string when
 * this `gh` did not answer one. The id is what addresses the review-thread query, which has no
 * `--json` field of its own.
 */
internal fun parsePrNodeId(raw: String): String {
    val obj = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return ""
    return obj["id"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
}

/**
 * Counts the review conversations in a `reviewThreads` GraphQL response.
 *
 * A thread with no `isResolved` at all counts as unresolved: the flag is only absent when GitHub omitted
 * it, and an omission is not evidence that someone resolved the thread. [GhCommentsDto.total] prefers
 * `totalCount` over the node count so it stays honest past the query's 100-thread page, even though the
 * unresolved figure cannot.
 */
internal fun parseThreads(raw: String): GhCommentsDto {
    val root = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return GhCommentsDto()
    val data = root["data"] as? JsonObject ?: return GhCommentsDto()
    val threads = (data["node"] as? JsonObject)?.get("reviewThreads") as? JsonObject ?: return GhCommentsDto()
    val items = threads["nodes"] as? JsonArray ?: JsonArray(emptyList())
    val unresolved = items.count { (it as? JsonObject)?.get("isResolved")?.jsonPrimitive?.booleanOrNull != true }
    val total = threads["totalCount"]?.jsonPrimitive?.intOrNull ?: items.size
    return GhCommentsDto(total = total, unresolved = unresolved)
}

/** One rollup entry's verdict. [SKIPPED] is tracked only so it can be left out of the totals. */
internal enum class CheckState { PASSED, FAILED, PENDING, SKIPPED }

/**
 * Maps one rollup entry's conclusion, commit-status state, or run status to a verdict. An unknown or
 * missing value counts as pending: a check nobody recognises has not reported success, and calling it
 * a failure would paint rows red on GitHub's next new status name.
 */
internal fun checkState(raw: String?): CheckState = when (raw?.uppercase()) {
    "SUCCESS", "NEUTRAL" -> CheckState.PASSED
    "FAILURE", "ERROR", "ACTION_REQUIRED", "CANCELLED", "TIMED_OUT", "STALE", "STARTUP_FAILURE" -> CheckState.FAILED
    "SKIPPED" -> CheckState.SKIPPED
    else -> CheckState.PENDING
}

/** Head of a pull request being imported. */
internal data class PrHead(val ref: String = "", val cross: Boolean = false, val owner: String = "")

/** Reads the head branch and its repository out of a `gh pr view --json` payload. */
internal fun parsePrHead(raw: String): PrHead {
    val obj = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return PrHead()
    val ref = obj["headRefName"]?.jsonPrimitive?.content?.trim().orEmpty()
    val cross = obj["isCrossRepository"]?.jsonPrimitive?.booleanOrNull == true
    val owner = (obj["headRepositoryOwner"] as? JsonObject)?.get("login")?.jsonPrimitive?.content?.trim().orEmpty()
    return PrHead(ref, cross, owner)
}

/**
 * Local branch name for an imported PR. Fork PRs are prefixed with their owner so two PRs sharing a
 * head branch name — `patch-1` is common — can be imported side by side.
 */
internal fun prBranchName(head: PrHead, number: Int): String {
    if (head.ref.isBlank()) return "pr-$number"
    val owner = head.owner.lowercase()
    return if (head.cross && owner.isNotEmpty()) "$owner/${head.ref}" else head.ref
}

/**
 * Git's ref directory/file conflict: a branch deleted upstream leaves a stale remote-tracking ref
 * that occupies the path a nested head needs (`origin/docs/auto-sync` vs
 * `origin/docs/auto-sync/jetbrains`).
 *
 * Two forms are matched because git does not always print both. The detail line names the blocking
 * ref, in either direction:
 *   'refs/remotes/origin/a' exists; cannot create 'refs/remotes/origin/a/b'
 *   cannot lock ref 'refs/remotes/origin/a': 'refs/remotes/origin/a/b' exists; cannot create 'refs/remotes/origin/a'
 * Some builds emit only the summary `fetch` writes for this specific failure — the one naming
 * `git remote prune` as the fix. Matching the detail line alone made the recovery depend on the git
 * build: it is absent on the Linux CI image, where the fetch reported nothing but that summary.
 */
internal fun refConflict(out: CmdOut): Boolean =
    out.stderr.contains("exists; cannot create") || out.stderr.contains("old, conflicting branches")

/**
 * Fetches the PR head into [branch] and records which PR it belongs to, mirroring `gh pr checkout`:
 * a same-repo PR gets an ordinary upstream (so `git push`/`git pull` work in the imported worktree),
 * while a fork PR is tracked through `refs/pull/<number>/head`, which `gh` resolves back to the PR
 * by number. [run] executes git in the repository. Returns the failing command, or null on success.
 */
internal fun fetchPrBranch(run: (List<String>) -> CmdOut, number: Int, head: PrHead, branch: String): CmdOut? {
    // Git names its own fix for a stale remote-tracking ref blocking a fetch (`git remote prune
    // origin`); take it once rather than reporting a wall of git output. This prunes every stale
    // ref under origin, not just the blocking one — acceptable, since "stale" already means gone
    // upstream, and it only runs after a confirmed conflict.
    val fetch = fun(args: List<String>): CmdOut {
        val first = run(args)
        if (first.ok || !refConflict(first)) return first
        run(listOf("remote", "prune", "origin"))
        return run(args)
    }
    val pull = "refs/pull/$number/head"
    // A fork head lives in a repository we may have no remote for. The pull ref reaches it without
    // adding one, and '+' force-updates a stale branch left by an earlier import attempt.
    if (head.cross || head.ref.isBlank()) {
        val result = fetch(listOf("fetch", "origin", "+$pull:$branch"))
        if (!result.ok) return result
        recordPrBranch(run, branch, pull)
        return null
    }
    val tracking = "refs/remotes/origin/${head.ref}"
    val direct = fetch(listOf("fetch", "origin", "+refs/heads/${head.ref}:$tracking"))
    if (!direct.ok) {
        // The head branch is gone — merged PR, or the author deleted it — but the pull ref survives.
        val fallback = fetch(listOf("fetch", "origin", "+$pull:$tracking"))
        if (!fallback.ok) return fallback
    }
    val point = run(listOf("branch", "--force", branch, tracking))
    if (!point.ok) return point
    recordPrBranch(run, branch, if (direct.ok) "refs/heads/${head.ref}" else pull)
    return null
}

/**
 * Records the branch's remote and merge ref. This is what lets a PR be recognised later without
 * guessing from the branch name, so a failure only degrades PR detection to slower lookups and must
 * never fail the import.
 */
private fun recordPrBranch(run: (List<String>) -> CmdOut, branch: String, merge: String) {
    listOf(
        listOf("config", "branch.$branch.remote", "origin"),
        listOf("config", "branch.$branch.merge", merge),
    ).forEach { args ->
        val res = run(args)
        if (!res.ok) {
            KiloWorktreeRpcApiImpl.LOG.warn("pr import config failed: args=$args exit=${res.exit} stderr=${res.stderr.trim()}")
        }
    }
}

private val json = Json { prettyPrint = true; ignoreUnknownKeys = true }
private val codec = MapSerializer(String.serializer(), String.serializer())
private const val WORKTREE_NAMES_FILE = "jetbrains.json"

@Serializable
private data class WorktreeNamesFile(
    val names: Map<String, String> = emptyMap(),
    val worktreeOrder: List<String> = emptyList(),
    val sessionList: Map<String, Boolean> = emptyMap(),
)

internal data class WorktreeState(
    val names: Map<String, String> = emptyMap(),
    val worktreeOrder: List<String> = emptyList(),
    val sessionList: Map<String, Boolean> = emptyMap(),
) {
    /**
     * Drops state for worktrees git no longer reports. Names and order cover linked worktrees only
     * ([paths]), while the session list is also kept for the main working tree, which has a worktree
     * editor of its own — hence the wider [live] set.
     */
    fun reconcile(paths: List<String>, live: List<String>): WorktreeState {
        val set = paths.toSet()
        val all = live.toSet()
        val order = (worktreeOrder.filter { it in set } + paths.filter { it !in worktreeOrder }).distinct()
        val next = names.filterKeys { it in set }
        val visible = sessionList.filterKeys { it in all }
        return WorktreeState(next, order, visible)
    }
}

/** Parse `git worktree list --porcelain`. First entry is the main working tree. */
internal fun parseWorktreeList(raw: String): List<WorktreeDto> {
    val out = mutableListOf<WorktreeDto>()
    var path: String? = null
    var branch = "(detached)"
    var locked = false
    var lockReason: String? = null
    var prunable = false
    var first = true
    fun flush() {
        val p = path ?: return
        val name = p.substringAfterLast('/').ifBlank { p }
        out.add(WorktreeDto(p, name, branch, p, main = first, locked = locked, lockReason = lockReason, prunable = prunable))
        first = false
        path = null
        branch = "(detached)"
        locked = false
        lockReason = null
        prunable = false
    }
    for (line in raw.lines()) {
        when {
            line.startsWith("worktree ") -> { flush(); path = line.removePrefix("worktree ").trim() }
            line.startsWith("branch ") -> branch = line.removePrefix("branch ").trim().removePrefix("refs/heads/")
            line == "locked" || line.startsWith("locked ") -> {
                locked = true
                lockReason = line.removePrefix("locked").trim().takeIf { it.isNotEmpty() }
            }
            line == "prunable" || line.startsWith("prunable ") -> prunable = true
            line.isBlank() -> flush()
        }
    }
    flush()
    return out
}

internal fun managedWorktrees(items: List<WorktreeDto>): List<WorktreeDto> {
    val main = items.firstOrNull { it.main } ?: return emptyList()
    val root = Path.of(main.path).normalize()
    val storage = root.resolve(".kilo").resolve("worktrees").normalize()
    return items.filter { item ->
        if (item.main) return@filter true
        if (item.prunable) return@filter false
        val path = Path.of(item.path).normalize()
        // A directory git still lists but whose name carries the delete-staging prefix is a
        // `WorktreeTrash` sibling mid-reap, not a worktree: it must never be presented or acted on
        // as one, however briefly git's own metadata still names it.
        if (path.fileName?.toString()?.startsWith(WorktreeTrash.PREFIX) == true) return@filter false
        path.parent == storage
    }
}

/**
 * Kilo-managed worktrees under `.kilo/worktrees/` whose checkout is gone. This is the only reason
 * [KiloWorktreeRpcApiImpl.sync] runs a prune, so a stale worktree the user keeps somewhere else is
 * never a reason for the plugin to touch git's administrative files on a polling loop.
 *
 * [trash] excludes a worktree already being removed through [WorktreeTrash]: it is about to become
 * stale by design (the removal renamed its directory away and will prune it itself), and letting a
 * concurrent poll's prune race that in-flight removal is pure risk for no benefit.
 */
internal fun staleWorktrees(items: List<WorktreeDto>, trash: WorktreeTrash? = null): List<WorktreeDto> {
    val main = items.firstOrNull { it.main } ?: return emptyList()
    val storage = Path.of(main.path).normalize().resolve(".kilo").resolve("worktrees").normalize()
    return items.filter { item ->
        if (item.main) return@filter false
        if (Path.of(item.path).normalize().parent != storage) return@filter false
        if (trash?.doomed(item.path) == true) return@filter false
        item.prunable || !Files.isDirectory(Path.of(item.path))
    }
}

/**
 * Worktrees eligible for a PR lookup. The main working tree is included — it can sit on a PR branch
 * just like a linked worktree — while detached heads have no branch to resolve and prunable entries
 * have no checkout left.
 */
internal fun prTargets(items: List<WorktreeDto>, excluded: Set<String> = emptySet()): List<WorktreeDto> {
    return items.filter {
        !it.prunable && it.branch != "(detached)" && Path.of(it.path).normalize().toString() !in excluded
    }
}

/** Normalizes caller-supplied worktree paths to match the paths reported by git. */
internal fun prPaths(paths: List<String>): Set<String> =
    paths.mapTo(HashSet()) { Path.of(it).normalize().toString() }

/**
 * The freshness ceiling one worktree's lookup runs under: nothing cached at all for a path the
 * caller named, and whatever the caller allowed for the rest. Keeping this per path is the whole
 * point of naming them — a repository with a dozen worktrees would otherwise re-run every
 * PR-less checkout's full `gh` ladder to notice a pull request on one of them.
 */
internal fun prAge(path: String, fresh: Set<String>, maxAge: Long?): Long? {
    if (fresh.isEmpty()) return maxAge
    return if (Path.of(path).normalize().toString() in fresh) 0 else maxAge
}

/** Branch checked out in the main working tree, or null when it is missing or detached. */
internal fun baseBranch(items: List<WorktreeDto>): String? {
    return items.firstOrNull { it.main }?.branch?.takeIf { it.isNotBlank() && it != "(detached)" }
}

internal fun overlayWorktreeNames(items: List<WorktreeDto>, names: Map<String, String>): List<WorktreeDto> {
    if (names.isEmpty()) return items
    return items.map { item ->
        val name = names[item.path]?.trim()
        if (item.main || name.isNullOrEmpty()) item else item.copy(name = name)
    }
}

internal fun orderWorktrees(items: List<WorktreeDto>, order: List<String>): List<WorktreeDto> {
    if (order.isEmpty()) return items
    val rank = order.withIndex().associate { it.value to it.index }
    val main = items.filter { it.main }
    val extra = items.filter { !it.main }
        .sortedWith(compareBy<WorktreeDto> { rank[it.path] ?: Int.MAX_VALUE }.thenBy { it.path })
    return main + extra
}

internal fun readWorktreeNames(file: Path): Map<String, String> {
    return readWorktreeState(file).names
}

internal fun readWorktreeState(file: Path): WorktreeState {
    if (!Files.exists(file)) return WorktreeState()
    return try {
        val raw = Files.readString(file)
        val element = json.parseToJsonElement(raw)
        if (element is JsonObject && ("names" in element || "worktreeOrder" in element || "sessionList" in element)) {
            val data = json.decodeFromJsonElement<WorktreeNamesFile>(element)
            return WorktreeState(
                data.names.filterValues { it.isNotBlank() },
                data.worktreeOrder.filter { it.isNotBlank() },
                data.sessionList.filterKeys { it.isNotBlank() },
            )
        }
        val names = json.decodeFromJsonElement(codec, element).filterValues { it.isNotBlank() }
        WorktreeState(names, names.keys.toList())
    } catch (e: Exception) {
        KiloWorktreeRpcApiImpl.LOG.warn("worktree names read failed: file=$file message=${e.message}", e)
        WorktreeState()
    }
}

internal fun writeWorktreeNames(file: Path, names: Map<String, String>) {
    val state = readWorktreeState(file)
    writeWorktreeState(file, state.copy(names = names))
}

internal fun writeWorktreeState(file: Path, state: WorktreeState) {
    Files.createDirectories(file.parent)
    val data = WorktreeNamesFile(
        names = state.names.filterValues { it.isNotBlank() },
        worktreeOrder = state.worktreeOrder.filter { it.isNotBlank() }.distinct(),
        sessionList = state.sessionList.filterKeys { it.isNotBlank() },
    )
    val tmp = Files.createTempFile(file.parent, ".worktree-names", ".tmp")
    try {
        Files.writeString(tmp, json.encodeToString(WorktreeNamesFile.serializer(), data))
        try {
            Files.move(tmp, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } catch (_: Exception) {
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING)
        }
    } finally {
        Files.deleteIfExists(tmp)
    }
}

private fun syncWorktreeState(file: Path, paths: List<String>, live: List<String>): WorktreeState {
    val state = readWorktreeState(file)
    val next = state.reconcile(paths, live)
    if (next == state) return next
    try {
        writeWorktreeState(file, next)
    } catch (e: Exception) {
        KiloWorktreeRpcApiImpl.LOG.warn("worktree state sync failed: file=$file message=${e.message}", e)
    }
    return next
}

private fun prependWorktreeOrder(file: Path, path: String, paths: List<String>) {
    val state = readWorktreeState(file)
    val set = paths.toSet()
    val rest = state.worktreeOrder.filter { it in set && !samePath(it, path) } +
        paths.filter { it !in state.worktreeOrder && !samePath(it, path) }
    writeWorktreeState(file, state.copy(worktreeOrder = (listOf(path) + rest).distinct()))
}

private fun removeWorktreeState(file: Path, path: String) {
    val state = readWorktreeState(file)
    val names = state.names.filterKeys { !samePath(it, path) }
    val order = state.worktreeOrder.filter { !samePath(it, path) }
    val visible = state.sessionList.filterKeys { !samePath(it, path) }
    if (names == state.names && order == state.worktreeOrder && visible == state.sessionList) return
    writeWorktreeState(file, state.copy(names = names, worktreeOrder = order, sessionList = visible))
}

private fun worktreePaths(items: List<WorktreeDto>): List<String> {
    return items.filter { !it.main }.map { it.path }
}

private fun livePaths(items: List<WorktreeDto>): List<String> {
    return items.map { it.path }
}

private fun worktreeNameStore(items: List<WorktreeDto>): Path? {
    val main = items.firstOrNull { it.main } ?: return null
    return Path.of(main.path).normalize().resolve(".kilo").resolve(WORKTREE_NAMES_FILE)
}

private fun samePath(a: String, b: String): Boolean {
    return realPath(a) == realPath(b)
}

private fun realPath(path: String): Path {
    val file = Path.of(path).normalize()
    return if (Files.exists(file)) file.toRealPath() else file
}
