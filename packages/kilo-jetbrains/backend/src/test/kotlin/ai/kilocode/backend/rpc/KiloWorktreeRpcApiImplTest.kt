package ai.kilocode.backend.rpc

import ai.kilocode.backend.diff.GIT_PROBE_TIMEOUT_MS
import ai.kilocode.backend.diff.GIT_PRUNE_TIMEOUT_MS
import ai.kilocode.backend.diff.GIT_READ_TIMEOUT_MS
import ai.kilocode.backend.diff.GIT_WRITE_TIMEOUT_MS
import ai.kilocode.backend.diff.failure
import ai.kilocode.backend.diff.gitBudget
import ai.kilocode.backend.worktree.WorktreeTrash
import ai.kilocode.rpc.foreignPr
import ai.kilocode.rpc.parsePrUrl
import ai.kilocode.rpc.parseRepoSlug
import ai.kilocode.rpc.dto.CreateWorktreeRequestDto
import ai.kilocode.rpc.dto.GhAvailability
import ai.kilocode.rpc.dto.GhChecks
import ai.kilocode.rpc.dto.GhChecksDto
import ai.kilocode.rpc.dto.GhCommentsDto
import ai.kilocode.rpc.dto.GhMerge
import ai.kilocode.rpc.dto.GhReview
import ai.kilocode.rpc.dto.GhState
import ai.kilocode.rpc.dto.MoveStage
import ai.kilocode.rpc.dto.WorktreeDirtyDto
import ai.kilocode.rpc.dto.WorktreeDto
import ai.kilocode.rpc.dto.orphans.OrphanKind
import ai.kilocode.rpc.dto.orphans.OrphanRemoveResultDto
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.execution.process.CapturingProcessHandler
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.util.SystemInfo
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import org.junit.jupiter.api.Assumptions.assumeFalse
import org.junit.jupiter.api.Assumptions.assumeTrue
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class KiloWorktreeRpcApiImplTest {
    private val repo: Path = Files.createTempDirectory("kilo-worktree")
    private val remote: Path = Files.createTempDirectory("kilo-origin")
    private val api = KiloWorktreeRpcApiImpl()

    @AfterTest
    fun tearDown() {
        delete(repo)
        delete(remote)
    }

    @Test
    fun `open returns false when the directory does not exist`() = runBlocking {
        assertFalse(api.open(repo.resolve("missing").toString()))
    }

    @Test
    fun `ghStatus does not report git missing for a removed directory`() = runBlocking {
        assertEquals(GhAvailability.OK, api.ghStatus(repo.resolve("missing").toString()))
    }

    @Test
    fun `prStatus does not report git missing for a removed directory`() = runBlocking {
        assertEquals(GhAvailability.OK, api.prStatus(repo.resolve("missing").toString()).availability)
    }

    @Test
    fun `git budgets separate cheap metadata from content reads`() {
        // One 30s budget for everything let a wedged `git --version` hold a poll slot as long as a
        // diff of a huge worktree legitimately needs.
        assertEquals(GIT_PROBE_TIMEOUT_MS, gitBudget(listOf("--version")))
        assertEquals(GIT_PROBE_TIMEOUT_MS, gitBudget(listOf("rev-parse", "HEAD")))
        assertEquals(GIT_PROBE_TIMEOUT_MS, gitBudget(listOf("worktree", "list", "--porcelain")))
        assertEquals(GIT_READ_TIMEOUT_MS, gitBudget(listOf("diff", "--numstat")))
        assertEquals(GIT_READ_TIMEOUT_MS, gitBudget(listOf("show", "HEAD:file")))
        // A status scans the working tree, so its cost follows the checkout, not `.git`. On the probe
        // budget a large or cold worktree reported unavailable for a measurement that would have
        // succeeded — the failure these budgets exist to report, caused by the budget itself.
        assertEquals(GIT_READ_TIMEOUT_MS, gitBudget(listOf("status", "--porcelain=v2")))
        assertTrue(GIT_PROBE_TIMEOUT_MS < GIT_READ_TIMEOUT_MS)
    }

    @Test
    fun `the prune a poll runs is budgeted as metadata, not as a write`() {
        // This prune is the one command a poll runs while holding the repository's mutation lock, so
        // its budget is also the longest a user-initiated create or remove can be made to wait. A
        // prune rewrites `$GIT_DIR/worktrees` bookkeeping and nothing else, so it belongs with the
        // metadata probes rather than with `worktree add` and `fetch`.
        assertEquals(GIT_PROBE_TIMEOUT_MS, GIT_PRUNE_TIMEOUT_MS)
        assertTrue(GIT_PRUNE_TIMEOUT_MS < GIT_WRITE_TIMEOUT_MS)
    }

    @Test
    fun `a failed command says whether it timed out`() {
        // `Git comparison failed (exit=-1):` with empty stderr is what a timeout used to look like.
        val timedOut = CmdOut(-1, "", "", timeout = true).failure()
        assertTrue(timedOut.contains("timed out"), "a timeout must say so: $timedOut")
        assertFalse(timedOut.contains("exit=-1"), "an unexplained exit code is not a reason: $timedOut")

        val failed = CmdOut(128, "", "fatal: not a git repository").failure()
        assertTrue(failed.contains("exit=128"), failed)
        assertTrue(failed.contains("not a git repository"), failed)

        // An empty stderr still has to read as something.
        assertTrue(CmdOut(1, "", "").failure().contains("no stderr output"))
    }

    @Test
    fun `gh classification separates a timeout from a healthy gh`() {
        // Reported as OK, a timeout reset the probe's failure counter and defeated its own backoff.
        assertEquals(GhAvailability.TIMEOUT, classifyGhError(CmdOut(-1, "", "", timeout = true)))
        assertEquals(GhAvailability.OK, classifyGhError(CmdOut(1, "", "no pull requests found")))
        assertEquals(GhAvailability.MISSING, classifyGhError(CmdOut(-1, "", "Cannot run program \"gh\"")))
        assertEquals(GhAvailability.UNAUTH, classifyGhError(CmdOut(1, "", "gh auth login required")))
    }

    @Test
    fun `a timed-out PR list is kept only long enough to spare the other pollers a fan-out`() {
        // A fan-out that timed out learned nothing about these pull requests. Served for the full
        // PR_TTL it republished one `gh` overrun as a fresh verdict long after gh recovered, which is
        // what made the banner come back on its own with no gh process involved.
        val timeout = api.prTtl(GhAvailability.TIMEOUT)
        assertTrue(timeout < api.prTtl(GhAvailability.OK), "a non-answer must not outlive an answer: $timeout")

        // Every other verdict is an answer and keeps the ordinary lifetime — including the ones that
        // also mean "no pull requests", so a genuine auth problem is not re-probed per poll.
        for (value in GhAvailability.entries.filter { it != GhAvailability.TIMEOUT }) {
            assertEquals(api.prTtl(GhAvailability.OK), api.prTtl(value), "unexpected short TTL for $value")
        }

        // Not zero, and the reason is the other attached projects: they all poll the same root, so a
        // spent entry is what stops each of them paying its own fan-out the moment one of them times
        // out. It only has to outlive that burst, never reach the next poll — so it is a small fraction
        // of the ordinary lifetime rather than merely shorter than it.
        assertTrue(timeout > 0, "a dropped entry lets every other poller re-run the fan-out")
        assertTrue(timeout * 4 <= api.prTtl(GhAvailability.OK), "not short enough to be a burst absorber: $timeout")
    }

    @Test
    fun `list reports leftover directories under the worktrees folder without removing them`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        val leftover = repo.resolve(".kilo").resolve("worktrees").resolve("leftover")
        Files.createDirectories(leftover.resolve(".kilo-dev"))

        val listed = api.list(repo.toString())

        // Orphan paths are resolved the way git reports worktree paths (realpath), so they compare
        // equal to the other DTOs' paths on a symlinked temp dir.
        assertEquals(listOf(leftover.toRealPath().toString()), listed.orphans.map { it.path })
        assertEquals(listOf(OrphanKind.LEFTOVER), listed.orphans.map { it.kind }, "a plain directory is a leftover, not a broken checkout")
        assertTrue(listed.worktrees.any { it.path == created.path }, "a live worktree is not an orphan")
        // Reported, never deleted: a leftover directory can hold files that exist nowhere else.
        assertTrue(Files.isDirectory(leftover.resolve(".kilo-dev")))
    }

    @Test
    fun `list classifies an orphan that still holds a git checkout as broken`() = runBlocking {
        initRepo()
        val broken = repo.resolve(".kilo").resolve("worktrees").resolve("broken")
        Files.createDirectories(broken)
        // A plain file named `.git` is what a linked worktree checkout actually has (it points back
        // at the shared `.git` dir) — a directory named `.git` is the primary repo's own shape. Either
        // is enough to call the leftover "still holds a checkout".
        Files.writeString(broken.resolve(".git"), "gitdir: /nowhere\n")

        val listed = api.list(repo.toString())

        assertEquals(listOf(broken.toRealPath().toString()), listed.orphans.map { it.path })
        assertEquals(listOf(OrphanKind.BROKEN), listed.orphans.map { it.kind })
    }

    @Test
    fun `orphanSizes sums regular file sizes and never follows symlinks`() = runBlocking {
        initRepo()
        val orphan = repo.resolve(".kilo").resolve("worktrees").resolve("leftover")
        Files.createDirectories(orphan)
        Files.write(orphan.resolve("a.bin"), ByteArray(10))
        Files.write(orphan.resolve("b.bin"), ByteArray(20))
        val target = Files.createTempDirectory("kilo-orphan-symlink-target")
        Files.write(target.resolve("outside.bin"), ByteArray(1_000))
        runCatching { Files.createSymbolicLink(orphan.resolve("link"), target) }
        try {
            val sizes = api.orphanSizes(repo.toString(), listOf(orphan.toString()))
            assertEquals(30L, sizes[orphan.toString()], "size must exclude the symlinked tree entirely")
        } finally {
            delete(target)
        }
    }

    @Test
    fun `orphanSizes omits a path that fails to walk instead of failing the batch`() = runBlocking {
        initRepo()
        val ok = repo.resolve(".kilo").resolve("worktrees").resolve("leftover")
        Files.createDirectories(ok)
        Files.write(ok.resolve("a.bin"), ByteArray(5))
        val missing = repo.resolve(".kilo").resolve("worktrees").resolve("does-not-exist")

        val sizes = api.orphanSizes(repo.toString(), listOf(ok.toString(), missing.toString()))

        assertEquals(5L, sizes[ok.toString()])
        assertFalse(sizes.containsKey(missing.toString()), "a path that could not be measured must be omitted, not zero")
    }

    @Test
    fun `removeOrphans deletes a validated leftover directory`() = runBlocking {
        initRepo()
        val orphan = repo.resolve(".kilo").resolve("worktrees").resolve("leftover")
        Files.createDirectories(orphan.resolve("nested"))
        Files.writeString(orphan.resolve("nested").resolve("file.txt"), "hi")
        val real = orphan.toRealPath().toString()

        val result = api.removeOrphans(repo.toString(), listOf(real))

        assertEquals(listOf(OrphanRemoveResultDto(real, ok = true)), result.results)
        assertFalse(Files.exists(orphan), "the trash-unavailable fallback must delete synchronously, not defer")
        assertTrue(api.list(repo.toString()).orphans.isEmpty())
    }

    @Test
    fun `removeOrphans refuses a path outside managed storage`() = runBlocking {
        initRepo()
        val outside = repo.resolve("outside")
        Files.createDirectories(outside)

        val result = api.removeOrphans(repo.toString(), listOf(outside.toString()))

        val entry = result.results.single()
        assertFalse(entry.ok)
        assertTrue(entry.error?.contains("Refusing") == true, entry.error)
        assertTrue(Files.isDirectory(outside), "unmanaged directory must not be touched")
    }

    @Test
    fun `removeOrphans refuses a path that is actually a registered worktree`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)

        val result = api.removeOrphans(repo.toString(), listOf(created.path))

        val entry = result.results.single()
        assertFalse(entry.ok)
        assertTrue(entry.error?.contains("managed worktree") == true, entry.error)
        assertTrue(Files.isDirectory(Path.of(created.path)), "a live managed worktree must not be touched")
    }

    @Test
    fun `removeOrphans rejects a stale selection that is no longer an orphan`() = runBlocking {
        initRepo()
        val orphan = repo.resolve(".kilo").resolve("worktrees").resolve("leftover")
        Files.createDirectories(orphan)
        val real = orphan.toRealPath().toString()
        // Someone else already cleaned it up between the dialog's scan and this call.
        delete(orphan)

        val result = api.removeOrphans(repo.toString(), listOf(real))

        val entry = result.results.single()
        assertFalse(entry.ok)
        assertTrue(entry.error?.contains("No longer an orphan") == true, entry.error)
    }

    @Test
    fun `removeOrphans reports independent results per path`() = runBlocking {
        initRepo()
        val ok = repo.resolve(".kilo").resolve("worktrees").resolve("leftover")
        Files.createDirectories(ok)
        val okReal = ok.toRealPath().toString()
        val outside = repo.resolve("outside")
        Files.createDirectories(outside)

        val result = api.removeOrphans(repo.toString(), listOf(okReal, outside.toString()))

        assertEquals(2, result.results.size)
        assertTrue(result.results.first { it.path == okReal }.ok)
        assertFalse(result.results.first { it.path == outside.toString() }.ok)
        assertFalse(Files.exists(ok))
        assertTrue(Files.isDirectory(outside))
    }

    @Test
    fun `list and the polls agree on which worktrees exist`() = runBlocking {
        initRepo()
        val kept = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("kept")).worktree)
        val removed = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("gone")).worktree)
        delete(Path.of(removed.path))

        // list() used to reconcile differently from the stats/dirty polls, so a row could exist that
        // nothing would ever report status for.
        val listed = api.list(repo.toString()).worktrees.map { it.path }.toSet()
        val dirty = api.dirty(repo.toString()).items.map { it.path }.toSet()

        assertTrue(listed.contains(kept.path))
        assertFalse(listed.contains(removed.path), "a directory that is gone must not be listed")
        assertEquals(listed, dirty, "rows and polled paths must not disagree")
    }

    @Test
    fun `a cache entry is usable only within both the ttl and the caller ceiling`() {
        assertTrue(usable(time = 0, now = 89_999, ttl = 90_000, maxAge = null))
        assertFalse(usable(time = 0, now = 90_000, ttl = 90_000, maxAge = null))

        // A ceiling tightens: an entry the TTL alone would have served can be rejected, which is the
        // only way a caller returning to the IDE can get past a cache filled before it left.
        assertTrue(usable(time = 0, now = 9_999, ttl = 90_000, maxAge = 10_000))
        assertFalse(usable(time = 0, now = 10_000, ttl = 90_000, maxAge = 10_000))

        // ...and never extends, so no caller can pin stale data beyond the TTL.
        assertFalse(usable(time = 0, now = 120_000, ttl = 90_000, maxAge = Long.MAX_VALUE))

        // Zero forces the work to run, and a negative value is clamped to that rather than inverting
        // the comparison into "always fresh".
        assertFalse(usable(time = 0, now = 0, ttl = 90_000, maxAge = 0))
        assertFalse(usable(time = 0, now = 0, ttl = 90_000, maxAge = -1))
    }

    @Test
    fun `a named worktree resolves its pull request against nothing cached`() {
        val fresh = prPaths(listOf("/repo/.kilo/worktrees/feature-x/"))

        // The caller named this one because an agent just stopped in it, so no cached answer about it
        // can have accounted for whatever that agent did.
        assertEquals(0, prAge("/repo/.kilo/worktrees/feature-x", fresh, maxAge = null))
        // A trailing separator, a `.` segment, or a `..` on the way in still names the same checkout.
        assertEquals(0, prAge("/repo/.kilo/worktrees/./feature-x", fresh, maxAge = null))
        assertEquals(0, prAge("/repo/.kilo/worktrees/other/../feature-x", fresh, maxAge = null))

        // Every other row keeps the caller's own ceiling. Spending the fan-out on all of them is what
        // naming paths exists to avoid: one row's news is not news about the rest of the repository.
        assertEquals(90_000, prAge("/repo/.kilo/worktrees/other", fresh, maxAge = 90_000))
        assertNull(prAge("/repo/.kilo/worktrees/other", fresh, maxAge = null))
        assertNull(prAge("/repo/.kilo/worktrees/feature-x", emptySet(), maxAge = null))
    }

    @Test
    fun `reason reports a timeout instead of falling through to the fallback text`() {
        assertEquals("timed out", api.reason(CmdOut(-1, "", "", timeout = true), "git worktree remove failed"))
        assertEquals("boom", api.reason(CmdOut(1, "", "boom"), "git worktree remove failed"))
        assertEquals("git worktree remove failed", api.reason(CmdOut(1, "", ""), "git worktree remove failed"))
    }

    @Test
    fun `fetchReason turns known git failures into actionable text instead of raw stderr`() {
        val timeout = CmdOut(-1, "", "", timeout = true)
        assertTrue(api.fetchReason(timeout, "feature/x").contains("timed out"))

        val conflict = CmdOut(
            1,
            "",
            "error: 'refs/remotes/origin/docs/auto-sync' exists; cannot create 'refs/remotes/origin/docs/auto-sync/jetbrains'",
        )
        val conflictText = api.fetchReason(conflict, "docs/auto-sync/jetbrains")
        assertTrue(conflictText.contains("docs/auto-sync"), conflictText)
        assertTrue(conflictText.contains("docs/auto-sync/jetbrains"), conflictText)
        assertFalse(conflictText.contains("refs/remotes"), "should read as a branch name, not a raw ref path")

        val missing = CmdOut(1, "", "fatal: couldn't find remote ref refs/pull/7/head")
        assertTrue(api.fetchReason(missing, "feature/x").contains("no longer on the remote"))

        val unknown = CmdOut(1, "", "fatal: something unexpected happened")
        assertTrue(api.fetchReason(unknown, "feature/x").contains("something unexpected happened"))
    }

    @Test
    fun `refConflict matches the summary form some git builds report on its own`() {
        // Verbatim stderr from the Linux CI image, where the fetch printed no "exists; cannot create"
        // detail line at all. Matching only that line made the prune recovery platform-dependent.
        val summaryOnly = CmdOut(
            1,
            "",
            "From /tmp/kilo-origin123\n" +
                " * [new ref]         refs/pull/7/head -> origin/docs/auto-sync/jetbrains\n" +
                "error: some local refs could not be updated; try running\n" +
                " 'git remote prune origin' to remove any old, conflicting branches\n",
        )
        val detail = CmdOut(
            1,
            "",
            "error: 'refs/remotes/origin/docs/auto-sync' exists; cannot create 'refs/remotes/origin/docs/auto-sync/jetbrains'",
        )

        assertTrue(refConflict(summaryOnly), "the prune advice alone identifies the conflict")
        assertTrue(refConflict(detail))
        assertFalse(refConflict(CmdOut(1, "", "fatal: unable to access remote: Could not resolve host")))
    }

    @Test
    fun `fetchReason falls back to unnamed wording when git did not name the blocking ref`() {
        val summaryOnly = CmdOut(1, "", "error: some local refs could not be updated; try running\n 'git remote prune origin' to remove any old, conflicting branches")

        val text = api.fetchReason(summaryOnly, "docs/auto-sync/jetbrains")

        // Naming the imported branch as its own blocker would read as nonsense.
        assertFalse(text.contains("named"), text)
        assertTrue(text.contains("blocks \"docs/auto-sync/jetbrains\""), text)
    }

    @Test
    fun `fetchReason names a blocking local branch without its ref namespace`() {
        // The cross-repo pull-ref fetch and the closing `branch --force` both write refs/heads/, so
        // a conflict there must read as a branch name too, not as the raw ref path.
        val local = CmdOut(
            1,
            "",
            "error: 'refs/heads/alice/feature' exists; cannot create 'refs/heads/alice/feature/login'",
        )

        val text = api.fetchReason(local, "alice/feature/login")

        assertTrue(text.contains("\"alice/feature\""), text)
        assertFalse(text.contains("refs/heads"), text)
    }

    @Test
    fun `cancellation checks in the poll wrappers also cover ProcessCanceledException`() {
        // statsSafe/dirtySafe/prStatus isolate per-worktree failures behind runCatching and rethrow
        // only CancellationException. That is enough to honor IntelliJ's "never swallow a PCE" rule
        // solely because PCE extends java.util.concurrent.CancellationException, which is also what
        // kotlinx.coroutines.CancellationException aliases on the JVM. Locked down here so a platform
        // change that decoupled the two would fail this test instead of silently turning a cancelled
        // progress indicator into a fake empty poll result.
        assertTrue(ProcessCanceledException() is CancellationException)
    }

    @Test
    fun `branch status serves its cache until a caller demands a fresher answer`() = runBlocking {
        initRepo()
        val dir = repo.resolve(".kilo").resolve("worktrees").resolve("cached")
        git(repo, "worktree", "add", "-b", "feature/cached", dir.toString())
        assertEquals("feature/cached", api.branchStatus(dir.toString()).branch)

        git(dir, "checkout", "-b", "feature/moved")

        // The default ceiling accepts the entry written above, so a change made meanwhile is invisible
        // for as long as it lives — the staleness a returning caller has to be able to reject.
        assertEquals("feature/cached", api.branchStatus(dir.toString()).branch)
        assertEquals("feature/moved", api.branchStatus(dir.toString(), maxAge = 0).branch)
    }

    @Test
    fun `branch status keeps serving the cache for a ceiling wider than the entry age`() = runBlocking {
        initRepo()
        val dir = repo.resolve(".kilo").resolve("worktrees").resolve("wide")
        git(repo, "worktree", "add", "-b", "feature/wide", dir.toString())
        assertEquals("feature/wide", api.branchStatus(dir.toString()).branch)

        git(dir, "checkout", "-b", "feature/other")

        // A returning caller passes the length of its absence, not zero: work that happened while it
        // was away is still current, so a ceiling the entry fits inside must reuse it.
        assertEquals("feature/wide", api.branchStatus(dir.toString(), maxAge = 60_000).branch)
    }

    @Test
    fun `branch status skips a missing directory without caching the empty result`() = runBlocking {
        initRepo()
        val dir = repo.resolve(".kilo").resolve("worktrees").resolve("late")
        assertEquals("", api.branchStatus(dir.toString()).branch)

        git(repo, "worktree", "add", "-b", "feature/x", dir.toString())

        assertEquals("feature/x", api.branchStatus(dir.toString()).branch)
    }

    @Test
    fun `ghStatus reports git only when the github integration is off`() = runBlocking {
        initRepo()
        assertEquals(GhAvailability.OK, api.ghStatus(repo.toString(), github = false))
    }

    @Test
    fun `branch status resolves git state without a pull request when the github integration is off`() = runBlocking {
        initRepo()
        val dir = repo.resolve(".kilo").resolve("worktrees").resolve("off")
        git(repo, "worktree", "add", "-b", "feature/off", dir.toString())

        val status = api.branchStatus(dir.toString(), github = false)

        assertEquals("feature/off", status.branch)
        assertTrue(status.worktree)
        assertEquals(GhAvailability.OK, status.availability)
        assertNull(status.pr)
    }

    @Test
    fun `stats syncs away a worktree deleted from disk`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        assertTrue(api.stats(repo.toString()).items.any { it.path == created.path })

        delete(Path.of(created.path))

        assertTrue(api.stats(repo.toString()).items.none { it.path == created.path })
        // The stale entry is pruned from git metadata, so later probes never target the gone directory.
        val listed = output(repo, "worktree", "list", "--porcelain")
        assertFalse(listed.contains(created.path), "stale worktree should be pruned during sync: $listed")
    }

    @Test
    fun `stats leaves a gone worktree outside the kilo storage registered`() = runBlocking {
        initRepo()
        val outside = remote.resolve("elsewhere")
        git(repo, "worktree", "add", "-b", "feature/outside", outside.toString())
        delete(outside)

        // The gone entry is excluded from the probe targets, but pruning someone else's worktree
        // metadata is not the plugin's business, so git's bookkeeping is left untouched.
        assertTrue(api.stats(repo.toString()).items.none { it.path == outside.toString() })
        val listed = output(repo, "worktree", "list", "--porcelain")
        assertTrue(listed.contains(outside.toString()), "unmanaged worktree must not be pruned: $listed")
    }

    @Test
    fun `staleWorktrees only reports gone worktrees inside the kilo storage`() {
        val main = WorktreeDto("/repo", "repo", "main", "/repo", main = true)
        val managed = WorktreeDto(
            "/repo/.kilo/worktrees/gone",
            "gone",
            "feature/gone",
            "/repo/.kilo/worktrees/gone",
            prunable = true,
        )
        val outside = WorktreeDto("/elsewhere/gone", "gone", "feature/other", "/elsewhere/gone", prunable = true)

        assertEquals(listOf(managed.path), staleWorktrees(listOf(main, managed, outside)).map { it.path })
        assertTrue(staleWorktrees(listOf(main, outside)).isEmpty())
    }

    @Test
    fun `badDir detects a missing working directory spawn failure`() {
        assertTrue(badDir("Cannot start a process, the working directory '/tmp/gone' does not exist"))
        assertFalse(badDir("Cannot run program \"git\": error=2, No such file or directory"))
        // git's own message for the same race once the process has already started: the working
        // directory disappeared before git called getcwd(), rather than before it was even spawned.
        assertTrue(badDir("fatal: Unable to read current working directory: No such file or directory"))
        assertFalse(badDir("fatal: index file corrupt"))
        assertFalse(badDir("fatal: not a git repository (or any of the parent directories): .git"))
    }

    @Test
    fun `a poll skips its prune while a mutation holds the repository lock`() {
        // `git worktree prune` rewrites the same `$GIT_DIR/worktrees` bookkeeping create/import/remove
        // are serialised on, and `git worktree add` registers a worktree before its checkout is
        // written — so a poll that pruned mid-add would delete the metadata of a worktree being
        // created. Polls take the lock only when it is free: never waiting behind a mutation budgeted
        // in minutes, never pruning underneath one.
        val mutex = Mutex()
        var ran = 0

        assertEquals(1, exclusive(mutex, "prune", "/repo") { ++ran })
        assertEquals(1, ran, "a free lock must run the block")

        assertTrue(mutex.tryLock(), "the helper must release the lock it took")
        assertNull(exclusive(mutex, "prune", "/repo") { ++ran }, "a held lock must answer null, not wait")
        assertEquals(1, ran, "the block must not run while a mutation holds the lock")
        mutex.unlock()

        assertEquals(2, exclusive(mutex, "prune", "/repo") { ++ran })
    }

    @Test
    fun `a poll still prunes stale metadata once the mutation lock is free`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/prune")).worktree)
        delete(Path.of(created.path))

        // Nothing holds the lock here, so the opportunistic prune must actually happen — the skip is a
        // deferral, not a new permanent behavior.
        assertTrue(api.stats(repo.toString()).items.none { it.path == created.path })
        val listed = output(repo, "worktree", "list", "--porcelain")
        assertFalse(listed.contains(created.path), "a poll with a free lock should prune: $listed")
    }

    @Test
    fun `checkReappearance re-stages and reaps once when the original path came back`() = runBlocking {
        val scope = CoroutineScope(Dispatchers.Default + SupervisorJob())
        val trash = WorktreeTrash(scope)
        val trashApi = KiloWorktreeRpcApiImpl(trash)
        try {
            val dir = repo.resolve("reappeared")
            Files.createDirectories(dir)
            // Simulate a reap that already settled (the sibling from the original stage is long gone)
            // while something recreated the original path afterward — the exact race the guard exists
            // to catch, made deterministic instead of racing a real background reap.
            val temp = assertNotNull(trash.stage(dir))
            trash.reap(temp)
            trash.drain()
            Files.createDirectories(dir)

            trashApi.checkReappearance(dir.toString(), temp)
            trash.drain()

            assertFalse(Files.exists(dir), "a path that reappeared after reap must be staged and reaped once more")
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `checkReappearance does nothing when the original path did not come back`() = runBlocking {
        val scope = CoroutineScope(Dispatchers.Default + SupervisorJob())
        val trash = WorktreeTrash(scope)
        val trashApi = KiloWorktreeRpcApiImpl(trash)
        try {
            val dir = repo.resolve("gone-for-good")
            Files.createDirectories(dir)
            val temp = assertNotNull(trash.stage(dir))
            trash.reap(temp)
            trash.drain()

            trashApi.checkReappearance(dir.toString(), temp)
            trash.drain()

            assertFalse(Files.exists(dir))
            assertEquals(0, trash.pending(), "nothing should have been staged again")
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `staleWorktrees excludes a worktree already marked doomed in WorktreeTrash`() {
        val trash = WorktreeTrash(CoroutineScope(Dispatchers.Default + SupervisorJob()))
        val main = WorktreeDto("/repo", "repo", "main", "/repo", main = true)
        val gone = WorktreeDto("/repo/.kilo/worktrees/gone", "gone", "feature/gone", "/repo/.kilo/worktrees/gone", prunable = true)

        assertEquals(listOf(gone.path), staleWorktrees(listOf(main, gone), trash).map { it.path })

        trash.mark(gone.path)
        // A worktree WorktreeTrash already knows is being removed is about to become stale by
        // design (the removal renamed its directory away and will prune it itself); a concurrent
        // poll's own prune must not race that in-flight removal.
        assertTrue(staleWorktrees(listOf(main, gone), trash).isEmpty())
    }

    @Test
    fun `managedWorktrees excludes a directory staged for delete even while git still lists it`() {
        val main = WorktreeDto("/repo", "repo", "main", "/repo", main = true)
        val staged = WorktreeDto(
            "/repo/.kilo/worktrees/${WorktreeTrash.PREFIX}abc",
            "${WorktreeTrash.PREFIX}abc",
            "feature/x",
            "/repo/.kilo/worktrees/${WorktreeTrash.PREFIX}abc",
        )
        val real = WorktreeDto("/repo/.kilo/worktrees/feature-x", "feature-x", "feature/x", "/repo/.kilo/worktrees/feature-x")

        assertEquals(listOf(real.path), managedWorktrees(listOf(main, staged, real)).filter { !it.main }.map { it.path })
    }

    @Test
    fun `parseWorktreeList reads porcelain output and flags the main tree`() {
        val raw = """
            worktree /repo
            HEAD 1111111111111111111111111111111111111111
            branch refs/heads/main

            worktree /repo/.kilo/worktrees/feature-x
            HEAD 2222222222222222222222222222222222222222
            branch refs/heads/feature/x

        """.trimIndent()

        val list = parseWorktreeList(raw)

        assertEquals(2, list.size)
        assertEquals("/repo", list[0].path)
        assertEquals("main", list[0].branch)
        assertTrue(list[0].main)
        assertEquals("/repo/.kilo/worktrees/feature-x", list[1].path)
        assertEquals("feature-x", list[1].name)
        assertEquals("feature/x", list[1].branch)
        assertFalse(list[1].main)
    }

    @Test
    fun `parseWorktreeList captures the lock flag and reason`() {
        val raw = """
            worktree /repo
            HEAD 1111111111111111111111111111111111111111
            branch refs/heads/main

            worktree /repo/.kilo/worktrees/hyper-video
            HEAD 2222222222222222222222222222222222222222
            branch refs/heads/hyper-video
            locked Air Agent worktree

        """.trimIndent()

        val list = parseWorktreeList(raw)

        assertFalse(list[0].locked, "main tree is not locked")
        assertTrue(list[1].locked, "second tree should be flagged locked")
        assertEquals("Air Agent worktree", list[1].lockReason)
    }

    @Test
    fun `parseWorktreeList captures the prunable flag`() {
        val raw = """
            worktree /repo
            HEAD 1111111111111111111111111111111111111111
            branch refs/heads/main

            worktree /repo/.kilo/worktrees/hyper-video
            HEAD 2222222222222222222222222222222222222222
            branch refs/heads/hyper-video
            prunable gitdir file points to non-existent location

        """.trimIndent()

        val list = parseWorktreeList(raw)

        assertFalse(list[0].prunable, "main tree is not prunable")
        assertTrue(list[1].prunable, "second tree should be flagged prunable")
    }

    @Test
    fun `managedWorktrees keeps only agent manager worktrees`() {
        val raw = """
            worktree /repo
            HEAD 1111111111111111111111111111111111111111
            branch refs/heads/main

            worktree /repo/.kilo/worktrees/feature-x
            HEAD 2222222222222222222222222222222222222222
            branch refs/heads/feature/x

            worktree /Users/kirillk/Library/Caches/JetBrains/Air/agents/air/task/repo
            HEAD 3333333333333333333333333333333333333333
            branch refs/heads/air/task

            worktree /repo/sibling
            HEAD 4444444444444444444444444444444444444444
            branch refs/heads/sibling

        """.trimIndent()

        val list = managedWorktrees(parseWorktreeList(raw))

        assertEquals(listOf("/repo", "/repo/.kilo/worktrees/feature-x"), list.map { it.path })
    }

    @Test
    fun `managedWorktrees rejects the storage root itself`() {
        val raw = """
            worktree /repo
            HEAD 1111111111111111111111111111111111111111
            branch refs/heads/main

            worktree /repo/.kilo/worktrees
            HEAD 2222222222222222222222222222222222222222
            branch refs/heads/bad

        """.trimIndent()

        val list = managedWorktrees(parseWorktreeList(raw))

        assertEquals(listOf("/repo"), list.map { it.path })
    }

    @Test
    fun `managedWorktrees rejects nested and prunable worktrees`() {
        val raw = """
            worktree /repo
            HEAD 1111111111111111111111111111111111111111
            branch refs/heads/main

            worktree /repo/.kilo/worktrees/feature-x
            HEAD 2222222222222222222222222222222222222222
            branch refs/heads/feature/x

            worktree /repo/.kilo/worktrees/feature-x/.kilo/worktrees/nested
            HEAD 3333333333333333333333333333333333333333
            branch refs/heads/nested

            worktree /repo/.kilo/worktrees/dead
            HEAD 4444444444444444444444444444444444444444
            branch refs/heads/dead
            prunable gitdir file points to non-existent location

        """.trimIndent()

        val list = managedWorktrees(parseWorktreeList(raw))

        assertEquals(listOf("/repo", "/repo/.kilo/worktrees/feature-x"), list.map { it.path })
    }

    @Test
    fun `classifyGhError detects missing and unauthorized gh states`() {
        assertEquals(GhAvailability.UNAUTH, classifyGhError("You are not logged into any GitHub hosts. Run gh auth login to authenticate."))
        assertEquals(GhAvailability.UNAUTH, classifyGhError("authentication required"))
        assertEquals(GhAvailability.MISSING, classifyGhError("Cannot run program \"gh\": No such file or directory"))
        assertEquals(GhAvailability.MISSING, classifyGhError("gh: command not found"))
        assertEquals(GhAvailability.OK, classifyGhError("temporary network failure"))
    }

    @Test
    fun `classifyGhError detects a spent api budget without calling it an auth problem`() {
        // `gh auth status` validates the token against the API, so it is usually the first to be told.
        assertEquals(GhAvailability.RATE_LIMITED, classifyGhError("HTTP 403: API rate limit exceeded for user ID 1."))
        assertEquals(GhAvailability.RATE_LIMITED, classifyGhError("You have exceeded a secondary rate limit."))
        assertEquals(GhAvailability.RATE_LIMITED, classifyGhError("HTTP 429: Too Many Requests"))
        // A revoked token also mentions authentication; that reading has to win, because the answer is
        // "log in again" rather than "wait".
        assertEquals(GhAvailability.UNAUTH, classifyGhError("authentication failed, and rate limit remaining is 0"))
    }

    @Test
    fun `overlayWorktreeNames applies labels only to non-main worktrees`() {
        val main = WorktreeDto("/repo", "repo", "main", "/repo", main = true)
        val child = WorktreeDto("/repo/.kilo/worktrees/feature-x", "feature-x", "feature/x", "/repo/.kilo/worktrees/feature-x")

        val out = overlayWorktreeNames(listOf(main, child), mapOf(main.path to "Main Label", child.path to "Feature Label"))

        assertEquals("repo", out[0].name)
        assertEquals("Feature Label", out[1].name)
    }

    @Test
    fun `worktree names store round trips and tolerates missing or corrupt files`() {
        val file = repo.resolve(".kilo").resolve("jetbrains.json")

        assertTrue(readWorktreeNames(file).isEmpty())
        writeWorktreeNames(file, mapOf("/repo/.kilo/worktrees/feature-x" to "Feature Label", "/blank" to ""))

        assertEquals(mapOf("/repo/.kilo/worktrees/feature-x" to "Feature Label"), readWorktreeNames(file))
        assertEquals(emptyList(), readWorktreeState(file).worktreeOrder)

        Files.writeString(file, "not json")
        assertTrue(readWorktreeNames(file).isEmpty())
    }

    @Test
    fun `worktree state round trips and migrates legacy names`() {
        val file = repo.resolve(".kilo").resolve("jetbrains.json")
        val first = "/repo/.kilo/worktrees/zebra"
        val second = "/repo/.kilo/worktrees/alpha"

        writeWorktreeState(file, WorktreeState(mapOf(first to "Zebra", second to "Alpha"), listOf(first, second)))

        assertEquals(WorktreeState(mapOf(first to "Zebra", second to "Alpha"), listOf(first, second)), readWorktreeState(file))

        Files.writeString(file, """{"$second":"Alpha","$first":"Zebra","/blank":""}""")
        assertEquals(WorktreeState(mapOf(second to "Alpha", first to "Zebra"), listOf(second, first)), readWorktreeState(file))
    }

    @Test
    fun `orderWorktrees keeps main first and sorts worktrees by persisted order`() {
        val main = WorktreeDto("/repo", "repo", "main", "/repo", main = true)
        val first = WorktreeDto("/repo/.kilo/worktrees/zebra", "zebra", "zebra", "/repo/.kilo/worktrees/zebra")
        val second = WorktreeDto("/repo/.kilo/worktrees/alpha", "alpha", "alpha", "/repo/.kilo/worktrees/alpha")
        val third = WorktreeDto("/repo/.kilo/worktrees/beta", "beta", "beta", "/repo/.kilo/worktrees/beta")

        val out = orderWorktrees(listOf(main, second, third, first), listOf(first.path, second.path))

        assertEquals(listOf(main.path, first.path, second.path, third.path), out.map { it.path })
    }

    @Test
    fun `remove reports locked and force removes a locked worktree`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        git(repo, "worktree", "lock", "--reason", "held by test", created.path)

        // list should surface the lock so the UI can show it in advance.
        val locked = api.list(repo.toString()).worktrees.first { it.branch == "feature/x" }
        assertTrue(locked.locked, "locked worktree should be flagged in the list")
        assertEquals("held by test", locked.lockReason)

        // a plain remove is blocked and reports the lock.
        val blocked = api.remove(repo.toString(), created.path, created.branch, force = false)
        assertFalse(blocked.ok)
        assertTrue(blocked.locked, "blocked removal should report locked=true: ${blocked.error}")
        assertTrue(Files.exists(Path.of(created.path)), "locked worktree must survive a non-force remove")

        // force unlocks then removes.
        val forced = api.remove(repo.toString(), created.path, created.branch, force = true)
        assertTrue(forced.ok, "force remove should succeed: ${forced.error}")
        assertFalse(Files.exists(Path.of(created.path)), "force remove should delete the worktree")
    }

    @Test
    fun `create adds a worktree that list reports and remove deletes it`() = runBlocking {
        initRepo()

        val result = api.create(repo.toString(), CreateWorktreeRequestDto("feature/x"))
        val created = assertNotNull(result.worktree, "create failed: ${result.error}")
        assertNull(result.error)

        val dir = Path.of(created.path)
        assertTrue(Files.isDirectory(dir), "worktree directory should exist")
        assertEquals("feature/x", created.branch)

        val listed = api.list(repo.toString()).worktrees
        assertTrue(listed.any { it.branch == "feature/x" }, "list should contain the new worktree")
        assertTrue(listed.any { it.main }, "list should include the main working tree")

        val removed = api.remove(repo.toString(), created.path, created.branch)
        assertTrue(removed.ok, "remove should report success: ${removed.error}")
        assertNull(removed.error)

        assertFalse(Files.exists(dir), "worktree directory should be removed")
        val after = api.list(repo.toString()).worktrees
        assertFalse(after.any { it.branch == "feature/x" }, "removed worktree should be gone")
    }

    @Test
    fun `create from inside linked worktree uses main worktree storage`() = runBlocking {
        initRepo()
        val first = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)

        val result = api.create(first.path, CreateWorktreeRequestDto("feature/y"))
        val created = assertNotNull(result.worktree, "create failed: ${result.error}")

        assertEquals(repo.resolve(".kilo").resolve("worktrees").resolve("feature-y").toRealPath().toString(), created.path)
        assertFalse(
            Files.exists(Path.of(first.path).resolve(".kilo").resolve("worktrees").resolve("feature-y")),
            "creating from a linked worktree must not nest storage inside it",
        )
    }

    @Test
    fun `create rejects a branch slug that escapes storage`() = runBlocking {
        initRepo()

        val result = api.create(repo.toString(), CreateWorktreeRequestDto("../escape"))

        assertNull(result.worktree)
        assertEquals("Invalid branch name", result.error)
        assertFalse(Files.exists(repo.resolve(".kilo").resolve("escape")))
    }

    @Test
    fun `create succeeds after pruning a deleted checked out branch`() = runBlocking {
        initRepo()
        val first = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        delete(Path.of(first.path))

        val result = api.create(repo.toString(), CreateWorktreeRequestDto("feature/x", existingBranch = true))

        val created = assertNotNull(result.worktree, "create should prune stale metadata and retry: ${result.error}")
        assertTrue(Files.isDirectory(Path.of(created.path)))
    }

    @Test
    fun `create records newest worktree first so reload keeps it on top`() = runBlocking {
        initRepo()

        val first = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("zebra")).worktree)
        val second = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("alpha")).worktree)

        val listed = api.list(repo.toString()).worktrees.filter { !it.main }
        assertEquals(listOf(second.path, first.path), listed.map { it.path })
        assertEquals(
            listOf(second.path, first.path),
            readWorktreeState(repo.resolve(".kilo").resolve("jetbrains.json")).worktreeOrder,
        )
    }

    @Test
    fun `create resets state left at a recycled worktree path`() = runBlocking {
        initRepo()
        val first = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        assertNotNull(api.rename(repo.toString(), first.path, "Old Label").worktree)
        assertTrue(api.setSessionList(first.path, true))
        // A removal outside Agent Manager leaves the path-keyed state behind. Creating the same branch
        // again reuses the path and must not inherit that worktree's label or visibility.
        git(repo, "worktree", "remove", "--force", first.path)

        val again = assertNotNull(
            api.create(repo.toString(), CreateWorktreeRequestDto("feature/x", existingBranch = true)).worktree,
        )

        assertEquals(first.path, again.path)
        val state = readWorktreeState(repo.resolve(".kilo").resolve("jetbrains.json"))
        assertNull(state.names[again.path])
        assertTrue(state.sessionList.isEmpty())
    }

    @Test
    fun `reorder persists a new order that a later list returns`() = runBlocking {
        initRepo()
        val first = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("zebra")).worktree)
        val second = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("alpha")).worktree)

        assertTrue(api.reorder(repo.toString(), listOf(second.path, first.path)))

        val listed = api.list(repo.toString()).worktrees.filter { !it.main }
        assertEquals(listOf(second.path, first.path), listed.map { it.path })
        assertEquals(
            listOf(second.path, first.path),
            readWorktreeState(repo.resolve(".kilo").resolve("jetbrains.json")).worktreeOrder,
        )
    }

    @Test
    fun `reorder drops unknown paths and appends omitted worktrees`() = runBlocking {
        initRepo()
        val first = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("zebra")).worktree)
        val second = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("alpha")).worktree)

        assertTrue(api.reorder(repo.toString(), listOf("/does/not/exist", second.path)))

        val order = readWorktreeState(repo.resolve(".kilo").resolve("jetbrains.json")).worktreeOrder
        assertEquals(listOf(second.path, first.path), order)
    }

    @Test
    fun `reorder returns false when the repo has no worktrees`() = runBlocking {
        assertFalse(api.reorder(repo.toString(), listOf("/repo/.kilo/worktrees/x")))
    }

    @Test
    fun `remove prunes names and order from worktree state`() = runBlocking {
        initRepo()
        val first = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("zebra")).worktree)
        val second = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("alpha")).worktree)
        assertNotNull(api.rename(repo.toString(), first.path, "First").worktree)
        assertNotNull(api.rename(repo.toString(), second.path, "Second").worktree)

        val removed = api.remove(repo.toString(), first.path, first.branch)

        assertTrue(removed.ok, "remove should report success: ${removed.error}")
        val state = readWorktreeState(repo.resolve(".kilo").resolve("jetbrains.json"))
        assertEquals(mapOf(second.path to "Second"), state.names)
        assertEquals(listOf(second.path), state.worktreeOrder)
    }

    @Test
    fun `session list visibility round trips beside names and order`() {
        val file = repo.resolve(".kilo").resolve("jetbrains.json")
        val path = "/repo/.kilo/worktrees/feature-x"

        writeWorktreeState(file, WorktreeState(mapOf(path to "Feature"), listOf(path), mapOf(path to true, "/repo" to false)))

        val state = readWorktreeState(file)
        assertEquals(mapOf(path to true, "/repo" to false), state.sessionList)
        assertEquals(mapOf(path to "Feature"), state.names)
        assertEquals(listOf(path), state.worktreeOrder)

        // A file that only ever recorded visibility must not be mistaken for the legacy name map.
        Files.writeString(file, """{"sessionList":{"$path":true}}""")
        assertEquals(mapOf(path to true), readWorktreeState(file).sessionList)
        assertTrue(readWorktreeState(file).names.isEmpty())
    }

    @Test
    fun `reconcile drops visibility for vanished worktrees but keeps the main tree`() {
        val main = "/repo"
        val live = "/repo/.kilo/worktrees/live"
        val dead = "/repo/.kilo/worktrees/dead"
        val state = WorktreeState(sessionList = mapOf(main to true, live to false, dead to true))

        val next = state.reconcile(listOf(live), listOf(main, live))

        assertEquals(mapOf(main to true, live to false), next.sessionList)
    }

    @Test
    fun `session list visibility is unknown until set and then persists per worktree`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        val main = api.list(repo.toString()).worktrees.single { it.main }

        assertNull(api.sessionList(created.path), "a fresh worktree has no stored choice")
        assertNull(api.sessionList(main.path))

        assertTrue(api.setSessionList(created.path, true))
        assertTrue(api.setSessionList(main.path, false))

        assertEquals(true, api.sessionList(created.path))
        assertEquals(false, api.sessionList(main.path))
        // The main working tree keeps its entry across a list, which reconciles the file.
        api.list(repo.toString())
        assertEquals(false, api.sessionList(main.path))
    }

    @Test
    fun `create and list never record session list visibility`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)

        api.list(repo.toString())

        assertTrue(readWorktreeState(repo.resolve(".kilo").resolve("jetbrains.json")).sessionList.isEmpty())
        assertNull(api.sessionList(created.path))
    }

    @Test
    fun `remove prunes session list visibility`() = runBlocking {
        initRepo()
        val first = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("zebra")).worktree)
        val second = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("alpha")).worktree)
        assertTrue(api.setSessionList(first.path, true))
        assertTrue(api.setSessionList(second.path, true))

        assertTrue(api.remove(repo.toString(), first.path, first.branch).ok)

        assertEquals(
            mapOf(second.path to true),
            readWorktreeState(repo.resolve(".kilo").resolve("jetbrains.json")).sessionList,
        )
    }

    @Test
    fun `session list visibility reports nothing outside a repo`() = runBlocking {
        assertNull(api.sessionList(repo.toString()))
        assertFalse(api.setSessionList(repo.toString(), true))
    }

    @Test
    fun `rename persists a custom worktree name and list overlays it`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)

        val renamed = api.rename(repo.toString(), created.path, "Feature Label")

        assertNull(renamed.error)
        assertEquals("Feature Label", assertNotNull(renamed.worktree).name)
        val listed = api.list(repo.toString()).worktrees.single { it.path == created.path }
        assertEquals("Feature Label", listed.name)
        assertEquals(mapOf(created.path to "Feature Label"), readWorktreeNames(repo.resolve(".kilo").resolve("jetbrains.json")))
    }

    @Test
    fun `adopt names a default worktree and list overlays the adopted name`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)

        val adopted = api.adopt(repo.toString(), created.path, "Fix login bug")

        assertNull(adopted.error)
        assertEquals("Fix login bug", assertNotNull(adopted.worktree).name)
        val listed = api.list(repo.toString()).worktrees.single { it.path == created.path }
        assertEquals("Fix login bug", listed.name)
        assertEquals(mapOf(created.path to "Fix login bug"), readWorktreeNames(repo.resolve(".kilo").resolve("jetbrains.json")))
    }

    @Test
    fun `adopt leaves a worktree that already has a custom name untouched`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        assertNotNull(api.rename(repo.toString(), created.path, "Chosen Name").worktree)

        val adopted = api.adopt(repo.toString(), created.path, "Agent Title")

        assertNull(adopted.error, "a skipped adopt is a no-op, not a failure")
        assertNull(adopted.worktree, "a worktree with a custom name should not be adopted")
        val listed = api.list(repo.toString()).worktrees.single { it.path == created.path }
        assertEquals("Chosen Name", listed.name, "the user's name must be preserved")
    }

    @Test
    fun `adopt works when addressed from within the worktree directory`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)

        // The session editor only knows the worktree path, so it passes that as both directory and path.
        val adopted = api.adopt(created.path, created.path, "Fix login bug")

        assertNull(adopted.error)
        assertEquals("Fix login bug", assertNotNull(adopted.worktree).name)
        val listed = api.list(repo.toString()).worktrees.single { it.path == created.path }
        assertEquals("Fix login bug", listed.name)
    }

    @Test
    fun `remove reports failure when git cannot remove the worktree`() = runBlocking {
        initRepo()

        val result = api.remove(repo.toString(), repo.resolve("does-not-exist").toString(), null)

        assertFalse(result.ok, "remove of a missing worktree should not report success")
        assertTrue(result.error != null, "failure should carry an error message")
    }

    @Test
    fun `remove refuses a path outside managed storage`() = runBlocking {
        initRepo()
        val outside = repo.resolve("outside")
        Files.createDirectories(outside)

        val result = api.remove(repo.toString(), outside.toString(), null)

        assertFalse(result.ok)
        assertTrue(result.error?.contains("Refusing") == true)
        assertTrue(Files.isDirectory(outside), "unmanaged directory must not be touched")
    }

    @Test
    fun `remove refuses a worktree containing a live nested worktree`() = runBlocking {
        initRepo()
        val parent = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        val nested = assertNotNull(api.create(parent.path, CreateWorktreeRequestDto("feature/y")).worktree)
        val old = Path.of(parent.path).resolve(".kilo").resolve("worktrees").resolve("nested")
        Files.createDirectories(old.parent)
        git(parent.path, "worktree", "move", nested.path, old.toString())

        val result = api.remove(repo.toString(), parent.path, parent.branch)

        assertFalse(result.ok)
        assertTrue(result.error?.contains(old.toString()) == true, "error should name the blocker: ${result.error}")
        assertEquals(listOf(old.toString()), result.nestedPaths)
        assertTrue(Files.isDirectory(Path.of(parent.path)))
        assertTrue(Files.isDirectory(old))
    }

    @Test
    fun `remove succeeds when nested worktree directory is already gone`() = runBlocking {
        initRepo()
        val parent = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        val nested = assertNotNull(api.create(parent.path, CreateWorktreeRequestDto("feature/y")).worktree)
        val old = Path.of(parent.path).resolve(".kilo").resolve("worktrees").resolve("nested")
        Files.createDirectories(old.parent)
        git(parent.path, "worktree", "move", nested.path, old.toString())
        delete(old)

        val result = api.remove(repo.toString(), parent.path, parent.branch)

        assertTrue(result.ok, "remove should succeed despite dead nested metadata: ${result.error}")
        assertFalse(Files.exists(Path.of(parent.path)))
    }

    @Test
    fun `remove prunes dangling metadata on success`() = runBlocking {
        initRepo()
        val dead = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("dead")).worktree)
        delete(Path.of(dead.path))
        val live = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("live")).worktree)

        val result = api.remove(repo.toString(), live.path, live.branch)

        assertTrue(result.ok, "remove should succeed: ${result.error}")
        val out = output(repo, "worktree", "list", "--porcelain")
        assertFalse(out.contains(dead.path), "remove should prune unrelated dangling worktree metadata")
    }

    @Test
    fun `list drops missing worktrees and reconciles stored state`() = runBlocking {
        initRepo()
        val live = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("live")).worktree)
        val dead = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("dead")).worktree)
        assertNotNull(api.rename(repo.toString(), live.path, "Live").worktree)
        assertNotNull(api.rename(repo.toString(), dead.path, "Dead").worktree)
        delete(Path.of(dead.path))

        val listed = api.list(repo.toString()).worktrees

        assertTrue(listed.any { it.path == live.path })
        assertFalse(listed.any { it.path == dead.path })
        val state = readWorktreeState(repo.resolve(".kilo").resolve("jetbrains.json"))
        assertEquals(mapOf(live.path to "Live"), state.names)
        assertEquals(listOf(live.path), state.worktreeOrder)
    }

    @Test
    fun `listBranches returns local branches and the current one`() = runBlocking {
        initRepo()
        git(repo, "branch", "feature/x")

        val result = api.listBranches(repo.toString())

        assertTrue(result.branches.contains("feature/x"), "should list feature/x: ${result.branches}")
        assertNotNull(result.current, "current branch should be reported")
        assertTrue(result.branches.contains(result.current), "current should be among branches")
    }

    @Test
    fun `listBranches reports the origin repo slug`() = runBlocking {
        initRepo()
        git(repo, "remote", "add", "origin", "git@github.com:Kilo-Org/kilocode.git")

        assertEquals("Kilo-Org/kilocode", api.listBranches(repo.toString()).origin)
    }

    @Test
    fun `listBranches reports no origin when the repo has no remote`() = runBlocking {
        initRepo()

        assertNull(api.listBranches(repo.toString()).origin)
    }

    @Test
    fun `listBranches includes origin branches without local counterparts and skips origin HEAD`() = runBlocking {
        initRepo()
        originWith(1, "feature/remote")
        git(repo, "fetch", "origin")
        val base = output(remote, "branch", "--show-current").trim()
        git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/$base")

        val result = api.listBranches(repo.toString())

        assertTrue("feature/remote" in result.branches, "should list origin's remote-only branch: ${result.branches}")
        assertFalse("HEAD" in result.branches, "should skip origin HEAD: ${result.branches}")
        assertFalse("origin" in result.branches, "should skip the origin HEAD symref: ${result.branches}")
        assertEquals(1, result.branches.count { it == "feature/remote" })

        git(repo, "branch", "feature/remote", "origin/feature/remote")

        val local = api.listBranches(repo.toString())
        assertEquals(1, local.branches.count { it == "feature/remote" }, "local and origin branches share one entry")
    }

    @Test
    fun `importPr rejects a pull request url from a different repository`() = runBlocking {
        initRepo()
        git(repo, "remote", "add", "origin", "git@github.com:Kilo-Org/kilocode.git")

        val result = api.importPr(repo.toString(), "https://github.com/other/repo/pull/7")

        assertNull(result.worktree, "a foreign pull request must not create a worktree")
        val error = assertNotNull(result.error)
        assertTrue(error.contains("other/repo"), error)
        assertTrue(error.contains("Kilo-Org/kilocode"), error)
    }

    @Test
    fun `foreignPr ignores slug case and an unknown origin`() {
        // Driving this through importPr would fall past the guard into gh and `git fetch`, making the
        // assertion depend on the machine's network and credentials rather than on the comparison.
        assertFalse(foreignPr("kilo-org/KiloCode", "Kilo-Org/kilocode"), "GitHub slugs are case-insensitive")
        assertFalse(foreignPr("other/repo", null), "an unknown origin is not evidence of a mismatch")
        assertTrue(foreignPr("other/repo", "Kilo-Org/kilocode"))
    }

    @Test
    fun `stats reports committed diff against the base branch`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        val dir = Path.of(created.path)
        Files.writeString(dir.resolve("tracked.txt"), "one\n")
        git(dir, "add", "tracked.txt")
        git(dir, "commit", "-m", "feature")
        // Working-tree noise a pull request would not contain.
        Files.writeString(dir.resolve("notes.txt"), "two\nthree\n")

        val item = api.stats(repo.toString()).items.single { it.path == created.path }

        assertEquals(1, item.additions, "only the committed line belongs in the PR number")
        assertEquals(0, item.deletions)
        assertEquals(1, item.files, "untracked notes.txt must not count")
        assertEquals(1, item.ahead)
        assertEquals(0, item.behind)
    }

    @Test
    fun `stats compares a worktree against its recorded base branch`() = runBlocking {
        initRepo()
        val main = output(repo, "branch", "--show-current").trim()
        git(repo, "checkout", "-b", "base")
        Files.writeString(repo.resolve("base.txt"), "base\n")
        git(repo, "add", "base.txt")
        git(repo, "commit", "-m", "base commit")
        git(repo, "checkout", main)
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/base", "base")).worktree)
        val dir = Path.of(created.path)

        val initial = api.stats(repo.toString()).items.single { it.path == created.path }
        assertEquals("base", initial.base)
        assertEquals(0, initial.files, "a fresh worktree based on a non-default branch has no diff against its base")
        assertEquals(0, initial.ahead)

        Files.writeString(dir.resolve("feature.txt"), "feature\n")
        git(dir, "add", "feature.txt")
        git(dir, "commit", "-m", "feature commit")
        val item = api.stats(repo.toString()).items.single { it.path == created.path }

        assertEquals(1, item.files)
        assertEquals(1, item.additions)
        assertEquals(1, item.ahead)
        assertEquals("base", item.base)
    }

    @Test
    fun `stats compares a worktree against its recorded origin-only base`() = runBlocking {
        initRepo()
        originWith(1, "base-only")
        git(repo, "fetch", "origin")
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/fresh", "base-only")).worktree)

        val item = api.stats(repo.toString()).items.single { it.path == created.path }

        assertEquals("origin/base-only", item.base)
        assertEquals(0, item.files)
        assertEquals(0, item.ahead)
        assertEquals(0, item.behind)
    }

    @Test
    fun `stats ignores the branch upstream and uses the base branch`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        val dir = Path.of(created.path)
        Files.writeString(dir.resolve("tracked.txt"), "one\n")
        git(dir, "add", "tracked.txt")
        git(dir, "commit", "-m", "feature")
        // Emulate a fully pushed branch: an upstream that already contains the commit.
        git(repo, "branch", "shadow", "feature/x")
        git(dir, "branch", "--set-upstream-to=shadow", "feature/x")

        val item = api.stats(repo.toString()).items.single { it.path == created.path }

        assertEquals(1, item.additions, "an in-sync upstream must not zero out the diff")
        assertEquals(1, item.ahead)
    }

    @Test
    fun `stats is unchanged by uncommitted edits`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        val dir = Path.of(created.path)
        Files.writeString(dir.resolve("tracked.txt"), "one\n")
        git(dir, "add", "tracked.txt")
        git(dir, "commit", "-m", "feature")
        val before = api.stats(repo.toString()).items.single { it.path == created.path }

        Files.writeString(dir.resolve("tracked.txt"), "one\ntwo\n")
        Files.writeString(dir.resolve("untracked.txt"), "three\n")

        val after = api.stats(repo.toString()).items.single { it.path == created.path }

        assertEquals(before.additions, after.additions)
        assertEquals(before.files, after.files)
    }

    @Test
    fun `dirty reports staged unstaged and untracked changes`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        val dir = Path.of(created.path)
        Files.writeString(dir.resolve("tracked.txt"), "one\n")
        git(dir, "add", "tracked.txt")
        git(dir, "commit", "-m", "feature")
        // Staged edit, unstaged edit, and an untracked file.
        Files.writeString(dir.resolve("staged.txt"), "s\n")
        git(dir, "add", "staged.txt")
        Files.writeString(dir.resolve("tracked.txt"), "one\ntwo\n")
        Files.writeString(dir.resolve("untracked.txt"), "u\n")

        val item = api.dirty(repo.toString()).items.single { it.path == created.path }

        assertEquals(3, item.additions, "staged + unstaged + untracked lines")
        assertEquals(0, item.deletions)
        assertEquals(3, item.files)
        assertEquals(1, item.untracked)
    }

    @Test
    fun `dirty reports zero for a clean worktree`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)

        val item = api.dirty(repo.toString()).items.single { it.path == created.path }

        assertEquals(0, item.files)
        assertEquals(0, item.unpushed, "no upstream means no unpushed count")
    }

    @Test
    fun `dirty reports the main checkout too`() = runBlocking {
        initRepo()
        api.create(repo.toString(), CreateWorktreeRequestDto("feature/x"))
        val root = repo.toRealPath()
        // Creating a worktree leaves its own traces in the main checkout, so the edits below are
        // measured as a delta rather than against an assumed-clean starting point.
        val items = api.dirty(repo.toString()).items
        val before = assertNotNull(items.singleOrNull { Path.of(it.path) == root }, "main checkout missing from $items")

        Files.writeString(repo.resolve("README.md"), "hello there\n")
        Files.writeString(repo.resolve("untracked.txt"), "u\n")
        val after = assertNotNull(api.dirty(repo.toString()).items.singleOrNull { Path.of(it.path) == root })

        assertEquals(before.files + 2, after.files, "the README edit plus the untracked file")
        assertEquals(before.untracked + 1, after.untracked)
    }

    @Test
    fun `stats leaves the main checkout out`() = runBlocking {
        initRepo()
        api.create(repo.toString(), CreateWorktreeRequestDto("feature/x"))
        val root = repo.toRealPath()

        // The main checkout holds the branch the others are compared against, so it has no base stats
        // to report -- only its uncommitted counts, which dirty() answers for.
        assertTrue(api.stats(repo.toString()).items.none { Path.of(it.path) == root })
    }

    @Test
    fun `dirty counts commits missing from the upstream`() = runBlocking {
        initRepo()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        val dir = Path.of(created.path)
        git(repo, "branch", "shadow", "feature/x")
        git(dir, "branch", "--set-upstream-to=shadow", "feature/x")
        Files.writeString(dir.resolve("tracked.txt"), "one\n")
        git(dir, "add", "tracked.txt")
        git(dir, "commit", "-m", "feature")

        val item = api.dirty(repo.toString()).items.single { it.path == created.path }

        assertEquals(1, item.unpushed)
        assertEquals(0, item.files, "committed work is not uncommitted")
    }

    /**
     * [dirty] and [statsSafe]/[dirtySafe] via [api.dirty] and [api.stats] share the exact same
     * `runCatching` isolation wrapper (see [statsSafe]/[dirtySafe] in the implementation), so proving
     * it here for [dirty] covers the mechanism for both. [stats]'s own git calls compare two fully
     * resolved commits (`GitComparison`'s two-revision form), which is why the same index corruption
     * cannot be reused to force a throw there: a tree-to-tree diff never reads the index at all,
     * unlike [dirty]'s working-tree comparison used below.
     */
    @Test
    fun `dirty reports an unavailable entry for a worktree whose index is corrupted instead of failing the whole call`() = runBlocking {
        initRepo()
        val healthy = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("healthy")).worktree)
        val broken = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("broken")).worktree)
        Files.writeString(Path.of(healthy.path).resolve("tracked.txt"), "edit\n")
        corruptIndex(Path.of(broken.path))

        // GitComparison.open() succeeds for `broken` (HEAD resolves fine); the corrupted index only
        // breaks the later `git diff`/`ls-files` calls inside files() -- exactly the "open succeeded,
        // a later command threw" shape a real fault takes, as opposed to a directory that is simply
        // gone (which open() already returns null for, no throw involved).
        val dto = api.dirty(repo.toString())

        val healthyItem = assertNotNull(dto.items.singleOrNull { it.path == healthy.path })
        assertEquals(1, healthyItem.files, "a healthy sibling must still be reported correctly")
        assertFalse(healthyItem.unavailable, "a worktree that answered is not unavailable")
        val brokenItem = assertNotNull(dto.items.singleOrNull { it.path == broken.path })
        // Isolated (no exception escapes) but not silent: zeros alone would render as a clean worktree
        // and quietly replace whatever the row was showing.
        assertTrue(brokenItem.unavailable, "a failed measurement must not read as a clean worktree")
        assertTrue(brokenItem.reason.isNotBlank(), "the failure reason belongs in the DTO")
        assertEquals(WorktreeDirtyDto(broken.path, unavailable = true, reason = brokenItem.reason), brokenItem)
    }

    /** Overwrites [dir]'s own worktree index with garbage so `git diff`/`ls-files` fail well after
     * `rev-parse --is-inside-work-tree` and `rev-parse HEAD` (which don't read the index) already
     * succeeded. */
    private fun corruptIndex(dir: Path) {
        val gitDir = Path.of(output(dir, "rev-parse", "--path-format=absolute", "--git-dir").trim())
        Files.write(gitDir.resolve("index"), "not an index".toByteArray())
    }

    @Test
    fun `create with existingBranch checks out an existing branch without creating one`() = runBlocking {
        initRepo()
        git(repo, "branch", "feature/x")

        val result = api.create(repo.toString(), CreateWorktreeRequestDto("feature/x", existingBranch = true))
        val created = assertNotNull(result.worktree, "existing-branch create failed: ${result.error}")

        assertEquals("feature/x", created.branch)
        assertTrue(Files.isDirectory(Path.of(created.path)))
        val listed = api.list(repo.toString()).worktrees
        assertTrue(listed.any { it.branch == "feature/x" }, "list should contain the imported branch")
    }

    @Test
    fun `create with existingBranch fails for an unknown branch`() = runBlocking {
        initRepo()

        val result = api.create(repo.toString(), CreateWorktreeRequestDto("no-such-branch", existingBranch = true))

        assertNull(result.worktree, "unknown branch should not create a worktree")
        assertTrue(result.error != null, "failure should carry an error message")
    }

    @Test
    fun `create with existingBranch adopts an origin-only branch as a local tracking branch`() = runBlocking {
        initRepo()
        originWith(1, "feature/remote")
        git(repo, "fetch", "origin")

        val result = api.create(repo.toString(), CreateWorktreeRequestDto("feature/remote", existingBranch = true))
        val created = assertNotNull(result.worktree, "remote branch import failed: ${result.error}")

        assertEquals("feature/remote", created.branch)
        assertEquals("feature/remote", output(Path.of(created.path), "branch", "--show-current").trim())
        assertEquals(head(remote, "feature/remote"), head(Path.of(created.path), "HEAD"))
        assertEquals("origin", config("branch.feature/remote.remote"))
        assertEquals("refs/heads/feature/remote", config("branch.feature/remote.merge"))
        assertEquals(output(repo, "branch", "--show-current").trim(), created.parentBranch)
        assertFalse(created.parentBranchRecorded)
        assertTrue(api.list(repo.toString()).worktrees.any { it.branch == "feature/remote" })
    }

    @Test
    fun `create from an origin-only base branches from origin without taking over the branch name`() = runBlocking {
        initRepo()
        originWith(1, "feature/remote")
        git(repo, "fetch", "origin")

        val result = api.create(repo.toString(), CreateWorktreeRequestDto("feature/fresh", "feature/remote"))
        val created = assertNotNull(result.worktree, result.error)

        assertEquals("feature/fresh", output(Path.of(created.path), "branch", "--show-current").trim())
        assertEquals(head(remote, "feature/remote"), head(Path.of(created.path), "HEAD"))
        assertEquals("feature/remote", created.parentBranch)
        assertEquals("origin", created.remote)
        assertEquals(
            "",
            output(repo, "for-each-ref", "--format=%(refname)", "refs/heads/feature/remote").trim(),
            "creating from a remote base must not create a local branch named after the base",
        )
        assertNull(configOrNull("branch.feature/fresh.remote"), "new branch should not inherit the base as upstream")
        assertNull(configOrNull("branch.feature/fresh.merge"), "new branch should not inherit the base as upstream")
    }

    @Test
    fun `create fetches the latest origin-only base when requested`() = runBlocking {
        initRepo()
        originWith(1, "feature/remote")
        git(repo, "fetch", "origin")
        git(remote, "checkout", "feature/remote")
        Files.writeString(remote.resolve("latest.txt"), "latest\n")
        git(remote, "add", "latest.txt")
        git(remote, "commit", "-m", "latest base")
        val latest = head(remote, "feature/remote")

        val result = api.create(
            repo.toString(),
            CreateWorktreeRequestDto("feature/fresh", "feature/remote", fetchBase = true),
        )
        val created = assertNotNull(result.worktree, result.error)

        assertEquals(latest, head(Path.of(created.path), "HEAD"))
        assertEquals("latest\n", Files.readString(Path.of(created.path).resolve("latest.txt")))
        assertEquals("feature/remote", created.parentBranch)
        assertEquals("origin", created.remote)
        assertNull(configOrNull("branch.feature/fresh.remote"), "new branch should not inherit the fetched base as upstream")
        assertNull(configOrNull("branch.feature/fresh.merge"), "new branch should not inherit the fetched base as upstream")
    }

    @Test
    fun `origin branches whose names start with a remote name resolve to the exact branch`() = runBlocking {
        initRepo()
        originWith(1, "foo")
        git(repo, "fetch", "origin")
        git(remote, "checkout", "-b", "origin/foo", "foo")
        Files.writeString(remote.resolve("nested.txt"), "nested\n")
        git(remote, "add", "nested.txt")
        git(remote, "commit", "-m", "nested branch")
        val nested = head(remote, "origin/foo")
        val flat = head(remote, "foo")
        assertTrue(nested != flat, "fixture branches must point at different commits")
        git(repo, "fetch", "origin")

        val branches = api.listBranches(repo.toString()).branches
        assertTrue("foo" in branches && "origin/foo" in branches, "both origin branches should be listed: $branches")

        val base = assertNotNull(
            api.create(repo.toString(), CreateWorktreeRequestDto("feature/fresh", "origin/foo")).worktree,
        )
        assertEquals(nested, head(Path.of(base.path), "HEAD"))
        assertEquals("origin/foo", base.parentBranch)
        assertEquals("origin", base.remote)
        assertNull(configOrNull("branch.feature/fresh.remote"), "new branch should not inherit the base as upstream")

        val imported = assertNotNull(
            api.create(repo.toString(), CreateWorktreeRequestDto("origin/foo", existingBranch = true)).worktree,
        )
        assertEquals("origin/foo", imported.branch)
        assertEquals("origin/foo", output(Path.of(imported.path), "branch", "--show-current").trim())
        assertEquals(nested, head(Path.of(imported.path), "HEAD"))
        assertEquals("origin", config("branch.origin/foo.remote"))
        assertEquals("refs/heads/origin/foo", config("branch.origin/foo.merge"))

        val flatBase = assertNotNull(
            api.create(repo.toString(), CreateWorktreeRequestDto("feature/flat", "foo")).worktree,
        )
        assertEquals(flat, head(Path.of(flatBase.path), "HEAD"))
        assertEquals("foo", flatBase.parentBranch)
        assertEquals("origin", flatBase.remote)
    }

    @Test
    fun `parsePrUrl reads owner repo and number and rejects non-PR urls`() {
        val ref = assertNotNull(parsePrUrl("https://github.com/Kilo-Org/kilocode/pull/12714"))
        assertEquals("Kilo-Org", ref.owner)
        assertEquals("kilocode", ref.repo)
        assertEquals(12714, ref.number)

        assertNull(parsePrUrl("https://github.com/Kilo-Org/kilocode/issues/1"))
        assertNull(parsePrUrl("not a url"))
    }

    @Test
    fun `parseRepoSlug reads owner repo from ssh and https remotes`() {
        assertEquals("Kilo-Org/kilocode", parseRepoSlug("git@github.com:Kilo-Org/kilocode.git"))
        assertEquals("Kilo-Org/kilocode", parseRepoSlug("https://github.com/Kilo-Org/kilocode.git"))
        assertEquals("Kilo-Org/kilocode", parseRepoSlug("https://github.com/Kilo-Org/kilocode"))
        assertEquals("Kilo-Org/kilocode", parseRepoSlug("https://github.com/Kilo-Org/kilocode/"))
        assertEquals("Kilo-Org/kilocode", parseRepoSlug("ssh://git@github.com:22/Kilo-Org/kilocode.git"))
        // A subdomain is still GitHub. Returning null here would read as "cannot tell" and disable
        // the cross-repo guard for that checkout entirely.
        assertEquals("Kilo-Org/kilocode", parseRepoSlug("https://www.github.com/Kilo-Org/kilocode.git"))
        assertNull(parseRepoSlug("https://gitlab.com/Kilo-Org/kilocode.git"))
        // A host that merely ends in github.com is a different server, so the guard must skip it
        // rather than compare this checkout against a slug it never published.
        assertNull(parseRepoSlug("https://notgithub.com/Kilo-Org/kilocode.git"))
        // The host must be the authority, not a path segment that happens to end in it.
        assertNull(parseRepoSlug("https://gitlab.com/team/x.github.com/owner/repo.git"))
        assertNull(parseRepoSlug("/tmp/local-origin"))
        assertNull(parseRepoSlug("not a url"))
    }

    @Test
    fun `parsePrUrl requires a github host boundary`() {
        assertNull(parsePrUrl("https://notgithub.com/Kilo-Org/kilocode/pull/7"))
        assertNull(parsePrUrl("https://gitlab.com/team/x.github.com/Kilo-Org/kilocode/pull/7"))
        assertEquals(7, parsePrUrl("ssh://git@github.com:22/Kilo-Org/kilocode/pull/7")?.number)
        assertEquals(7, parsePrUrl("https://www.github.com/Kilo-Org/kilocode/pull/7")?.number)
    }

    @Test
    fun `parsePrHead reads head branch and repository`() {
        val same = parsePrHead("""{"headRefName":"feature/login","title":"x","isCrossRepository":false}""")
        assertEquals("feature/login", same.ref)
        assertFalse(same.cross)

        val fork = parsePrHead(
            """{"headRefName":"patch-1","isCrossRepository":true,"headRepositoryOwner":{"login":"Contributor"}}""",
        )
        assertEquals("patch-1", fork.ref)
        assertTrue(fork.cross)
        assertEquals("Contributor", fork.owner)

        assertEquals(PrHead(), parsePrHead("not json"))
    }

    @Test
    fun `prBranchName prefixes fork heads and falls back to the pr number`() {
        assertEquals("feature/login", prBranchName(PrHead("feature/login"), 7))
        assertEquals("contributor/patch-1", prBranchName(PrHead("patch-1", cross = true, owner = "Contributor"), 7))
        // A cross-repo PR whose owner gh did not report still needs a usable branch name.
        assertEquals("patch-1", prBranchName(PrHead("patch-1", cross = true), 7))
        assertEquals("pr-7", prBranchName(PrHead(), 7))
    }

    @Test
    fun `prTargets keeps the main tree and skips hidden detached and prunable entries`() {
        val items = listOf(
            WorktreeDto("/repo", "repo", "main", "/repo", main = true),
            WorktreeDto("/repo/.kilo/worktrees/a", "a", "feature/a", "/repo/.kilo/worktrees/a"),
            WorktreeDto("/repo/.kilo/worktrees/b", "b", "feature/b", "/repo/.kilo/worktrees/b"),
            WorktreeDto("/repo/.kilo/worktrees/detached", "detached", "(detached)", "/repo/.kilo/worktrees/detached"),
            WorktreeDto("/repo/.kilo/worktrees/gone", "gone", "feature/gone", "/repo/.kilo/worktrees/gone", prunable = true),
        )

        val hidden = prPaths(listOf("/repo/.kilo/worktrees/../worktrees/b/"))
        assertEquals(listOf("/repo", "/repo/.kilo/worktrees/a"), prTargets(items, hidden).map { it.path })
    }

    @Test
    fun `baseBranch reads the main tree branch and ignores a detached one`() {
        val main = WorktreeDto("/repo", "repo", "main", "/repo", main = true)
        val linked = WorktreeDto("/repo/.kilo/worktrees/a", "a", "feature/a", "/repo/.kilo/worktrees/a")

        assertEquals("main", baseBranch(listOf(main, linked)))
        assertNull(baseBranch(listOf(main.copy(branch = "(detached)"), linked)))
        assertNull(baseBranch(listOf(linked)))
    }

    @Test
    fun `list exposes the saved base branch recorded for a worktree`() = runBlocking {
        initRepo()
        val main = output(repo, "branch", "--show-current").trim()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/base", main)).worktree)
        val file = metadata(Path.of(created.path), "kilo-agent-manager-metadata.json")
        Files.writeString(file, """{"parentBranch":"release","remote":"upstream"}""")

        val listed = api.list(repo.toString()).worktrees.first { it.path == created.path }

        assertEquals("release", listed.parentBranch)
        assertEquals("upstream", listed.remote)
        assertTrue(listed.parentBranchRecorded)
    }

    @Test
    fun `list and stats tolerate malformed metadata field types`() = runBlocking {
        initRepo()
        val main = output(repo, "branch", "--show-current").trim()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/base", main)).worktree)
        val file = metadata(Path.of(created.path), "kilo-agent-manager-metadata.json")
        Files.writeString(file, """{"parentBranch":{"bad":true},"remote":["origin"],"startRef":42}""")

        val listed = api.list(repo.toString()).worktrees.first { it.path == created.path }
        val item = api.stats(repo.toString()).items.first { it.path == created.path }

        assertFalse(listed.parentBranchRecorded)
        assertEquals(main, listed.parentBranch)
        assertFalse(item.unavailable)
    }

    @Test
    fun `list splits a legacy remote-prefixed base only for a known remote`() = runBlocking {
        initRepo()
        git(repo, "remote", "add", "origin", remote.toString())
        val main = output(repo, "branch", "--show-current").trim()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/base", main)).worktree)
        val file = metadata(Path.of(created.path), "kilo-agent-manager-metadata.json")

        Files.writeString(file, """{"parentBranch":"origin/main"}""")
        val prefixed = api.list(repo.toString()).worktrees.first { it.path == created.path }
        assertEquals("main", prefixed.parentBranch)
        assertEquals("origin", prefixed.remote)
        assertTrue(prefixed.parentBranchRecorded)

        Files.writeString(file, """{"parentBranch":"release/1.0"}""")
        val branch = api.list(repo.toString()).worktrees.first { it.path == created.path }
        assertEquals("release/1.0", branch.parentBranch)
        assertNull(branch.remote)
    }

    @Test
    fun `list marks the main branch as unconfirmed when no metadata was recorded`() = runBlocking {
        initRepo()
        val main = output(repo, "branch", "--show-current").trim()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/base", main)).worktree)
        Files.deleteIfExists(metadata(Path.of(created.path), "kilo-agent-manager-metadata.json"))

        val listed = api.list(repo.toString()).worktrees.first { it.path == created.path }

        assertEquals(main, listed.parentBranch)
        assertNull(listed.remote)
        assertFalse(listed.parentBranchRecorded)
    }

    @Test
    fun `create records the base branch for later updates`() = runBlocking {
        initRepo()
        val main = output(repo, "branch", "--show-current").trim()
        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/base", main)).worktree)
        val file = metadata(Path.of(created.path), "kilo-agent-manager-metadata.json")

        assertTrue(Files.exists(file), "create should record the saved base")
        assertEquals(main, created.parentBranch)
        assertTrue(created.parentBranchRecorded)
        val listed = api.list(repo.toString()).worktrees.first { it.path == created.path }
        assertEquals(main, listed.parentBranch)
    }

    @Test
    fun `fetchPrBranch tracks the head branch for a same-repo pull request`() {
        initRepo()
        val origin = originWith(pull = 7, head = "feature/login")

        val failure = fetchPrBranch(runner(repo), 7, PrHead("feature/login"), "feature/login")

        assertNull(failure, "same-repo import should succeed")
        assertEquals("origin", config("branch.feature/login.remote"))
        assertEquals("refs/heads/feature/login", config("branch.feature/login.merge"))
        assertEquals(
            head(origin, "refs/heads/feature/login"),
            head(repo, "refs/heads/feature/login"),
            "local branch should point at the fetched head",
        )
    }

    @Test
    fun `fetchPrBranch falls back to the pull ref when the head branch is gone`() {
        initRepo()
        val origin = originWith(pull = 7, head = "feature/login")
        git(origin, "update-ref", "-d", "refs/heads/feature/login")

        val failure = fetchPrBranch(runner(repo), 7, PrHead("feature/login"), "feature/login")

        assertNull(failure, "import should fall back to the pull ref")
        assertEquals("refs/pull/7/head", config("branch.feature/login.merge"))
        assertEquals(head(origin, "refs/pull/7/head"), head(repo, "refs/heads/feature/login"))
    }

    @Test
    fun `fetchPrBranch tracks the pull ref for a fork pull request`() {
        initRepo()
        val origin = originWith(pull = 7, head = "patch-1")
        // A fork head is not on origin at all; only the pull ref can reach it.
        git(origin, "update-ref", "-d", "refs/heads/patch-1")
        val fork = PrHead("patch-1", cross = true, owner = "contributor")

        val failure = fetchPrBranch(runner(repo), 7, fork, prBranchName(fork, 7))

        assertNull(failure, "fork import should succeed")
        assertEquals("origin", config("branch.contributor/patch-1.remote"))
        assertEquals("refs/pull/7/head", config("branch.contributor/patch-1.merge"))
        assertEquals(head(origin, "refs/pull/7/head"), head(repo, "refs/heads/contributor/patch-1"))
    }

    @Test
    fun `fetchPrBranch force updates a branch left by an earlier import`() {
        initRepo()
        val origin = originWith(pull = 7, head = "feature/login")
        git(repo, "branch", "feature/login")

        val failure = fetchPrBranch(runner(repo), 7, PrHead("feature/login"), "feature/login")

        assertNull(failure, "re-import should refresh the stale branch")
        assertEquals(head(origin, "refs/heads/feature/login"), head(repo, "refs/heads/feature/login"))
    }

    @Test
    fun `fetchPrBranch reports the failing command`() {
        initRepo()

        val failure = fetchPrBranch(runner(repo), 7, PrHead("feature/login"), "feature/login")

        assertNotNull(failure, "a repo without origin cannot fetch a pull request")
        assertFalse(failure.ok)
    }

    @Test
    fun `fetchPrBranch prunes a stale remote-tracking ref and retries`() {
        initRepo()
        val origin = originWith(pull = 7, head = "docs/auto-sync/jetbrains")
        // A branch deleted upstream ("docs/auto-sync") leaves this local tracking ref behind. It
        // occupies the path a nested head ("docs/auto-sync/jetbrains") needs, the exact directory/
        // file ref conflict reported against PR imports.
        git(repo, "update-ref", "refs/remotes/origin/docs/auto-sync", "HEAD")

        val failure = fetchPrBranch(runner(repo), 7, PrHead("docs/auto-sync/jetbrains"), "docs/auto-sync/jetbrains")

        assertNull(failure, "a stale remote-tracking ref should be pruned and the fetch retried")
        assertEquals(
            head(origin, "refs/heads/docs/auto-sync/jetbrains"),
            head(repo, "refs/heads/docs/auto-sync/jetbrains"),
        )
    }

    @Test
    fun `fetchPrBranch does not prune for a failure unrelated to a ref conflict`() {
        // A repository cannot hold both `refs/heads/docs/auto-sync` and
        // `refs/heads/docs/auto-sync/jetbrains` at once — the blocking side of a directory/file
        // conflict against a single remote is therefore always stale relative to that remote's
        // current state, so pruning always recovers it (see the test above). What still needs
        // covering is that an unrelated failure (e.g. no network) is reported as-is, without
        // speculatively running `remote prune` first.
        val calls = mutableListOf<List<String>>()
        val run = fun(args: List<String>): CmdOut {
            calls += args
            return if (args.first() == "fetch") CmdOut(1, "", "fatal: unable to access remote: Could not resolve host") else CmdOut(0, "", "")
        }

        val failure = fetchPrBranch(run, 7, PrHead("feature/login"), "feature/login")

        assertNotNull(failure, "a network failure should be reported")
        assertFalse(refConflict(failure), "this failure is not a ref conflict")
        assertTrue(calls.none { it.firstOrNull() == "remote" }, "prune must only run after a confirmed ref conflict: $calls")
    }

    @Test
    fun `parsePr reads title from gh output`() {
        val pull = assertNotNull(parsePr("/repo/.kilo/worktrees/feature-x", """
            {"number":12,"state":"OPEN","isDraft":false,"url":"https://example.test/pr/12","title":"  Fix login bug  "}
        """.trimIndent()))

        assertEquals("/repo/.kilo/worktrees/feature-x", pull.path)
        assertEquals(12, pull.number)
        assertEquals(GhState.OPEN, pull.state)
        assertEquals("https://example.test/pr/12", pull.url)
        assertEquals("Fix login bug", pull.title)
    }

    @Test
    fun `parsePr defaults review and checks when gh did not report them`() {
        val pull = assertNotNull(parsePr("/repo", """{"number":1,"state":"OPEN","url":"https://pr/1"}"""))

        // The scalar fallback and repositories with no review or CI land here, so "nothing to show"
        // has to be the default rather than an optimistic pass.
        assertEquals(GhReview.NONE, pull.review)
        assertEquals(GhChecks.NONE, pull.checks.state)
        assertEquals(GhChecksDto(), pull.checks)
        assertEquals(GhMerge.UNKNOWN, pull.merge, "a merge verdict nobody gave is not a clean merge")
    }

    @Test
    fun `parsePr carries the merge verdict gh reported`() {
        val pull = assertNotNull(
            parsePr("/repo", """{"number":1,"state":"OPEN","url":"https://pr/1","mergeable":"CONFLICTING"}"""),
        )

        assertEquals(GhMerge.CONFLICTING, pull.merge)
    }

    @Test
    fun `parseMerge maps every github mergeable answer`() {
        assertEquals(GhMerge.CONFLICTING, parseMerge(obj("""{"mergeable":"CONFLICTING"}""")))
        assertEquals(GhMerge.CLEAN, parseMerge(obj("""{"mergeable":"MERGEABLE"}""")))
        // GitHub recomputes mergeability after every push and answers UNKNOWN until it finishes, so an
        // unsettled or missing verdict must not read as a clean merge.
        assertEquals(GhMerge.UNKNOWN, parseMerge(obj("""{"mergeable":"UNKNOWN"}""")))
        assertEquals(GhMerge.UNKNOWN, parseMerge(obj("""{"mergeable":null}""")))
        assertEquals(GhMerge.UNKNOWN, parseMerge(obj("{}")))
    }

    @Test
    fun `parseReview maps every github review decision`() {
        assertEquals(GhReview.APPROVED, parseReview(obj("""{"reviewDecision":"APPROVED"}""")))
        assertEquals(GhReview.CHANGES_REQUESTED, parseReview(obj("""{"reviewDecision":"CHANGES_REQUESTED"}""")))
        assertEquals(GhReview.PENDING, parseReview(obj("""{"reviewDecision":"REVIEW_REQUIRED"}""")))
        // A repository that requires no review reports an empty decision rather than omitting it.
        assertEquals(GhReview.NONE, parseReview(obj("""{"reviewDecision":""}""")))
        assertEquals(GhReview.NONE, parseReview(obj("""{"reviewDecision":null}""")))
        assertEquals(GhReview.NONE, parseReview(obj("{}")))
    }

    @Test
    fun `parseChecks counts a mixed rollup and lets failure win`() {
        val checks = parseChecks(
            obj(
                """
                {"statusCheckRollup":[
                  {"conclusion":"SUCCESS"},
                  {"conclusion":"SUCCESS"},
                  {"conclusion":"FAILURE"},
                  {"conclusion":"","status":"IN_PROGRESS"},
                  {"conclusion":"SKIPPED"}
                ]}
                """.trimIndent(),
            ),
        )

        // A red build stays red however many jobs are still queued behind it.
        assertEquals(GhChecks.FAILED, checks.state)
        assertEquals(4, checks.total, "skipped checks are excluded, matching GitHub's own count")
        assertEquals(2, checks.passed)
        assertEquals(1, checks.failed)
        assertEquals(1, checks.pending)
    }

    @Test
    fun `parseChecks reads a running check from status when conclusion is still empty`() {
        val checks = parseChecks(obj("""{"statusCheckRollup":[{"conclusion":"","status":"IN_PROGRESS"}]}"""))

        assertEquals(GhChecks.PENDING, checks.state)
        assertEquals(1, checks.pending)
    }

    @Test
    fun `parseChecks reads a legacy commit status from state`() {
        // Commit statuses carry `state` and never `conclusion`, unlike check runs.
        assertEquals(GhChecks.PASSED, parseChecks(obj("""{"statusCheckRollup":[{"state":"SUCCESS"}]}""")).state)
        assertEquals(GhChecks.FAILED, parseChecks(obj("""{"statusCheckRollup":[{"state":"ERROR"}]}""")).state)
    }

    @Test
    fun `parseChecks reports none for an absent or empty rollup`() {
        assertEquals(GhChecks.NONE, parseChecks(obj("{}")).state)
        assertEquals(GhChecks.NONE, parseChecks(obj("""{"statusCheckRollup":[]}""")).state)
        // Every check skipped is still nothing to report, not a pass.
        assertEquals(GhChecks.NONE, parseChecks(obj("""{"statusCheckRollup":[{"conclusion":"SKIPPED"}]}""")).state)
    }

    @Test
    fun `parsePrNodeId reads the node id and tolerates gh answering without one`() {
        assertEquals("PR_kwDOAbCdEf", parsePrNodeId("""{"id":"  PR_kwDOAbCdEf  ","number":1}"""))
        assertEquals("", parsePrNodeId("""{"number":1}"""))
        assertEquals("", parsePrNodeId("""{"id":null}"""))
        assertEquals("", parsePrNodeId("not json"))
    }

    @Test
    fun `parseThreads counts unresolved conversations`() {
        val comments = parseThreads(
            """
            {"data":{"node":{"reviewThreads":{"totalCount":4,"nodes":[
              {"isResolved":false},
              {"isResolved":true},
              {"isResolved":false},
              {"isResolved":true}
            ]}}}}
            """.trimIndent(),
        )

        assertEquals(2, comments.unresolved)
        assertEquals(4, comments.total)
    }

    @Test
    fun `parseThreads counts an outdated conversation nobody resolved`() {
        // GitHub's own unresolved-conversation number includes threads whose lines have moved on, and a
        // reviewer still expects a reply to one.
        val comments = parseThreads(
            """{"data":{"node":{"reviewThreads":{"totalCount":1,"nodes":[{"isResolved":false,"isOutdated":true}]}}}}""",
        )

        assertEquals(1, comments.unresolved)
    }

    @Test
    fun `parseThreads treats a missing flag as unresolved`() {
        // The flag is only absent when GitHub omitted it, which is not evidence anyone resolved the thread.
        val comments = parseThreads("""{"data":{"node":{"reviewThreads":{"nodes":[{},{"isResolved":true}]}}}}""")

        assertEquals(1, comments.unresolved)
        assertEquals(2, comments.total, "the node count stands in for an absent totalCount")
    }

    @Test
    fun `parseThreads reports nothing for an absent, empty, or malformed payload`() {
        assertEquals(GhCommentsDto(), parseThreads("""{"data":{"node":{"reviewThreads":{"totalCount":0,"nodes":[]}}}}"""))
        assertEquals(GhCommentsDto(), parseThreads("""{"data":{"node":null}}"""))
        assertEquals(GhCommentsDto(), parseThreads("""{"data":{}}"""))
        assertEquals(GhCommentsDto(), parseThreads("{}"))
        assertEquals(GhCommentsDto(), parseThreads(""))
        assertEquals(GhCommentsDto(), parseThreads("not json"))
    }

    @Test
    fun `parseThreads keeps a total past the query page while the unresolved count cannot`() {
        // The query asks for the first 100 threads, so `totalCount` is the only honest total past that.
        val nodes = List(100) { """{"isResolved":false}""" }.joinToString(",")
        val comments = parseThreads("""{"data":{"node":{"reviewThreads":{"totalCount":137,"nodes":[$nodes]}}}}""")

        assertEquals(100, comments.unresolved)
        assertEquals(137, comments.total)
    }

    @Test
    fun `checkState treats an unrecognised verdict as pending`() {
        assertEquals(CheckState.PASSED, checkState("NEUTRAL"))
        assertEquals(CheckState.FAILED, checkState("TIMED_OUT"))
        assertEquals(CheckState.FAILED, checkState("CANCELLED"))
        assertEquals(CheckState.SKIPPED, checkState("SKIPPED"))
        // A name nobody recognises has not reported success; calling it a failure would paint rows red
        // the next time GitHub adds a status.
        assertEquals(CheckState.PENDING, checkState("SOMETHING_NEW"))
        assertEquals(CheckState.PENDING, checkState(null))
    }

    private fun obj(raw: String) = Json.parseToJsonElement(raw) as JsonObject

    @Test
    fun `branchStatus reports plain checkout and linked worktree`() = runBlocking {
        initRepo()

        val main = api.branchStatus(repo.toString())
        assertFalse(main.worktree, "main checkout is not a linked worktree")
        assertTrue(main.branch.isNotBlank(), "main checkout should report a branch")

        val created = assertNotNull(api.create(repo.toString(), CreateWorktreeRequestDto("feature/x")).worktree)
        val wt = api.branchStatus(created.path)
        assertTrue(wt.worktree, "a linked worktree should be detected")
        assertEquals("feature/x", wt.branch)
    }

    @Test
    fun `worktree transfer round trips changes without touching the source`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("tracked.txt"), "original\n")
        git(repo, "add", "tracked.txt")
        git(repo, "commit", "-m", "add tracked")
        // Staged new file, an unstaged modification to a tracked file, an untracked text file,
        // and an untracked binary file.
        Files.writeString(repo.resolve("staged.txt"), "staged content\n")
        git(repo, "add", "staged.txt")
        Files.writeString(repo.resolve("tracked.txt"), "modified\n")
        Files.writeString(repo.resolve("untracked.txt"), "brand new\n")
        val binary = byteArrayOf(0, 1, 2, 3, 0, 5, 127, -1)
        Files.write(repo.resolve("blob.bin"), binary)

        preserved {
            captured { snapshot ->
                val target = target()
                val result = WorktreeTransfer.apply(snapshot, target)
                assertTrue(result.ok, "apply should succeed: ${result.error}")

                assertEquals("modified\n", Files.readString(target.resolve("tracked.txt")))
                assertEquals("original\n", output(target, "show", ":tracked.txt"))
                assertEquals("staged content\n", Files.readString(target.resolve("staged.txt")))
                assertEquals("staged content\n", output(target, "show", ":staged.txt"))
                assertEquals("brand new\n", Files.readString(target.resolve("untracked.txt")))
                assertContentEquals(binary, Files.readAllBytes(target.resolve("blob.bin")))
            }
        }
    }

    @Test
    fun `worktree transfer reports failure when a staged patch cannot apply`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("staged.txt"), "staged content\n")
        git(repo, "add", "staged.txt")

        preserved {
            captured { snapshot ->
                val target = target()
                Files.writeString(target.resolve("staged.txt"), "conflicting\n")

                preserved(target) {
                    val result = WorktreeTransfer.apply(snapshot, target)

                    assertFalse(result.ok, "apply should fail when the patch conflicts")
                    assertTrue(assertNotNull(result.error).contains("staged.txt"), result.error)
                }
            }
        }
    }

    @Test
    fun `capture fails instead of reporting a clean tree when git cannot run`() {
        // No git repository: a failed capture must throw rather than look like "nothing to move".
        val err = failure(repo)

        assertTrue(err.message.orEmpty().contains("git rev-parse"), "capture failure should explain itself: $err")
    }

    @Test
    fun `moveToWorktree rejects unresolved merge conflicts before creating a worktree`() = runBlocking {
        initRepo()
        diverge("README.md")

        conflicted("README.md")
    }

    @Test
    fun `moveToWorktree emits ERROR when capture fails`() = runBlocking {
        val events = api.moveToWorktree(repo.toString(), "ses_1", "feature/x").toList()

        assertEquals(listOf(MoveStage.CAPTURING, MoveStage.ERROR), events.map { it.stage })
        assertTrue(assertNotNull(events.last().error).isNotBlank(), "the error event should explain the failure")
        assertFalse(Files.exists(repo.resolve(".kilo/worktrees/feature-x")))
    }

    @Test
    fun `moveToWorktree rolls back the created worktree when a later stage throws`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("untracked.txt"), "brand new\n")

        // The fork resolves a project-level service that no plain unit test provides, so this move
        // throws after the worktree exists — exactly the case that used to end the flow silently.
        preserved {
            val events = api.moveToWorktree(repo.toString(), "ses_1", "feature/x").toList()

            assertEquals(
                listOf(MoveStage.CAPTURING, MoveStage.CREATING, MoveStage.TRANSFERRING, MoveStage.FORKING, MoveStage.ERROR),
                events.map { it.stage },
            )
            assertTrue(assertNotNull(events.last().error).isNotBlank())
            absent()
        }
    }

    @Test
    fun `moveToWorktree without a session copies changes and skips forking`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("README.md"), "hello edited\n")
        Files.writeString(repo.resolve("untracked.txt"), "brand new\n")

        // No session to fork, so the flow must run to DONE instead of throwing in the fork stage.
        val events = api.moveToWorktree(repo.toString(), null, "feature/x").toList()

        assertEquals(
            listOf(MoveStage.CAPTURING, MoveStage.CREATING, MoveStage.TRANSFERRING, MoveStage.DONE),
            events.map { it.stage },
        )
        val done = events.last()
        assertNull(done.session, "a session-less move must not report a forked session")
        val worktree = assertNotNull(done.worktree)
        val target = Path.of(worktree.path)
        assertEquals("hello edited\n", Files.readString(target.resolve("README.md")))
        assertEquals("brand new\n", Files.readString(target.resolve("untracked.txt")))
        // The transfer is a copy: the source keeps its work.
        assertEquals("hello edited\n", Files.readString(repo.resolve("README.md")))
    }

    @Test
    fun `moveToWorktree rejects unresolved conflicts left by a stash pop without a MERGE_HEAD marker`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("README.md"), "stashed\n")
        git(repo, "stash", "push")
        Files.writeString(repo.resolve("README.md"), "advanced\n")
        git(repo, "commit", "-am", "advance")
        val popped = runner(repo)(listOf("stash", "pop"))
        assertFalse(popped.ok, "the fixture must produce an unresolved stash conflict")
        assertFalse(
            Files.exists(metadata(repo, "MERGE_HEAD")),
            "this fixture must reproduce a conflict with no MERGE_HEAD marker",
        )

        conflicted("README.md")
    }

    @Test
    fun `moveToWorktree rejects merge conflicts even alongside unrelated staged and unstaged edits`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("other.txt"), "line\n")
        git(repo, "add", "other.txt")
        git(repo, "commit", "-m", "add other")
        diverge("README.md")
        Files.writeString(repo.resolve("other.txt"), "staged change\n")
        git(repo, "add", "other.txt")
        Files.writeString(repo.resolve("other.txt"), "unstaged change\n")
        Files.write(repo.resolve("untracked.bin"), byteArrayOf(0, 1, -1, 127))
        assertEquals("staged change\n", output(repo, "show", ":other.txt"))
        assertEquals("MM other.txt\u0000", output(repo, "status", "--porcelain=v1", "-z", "--", "other.txt"))

        conflicted("README.md")
    }

    @Test
    fun `moveToWorktree rejects an add-add conflict with no common ancestor stage`() = runBlocking {
        initRepo()
        diverge("new.txt")

        conflicted("new.txt", stages = listOf("2", "3"))
    }

    @Test
    fun `moveToWorktree lists every conflicted path exactly once when multiple files conflict`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("b.txt"), "base\n")
        git(repo, "add", "b.txt")
        git(repo, "commit", "-m", "add b")
        diverge("README.md", "b.txt")

        conflicted("README.md", "b.txt")
    }

    @Test
    fun `moveToWorktree reports conflicted filenames without quoting or splitting control characters`() = runBlocking {
        assumeFalse(SystemInfo.isWindows, "Windows forbids quotes and control characters in filenames")
        initRepo()
        val name = "my \"文件\"\tname\n.md"
        Files.writeString(repo.resolve(name), "hello\n")
        git(repo, "add", name)
        git(repo, "commit", "-m", "add unusual filename")
        diverge(name)

        conflicted(name)
    }

    @Test
    fun `moveToWorktree rejects a merge conflict outside the given subdirectory`() = runBlocking {
        initRepo()
        Files.createDirectories(repo.resolve("sub"))
        Files.writeString(repo.resolve("sub/file.txt"), "hello\n")
        git(repo, "add", "sub/file.txt")
        git(repo, "commit", "-m", "add sub file")
        diverge("README.md")

        conflicted("README.md", dir = repo.resolve("sub"))
    }

    @Test
    fun `moveToWorktree from a subdirectory transfers root nested and sibling paths without flattening`() = runBlocking {
        initRepo()
        val tracked = listOf("README.md", "sub/nested/tracked.txt", "sibling/tracked.txt")
        tracked.forEach { name ->
            Files.createDirectories(repo.resolve(name).parent)
            Files.writeString(repo.resolve(name), "base $name\n")
        }
        git(repo, "add", "--", *tracked.toTypedArray())
        git(repo, "commit", "-m", "add nested files")
        tracked.forEach { Files.writeString(repo.resolve(it), "staged $it\n") }
        git(repo, "add", "--", *tracked.toTypedArray())
        tracked.forEach { Files.writeString(repo.resolve(it), "unstaged $it\n") }
        val untracked = listOf("notes.txt", "sub/nested/notes.txt", "sibling/notes.txt")
        untracked.forEach { Files.writeString(repo.resolve(it), "untracked $it\n") }
        val rev = head(repo, "HEAD")

        preserved {
            val events = api.moveToWorktree(repo.resolve("sub").toString(), null, "feature/x").toList()

            assertEquals(
                listOf(MoveStage.CAPTURING, MoveStage.CREATING, MoveStage.TRANSFERRING, MoveStage.DONE),
                events.map { it.stage },
                events.last().error,
            )
            val target = Path.of(assertNotNull(events.last().worktree).path)
            assertEquals(rev, head(target, "HEAD"))
            tracked.forEach { name ->
                assertEquals("staged $name\n", output(target, "show", ":$name"))
                assertEquals("unstaged $name\n", Files.readString(target.resolve(name)))
                assertEquals("MM $name\u0000", output(target, "status", "--porcelain=v1", "-z", "--", name))
            }
            untracked.forEach { name ->
                assertEquals("untracked $name\n", Files.readString(target.resolve(name)))
            }
            assertEquals(
                untracked.toSet(),
                output(target, "ls-files", "--others", "--exclude-standard", "-z").split('\u0000').filter { it.isNotEmpty() }.toSet(),
            )
            assertFalse(Files.exists(target.resolve("tracked.txt")))
            assertFalse(Files.exists(target.resolve("nested")))
        }
    }

    @Test
    fun `moveToWorktree from a linked checkout captures its own HEAD index and files instead of the main checkout`() = runBlocking {
        initRepo()
        val source = remote.resolve("source")
        git(repo, "worktree", "add", "-b", "source", source.toString())
        Files.writeString(source.resolve("README.md"), "linked base\n")
        git(source, "commit", "-am", "advance linked checkout")
        val rev = head(source, "HEAD")
        assertFalse(rev == head(repo, "HEAD"), "linked and main fixtures must have different commits")
        Files.writeString(repo.resolve("README.md"), "main staged\n")
        git(repo, "add", "README.md")
        Files.writeString(repo.resolve("README.md"), "main unstaged\n")
        Files.writeString(repo.resolve("notes.txt"), "main notes\n")
        Files.writeString(repo.resolve("main-only.txt"), "main only\n")
        Files.writeString(source.resolve("README.md"), "linked staged\n")
        git(source, "add", "README.md")
        Files.writeString(source.resolve("README.md"), "linked unstaged\n")
        Files.writeString(source.resolve("notes.txt"), "linked notes\n")
        Files.createDirectories(source.resolve("sub"))

        preserved {
            preserved(source) {
                val events = api.moveToWorktree(source.resolve("sub").toString(), null, "feature/x").toList()

                assertEquals(
                    listOf(MoveStage.CAPTURING, MoveStage.CREATING, MoveStage.TRANSFERRING, MoveStage.DONE),
                    events.map { it.stage },
                    events.last().error,
                )
                val target = Path.of(assertNotNull(events.last().worktree).path)
                assertEquals(repo.resolve(".kilo/worktrees/feature-x").toRealPath(), target.toRealPath())
                assertEquals(rev, head(target, "HEAD"))
                assertEquals("linked staged\n", output(target, "show", ":README.md"))
                assertEquals("linked unstaged\n", Files.readString(target.resolve("README.md")))
                assertEquals("MM README.md\u0000", output(target, "status", "--porcelain=v1", "-z", "--", "README.md"))
                assertEquals("linked notes\n", Files.readString(target.resolve("notes.txt")))
                assertFalse(Files.exists(target.resolve("main-only.txt")))
                assertFalse(Files.exists(source.resolve(".kilo/worktrees/feature-x")))
            }
        }
    }

    @Test
    fun `worktree transfer preserves staged and unstaged edits to the same file`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("README.md"), "staged version\n")
        git(repo, "add", "README.md")
        Files.writeString(repo.resolve("README.md"), "unstaged version\n")

        preserved {
            captured { snapshot ->
                assertEquals(head(repo, "HEAD"), snapshot.head)
                val target = target()
                val result = WorktreeTransfer.apply(snapshot, target)

                assertTrue(result.ok, "apply should succeed: ${result.error}")
                assertEquals("staged version\n", output(target, "show", ":README.md"))
                assertEquals("unstaged version\n", Files.readString(target.resolve("README.md")))
                assertEquals("MM README.md\u0000", output(target, "status", "--porcelain=v1", "-z", "--", "README.md"))
            }
        }
    }

    @Test
    fun `worktree transfer preserves staged and unstaged versions of the same tracked binary`() = runBlocking {
        initRepo()
        Files.write(repo.resolve("blob.bin"), byteArrayOf(0, 1, 2, 3, 4, 5, 127, -1))
        git(repo, "add", "blob.bin")
        git(repo, "commit", "-m", "add binary")
        val staged = byteArrayOf(9, 8, 7, 0, 6, 5, -1, 127)
        Files.write(repo.resolve("blob.bin"), staged)
        git(repo, "add", "blob.bin")
        val index = head(repo, ":blob.bin")
        val unstaged = byteArrayOf(0, -1, 5, 6, 7, 8, 9, 10)
        Files.write(repo.resolve("blob.bin"), unstaged)

        preserved {
            captured { snapshot ->
                assertTrue(Files.readString(assertNotNull(snapshot.staged)).contains("GIT binary patch"))
                assertTrue(Files.readString(assertNotNull(snapshot.unstaged)).contains("GIT binary patch"))
                val target = target()
                val result = WorktreeTransfer.apply(snapshot, target)

                assertTrue(result.ok, "apply should succeed: ${result.error}")
                assertEquals(index, head(target, ":blob.bin"))
                assertContentEquals(unstaged, Files.readAllBytes(target.resolve("blob.bin")))
                assertEquals("MM blob.bin\u0000", output(target, "status", "--porcelain=v1", "-z", "--", "blob.bin"))
            }
        }
    }

    @Test
    fun `worktree transfer round trips untracked Unicode quoted and control character filenames`() = runBlocking {
        assumeFalse(SystemInfo.isWindows, "Windows forbids quotes and control characters in filenames")
        initRepo()
        val names = listOf("my new file.txt", "文件.txt", "quoted \"name\"\twith\nlines.txt")
        names.forEach { Files.writeString(repo.resolve(it), "content for $it\n") }

        preserved {
            captured { snapshot ->
                assertEquals(names.toSet(), snapshot.untracked.keys)
                val target = target()
                val result = WorktreeTransfer.apply(snapshot, target)

                assertTrue(result.ok, "apply should succeed: ${result.error}")
                names.forEach { name ->
                    assertEquals("content for $name\n", Files.readString(target.resolve(name)))
                }
                assertEquals(
                    names.toSet(),
                    output(target, "ls-files", "--others", "--exclude-standard", "-z").split('\u0000').filter { it.isNotEmpty() }.toSet(),
                )
            }
        }
    }

    @Test
    fun `captured tracked and untracked content survives edits to the source after capture`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("README.md"), "staged version\n")
        git(repo, "add", "README.md")
        Files.writeString(repo.resolve("README.md"), "unstaged version\n")
        Files.writeString(repo.resolve("untracked.txt"), "original\n")

        captured { snapshot ->
            val copy = assertNotNull(snapshot.untracked["untracked.txt"])
            assertFalse(copy.toRealPath().startsWith(repo.toRealPath()), "the snapshot must own an independent temporary copy")
            Files.writeString(repo.resolve("README.md"), "mutated after capture\n")
            git(repo, "add", "README.md")
            Files.writeString(repo.resolve("untracked.txt"), "mutated after capture\n")
            assertEquals("original\n", Files.readString(copy))

            preserved {
                val target = target()
                val result = WorktreeTransfer.apply(snapshot, target)

                assertTrue(result.ok, "apply should succeed: ${result.error}")
                assertEquals("staged version\n", output(target, "show", ":README.md"))
                assertEquals("unstaged version\n", Files.readString(target.resolve("README.md")))
                assertEquals("original\n", Files.readString(target.resolve("untracked.txt")))
            }
        }
    }

    @Test
    fun `captured untracked file content survives deletion of the source after capture`() = runBlocking {
        initRepo()
        val bytes = byteArrayOf(0, -1, 127, 10, 13)
        Files.write(repo.resolve("untracked.bin"), bytes)

        captured { snapshot ->
            val copy = assertNotNull(snapshot.untracked["untracked.bin"])
            Files.delete(repo.resolve("untracked.bin"))
            assertContentEquals(bytes, Files.readAllBytes(copy))

            preserved {
                val target = target()
                val result = WorktreeTransfer.apply(snapshot, target)

                assertTrue(result.ok, "apply should succeed: ${result.error}")
                assertContentEquals(bytes, Files.readAllBytes(target.resolve("untracked.bin")))
                assertFalse(Files.exists(repo.resolve("untracked.bin")), "apply must not recreate the deleted source")
            }
        }
    }

    @Test
    fun `worktree transfer reports failure when an unstaged patch cannot apply`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("README.md"), "unstaged version\n")

        preserved {
            captured { snapshot ->
                assertNull(snapshot.staged)
                assertNotNull(snapshot.unstaged)
                val target = target()
                Files.writeString(target.resolve("README.md"), "conflicting target\n")

                preserved(target) {
                    val result = WorktreeTransfer.apply(snapshot, target)

                    assertFalse(result.ok, "an unstaged patch failure must not report success")
                    val error = assertNotNull(result.error)
                    assertTrue(error.contains("Unstaged patch failed"), error)
                    assertTrue(error.contains("README.md"), error)
                }
            }
        }
    }

    @Test
    fun `worktree transfer reports a locked target index without changing its index or working files`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("README.md"), "staged version\n")
        git(repo, "add", "README.md")

        preserved {
            captured { snapshot ->
                assertNotNull(snapshot.staged)
                val target = target()
                val lock = metadata(target, "index.lock")
                Files.createFile(lock)
                try {
                    val index = metadata(target, "index")
                    val bytes = Files.readAllBytes(index)
                    preserved(target) {
                        val result = WorktreeTransfer.apply(snapshot, target)

                        assertFalse(result.ok, "apply must not report success when the target index is locked")
                        val error = assertNotNull(result.error)
                        assertTrue(error.contains("Staged patch failed"), error)
                        assertTrue(error.contains("index.lock"), error)
                        assertContentEquals(bytes, Files.readAllBytes(index), "a failed index write must leave the index intact")
                        assertTrue(Files.exists(lock), "apply must not remove another process's lock")
                    }
                } finally {
                    Files.deleteIfExists(lock)
                }
            }
        }
    }

    @Test
    fun `worktree transfer refuses to overwrite an existing untracked destination`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("untracked.txt"), "source content\n")

        preserved {
            captured { snapshot ->
                val target = target()
                Files.writeString(target.resolve("untracked.txt"), "keep target content\n")

                preserved(target) {
                    val result = WorktreeTransfer.apply(snapshot, target)

                    assertFalse(result.ok, "a pre-existing destination must not be overwritten")
                    assertTrue(assertNotNull(result.error).contains("untracked.txt"), result.error)
                }
            }
        }
    }

    @Test
    fun `worktree transfer fails when an untracked file cannot be written to the target`() = runBlocking {
        initRepo()
        Files.createDirectories(repo.resolve("sub"))
        Files.writeString(repo.resolve("sub/deep.txt"), "deep\n")

        preserved {
            captured { snapshot ->
                val target = target()
                Files.writeString(target.resolve("sub"), "blocking file\n")

                preserved(target) {
                    val result = WorktreeTransfer.apply(snapshot, target)

                    assertFalse(result.ok, "apply should fail when an untracked file cannot be written")
                    assertTrue(assertNotNull(result.error).contains("sub/deep.txt"), result.error)
                    assertFalse(Files.exists(target.resolve("sub/deep.txt")))
                }
            }
        }
    }

    @Test
    fun `worktree transfer names the untracked path when its captured copy is missing`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("untracked.txt"), "source content\n")

        preserved {
            captured { snapshot ->
                Files.delete(assertNotNull(snapshot.untracked["untracked.txt"]))
                val target = target()

                preserved(target) {
                    val result = WorktreeTransfer.apply(snapshot, target)

                    assertFalse(result.ok, "missing snapshot content must not be silently skipped")
                    assertTrue(assertNotNull(result.error).contains("untracked.txt"), result.error)
                    assertFalse(Files.exists(target.resolve("untracked.txt")))
                }
            }
        }
    }

    @Test
    fun `moveToWorktree rolls back the worktree and branch when copying an untracked file fails`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("README.md"), "staged version\n")
        git(repo, "add", "README.md")
        Files.writeString(repo.resolve("README.md"), "unstaged version\n")
        Files.createDirectories(repo.resolve("sub"))
        Files.writeString(repo.resolve("sub/deep.txt"), "source content\n")

        preserved {
            val events = api.moveToWorktree(repo.toString(), null, "feature/x").onEach { event ->
                if (event.stage == MoveStage.TRANSFERRING) {
                    val target = repo.resolve(".kilo/worktrees/feature-x")
                    assertTrue(Files.isDirectory(target))
                    assertEquals(head(repo, "HEAD"), head(repo, "refs/heads/feature/x"))
                    Files.writeString(target.resolve("sub"), "blocking file\n")
                }
            }.toList()

            assertEquals(
                listOf(MoveStage.CAPTURING, MoveStage.CREATING, MoveStage.TRANSFERRING, MoveStage.ERROR),
                events.map { it.stage },
            )
            assertTrue(assertNotNull(events.last().error).contains("sub/deep.txt"), events.last().error)
            assertNull(events.last().worktree)
            absent()
        }
    }

    @Test
    fun `moveToWorktree rejects oversized untracked content instead of moving a partial snapshot`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("README.md"), "staged version\n")
        git(repo, "add", "README.md")
        Files.writeString(repo.resolve("README.md"), "unstaged version\n")
        Files.writeString(repo.resolve("a-small.txt"), "capture before the oversized file\n")
        Files.write(repo.resolve("z-large.bin"), ByteArray(10 * 1024 * 1024 + 1) { (it % 251).toByte() })

        rejected {
            assertTrue(it.contains("z-large.bin"), it)
            assertTrue(it.contains("exceeds"), it)
            assertTrue(it.contains("10485760"), it)
            assertTrue(it.contains("limit"), it)
        }
    }

    @Test
    fun `moveToWorktree rejects an unreadable untracked regular file without creating a branch`() = runBlocking {
        assumeTrue(Files.getFileStore(repo).supportsFileAttributeView("posix"), "the fixture requires POSIX permissions")
        initRepo()
        val file = repo.resolve("unreadable.txt")
        Files.writeString(file, "must not be skipped\n")
        val permissions = Files.getPosixFilePermissions(file)

        preserved {
            Files.setPosixFilePermissions(file, emptySet())
            try {
                assumeFalse(Files.isReadable(file), "the fixture requires read access to be denied")
                val message = "Failed to capture untracked file unreadable.txt"
                assertTrue(assertNotNull(failure(repo).message).contains(message))
                val events = api.moveToWorktree(repo.toString(), null, "feature/x").toList()

                assertEquals(listOf(MoveStage.CAPTURING, MoveStage.ERROR), events.map { it.stage })
                assertTrue(assertNotNull(events.last().error).contains(message), events.last().error)
                assertNull(events.last().worktree)
                absent()
            } finally {
                Files.setPosixFilePermissions(file, permissions)
            }
        }
    }

    @Test
    fun `moveToWorktree preserves an untracked file symlink`() = runBlocking {
        assumeFalse(SystemInfo.isWindows, "creating symbolic links on Windows may require elevated privileges")
        initRepo()
        Files.writeString(repo.resolve("settings.txt"), "original\n")
        git(repo, "add", "settings.txt")
        git(repo, "commit", "-m", "settings")
        Files.writeString(repo.resolve("plain.txt"), "plain\n")
        Files.createSymbolicLink(repo.resolve("active.txt"), Path.of("settings.txt"))

        preserved {
            val target = moved()
            val link = target.resolve("active.txt")
            assertTrue(Files.isSymbolicLink(link))
            assertEquals("settings.txt", Files.readSymbolicLink(link).toString())
            assertEquals("original\n", Files.readString(link))
            Files.writeString(target.resolve("settings.txt"), "changed\n")
            assertEquals("changed\n", Files.readString(link))
            assertFalse(Files.isSymbolicLink(target.resolve("settings.txt")))
            assertEquals("plain\n", Files.readString(target.resolve("plain.txt")))
            assertFalse(Files.isSymbolicLink(target.resolve("plain.txt")))
        }
    }

    @Test
    fun `moveToWorktree preserves an untracked directory symlink`() = runBlocking {
        assumeFalse(SystemInfo.isWindows, "creating symbolic links on Windows may require elevated privileges")
        initRepo()
        Files.createSymbolicLink(repo.resolve("unsupported"), Path.of("."))

        preserved {
            val link = moved().resolve("unsupported")
            assertTrue(Files.isSymbolicLink(link))
            assertEquals(".", Files.readSymbolicLink(link).toString())
            assertFalse(Files.isRegularFile(link, LinkOption.NOFOLLOW_LINKS))
        }
    }

    @Test
    fun `moveToWorktree preserves a dangling untracked symlink`() = runBlocking {
        assumeFalse(SystemInfo.isWindows, "creating symbolic links on Windows may require elevated privileges")
        initRepo()
        Files.createSymbolicLink(repo.resolve("unreadable.txt"), Path.of("missing.txt"))

        preserved {
            val link = moved().resolve("unreadable.txt")
            assertTrue(Files.isSymbolicLink(link))
            assertEquals("missing.txt", Files.readSymbolicLink(link).toString())
            assertFalse(Files.exists(link))
        }
    }

    @Test
    fun `moveToWorktree preserves an untracked symlink that points outside the repo`() = runBlocking {
        assumeFalse(SystemInfo.isWindows, "creating symbolic links on Windows may require elevated privileges")
        initRepo()
        val outside = Files.createTempFile("kilo-secret", ".txt")
        Files.writeString(outside, "secret\n")
        val rel = repo.relativize(outside).toString()
        try {
            Files.createSymbolicLink(repo.resolve("leak.txt"), Path.of(rel))
            preserved {
                val link = moved().resolve("leak.txt")
                assertTrue(Files.isSymbolicLink(link))
                assertEquals(rel, Files.readSymbolicLink(link).toString())
                assertFalse(Files.isRegularFile(link, LinkOption.NOFOLLOW_LINKS))
            }
        } finally {
            Files.deleteIfExists(outside)
        }
    }

    @Test
    fun `worktree transfer replaces an existing file with an untracked symlink`() = runBlocking {
        assumeFalse(SystemInfo.isWindows, "creating symbolic links on Windows may require elevated privileges")
        initRepo()
        Files.createDirectories(repo.resolve("sub"))
        Files.createSymbolicLink(repo.resolve("sub/link.txt"), Path.of("missing.txt"))

        preserved {
            captured { snapshot ->
                val target = target()
                Files.createDirectories(target.resolve("sub"))
                Files.writeString(target.resolve("sub/link.txt"), "stale\n")

                val result = WorktreeTransfer.apply(snapshot, target)

                assertTrue(result.ok, result.error)
                val link = target.resolve("sub/link.txt")
                assertTrue(Files.isSymbolicLink(link))
                assertEquals("missing.txt", Files.readSymbolicLink(link).toString())
            }
        }
    }

    @Test
    fun `worktree transfer fails when an untracked symlink cannot be created`() = runBlocking {
        assumeFalse(SystemInfo.isWindows, "creating symbolic links on Windows may require elevated privileges")
        initRepo()
        Files.createDirectories(repo.resolve("sub"))
        Files.createSymbolicLink(repo.resolve("sub/link.txt"), Path.of("missing.txt"))

        preserved {
            captured { snapshot ->
                assertEquals(mapOf("sub/link.txt" to "missing.txt"), snapshot.links)
                val target = target()
                Files.createDirectories(target.resolve("sub/link.txt"))

                preserved(target) {
                    val result = WorktreeTransfer.apply(snapshot, target)

                    assertFalse(result.ok, "apply should fail when a symlink cannot be created")
                    assertTrue(assertNotNull(result.error).contains("sub/link.txt"), result.error)
                    assertTrue(Files.isDirectory(target.resolve("sub/link.txt")))
                }
            }
        }
    }

    @Test
    fun `cleanup deletes every staged unstaged and untracked temporary file`() = runBlocking {
        initRepo()
        Files.writeString(repo.resolve("README.md"), "staged version\n")
        git(repo, "add", "README.md")
        Files.writeString(repo.resolve("README.md"), "unstaged version\n")
        Files.writeString(repo.resolve("untracked.txt"), "temp content\n")
        Files.write(repo.resolve("untracked.bin"), byteArrayOf(0, -1, 127))

        preserved {
            captured { snapshot ->
                assertEquals(setOf("untracked.txt", "untracked.bin"), snapshot.untracked.keys)
                val files = listOf(assertNotNull(snapshot.staged), assertNotNull(snapshot.unstaged)) + snapshot.untracked.values
                assertEquals(4, files.distinct().size)
                assertTrue(Files.isDirectory(snapshot.storage))
                files.forEach { file ->
                    assertTrue(Files.isRegularFile(file), "snapshot file must exist: $file")
                    assertTrue(file.toRealPath().startsWith(snapshot.storage.toRealPath()))
                    assertFalse(file.toRealPath().startsWith(repo.toRealPath()), "snapshot file must be independently owned: $file")
                }

                WorktreeTransfer.cleanup(snapshot)

                files.forEach { assertFalse(Files.exists(it), "cleanup must remove $it") }
                assertFalse(Files.exists(snapshot.storage), "cleanup must remove the snapshot's owned directory")
            }
        }
    }

    private fun diverge(vararg names: String) {
        val base = output(repo, "branch", "--show-current").trim()
        git(repo, "checkout", "-b", "conflicting")
        names.forEach { Files.writeString(repo.resolve(it), "branch $it\n") }
        git(repo, "add", "--", *names)
        git(repo, "commit", "-m", "change on branch")
        git(repo, "checkout", base)
        names.forEach { Files.writeString(repo.resolve(it), "main $it\n") }
        git(repo, "add", "--", *names)
        git(repo, "commit", "-m", "change on main")
        val merged = runner(repo)(listOf("merge", "conflicting"))
        assertFalse(merged.ok, "the fixture must produce unresolved conflicts")
    }

    private suspend fun conflicted(
        vararg names: String,
        dir: Path = repo,
        stages: List<String> = listOf("1", "2", "3"),
    ) {
        val entries = output(repo, "ls-files", "--unmerged", "-z").split('\u0000').filter { it.isNotEmpty() }
        assertEquals(names.toSet(), entries.map { it.substringAfter('\t') }.toSet(), "the fixture must contain real unmerged entries")
        names.forEach { name ->
            assertEquals(
                stages,
                entries.filter { it.substringAfter('\t') == name }.map { it.substringBefore('\t').substringAfterLast(' ') },
                "unexpected index stages for $name",
            )
        }
        rejected(dir) {
            assertEquals("Resolve merge conflicts before moving to a worktree: ${names.joinToString(", ")}", it)
        }
    }

    private suspend fun rejected(dir: Path = repo, check: (String) -> Unit) {
        preserved {
            val message = assertNotNull(failure(dir).message)
            check(message)
            val events = api.moveToWorktree(dir.toString(), null, "feature/x").toList()

            assertEquals(listOf(MoveStage.CAPTURING, MoveStage.ERROR), events.map { it.stage })
            assertEquals(message, events.last().error)
            events.forEach {
                assertNull(it.worktree)
                assertNull(it.session)
            }
            absent()
        }
    }

    private fun absent() {
        assertFalse(Files.exists(repo.resolve(".kilo/worktrees/feature-x")), "a failed move must not leave a worktree directory")
        val listed = parseWorktreeList(output(repo, "worktree", "list", "--porcelain"))
        assertEquals(1, listed.size, "a failed move must not leave a worktree registration: $listed")
        assertTrue(listed.single().main)
        assertEquals(
            "",
            output(repo, "for-each-ref", "--format=%(refname)", "refs/heads/feature/x"),
            "a failed move must not leave its branch ref even if the worktree was removed",
        )
    }

    private inline fun preserved(dir: Path = repo, block: () -> Unit) {
        val rev = head(dir, "HEAD")
        val ref = output(dir, "symbolic-ref", "HEAD")
        val index = output(dir, "ls-files", "--stage", "-z")
        val status = output(dir, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ".", ":(exclude).kilo")
        val files = output(dir, "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ".", ":(exclude).kilo")
            .split('\u0000').filter { it.isNotEmpty() }.distinct().associateWith { bytes(dir.resolve(it)) }

        block()

        assertEquals(rev, head(dir, "HEAD"), "HEAD must be unchanged in $dir")
        assertEquals(ref, output(dir, "symbolic-ref", "HEAD"), "branch ref must be unchanged in $dir")
        assertEquals(index, output(dir, "ls-files", "--stage", "-z"), "index stages must be unchanged in $dir")
        assertEquals(
            status,
            output(dir, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ".", ":(exclude).kilo"),
            "status must be unchanged in $dir",
        )
        files.forEach { (name, content) ->
            assertContentEquals(content, bytes(dir.resolve(name)), "bytes must be unchanged: ${dir.resolve(name)}")
        }
    }

    private fun bytes(file: Path): ByteArray? {
        if (Files.isSymbolicLink(file)) return Files.readSymbolicLink(file).toString().toByteArray()
        if (!Files.exists(file)) return null
        return Files.readAllBytes(file)
    }

    private inline fun captured(dir: Path = repo, block: (WorktreeTransfer.Snapshot) -> Unit) {
        val snapshot = WorktreeTransfer.capture(dir)
        try {
            block(snapshot)
        } finally {
            WorktreeTransfer.cleanup(snapshot)
        }
    }

    private fun failure(dir: Path): Throwable = assertFails { captured(dir) { Unit } }

    private suspend fun target(): Path {
        val result = api.create(repo.toString(), CreateWorktreeRequestDto("feature/x"))
        return Path.of(assertNotNull(result.worktree, "create failed: ${result.error}").path)
    }

    private suspend fun moved(): Path {
        val events = api.moveToWorktree(repo.toString(), null, "feature/x").toList()
        assertEquals(
            listOf(MoveStage.CAPTURING, MoveStage.CREATING, MoveStage.TRANSFERRING, MoveStage.DONE),
            events.map { it.stage },
            events.last().error,
        )
        return Path.of(assertNotNull(events.last().worktree).path)
    }

    @Test
    fun `create fetches latest base branch when requested`() = runBlocking {
        initRepo()
        originWith(1, "feature/remote")
        val base = output(remote, "branch", "--show-current").trim()
        git(repo, "fetch", "origin", base)
        git(repo, "branch", "--set-upstream-to=origin/$base", base)
        Files.writeString(remote.resolve("latest.txt"), "latest\n")
        git(remote, "add", "latest.txt")
        git(remote, "commit", "-m", "latest base")

        val result = api.create(
            repo.toString(),
            CreateWorktreeRequestDto("feature/fresh", base, fetchBase = true),
        )

        val worktree = assertNotNull(result.worktree, result.error)
        assertEquals("latest\n", Files.readString(Path.of(worktree.path).resolve("latest.txt")))
        assertEquals(head(remote, base), head(Path.of(worktree.path), "HEAD"))
        assertEquals(base, worktree.parentBranch)
        assertEquals("origin", worktree.remote)
    }

    @Test
    fun `create fetches differently named upstream when requested`() = runBlocking {
        initRepo()
        originWith(1, "feature/remote")
        val base = output(repo, "branch", "--show-current").trim()
        git(repo, "fetch", "origin", "feature/remote")
        git(repo, "branch", "--set-upstream-to=origin/feature/remote", base)
        Files.writeString(remote.resolve("latest.txt"), "latest\n")
        git(remote, "add", "latest.txt")
        git(remote, "commit", "-m", "latest base")

        val result = api.create(repo.toString(), CreateWorktreeRequestDto("feature/fresh", base, fetchBase = true))

        val worktree = assertNotNull(result.worktree, result.error)
        assertEquals(head(remote, "feature/remote"), head(Path.of(worktree.path), "HEAD"))
        assertEquals("feature/remote", worktree.parentBranch)
        assertEquals("origin", worktree.remote)
    }

    @Test
    fun `create retains local base without remote upstream`() = runBlocking {
        initRepo()
        git(repo, "branch", "local-only")

        val result = api.create(repo.toString(), CreateWorktreeRequestDto("feature/fresh", "local-only", fetchBase = true))

        val worktree = assertNotNull(result.worktree, result.error)
        assertEquals(head(repo, "local-only"), head(Path.of(worktree.path), "HEAD"))
        assertEquals("local-only", worktree.parentBranch)
        assertNull(worktree.remote)
    }

    private fun metadata(dir: Path, name: String): Path =
        Path.of(output(dir, "rev-parse", "--path-format=absolute", "--git-path", name).trimEnd('\r', '\n'))

    private fun initRepo() {
        git(repo, "init")
        git(repo, "config", "user.email", "test@kilo.ai")
        git(repo, "config", "user.name", "Kilo Test")
        Files.writeString(repo.resolve("README.md"), "hello")
        git(repo, "add", "README.md")
        git(repo, "commit", "-m", "init")
    }

    /**
     * Builds an "origin" repository holding [head] plus a `refs/pull/<pull>/head` ref pointing at it,
     * the shape GitHub exposes for a pull request, and registers it as [repo]'s origin.
     */
    private fun originWith(pull: Int, head: String): Path {
        git(remote, "init")
        git(remote, "config", "user.email", "test@kilo.ai")
        git(remote, "config", "user.name", "Kilo Test")
        Files.writeString(remote.resolve("README.md"), "origin")
        git(remote, "add", "README.md")
        git(remote, "commit", "-m", "init")
        val base = output(remote, "branch", "--show-current").trim()
        git(remote, "checkout", "-b", head)
        Files.writeString(remote.resolve("pr.txt"), "pr work\n")
        git(remote, "add", "pr.txt")
        git(remote, "commit", "-m", "pr work")
        git(remote, "update-ref", "refs/pull/$pull/head", "refs/heads/$head")
        // Leave the PR head unchecked out so tests can delete it to emulate a deleted branch.
        git(remote, "checkout", base)
        git(repo, "remote", "add", "origin", remote.toString())
        return remote
    }

    private fun runner(dir: Path): (List<String>) -> CmdOut = { args ->
        val cmd = GeneralCommandLine(listOf("git") + args).withWorkDirectory(dir.toFile())
        val out = CapturingProcessHandler(cmd).runProcess(30_000)
        CmdOut(if (out.isTimeout) -1 else out.exitCode, out.stdout, out.stderr)
    }

    private fun config(key: String): String = output(repo, "config", "--get", key).trim()

    private fun configOrNull(key: String): String? =
        runner(repo)(listOf("config", "--get", key)).stdout.trim().takeIf { it.isNotEmpty() }

    private fun head(dir: Path, ref: String): String = output(dir, "rev-parse", ref).trim()

    private fun git(dir: Path, vararg args: String) {
        val cmd = GeneralCommandLine(listOf("git") + args).withWorkDirectory(dir.toFile())
        val out = CapturingProcessHandler(cmd).runProcess(30_000)
        assertEquals(0, out.exitCode, "git ${args.joinToString(" ")} failed: ${out.stderr}")
    }

    private fun git(dir: String, vararg args: String) {
        git(Path.of(dir), *args)
    }

    private fun output(dir: Path, vararg args: String): String {
        val cmd = GeneralCommandLine(listOf("git") + args).withWorkDirectory(dir.toFile())
        val out = CapturingProcessHandler(cmd).runProcess(30_000)
        assertEquals(0, out.exitCode, "git ${args.joinToString(" ")} failed: ${out.stderr}")
        return out.stdout
    }

    private fun delete(dir: Path) {
        if (!Files.exists(dir)) return
        Files.walk(dir).use { paths ->
            paths.sorted(Comparator.reverseOrder()).forEach { Files.deleteIfExists(it) }
        }
    }
}
