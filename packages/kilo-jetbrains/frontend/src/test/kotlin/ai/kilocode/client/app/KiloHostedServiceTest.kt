package ai.kilocode.client.app

import ai.kilocode.client.testing.TestLog
import ai.kilocode.rpc.KiloHostedRpcApi
import ai.kilocode.rpc.dto.HostedAgentDto
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedMutationResultDto
import ai.kilocode.rpc.dto.HostedProviderDto
import ai.kilocode.rpc.dto.HostedRepositoryDto
import ai.kilocode.rpc.dto.HostedStartSessionDto
import ai.kilocode.rpc.dto.HostedSystemEventDto
import ai.kilocode.rpc.dto.HostedWorkspaceDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentSelectionDto
import ai.kilocode.rpc.dto.HostedWorkspaceListDto
import ai.kilocode.rpc.dto.HostedWorkspaceRefDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceSessionDto
import ai.kilocode.rpc.dto.HostedWorkspaceStatusDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesRefreshDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangeFileResultDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffFileResultDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.LoadProgressDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.ProfileOrganizationDto
import ai.kilocode.rpc.dto.ProfileStatusDto
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.Job
import java.awt.EventQueue
import javax.swing.SwingUtilities
import kotlin.test.AfterTest
import kotlin.concurrent.thread
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import com.intellij.openapi.util.Disposer

class KiloHostedServiceTest {
    companion object { private const val WAIT = 5_000L }
    private val cs = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @AfterTest
    fun tearDown() {
        cs.cancel()
    }

    @Test
    fun `policy organization selection has no hosted scope until an organization is chosen`() {
        val org = ProfileOrganizationDto("org_one", "Acme", "MEMBER")
        val profile = ProfileDto("test@example.com", organizations = listOf(org), hasPersonalAccount = false)
        assertNull(KiloAppStateDto(KiloAppStatusDto.READY, profile = profile).hostedScope())
        assertEquals(
            HostedScope("test@example.com", "org_one"),
            KiloAppStateDto(KiloAppStatusDto.READY, profile = profile.copy(currentOrgId = "org_one")).hostedScope(),
        )
    }

    @Test
    fun `selected create retries the same draft and rejects a changed account or organization`() = runBlocking {
        val account = ProfileDto(email = "test@example.com", currentOrgId = "org_one")
        val app = KiloAppService(cs, null)
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = account)
        val creates = mutableListOf<HostedCreateWorkspaceDto>()
        val pages = mutableListOf<HostedWorkspaceRepositoryRequestDto>()
        val page = HostedWorkspaceRepositoryPageDto(integrationID = "pin", nextPage = 3)
        val failure = HostedFailureDto("creation_in_progress", "Try again", retryable = true)
        val rpc = object : KiloHostedRpcApi by FakeRpc() {
            override suspend fun workspaceRepositories(request: HostedWorkspaceRepositoryRequestDto) =
                page.also { pages += request }

            override suspend fun createWorkspace(request: HostedCreateWorkspaceDto) =
                HostedMutationResultDto(failure = failure).also { creates += request }
        }
        val service = KiloHostedService(cs, rpc, app, gate = { true }, log = TestLog())
        val query = HostedWorkspaceRepositoryRequestDto(account.email, "org_one", "owner/primary", "pin", 2)
        val draft = HostedCreateWorkspaceDto(
            repository = HostedRepositoryDto("github", repo = "owner/primary", branch = "test"),
            prompt = "Keep the exact draft",
            agent = HostedAgentDto("build", "kilo/model"),
            operationKey = "op-one",
            messageID = "msg_one",
            organizationID = query.organizationID,
            additionalRepositoryIDs = listOf(7L, 15L),
            integrationID = query.integrationID,
            account = query.account,
        )

        assertSame(page, service.repositories(query))
        assertSame(failure, service.create(draft).failure)
        assertSame(failure, service.create(draft).failure)
        for (profile in listOf(account.copy(currentOrgId = "org_two"), account.copy(email = "other@example.com"))) {
            app._state.value = app.state.value.copy(profile = profile)
            assertEquals("scope_changed", service.repositories(query).failure?.code)
            assertEquals("scope_changed", service.create(draft).failure?.code)
        }
        assertEquals(listOf(query), pages)
        assertEquals(listOf(draft, draft), creates)
    }

    @Test
    fun `environment catalog is fenced for personal and organization scopes and create keeps environment intent`() = runBlocking {
        val account = ProfileDto(email = "test@example.com", currentOrgId = "org_one")
        val app = KiloAppService(cs, null)
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = account)
        val pages = mutableListOf<HostedWorkspaceEnvironmentRequestDto>()
        val page = HostedWorkspaceEnvironmentPageDto(nextPage = 2)
        val failure = HostedFailureDto("creation_in_progress", "Retry", retryable = true)
        val creates = mutableListOf<HostedCreateWorkspaceDto>()
        var calls = 0
        val rpc = object : KiloHostedRpcApi by FakeRpc() {
            override suspend fun workspaceEnvironments(request: HostedWorkspaceEnvironmentRequestDto): HostedWorkspaceEnvironmentPageDto {
                pages += request
                calls++
                if (calls == 2) app._state.value = app.state.value.copy(profile = account.copy(currentOrgId = "org_two"))
                return page
            }

            override suspend fun createWorkspace(request: HostedCreateWorkspaceDto) =
                HostedMutationResultDto(failure = failure).also { creates += request }
        }
        val service = KiloHostedService(cs, rpc, app, gate = { true }, log = TestLog())
        val query = HostedWorkspaceEnvironmentRequestDto(account.email, "org_one", "owner/primary", 2)
        val next = HostedWorkspaceEnvironmentRequestDto(account.email, "org_two", "owner/primary")

        assertSame(page, service.environments(query))
        assertEquals("scope_changed", service.environments(query).failure?.code)
        assertSame(page, service.environments(next))
        assertEquals(
            "scope_changed",
            service.environments(HostedWorkspaceEnvironmentRequestDto(account.email, null, "owner/primary")).failure?.code,
        )
        assertEquals("scope_changed", service.environments(next.copy(primaryRepo = " ")).failure?.code)
        assertEquals(listOf(query, query, next), pages)

        val draft = HostedCreateWorkspaceDto(
            repository = HostedRepositoryDto("github", repo = "owner/primary", branch = "test"),
            prompt = "Keep the exact draft",
            agent = HostedAgentDto("build", "kilo/model"),
            operationKey = "op-one",
            messageID = "msg_one",
            organizationID = "org_two",
            environment = HostedWorkspaceEnvironmentSelectionDto(
                "00000000-0000-4000-8000-000000000011", 4,
            ),
            account = account.email,
        )
        assertSame(failure, service.create(draft).failure)
        assertSame(failure, service.create(draft).failure)
        assertEquals(listOf(draft, draft), creates)

        val conflict = service.create(draft.copy(additionalRepositoryIDs = listOf(7L), integrationID = "pin"))
        assertEquals("hosted_workspace_environment_repository_conflict", conflict.failure?.code)
        assertEquals(2, creates.size)

        app._state.value = app.state.value.copy(profile = account)
        assertEquals("scope_changed", service.create(draft).failure?.code)
        assertEquals(2, creates.size)

        app._state.value = app.state.value.copy(profile = account.copy(currentOrgId = null))
        assertSame(failure, service.create(draft.copy(organizationID = null, personal = true)).failure)
        assertEquals(3, creates.size)
    }

    @Test
    fun `Cloud creation requires a project remote in both scopes`() = runBlocking {
        val remote = "https://github.com/owner/current"
        for (org in listOf(null, "org")) {
            val app = KiloAppService(cs, null)
            app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = ProfileDto("test@example.com", currentOrgId = org))
            val service = KiloHostedService(CoroutineScope(cs.coroutineContext + Dispatchers.Unconfined), FakeRpc(), app,
                gate = { true }, log = TestLog(), repo = { dir -> remote.takeIf { dir == "/project" } })

            assertFalse(service.canCreateWorkspace())
            service.refresh("/project")
            withTimeout(WAIT) { service.state.first { !it.loading && it.repositoryUrl == remote } }
            assertTrue(service.canCreateWorkspace())

            service.refresh("/no-remote")
            withTimeout(WAIT) { service.state.first { !it.loading && it.repositoryUrl == null } }
            assertFalse(service.canCreateWorkspace())
        }
    }

    @Test
    fun `workspace discovery follows the cursor with the project repository filter in both scopes`() = runBlocking {
        val profile = ProfileDto("test@example.com")
        val app = KiloAppService(cs, null)
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        val remote = "https://github.com/owner/current"
        val personal = HostedWorkspaceDto(HostedWorkspaceRefDto("cloud", "personal"), repositoryUrl = remote)
        val org = HostedWorkspaceDto(HostedWorkspaceRefDto("cloud", "org"), repositoryUrl = remote)
        val pages = java.util.concurrent.ConcurrentLinkedQueue<Pair<String, String?>>()
        val rpc = object : KiloHostedRpcApi by FakeRpc() {
            override suspend fun workspaces(repositoryUrl: String?, cursor: String?, organizationID: String?): HostedWorkspaceListDto {
                assertEquals(remote, repositoryUrl)
                val active = if (app.state.value.profile?.currentOrgId == null) personal else org
                pages += active.ref.workspaceID to cursor
                return if (cursor == null) HostedWorkspaceListDto(cursor = "next") else HostedWorkspaceListDto(listOf(active))
            }
        }
        val service = KiloHostedService(CoroutineScope(cs.coroutineContext + Dispatchers.Unconfined), rpc, app,
            gate = { true }, log = TestLog(), repo = { remote })
        service.refresh("/project")
        withTimeout(WAIT) { service.state.first { !it.loading && it.items == listOf(personal) } }

        app._state.value = app.state.value.copy(profile = profile.copy(currentOrgId = "org"))
        withTimeout(WAIT) { service.state.first { !it.loading && it.items == listOf(org) } }
        assertEquals(listOf("personal" to null, "personal" to "next", "org" to null, "org" to "next"), pages.toList())
    }

    @Test
    fun `diff delegates preserve exact arguments results and current organization on every call`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val snapshot = HostedWorkspaceChangesDto(ref, "not_captured", null, null, false, null)
        val refreshed = HostedWorkspaceChangesRefreshDto("offline", snapshot)
        val file = HostedWorkspaceChangeFileResultDto("stale", null, null, null, 5)
        val pull = HostedWorkspacePullRequestDiffDto(ref, "not_linked", "no_pull_request", null, false, emptyList())
        val patch = HostedWorkspacePullRequestDiffFileResultDto("omitted", "src/file.kt", null, "provider_omitted", "a".repeat(64), null)
        val calls = mutableListOf<Pair<String, String?>>()
        val rpc = object : KiloHostedRpcApi by FakeRpc() {
            override suspend fun workspaceChanges(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspaceChangesDto {
                assertEquals(snapshot.ref, ref)
                calls += "changes" to organizationID
                return snapshot
            }
            override suspend fun refreshWorkspaceChanges(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspaceChangesRefreshDto {
                assertEquals(snapshot.ref, ref)
                calls += "refresh" to organizationID
                return refreshed
            }
            override suspend fun workspaceChangeFile(ref: HostedWorkspaceRefDto, path: String, scope: String?, expectedRevision: Long, organizationID: String?): HostedWorkspaceChangeFileResultDto {
                assertEquals(snapshot.ref, ref)
                assertEquals("src/file.kt", path)
                assertNull(scope)
                assertEquals(9_007_199_254_740_991L, expectedRevision)
                calls += "file" to organizationID
                return file
            }
            override suspend fun workspacePullRequestDiff(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspacePullRequestDiffDto {
                assertEquals(snapshot.ref, ref)
                calls += "pull" to organizationID
                return pull
            }
            override suspend fun workspacePullRequestDiffFile(ref: HostedWorkspaceRefDto, path: String, expectedHeadSha: String, organizationID: String?): HostedWorkspacePullRequestDiffFileResultDto {
                assertEquals(snapshot.ref, ref)
                assertEquals("src/file.kt", path)
                assertEquals("a".repeat(64), expectedHeadSha)
                calls += "patch" to organizationID
                return patch
            }
        }
        val app = KiloAppService(cs, null)
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = ProfileDto(email = "test@test.com", currentOrgId = "org_one"))
        val service = KiloHostedService(cs, rpc, app, gate = { true }, log = TestLog())

        assertSame(snapshot, service.workspaceChanges(ref))
        assertSame(refreshed, service.refreshWorkspaceChanges(ref))
        assertSame(file, service.workspaceChangeFile(ref, "src/file.kt", null, 9_007_199_254_740_991L))
        assertSame(pull, service.workspacePullRequestDiff(ref))
        assertSame(patch, service.workspacePullRequestDiffFile(ref, "src/file.kt", "a".repeat(64)))
        assertEquals<List<Pair<String, String?>>>(listOf("changes", "refresh", "file", "pull", "patch").map { it to "org_one" }, calls)
        app._state.value = app.state.value.copy(profile = ProfileDto(email = "test@test.com", currentOrgId = "org_two"))
        service.workspaceChanges(ref)
        assertEquals("changes" to "org_two", calls.last())
    }

    @Test
    fun `diff delegates reject transient states without personal fallback and recover the confirmed organization`() = runBlocking {
        val ready = KiloAppStateDto(KiloAppStatusDto.READY,
            profile = ProfileDto("test@test.com", currentOrgId = "org_one"))
        val app = KiloAppService(cs, null)
        app._state.value = ready
        val rpc = DiffRpc()
        val service = KiloHostedService(cs, rpc, app, gate = { true }, log = TestLog())
        val states = KiloAppStatusDto.entries.filter { it != KiloAppStatusDto.READY }.map { KiloAppStateDto(it) } +
            KiloAppStateDto(KiloAppStatusDto.LOADING, progress = LoadProgressDto(profile = ProfileStatusDto.LOADED))

        for (state in states) {
            app._state.value = state
            for (delegate in delegates(service)) {
                val error = assertFailsWith<IllegalStateException> { delegate() }
                assertEquals("Cloud comparison is unavailable", error.message)
            }
            assertTrue(rpc.calls.isEmpty())
            app._state.value = ready
            for (delegate in delegates(service)) delegate()
            assertEquals<List<String?>>(List(5) { "org_one" }, rpc.calls)
            rpc.calls.clear()
        }
    }

    @Test
    fun `diff delegates accept confirmed personal accounts and isolated services without an app`() = runBlocking {
        val app = KiloAppService(cs, null)
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = ProfileDto("test@test.com"))
        for (context in listOf(app, null)) {
            val rpc = DiffRpc()
            val service = KiloHostedService(cs, rpc, context, gate = { true }, log = TestLog())
            for (delegate in delegates(service)) delegate()
            assertEquals<List<String?>>(List(5) { null }, rpc.calls)
        }
    }

    @Test
    fun `diff delegates reject explicit signout and READY without a profile`() = runBlocking {
        val progress = LoadProgressDto(profile = ProfileStatusDto.NOT_LOGGED_IN)
        for (state in listOf(
            KiloAppStateDto(KiloAppStatusDto.LOADING, progress = progress),
            KiloAppStateDto(KiloAppStatusDto.READY, progress = progress, profile = ProfileDto("test@test.com")),
            KiloAppStateDto(KiloAppStatusDto.READY),
            KiloAppStateDto(KiloAppStatusDto.READY, progress = LoadProgressDto(profile = ProfileStatusDto.LOADED)),
        )) {
            val app = KiloAppService(cs, null)
            app._state.value = state
            val rpc = DiffRpc()
            val service = KiloHostedService(cs, rpc, app, gate = { true }, log = TestLog())
            for (delegate in delegates(service)) {
                val error = assertFailsWith<IllegalStateException> { delegate() }
                assertEquals("Cloud comparison is unavailable", error.message)
            }
            assertTrue(rpc.calls.isEmpty())
        }
    }

    @Test
    fun `diff delegates reject gate disable and hosted signout even while the profile is READY`() = runBlocking {
        val app = KiloAppService(cs, null)
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY,
            profile = ProfileDto("test@test.com", currentOrgId = "org_one"))
        val rpc = DiffRpc(mapOf(null to HostedWorkspaceListDto(signedOut = true)))
        var enabled = true
        val scope = CoroutineScope(cs.coroutineContext + Dispatchers.Unconfined)
        val service = KiloHostedService(scope, rpc, app, gate = { enabled }, log = TestLog(), repo = { "repo" })
        enabled = false
        for (delegate in delegates(service)) {
            val error = assertFailsWith<IllegalStateException> { delegate() }
            assertEquals("Cloud comparison is unavailable", error.message)
        }
        assertTrue(rpc.calls.isEmpty())
        enabled = true
        service.refresh("/repo")
        withTimeout(WAIT) { service.state.first { it.signedOut } }
        for (delegate in delegates(service)) {
            val error = assertFailsWith<IllegalStateException> { delegate() }
            assertEquals("Cloud comparison is unavailable", error.message)
        }
        assertTrue(rpc.calls.isEmpty())
    }

    @Test
    fun `diff delegates propagate transport errors and cancellation instead of returning domain absence`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val app = KiloAppService(cs, null)
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = ProfileDto("test@test.com"))
        val service = KiloHostedService(cs, FakeRpc(), app, gate = { true }, log = TestLog())
        assertFailsWith<IllegalStateException> { service.workspaceChanges(ref) }
        assertFailsWith<IllegalStateException> { service.refreshWorkspaceChanges(ref) }
        assertFailsWith<IllegalStateException> { service.workspaceChangeFile(ref, "file.kt", null, 1) }
        assertFailsWith<IllegalStateException> { service.workspacePullRequestDiff(ref) }
        assertFailsWith<IllegalStateException> { service.workspacePullRequestDiffFile(ref, "file.kt", "a".repeat(40)) }
        val error = CancellationException("cancelled")
        val rpc = object : KiloHostedRpcApi by FakeRpc() {
            override suspend fun workspaceChanges(ref: HostedWorkspaceRefDto, organizationID: String?): Nothing = throw error
        }
        val cancelled = KiloHostedService(cs, rpc, app, gate = { true }, log = TestLog())
        assertSame(error, assertFailsWith<CancellationException> { cancelled.workspaceChanges(ref) })
    }

    @Test
    fun `repository resolution runs off the EDT`() = runBlocking {
        val thread = CompletableDeferred<Boolean>()
        val service = KiloHostedService(cs, FakeRpc(), gate = { true }, log = TestLog(), repo = {
            thread.complete(EventQueue.isDispatchThread())
            "repo"
        })

        SwingUtilities.invokeAndWait { service.refresh("/repo") }

        assertEquals(false, withTimeout(WAIT) { thread.await() })
    }

    @Test
    fun `terminal setup failure does not leave the workspace presentation starting`() {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val status = HostedWorkspaceStatusDto(ref, "active", "starting", "sandbox_starting", 100.0)
        val failed = HostedSystemEventDto(key, "preparing", action = "attempt_failed", cloudStatus = "error",
            failure = "workspace_setup_failed")
        val state = KiloHostedService.HostedState(statuses = mapOf(ref.key to status),
            preparations = mapOf(key to failed))

        assertEquals("failed", state.presentation(ref)?.computeStatus)
        assertEquals("starting", state.statuses[ref.key]?.computeStatus)
        assertEquals("starting", state.copy(preparations = mapOf(key to failed.copy(
            action = "attempt_started", cloudStatus = "preparing", failure = null,
        ))).presentation(ref)?.computeStatus)
        assertEquals("sleeping", state.copy(statuses = mapOf(ref.key to status.copy(computeStatus = "sleeping")))
            .presentation(ref)?.computeStatus)
    }

    @Test
    fun `active workspace without a preparation record is ready`() {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val state = KiloHostedService.HostedState(
            statuses = mapOf(ref.key to HostedWorkspaceStatusDto(ref, "active", "active", "sandbox_ready", 100.0)),
        )

        // A session created after the sandbox came up has no preparation events of its own; it must
        // not look like it is preparing forever.
        assertEquals(HostedReadiness.Ready, state.readiness(ref, "${ref.key}:new"))
    }

    @Test
    fun `reload closes every workspace feed before reconnecting without affecting another workspace`() = runBlocking {
        val first = HostedWorkspaceRefDto("cloud", "first")
        val second = HostedWorkspaceRefDto("cloud", "second")
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(first, "one", parent)
            service.observe(first, "two", parent)
            service.observe(second, "three", parent)
            repeat(3) { withTimeout(WAIT) { rpc.opened.receive() } }
            val reconnected = CompletableDeferred<Boolean>()
            lateinit var reload: Job

            SwingUtilities.invokeAndWait {
                reload = service.reload(first) {
                    reconnected.complete(EventQueue.isDispatchThread())
                }!!
            }

            repeat(2) { withTimeout(WAIT) { rpc.closed.receive() } }
            reload.join()
            assertEquals(true, reconnected.await())
            assertEquals(1, rpc.events.subscriptionCount.value)

            service.observe(first, "one", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            assertEquals(2, rpc.events.subscriptionCount.value)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `reload coalesces repeated requests and reconnects only after every close barrier`() {
        runBlocking {
            val ref = HostedWorkspaceRefDto("cloud", "one")
            val rpc = FakeRpc()
            val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
            val parent = Disposer.newDisposable()
            try {
                service.observe(ref, "one", parent)
                withTimeout(WAIT) { rpc.opened.receive() }
                val gate = CompletableDeferred<Unit>()
                val calls = mutableListOf<String>()
                lateinit var reload: Job

                SwingUtilities.invokeAndWait {
                    reload = service.reload(ref, close = { suspend { gate.await(); calls += "closed" } }) {
                        calls += "reconnected"
                    }!!
                    assertNull(service.reload(ref) { calls += "duplicate" })
                }

                withTimeout(WAIT) { rpc.closed.receive() }
                assertTrue(service.reloading(ref))
                assertTrue(calls.isEmpty())
                gate.complete(Unit)
                reload.join()
                assertEquals(listOf("closed", "reconnected"), calls)
                assertFalse(service.reloading(ref))
            } finally { Disposer.dispose(parent) }
        }
    }

    @Test
    fun `booting workspace without a preparation record still prepares`() {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val state = KiloHostedService.HostedState(
            statuses = mapOf(ref.key to HostedWorkspaceStatusDto(ref, "active", "starting", "sandbox_starting", 100.0)),
        )

        assertEquals(HostedReadiness.Preparing, state.readiness(ref, "${ref.key}:new"))
    }

    @Test
    fun `workspace and session creation retain the submitted prompt for one editor seed`() = runBlocking {
        val rpc = FakeRpc()
        val session = session("one")
        rpc.mutation = HostedMutationResultDto(session = session, messageID = "msg_accepted")
        var enabled = true
        val service = KiloHostedService(cs, rpc, gate = { enabled }, log = TestLog())
        val agent = HostedAgentDto("code", "kilo/kilo-auto/free", "high")
        service.create(HostedCreateWorkspaceDto(
            HostedRepositoryDto("github", repo = "org/repo"), "profile", "Tell me about Kilo Code", agent,
            "create", "msg_requested",
        ))

        val prompt = service.takePrompt(session.id)
        assertEquals("Tell me about Kilo Code", prompt?.parts?.single()?.text)
        assertEquals("msg_accepted", prompt?.messageID)
        assertEquals("kilo", prompt?.providerID)
        assertEquals("kilo-auto/free", prompt?.modelID)
        assertEquals("high", prompt?.variant)
        assertNull(service.takePrompt(session.id))

        val ref = HostedWorkspaceRefDto("cloud", "wrk_1")
        service.start(ref, HostedStartSessionDto("Another task", agent, "start", "msg_second"))
        assertEquals("Another task", service.takePrompt(session.id)?.parts?.single()?.text)
        service.start(ref, HostedStartSessionDto("Private task", agent, "start", "msg_third"))
        enabled = false
        service.refresh("/repo")
        assertNull(service.takePrompt(session.id))
    }

    @Test
    fun `seeded prompts are bounded when editors never open`() = runBlocking {
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val agent = HostedAgentDto("code", "kilo/kilo-auto/free")
        repeat(17) { index ->
            val session = session("bounded-$index")
            rpc.mutation = HostedMutationResultDto(session = session, messageID = "msg_accepted_$index")
            service.create(HostedCreateWorkspaceDto(
                HostedRepositoryDto("github", repo = "org/repo"),
                "profile",
                "prompt $index",
                agent,
                "create-$index",
                "msg_request_$index",
            ))
        }

        assertNull(service.takePrompt(session("bounded-0").id))
        assertEquals("prompt 16", service.takePrompt(session("bounded-16").id)?.parts?.single()?.text)
    }

    @Test
    fun `failed workspace status reads settle as unavailable rather than loading indefinitely`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val rpc = object : KiloHostedRpcApi by FakeRpc(mapOf(null to HostedWorkspaceListDto(listOf(HostedWorkspaceDto(ref))))) {
            override suspend fun workspaceStatus(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspaceStatusDto =
                error("status unavailable")
        }
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog(), repo = { "repo" })
        service.refresh("/repo")
        val state = withTimeout(WAIT) { service.state.first { it.items.isNotEmpty() && !it.loading } }
        assertEquals("unavailable", state.presentation(ref)?.computeStatus)
    }

    @Test
    fun `workspace rows publish before parallel status reads settle`() = runBlocking {
        val one = workspace("1")
        val two = workspace("2")
        val gates = mapOf(one.ref to CompletableDeferred<Unit>(), two.ref to CompletableDeferred<Unit>())
        val rpc = object : KiloHostedRpcApi by FakeRpc(mapOf(null to HostedWorkspaceListDto(listOf(one, two)))) {
            val reading = Channel<HostedWorkspaceRefDto>(Channel.UNLIMITED)
            override suspend fun workspaceStatus(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspaceStatusDto {
                reading.send(ref)
                gates.getValue(ref).await()
                return HostedWorkspaceStatusDto(ref, "active", "running", "ready", 1.0)
            }
        }
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog(), repo = { "repo" })

        service.refresh("/repo")
        val first = withTimeout(WAIT) { service.state.first { it.items.size == 2 } }
        assertTrue(first.loading)
        assertTrue(first.statuses.isEmpty())
        val started = setOf(withTimeout(WAIT) { rpc.reading.receive() }, withTimeout(WAIT) { rpc.reading.receive() })
        assertEquals(setOf(one.ref, two.ref), started)

        gates.getValue(one.ref).complete(Unit)
        withTimeout(WAIT) { service.state.first { it.statuses.keys == setOf(one.ref.key) } }
        gates.getValue(two.ref).complete(Unit)
        val complete = withTimeout(WAIT) { service.state.first { !it.loading && it.statuses.size == 2 } }
        assertEquals(setOf(one.ref.key, two.ref.key), complete.statuses.keys)
    }

    @Test
    fun `superseded status fanout cannot publish or finish the newer refresh`() = runBlocking {
        val old = workspace("old")
        val fresh = workspace("fresh")
        val gate = CompletableDeferred<Unit>()
        val pages = mutableMapOf<String?, HostedWorkspaceListDto>(null to HostedWorkspaceListDto(listOf(old)))
        val rpc = object : KiloHostedRpcApi by FakeRpc(pages) {
            override suspend fun workspaces(repositoryUrl: String?, cursor: String?, organizationID: String?) = pages.getValue(cursor)
            override suspend fun workspaceStatus(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspaceStatusDto {
                if (ref == old.ref) gate.await()
                return HostedWorkspaceStatusDto(ref, "active", "running", "ready", 1.0)
            }
        }
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog(), repo = { "repo" })

        service.refresh("/repo-old")
        withTimeout(WAIT) { service.state.first { it.items.singleOrNull()?.ref == old.ref } }
        pages[null] = HostedWorkspaceListDto(listOf(fresh))
        service.refresh("/repo-new")
        withTimeout(WAIT) { service.state.first { !it.loading && it.items.singleOrNull()?.ref == fresh.ref } }
        gate.complete(Unit)

        assertEquals(setOf(fresh.ref.key), service.state.value.statuses.keys)
        assertEquals(fresh.ref, service.state.value.statuses.values.single().ref)
    }

    @Test
    fun `failure survives idle replay and newer attempt retires the failed attempt`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            val failed = HostedSystemEventDto(key, "preparing", action = "attempt_failed",
                message = "Finishing setup", failure = "workspace_setup_failed", triggerMessageID = "msg_1",
                attemptID = "attempt_1", revision = 8, observedAt = 100.0)
            rpc.send(failed)
            assertEquals("workspace_setup_failed", service.state.value.failure(key)?.failure)
            assertNull(service.state.value.preparation(key))
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "idle", observedAt = 110.0))
            assertEquals("workspace_setup_failed", service.state.value.failure(key)?.failure)
            rpc.send(failed.copy(action = "running", failure = null, step = "workspace_setup", revision = 8))
            assertEquals("workspace_setup_failed", service.state.value.failure(key)?.failure)
            val fresh = failed.copy(action = "attempt_started", failure = null, message = null,
                attemptID = "attempt_2", triggerMessageID = "msg_2", revision = 1, observedAt = 200.0)
            rpc.send(fresh)
            assertNull(service.state.value.failure(key))
            assertEquals("attempt_2", service.state.value.preparation(key)?.attemptID)
            rpc.send(failed.copy(revision = 99, observedAt = 9999.0))
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "error", observedAt = 150.0))
            assertNull(service.state.value.failure(key))
            assertEquals("attempt_2", service.state.value.preparation(key)?.attemptID)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `terminal preparation revision is not gated by a later lifecycle observation clock`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            val step = HostedSystemEventDto(key, "preparing", step = "workspace_setup", action = "running",
                attemptID = "attempt_1", revision = 7, observedAt = 100.0)
            rpc.send(step)
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "idle", observedAt = 900.0))
            rpc.send(step.copy(step = null, action = "attempt_failed", failure = "workspace_setup_failed",
                revision = 8, observedAt = 110.0))
            assertEquals("workspace_setup_failed", service.state.value.failure(key)?.failure)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `step failure remains nonterminal when the preparation attempt completes`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            val step = HostedSystemEventDto(key, "preparing", step = "session_setup_commands",
                action = "step_failed", attemptID = "attempt_1", revision = 27, observedAt = 100.0)
            rpc.send(step)
            assertNull(service.state.value.failure(key))
            assertEquals("step_failed", service.state.value.preparation(key)?.action)

            rpc.send(step.copy(action = "step_completed", revision = 28, observedAt = 110.0))
            rpc.send(step.copy(step = null, action = "attempt_completed", revision = 35, observedAt = 120.0))

            assertNull(service.state.value.failure(key))
            assertNull(service.state.value.preparation(key))
            assertEquals("attempt_completed", service.state.value.preparations[key]?.action)
            assertEquals("ready", service.state.value.preparations[key]?.cloudStatus)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `cloud error without code is retained until explicit preparation restart`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "error", observedAt = 100.0))
            assertEquals("attempt_failed", service.state.value.failure(key)?.action)
            assertNull(service.state.value.failure(key)?.failure)
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "idle", observedAt = 110.0))
            assertEquals("error", service.state.value.failure(key)?.cloudStatus)
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "preparing", observedAt = 120.0))
            assertNull(service.state.value.failure(key))
            assertEquals("preparing", service.state.value.preparation(key)?.cloudStatus)
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "error", observedAt = 100.0))
            assertNull(service.state.value.failure(key))
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `terminal step failure with safe code stays separate from its latest detail`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            rpc.send(HostedSystemEventDto(key, "preparing", step = "workspace_setup", action = "failed",
                message = "Finishing setup", failure = "workspace_setup_failed", attemptID = "attempt_1", revision = 8))
            assertNull(service.state.value.preparation(key))
            assertEquals("Finishing setup", service.state.value.failure(key)?.message)
            assertEquals("workspace_setup_failed", service.state.value.failure(key)?.failure)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `failed attempt replay retains command output arriving after the terminal snapshot`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            val failed = HostedSystemEventDto(key, "preparing", action = "attempt_failed",
                failure = "workspace_setup_failed", attemptID = "attempt_1", revision = 21, observedAt = 120.0)
            rpc.send(failed)
            val detail = "Setup command 1 (exit 1)\nbash: line 1: cd: cloud-agent: No such file or directory"
            rpc.send(failed.copy(step = "setup_commands", action = "failed", detail = detail, revision = 19,
                observedAt = 110.0, stepID = "setup_command:0", stepKind = "setup_command"))

            assertEquals(detail, service.state.value.failure(key)?.detail)
            assertEquals(21L, service.state.value.failure(key)?.revision)
            assertNull(service.state.value.preparation(key))
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "idle", observedAt = 130.0))
            assertEquals(detail, service.state.value.failure(key)?.detail)
            rpc.send(failed.copy(step = "setup_commands", detail = null))
            assertEquals(detail, service.state.value.failure(key)?.detail)
            rpc.send(failed.copy(step = "setup_commands", action = "failed", detail = "setup commands failed",
                revision = 20, stepID = "phase:setup_commands", stepKind = "phase"))
            assertEquals(detail, service.state.value.failure(key)?.detail)

            rpc.send(failed.copy(action = "attempt_started", failure = null, attemptID = "attempt_2",
                revision = 1, observedAt = 200.0))
            assertNull(service.state.value.failure(key))
            assertNull(service.state.value.preparation(key)?.detail)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `live command failure retains its output through parent and attempt failure events`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            val detail = "Setup command 1 (exit 1)\nbash: line 1: cd: cloud-agent: No such file or directory"
            val step = HostedSystemEventDto(key, "preparing", action = "failed", step = "setup_commands",
                detail = detail, attemptID = "attempt_1", revision = 19, observedAt = 110.0,
                stepID = "setup_command:0", stepKind = "setup_command")
            rpc.send(step)
            rpc.send(step.copy(failure = "workspace_setup_failed", detail = "setup commands failed",
                revision = 20, stepID = "phase:setup_commands", stepKind = "phase"))
            rpc.send(step.copy(action = "attempt_failed", failure = "workspace_setup_failed", detail = null,
                revision = 21, step = null, stepID = null, stepKind = null))

            assertEquals(detail, service.state.value.failure(key)?.detail)
            assertEquals("workspace_setup_failed", service.state.value.failure(key)?.failure)
            assertEquals(21L, service.state.value.failure(key)?.revision)
            assertEquals("setup_command:0", service.state.value.failure(key)?.stepID)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `discovers every page and dedupes workspaces with passive status`() = runBlocking(Dispatchers.Default) {
        val one = workspace("1")
        val two = workspace("2")
        val rpc = FakeRpc(
            pages = mapOf(
                null to HostedWorkspaceListDto(
                    items = listOf(one),
                    cursor = "c2",
                    providers = listOf(HostedProviderDto("cloud", true, true)),
                ),
                "c2" to HostedWorkspaceListDto(
                    items = listOf(one, two),
                    cursor = null,
                    providers = listOf(HostedProviderDto("cloud", true, true)),
                ),
            ),
        )
        val service = KiloHostedService(
            cs = cs,
            rpc = rpc,
            gate = { true },
            log = TestLog(),
            repo = { "https://github.com/Kilo-Org/kilocode" },
        )

        service.refresh("/repo")
        val state = withTimeout(5_000) {
            service.state.first { !it.loading && it.items.isNotEmpty() }
        }

        assertEquals(2, state.items.size)
        assertEquals(listOf("wrk_1", "wrk_2"), state.items.map { it.ref.workspaceID })
        assertEquals("running", state.statuses[one.ref.key]?.computeStatus)
        assertTrue(state.providers.single().available)
        assertTrue(state.enabled)
    }

    @Test
    fun `discovers repository workspaces across branches beyond ten pages`() = runBlocking(Dispatchers.Default) {
        val remote = "https://example.test/owner/repository"
        val pages = (0 until 12).associate { page ->
            val cursor = page.toString().takeUnless { page == 0 }
            cursor to HostedWorkspaceListDto(
                items = listOf(workspace(page.toString()).copy(
                    repositoryUrl = remote,
                    branch = "feature/$page",
                    sessions = emptyList(),
                )),
                cursor = (page + 1).toString().takeUnless { page == 11 },
            )
        }
        val rpc = FakeRpc(pages = pages)
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog(), repo = { remote })

        service.refresh("/repo")
        val state = withTimeout(WAIT) { service.state.first { !it.loading && it.items.isNotEmpty() } }

        assertEquals((0 until 12).map { "feature/$it" }, state.items.map { it.branch })
        assertEquals(pages.keys.map { remote to it }, rpc.requests.toList())
        assertNull(state.cursor)
        assertNull(state.error)
    }

    @Test
    fun `workspace discovery stops before requesting a repeated cursor again`() = runBlocking(Dispatchers.Default) {
        for (next in listOf("one", "two")) {
            val rpc = FakeRpc(pages = mapOf(
                null to HostedWorkspaceListDto(items = listOf(workspace("0")), cursor = "one"),
                "one" to HostedWorkspaceListDto(items = listOf(workspace("1")), cursor = "two"),
                "two" to HostedWorkspaceListDto(items = listOf(workspace("2")), cursor = next),
            ))
            val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog(), repo = { "repo" })

            service.refresh("/repo")
            val state = withTimeout(WAIT) { service.state.first { !it.loading && it.items.isNotEmpty() } }

            assertEquals(listOf("wrk_0", "wrk_1", "wrk_2"), state.items.map { it.ref.workspaceID })
            assertEquals(listOf(null, "one", "two"), rpc.requests.map { it.second })
            assertNull(state.cursor)
            assertNull(state.error)
            service.loadMore()
            assertEquals(3, rpc.requests.size)
        }
    }

    @Test
    fun `pagination follows the session cursor`() = runBlocking(Dispatchers.Default) {
        val ref = HostedWorkspaceRefDto("cloud", "wrk_1")
        val rpc = FakeRpc(
            sessionPages = mapOf(
                null to sessionPage("s1", "s2", cursor = "next"),
                "next" to sessionPage("s2", "s3", cursor = null),
            ),
        )
        val service = KiloHostedService(cs = cs, rpc = rpc, gate = { true }, log = TestLog(), repo = { "repo" })

        val sessions = service.sessions(ref)

        assertEquals(listOf("s1", "s2", "s3"), sessions.map { it.nativeSessionID })
    }

    @Test
    fun `root session discovery follows every page beyond ten pages`() = runBlocking(Dispatchers.Default) {
        val pages = (0 until 12).associate { page ->
            val cursor = page.toString().takeUnless { page == 0 }
            cursor to sessionPage("s$page", cursor = (page + 1).toString().takeUnless { page == 11 })
        }
        val rpc = FakeRpc(sessionPages = pages)
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())

        val sessions = withTimeout(WAIT) { service.sessions(HostedWorkspaceRefDto("cloud", "wrk_1")) }

        assertEquals((0 until 12).map { "s$it" }, sessions.map { it.nativeSessionID })
        assertEquals(pages.keys.toList(), rpc.cursors)
    }

    @Test
    fun `root session discovery stops before requesting repeated cursors again`() = runBlocking(Dispatchers.Default) {
        for (next in listOf("one", "two")) {
            val rpc = FakeRpc(sessionPages = mapOf(
                null to sessionPage("s0", cursor = "one"),
                "one" to sessionPage("s0", "s1", cursor = "two"),
                "two" to sessionPage("s2", cursor = next),
            ))
            val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())

            val sessions = withTimeout(WAIT) { service.sessions(HostedWorkspaceRefDto("cloud", "wrk_1")) }

            assertEquals(listOf("s0", "s1", "s2"), sessions.map { it.nativeSessionID })
            assertEquals(listOf(null, "one", "two"), rpc.cursors)
        }
    }

    @Test
    fun `root session discovery reuses an already loaded first page`() = runBlocking(Dispatchers.Default) {
        val first = sessionPage("s0", "s1", cursor = "next")
        val rpc = FakeRpc(sessionPages = mapOf("next" to sessionPage("s1", "s2", cursor = null)))
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())

        val sessions = service.sessions(first.ref, first)

        assertEquals(listOf("s0", "s1", "s2"), sessions.map { it.nativeSessionID })
        assertEquals(listOf<String?>("next"), rpc.cursors.toList())
        assertEquals(first.sessions, service.sessions(first.ref, first.copy(sessionCursor = null)))
        assertEquals(1, rpc.workspaceCalls)
    }

    @Test
    fun `gate off never calls the backend`() = runBlocking(Dispatchers.Default) {
        val rpc = FakeRpc()
        val service = KiloHostedService(cs = cs, rpc = rpc, gate = { false }, log = TestLog(), repo = { "repo" })

        service.refresh("/repo")

        assertEquals(false, service.state.value.enabled)
        assertTrue(service.state.value.items.isEmpty())
        assertEquals(0, rpc.workspaceCalls)
    }

    @Test
    fun `refresh reloads hosted rows and emits an invalidation each time`() = runBlocking(Dispatchers.Default) {
        val pages = mutableMapOf<String?, HostedWorkspaceListDto>(
            null to HostedWorkspaceListDto(items = listOf(workspace("1"))),
        )
        val service = KiloHostedService(
            cs = cs,
            rpc = FakeRpc(pages = pages),
            gate = { true },
            log = TestLog(),
            repo = { "repo" },
        )
        service.refresh("/repo")
        withTimeout(5_000) { service.state.first { !it.loading && it.items.isNotEmpty() } }
        assertEquals(1L, service.refreshes.value)
        pages[null] = HostedWorkspaceListDto(items = listOf(workspace("2")))

        service.refresh("/repo")
        val state = withTimeout(5_000) {
            service.state.first { !it.loading && it.items.firstOrNull()?.ref?.workspaceID == "wrk_2" }
        }

        assertEquals(listOf("wrk_2"), state.items.map { it.ref.workspaceID })
        assertEquals(2L, service.refreshes.value)
    }

    @Test
    fun `refresh queued during a discovery replays after the in-flight run`() = runBlocking(Dispatchers.Default) {
        val started = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<Unit>()
        val calls = java.util.concurrent.atomic.AtomicInteger()
        val rpc = object : KiloHostedRpcApi by FakeRpc() {
            override suspend fun workspaces(
                repositoryUrl: String?,
                cursor: String?,
                organizationID: String?,
            ): HostedWorkspaceListDto {
                if (calls.incrementAndGet() == 1) {
                    started.complete(Unit)
                    gate.await()
                    return HostedWorkspaceListDto(listOf(workspace("old")))
                }
                return HostedWorkspaceListDto(listOf(workspace("fresh")))
            }
        }
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog(), repo = { "repo" })
        val queueEntered = CompletableDeferred<Unit>()
        val queueRelease = CompletableDeferred<Unit>()
        val drainEntered = CompletableDeferred<Unit>()
        val replayed = CompletableDeferred<Boolean>()
        // Pause the queued request before it commits, and observe the in-flight run
        // reaching its drain while that queue is still uncommitted.
        service.beforeQueueCommit = {
            queueEntered.complete(Unit)
            runBlocking { queueRelease.await() }
        }
        service.beforeDrain = { drainEntered.complete(Unit) }
        service.afterDrainCheck = { replayed.complete(it) }

        service.refresh("/repo")
        val second = thread(isDaemon = true) { service.refresh("/repo") }
        try {
            withTimeout(WAIT) { started.await() }
            withTimeout(WAIT) { queueEntered.await() }
            queueRelease.complete(Unit)
            second.join(WAIT)
            assertFalse(second.isAlive)
            gate.complete(Unit)
            withTimeout(WAIT) { drainEntered.await() }
            assertTrue(withTimeout(WAIT) { replayed.await() })

            val state = withTimeout(WAIT) {
                service.state.first { !it.loading && it.items.singleOrNull()?.ref?.workspaceID == "wrk_fresh" }
            }
            assertEquals(2, calls.get())
            assertEquals("wrk_fresh", state.items.single().ref.workspaceID)
        } finally {
            gate.complete(Unit)
            queueRelease.complete(Unit)
            second.join(WAIT)
        }
    }

    @Test
    fun `a paused older repository cannot replace a newer request`() = runBlocking(Dispatchers.Default) {
        val gate = CompletableDeferred<Unit>()
        val started = CompletableDeferred<Unit>()
        val calls = java.util.concurrent.atomic.AtomicInteger()
        val rpc = object : KiloHostedRpcApi by FakeRpc() {
            override suspend fun workspaces(
                repositoryUrl: String?,
                cursor: String?,
                organizationID: String?,
            ): HostedWorkspaceListDto {
                if (repositoryUrl == "A" && calls.incrementAndGet() == 1) {
                    started.complete(Unit)
                    gate.await()
                    return HostedWorkspaceListDto(listOf(workspace("a")))
                }
                val id = if (repositoryUrl == "B") "b" else "a2"
                return HostedWorkspaceListDto(listOf(workspace(id)))
            }
        }
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog(), repo = { it })
        val queued = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        service.beforeQueueCommit = {
            queued.complete(Unit)
            runBlocking { release.await() }
        }

        service.refresh("A")
        val older = thread(isDaemon = true) { service.refresh("A") }
        try {
            withTimeout(WAIT) { started.await() }
            withTimeout(WAIT) { queued.await() }
            val newer = thread(isDaemon = true) { service.refresh("B") }
            release.complete(Unit)
            older.join(WAIT)
            newer.join(WAIT)
            gate.complete(Unit)

            val state = withTimeout(WAIT) {
                service.state.first {
                    it.repositoryUrl == "B" && !it.loading && it.items.singleOrNull()?.ref?.workspaceID == "wrk_b"
                }
            }
            assertEquals("B", state.repositoryUrl)
            assertEquals("wrk_b", state.items.single().ref.workspaceID)
        } finally {
            gate.complete(Unit)
            release.complete(Unit)
            older.join(WAIT)
        }
    }

    @Test
    fun `paused refresh publication cannot strand a later sign-in`() = runBlocking(Dispatchers.Default) {
        val ready = KiloAppStateDto(KiloAppStatusDto.READY,
            profile = ProfileDto("test@test.com", currentOrgId = "org_one"))
        val signedOut = ready.copy(
            progress = LoadProgressDto(profile = ProfileStatusDto.NOT_LOGGED_IN),
        )
        val app = KiloAppService(cs, null)
        app._state.value = ready
        val rpc = object : KiloHostedRpcApi by FakeRpc() {
            override suspend fun workspaces(
                repositoryUrl: String?,
                cursor: String?,
                organizationID: String?,
            ): HostedWorkspaceListDto = HostedWorkspaceListDto(listOf(workspace("restored")))
        }
        val service = KiloHostedService(cs, rpc, app, gate = { true }, log = TestLog(), repo = { "repo" })
        val admitted = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val invalidated = CompletableDeferred<Unit>()
        service.beforeAdmissionPublish = {
            admitted.complete(Unit)
            runBlocking { release.await() }
        }
        service.afterInvalidation = { invalidated.complete(Unit) }

        val refresh = thread(isDaemon = true) { service.refresh("/repo") }
        try {
            withTimeout(WAIT) { admitted.await() }
            app._state.value = signedOut
            release.complete(Unit)
            refresh.join(WAIT)
            withTimeout(WAIT) { invalidated.await() }
            assertFalse(refresh.isAlive)
            app._state.value = ready

            val state = withTimeout(WAIT) {
                service.state.first {
                    !it.signedOut && !it.loading && it.items.singleOrNull()?.ref?.workspaceID == "wrk_restored"
                }
            }
            assertFalse(state.signedOut)
            assertEquals("wrk_restored", state.items.single().ref.workspaceID)
        } finally {
            release.complete(Unit)
            refresh.join(WAIT)
        }
    }

    @Test
    fun `stale discovery cannot install watches after sign-out`() = runBlocking(Dispatchers.Default) {
        val ready = KiloAppStateDto(KiloAppStatusDto.READY,
            profile = ProfileDto("test@test.com", currentOrgId = "org_one"))
        val signedOut = ready.copy(progress = LoadProgressDto(profile = ProfileStatusDto.NOT_LOGGED_IN))
        val app = KiloAppService(cs, null)
        app._state.value = ready
        val installed = java.util.concurrent.atomic.AtomicInteger()
        val rpc = object : KiloHostedRpcApi by FakeRpc() {
            override suspend fun workspaces(
                repositoryUrl: String?,
                cursor: String?,
                organizationID: String?,
            ): HostedWorkspaceListDto = HostedWorkspaceListDto(listOf(workspace("stale")))

            override suspend fun systemEvents(
                ref: HostedWorkspaceRefDto,
                sessionID: String,
                organizationID: String?,
            ): Flow<HostedSystemEventDto> {
                return flow { awaitCancellation() }
            }
        }
        val service = KiloHostedService(cs, rpc, app, gate = { true }, log = TestLog(), repo = { "repo" })
        val reconcile = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val drained = CompletableDeferred<Unit>()
        service.beforeReconcile = {
            reconcile.complete(Unit)
            runBlocking { release.await() }
        }
        service.beforeDrain = { drained.complete(Unit) }
        service.onWatchInstalled = { installed.incrementAndGet() }

        service.refresh("/repo")
        try {
            withTimeout(WAIT) { reconcile.await() }
            app._state.value = signedOut
            withTimeout(WAIT) { service.state.first { it.signedOut } }
            release.complete(Unit)
            withTimeout(WAIT) { drained.await() }
            assertEquals(0, installed.get())
        } finally {
            release.complete(Unit)
        }
    }

    @Test
    fun `live status is ordered independently from preparation and preserves billing`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "wrk_1")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        rpc.status = HostedWorkspaceStatusDto(ref, "active", "sleeping", "sandbox_stopped", 100.0,
            estimatedSleepAt = 500.0, wakeAvailable = true, rateMicrodollarsPerHour = 123, billingBlocked = false)
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.status(ref)
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            rpc.events.emit(HostedSystemEventDto(key, "cloud.status", cloudStatus = "preparing", observedAt = 110.0))
            withTimeout(WAIT) { service.state.first { it.presentation(ref)?.computeStatus == "starting" } }
            assertEquals("sleeping", service.state.value.statuses[ref.key]?.computeStatus)
            rpc.events.emit(HostedSystemEventDto(key, "cloud.sandbox.status", sandboxStatus = "running",
                sandboxDetail = "ready", observedAt = 200.0))
            withTimeout(WAIT) { service.state.first { it.statuses[ref.key]?.computeStatus == "running" } }
            assertEquals("setting_up", service.state.value.presentation(ref)?.computeStatus)
            rpc.events.emit(HostedSystemEventDto(key, "cloud.status", cloudStatus = "idle", observedAt = 120.0))
            withTimeout(WAIT) { service.state.first { it.preparations[key]?.cloudStatus == "idle" } }
            assertEquals("running", service.state.value.presentation(ref)?.computeStatus)
            rpc.events.emit(HostedSystemEventDto(key, "cloud.sandbox.status", sandboxStatus = "sleeping", observedAt = 150.0))
            rpc.status = rpc.status!!.copy(observedAt = 160.0)
            assertEquals("running", service.status(ref).computeStatus)
            val live = service.state.value.statuses.getValue(ref.key)
            assertEquals(500.0, live.estimatedSleepAt)
            assertEquals(123L, live.rateMicrodollarsPerHour)
            assertTrue(live.wakeAvailable)
            assertEquals(false, live.billingBlocked)
            rpc.events.emit(HostedSystemEventDto(key, "cloud.sandbox.status", sandboxStatus = "sleeping",
                sandboxDetail = "sandbox_stopped", observedAt = 300.0))
            withTimeout(WAIT) { service.state.first { it.presentation(ref)?.computeStatus == "sleeping" } }
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `colliding native IDs and stale replay remain isolated with unknown baseline`() = runBlocking {
        val one = HostedWorkspaceRefDto("cloud", "one")
        val two = HostedWorkspaceRefDto("cloud", "two")
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(one, "same", parent)
            service.observe(two, "same", parent)
            repeat(2) { withTimeout(WAIT) { rpc.opened.receive() } }
            rpc.events.emit(HostedSystemEventDto("${one.key}:same", "cloud.status", cloudStatus = "preparing", observedAt = 100.0))
            rpc.events.emit(HostedSystemEventDto("${two.key}:same", "cloud.status", cloudStatus = "idle", observedAt = 20.0))
            withTimeout(WAIT) { service.state.first { it.preparations.size == 2 } }
            assertEquals("unknown", service.state.value.statuses[one.key]?.computeStatus)
            assertEquals("starting", service.state.value.presentation(one)?.computeStatus)
            rpc.events.emit(HostedSystemEventDto("${one.key}:same", "cloud.status", cloudStatus = "idle", observedAt = 90.0))
            rpc.events.emit(HostedSystemEventDto("${two.key}:same", "cloud.sandbox.status", sandboxStatus = "sleeping", observedAt = 30.0))
            withTimeout(WAIT) { service.state.first { it.statuses[two.key]?.computeStatus == "sleeping" } }
            assertEquals("preparing", service.state.value.preparations["${one.key}:same"]?.cloudStatus)
            rpc.events.emit(HostedSystemEventDto("${one.key}:same", "cloud.status", cloudStatus = "idle", observedAt = 110.0))
            withTimeout(WAIT) { service.state.first { it.preparations["${one.key}:same"]?.cloudStatus == "idle" } }
            assertEquals("unknown", service.state.value.presentation(one)?.computeStatus)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `preparation progresses by attempt revision independently of lifecycle and sandbox timestamps`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        rpc.status = HostedWorkspaceStatusDto(ref, "active", "sleeping", "sandbox_stopped", 1000.0,
            wakeAvailable = true, rateMicrodollarsPerHour = 123, billingBlocked = false)
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.status(ref)
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "preparing", observedAt = 900.0))
            val started = HostedSystemEventDto(key, "preparing", step = "cloning", action = "step_started",
                message = "Cloning repo", observedAt = 110.0, attemptID = "attempt_1", revision = 2)
            rpc.send(started)
            assertEquals("Cloning repo", service.state.value.preparation(key)?.message)
            val progress = started.copy(action = "step_progress", message = "Receiving objects: 33%",
                observedAt = 120.0, revision = 3)
            rpc.send(progress)
            assertEquals("Receiving objects: 33%", service.state.value.preparation(key)?.message)
            rpc.send(started.copy(action = "running", message = "Old snapshot", observedAt = 9999.0))
            rpc.send(progress.copy(message = "Duplicate must not replace detail", observedAt = 10000.0))
            assertEquals("Receiving objects: 33%", service.state.value.preparation(key)?.message)
            rpc.send(HostedSystemEventDto(key, "cloud.sandbox.status", sandboxStatus = "running", observedAt = 2000.0))
            rpc.send(HostedSystemEventDto(key, "cloud.sandbox.status", sandboxStatus = "sleeping", observedAt = 1500.0))
            assertEquals("running", service.state.value.statuses[ref.key]?.computeStatus)
            rpc.send(progress.copy(message = "Receiving objects: 66%", observedAt = 0.0, revision = 6))
            assertEquals("Receiving objects: 66%", service.state.value.preparation(key)?.message)
            assertEquals(120.0, service.state.value.preparation(key)?.observedAt)
            rpc.send(HostedSystemEventDto(key, "cloud.sandbox.status", sandboxStatus = "sleeping", observedAt = 3000.0))
            assertEquals("starting", service.state.value.presentation(ref)?.computeStatus)
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "idle"))
            assertNull(service.state.value.preparation(key))
            assertEquals("Receiving objects: 66%", service.state.value.preparations[key]?.message)
            assertEquals("sleeping", service.state.value.presentation(ref)?.computeStatus)
            val status = service.state.value.statuses.getValue(ref.key)
            assertTrue(status.wakeAvailable)
            assertEquals(123L, status.rateMicrodollarsPerHour)
            assertEquals(false, status.billingBlocked)
            rpc.send(progress.copy(message = "Stale replay", revision = 6))
            assertNull(service.state.value.preparation(key))
            rpc.send(progress.copy(message = "Receiving objects: 90%", observedAt = 0.0, revision = 7))
            assertEquals("Receiving objects: 90%", service.state.value.preparation(key)?.message)
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "idle"))
            assertNull(service.state.value.preparation(key))
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `untimed progress supersedes an old idle snapshot without an invented timestamp`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "idle", observedAt = 900.0))
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "preparing"))
            val progress = HostedSystemEventDto(key, "preparing", step = "cloning", action = "step_progress",
                message = "Receiving objects: 33%")
            rpc.send(progress)
            rpc.send(progress.copy(message = "Receiving objects: 66%"))
            assertEquals("Receiving objects: 66%", service.state.value.preparation(key)?.message)
            assertEquals(0.0, service.state.value.preparation(key)?.observedAt)
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "idle"))
            assertNull(service.state.value.preparation(key))
            rpc.send(progress.copy(message = "Receiving objects: 90%"))
            assertEquals("Receiving objects: 90%", service.state.value.preparation(key)?.message)
            assertEquals(0.0, service.state.value.preparation(key)?.observedAt)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `attempt snapshots enrich equal revision steps and do not reopen a completed attempt`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            val attempt = HostedSystemEventDto(key, "preparing", action = "attempt_started", observedAt = 100.0,
                attemptID = "attempt_1", revision = 5)
            rpc.send(attempt)
            rpc.send(attempt.copy(step = "cloning", action = "running", message = "Receiving objects: 66%"))
            assertEquals("Receiving objects: 66%", service.state.value.preparation(key)?.message)
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "idle", observedAt = 90.0))
            assertEquals("Receiving objects: 66%", service.state.value.preparation(key)?.message)
            rpc.send(attempt.copy(action = "attempt_completed", observedAt = 110.0, revision = 6))
            assertNull(service.state.value.preparation(key))
            rpc.send(attempt.copy(step = "cloning", action = "completed", message = "Cloned",
                observedAt = 110.0, revision = 6))
            assertNull(service.state.value.preparation(key))
            assertEquals("attempt_completed", service.state.value.preparations[key]?.action)
            assertEquals("Cloned", service.state.value.preparations[key]?.message)
            val fresh = attempt.copy(attemptID = "attempt_2", observedAt = 200.0, revision = 1)
            rpc.send(fresh)
            assertEquals("attempt_2", service.state.value.preparation(key)?.attemptID)
            assertNull(service.state.value.preparation(key)?.message)
            rpc.send(attempt.copy(step = "cloning", action = "running", message = "Old attempt",
                observedAt = 9999.0, revision = 100))
            assertEquals("attempt_2", service.state.value.preparation(key)?.attemptID)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `stale preparing status cannot reopen a completed attempt`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            rpc.send(HostedSystemEventDto(key, "preparing", action = "attempt_started",
                observedAt = 100.0, attemptID = "attempt_1", revision = 1))
            rpc.send(HostedSystemEventDto(key, "preparing", action = "attempt_completed",
                observedAt = 110.0, attemptID = "attempt_1", revision = 2))
            assertNull(service.state.value.preparation(key))
            assertEquals("attempt_completed", service.state.value.preparations[key]?.action)

            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "preparing", observedAt = 0.0))
            assertNull(service.state.value.preparation(key))
            assertEquals("attempt_completed", service.state.value.preparations[key]?.action)

            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "preparing", observedAt = 100.0))
            assertNull(service.state.value.preparation(key))

            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "preparing", observedAt = 120.0))
            assertEquals("preparing", service.state.value.preparation(key)?.cloudStatus)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `step completion stays visible until whole attempt terminal or Cloud lifecycle ends`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val key = "${ref.key}:same"
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            val step = HostedSystemEventDto(key, "preparing", step = "cloning", action = "step_completed",
                message = "Cloned", observedAt = 100.0, attemptID = "attempt_1", revision = 3)
            rpc.send(step)
            assertEquals("Cloned", service.state.value.preparation(key)?.message)
            rpc.send(step.copy(step = "setup_commands", action = "step_started", message = "Setting up",
                observedAt = 110.0, revision = 4))
            rpc.send(step.copy(step = null, action = "attempt_failed", message = "Setup failed",
                observedAt = 120.0, revision = 5))
            assertNull(service.state.value.preparation(key))
            assertEquals("error", service.state.value.preparations[key]?.cloudStatus)
            assertEquals("Setup failed", service.state.value.preparations[key]?.message)
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "preparing"))
            rpc.send(step.copy(attemptID = "attempt_2", action = "step_started", message = "Cloning repo",
                observedAt = 200.0, revision = 1))
            for (status in listOf("ready", "running", "idle")) {
                rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = status))
                assertNull(service.state.value.preparation(key))
            }
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `progress with colliding session and attempt IDs stays isolated between workspaces`() = runBlocking {
        val one = HostedWorkspaceRefDto("cloud", "one")
        val two = HostedWorkspaceRefDto("cloud", "two")
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(one, "same", parent)
            service.observe(two, "same", parent)
            repeat(2) { withTimeout(WAIT) { rpc.opened.receive() } }
            withTimeout(WAIT) { rpc.events.subscriptionCount.first { it == 2 } }
            val progress = HostedSystemEventDto("${one.key}:same", "preparing", step = "cloning",
                action = "step_progress", message = "Receiving objects: 33%", attemptID = "same", revision = 3)
            rpc.send(progress)
            rpc.send(progress.copy(sessionID = "${two.key}:same", message = "Receiving objects: 66%", revision = 6))
            rpc.send(HostedSystemEventDto("${one.key}:same", "cloud.status", cloudStatus = "idle"))
            assertNull(service.state.value.preparation("${one.key}:same"))
            assertEquals("Receiving objects: 66%", service.state.value.preparation("${two.key}:same")?.message)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `equal timestamp probe refreshes billing without replacing live compute`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            rpc.events.emit(HostedSystemEventDto("${ref.key}:same", "cloud.sandbox.status",
                sandboxStatus = "running", sandboxDetail = "ready", observedAt = 100.0))
            withTimeout(WAIT) { service.state.first { it.statuses[ref.key]?.observedAt == 100.0 } }
            rpc.status = HostedWorkspaceStatusDto(ref, "active", "sleeping", "sandbox_stopped", 100.0,
                rateMicrodollarsPerHour = 321, wakeAvailable = true)
            val status = service.status(ref)
            assertEquals("running", status.computeStatus)
            assertEquals("ready", status.computeDetail)
            assertEquals(321L, status.rateMicrodollarsPerHour)
            assertTrue(status.wakeAvailable)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `discovery and consumers share one feed and removal releases it`() = runBlocking {
        val ws = workspace("1")
        val pages = mutableMapOf<String?, HostedWorkspaceListDto>(null to HostedWorkspaceListDto(items = listOf(ws)))
        val rpc = FakeRpc(pages)
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog(), repo = { "repo" })
        service.refresh("/repo")
        withTimeout(WAIT) { service.state.first { !it.loading && it.items.isNotEmpty() } }
        withTimeout(WAIT) { rpc.opened.receive() }
        val parent = Disposer.newDisposable()
        service.observe(ws.ref, ws.sessions.single().nativeSessionID, parent)
        Disposer.dispose(parent)
        assertTrue(rpc.closed.tryReceive().isFailure)
        assertTrue(rpc.opened.tryReceive().isFailure)
        pages[null] = HostedWorkspaceListDto()
        service.refresh("/repo")
        withTimeout(WAIT) { rpc.closed.receive() }
        withTimeout(WAIT) { service.state.first { !it.loading && it.items.isEmpty() } }
        assertTrue(service.state.value.statuses.isEmpty())
    }

    @Test
    fun `slow discovery snapshot cannot replace newer live status`() = runBlocking {
        val ws = workspace("1")
        val rpc = FakeRpc(mapOf(null to HostedWorkspaceListDto(items = listOf(ws))))
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog(), repo = { "repo" })
        val parent = Disposer.newDisposable()
        try {
            service.observe(ws.ref, "ses_1", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            rpc.gate = CompletableDeferred()
            service.refresh("/repo")
            withTimeout(WAIT) { rpc.reading.receive() }
            rpc.events.emit(HostedSystemEventDto("${ws.ref.key}:ses_1", "cloud.sandbox.status",
                sandboxStatus = "sleeping", observedAt = 100.0))
            withTimeout(WAIT) { service.state.first { it.statuses[ws.ref.key]?.observedAt == 100.0 } }
            rpc.gate!!.complete(Unit)
            val state = withTimeout(WAIT) { service.state.first { !it.loading && it.items.isNotEmpty() } }
            assertEquals("sleeping", state.statuses[ws.ref.key]?.computeStatus)
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `older selected session keeps folding events across a normal refresh`() = runBlocking {
        val ws = workspace("1")
        val rpc = FakeRpc(mapOf(null to HostedWorkspaceListDto(items = listOf(ws))))
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog(), repo = { "repo" })
        val parent = Disposer.newDisposable()
        val key = "${ws.ref.key}:ses_older"
        try {
            service.observe(ws.ref, "ses_older", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "preparing", observedAt = 100.0))
            withTimeout(WAIT) { service.state.first { it.preparation(key) != null } }

            service.refresh("/repo")
            withTimeout(WAIT) { service.state.first { !it.loading && it.items.isNotEmpty() } }

            rpc.send(HostedSystemEventDto(key, "cloud.status", cloudStatus = "idle", observedAt = 110.0))
            withTimeout(WAIT) { service.state.first { it.preparation(key) == null } }
        } finally {
            Disposer.dispose(parent)
        }
    }

    @Test
    fun `retiring watch cannot refill state after sign-out`() = runBlocking {
        val ready = KiloAppStateDto(KiloAppStatusDto.READY,
            profile = ProfileDto("test@test.com", currentOrgId = "org_one"))
        val signedOut = ready.copy(progress = LoadProgressDto(profile = ProfileStatusDto.NOT_LOGGED_IN))
        val app = KiloAppService(cs, null)
        app._state.value = ready
        val ws = workspace("1")
        val rpc = FakeRpc(mapOf(null to HostedWorkspaceListDto(items = listOf(ws))))
        val service = KiloHostedService(cs, rpc, app, gate = { true }, log = TestLog(), repo = { "repo" })
        val parent = Disposer.newDisposable()
        val invalidating = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val eventHandled = CompletableDeferred<Unit>()
        val key = "${ws.ref.key}:ses_1"
        service.afterInvalidation = {
            invalidating.complete(Unit)
            runBlocking { release.await() }
        }
        service.afterWatchEvent = { eventHandled.complete(Unit) }
        try {
            service.observe(ws.ref, "ses_1", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            app._state.value = signedOut
            withTimeout(WAIT) { invalidating.await() }
            rpc.events.emit(HostedSystemEventDto(key, "cloud.status", cloudStatus = "preparing", observedAt = 100.0))
            withTimeout(WAIT) { eventHandled.await() }
            release.complete(Unit)
            assertTrue(service.state.value.signedOut)
            assertTrue(service.state.value.preparations.isEmpty())
            assertTrue(service.state.value.statuses.isEmpty())
        } finally {
            release.complete(Unit)
            Disposer.dispose(parent)
        }
    }

    @Test
    fun `fold racing sign-out cannot repopulate the signed-out state`() = runBlocking {
        val ready = KiloAppStateDto(KiloAppStatusDto.READY,
            profile = ProfileDto("test@test.com", currentOrgId = "org_one"))
        val signedOut = ready.copy(progress = LoadProgressDto(profile = ProfileStatusDto.NOT_LOGGED_IN))
        val app = KiloAppService(cs, null)
        app._state.value = ready
        val ws = workspace("1")
        val rpc = FakeRpc(mapOf(null to HostedWorkspaceListDto(items = listOf(ws))))
        val service = KiloHostedService(cs, rpc, app, gate = { true }, log = TestLog(), repo = { "repo" })
        val parent = Disposer.newDisposable()
        val folding = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val handled = CompletableDeferred<Unit>()
        val key = "${ws.ref.key}:ses_1"
        service.beforeFoldPublish = {
            folding.complete(Unit)
            runBlocking { release.await() }
        }
        service.afterWatchEvent = { handled.complete(Unit) }
        try {
            service.observe(ws.ref, "ses_1", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            thread(isDaemon = true) {
                runBlocking { rpc.events.emit(HostedSystemEventDto(key, "cloud.status", cloudStatus = "preparing", observedAt = 100.0)) }
            }
            withTimeout(WAIT) { folding.await() }
            app._state.value = signedOut
            withTimeout(WAIT) { service.state.first { it.signedOut } }
            release.complete(Unit)
            withTimeout(WAIT) { handled.await() }
            assertTrue(service.state.value.signedOut)
            assertTrue(service.state.value.preparations.isEmpty())
            assertTrue(service.state.value.statuses.isEmpty())
        } finally {
            release.complete(Unit)
            Disposer.dispose(parent)
        }
    }

    @Test
    fun `collection failures reconnect and consumer disposal cancels the recovered feed`() = runBlocking {
        val rpc = FakeRpc().also { it.fail = true }
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        service.observe(HostedWorkspaceRefDto("cloud", "one"), "same", parent)
        withTimeout(WAIT) { rpc.opened.receive(); rpc.closed.receive(); rpc.opened.receive() }
        Disposer.dispose(parent)
        withTimeout(WAIT) { rpc.closed.receive() }
        assertTrue(rpc.opened.tryReceive().isFailure)
    }

    @Test
    fun `collection failures back off and log repeated attempts at debug until connection`() = runBlocking {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        val waits = Channel<Pair<Long, CompletableDeferred<Unit>>>(Channel.UNLIMITED)
        val calls = Channel<Int>(Channel.UNLIMITED)
        val log = TestLog()
        var count = 0
        val rpc = object : KiloHostedRpcApi by FakeRpc() {
            override suspend fun systemEvents(
                ref: HostedWorkspaceRefDto,
                sessionID: String,
                organizationID: String?,
            ): Flow<HostedSystemEventDto> = flow {
                count++
                calls.send(count)
                if (count <= 3) error("failure $count")
                emit(HostedSystemEventDto("${ref.key}:$sessionID", "cloud.sandbox.status",
                    sandboxStatus = "running", observedAt = 4.0))
                awaitCancellation()
            }
        }
        val service = KiloHostedService(cs, rpc, gate = { true }, log = log, pause = { ms ->
            CompletableDeferred<Unit>().also { waits.send(ms to it) }.await()
        })
        val parent = Disposer.newDisposable()
        try {
            service.observe(ref, "same", parent)
            assertEquals(1, withTimeout(WAIT) { calls.receive() })
            val first = withTimeout(WAIT) { waits.receive() }
            assertEquals(1_000L, first.first)
            first.second.complete(Unit)
            assertEquals(2, withTimeout(WAIT) { calls.receive() })
            val second = withTimeout(WAIT) { waits.receive() }
            assertEquals(2_000L, second.first)
            second.second.complete(Unit)
            assertEquals(3, withTimeout(WAIT) { calls.receive() })
            val third = withTimeout(WAIT) { waits.receive() }
            assertEquals(4_000L, third.first)
            third.second.complete(Unit)
            assertEquals(4, withTimeout(WAIT) { calls.receive() })
            withTimeout(WAIT) { service.state.first { it.statuses[ref.key]?.computeStatus == "running" } }
            assertEquals(1, log.messages.count { it.startsWith("WARN: hosted system observation failed") })
            assertEquals(2, log.messages.count { it.startsWith("DEBUG: hosted system observation failed") })
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `project scope cancellation closes owned collection`() = runBlocking {
        val rpc = FakeRpc()
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog())
        val parent = Disposer.newDisposable()
        try {
            service.observe(HostedWorkspaceRefDto("cloud", "one"), "same", parent)
            withTimeout(WAIT) { rpc.opened.receive() }
            cs.cancel()
            withTimeout(WAIT) { rpc.closed.receive() }
        } finally { Disposer.dispose(parent) }
    }

    @Test
    fun `gate disable and signout clear observers and cached state`() = runBlocking {
        val pages = mutableMapOf<String?, HostedWorkspaceListDto>(null to HostedWorkspaceListDto(items = listOf(workspace("1"))))
        val rpc = FakeRpc(pages)
        var enabled = true
        val service = KiloHostedService(cs, rpc, gate = { enabled }, log = TestLog(), repo = { "repo" })
        service.refresh("/repo-active")
        withTimeout(WAIT) { rpc.opened.receive() }
        pages[null] = HostedWorkspaceListDto(signedOut = true)
        service.refresh("/repo-signed-out")
        withTimeout(WAIT) { rpc.closed.receive() }
        withTimeout(WAIT) { service.state.first { it.signedOut } }
        assertTrue(service.state.value.statuses.isEmpty())
        pages[null] = HostedWorkspaceListDto(items = listOf(workspace("1")))
        service.refresh("/repo-signed-in")
        withTimeout(WAIT) { rpc.opened.receive() }
        enabled = false
        service.refresh("/repo-disabled")
        withTimeout(WAIT) { rpc.closed.receive() }
        assertEquals(false, service.state.value.enabled)
    }

    private fun workspace(id: String): HostedWorkspaceDto = HostedWorkspaceDto(
        ref = HostedWorkspaceRefDto("cloud", "wrk_$id"),
        name = "Repo $id",
        repositoryUrl = "https://github.com/Kilo-Org/kilocode",
        branch = "main",
        sessions = listOf(session("ses_$id")),
    )

    private fun sessionPage(vararg ids: String, cursor: String?) = HostedWorkspaceDto(
        ref = HostedWorkspaceRefDto("cloud", "wrk_1"),
        sessions = ids.map { session(it) },
        sessionCursor = cursor,
    )

    @Test
    fun `status reads are bounded for repositories with many workspaces`() = runBlocking {
        val items = (1..20).map { HostedWorkspaceDto(HostedWorkspaceRefDto("cloud", "wrk_$it"), name = "ws$it") }
        val rpc = FakeRpc(mapOf(null to HostedWorkspaceListDto(items)))
        rpc.statusDelay = 25
        val service = KiloHostedService(cs, rpc, gate = { true }, log = TestLog(), repo = { "repo" })
        service.refresh("/repo")
        val state = withTimeout(WAIT) { service.state.first { it.items.size == 20 && !it.loading } }
        assertEquals(20, state.statuses.size)
        assertTrue(rpc.maxStatuses in 1..8, "max concurrent status reads=${rpc.maxStatuses}")
    }

    private fun session(id: String) = HostedWorkspaceSessionDto(
        id = "hosted:cloud:wrk_1:$id",
        nativeSessionID = id,
        title = id,
        created = 1.0,
        updated = 1.0,
    )

    private fun delegates(service: KiloHostedService): List<suspend () -> Unit> {
        val ref = HostedWorkspaceRefDto("cloud", "one")
        return listOf<suspend () -> Unit>(
            { service.workspaceChanges(ref) },
            { service.refreshWorkspaceChanges(ref) },
            { service.workspaceChangeFile(ref, "file.kt", null, 1) },
            { service.workspacePullRequestDiff(ref) },
            { service.workspacePullRequestDiffFile(ref, "file.kt", "a".repeat(40)) },
        )
    }

    private class DiffRpc(pages: Map<String?, HostedWorkspaceListDto> = emptyMap()) : KiloHostedRpcApi by FakeRpc(pages) {
        val calls = mutableListOf<String?>()

        override suspend fun workspaceChanges(ref: HostedWorkspaceRefDto, organizationID: String?) =
            HostedWorkspaceChangesDto(ref, "not_captured", null, null, false, null).also { calls += organizationID }

        override suspend fun refreshWorkspaceChanges(ref: HostedWorkspaceRefDto, organizationID: String?) =
            HostedWorkspaceChangesRefreshDto("offline", HostedWorkspaceChangesDto(ref, "not_captured", null, null, false, null))
                .also { calls += organizationID }

        override suspend fun workspaceChangeFile(ref: HostedWorkspaceRefDto, path: String, scope: String?, expectedRevision: Long, organizationID: String?) =
            HostedWorkspaceChangeFileResultDto("not_captured", null, null, null, null).also { calls += organizationID }

        override suspend fun workspacePullRequestDiff(ref: HostedWorkspaceRefDto, organizationID: String?) =
            HostedWorkspacePullRequestDiffDto(ref, "not_linked", null, null, false, emptyList()).also { calls += organizationID }

        override suspend fun workspacePullRequestDiffFile(ref: HostedWorkspaceRefDto, path: String, expectedHeadSha: String, organizationID: String?) =
            HostedWorkspacePullRequestDiffFileResultDto("not_linked", path, null, null, null, null).also { calls += organizationID }
    }

    private class FakeRpc(
        private val pages: Map<String?, HostedWorkspaceListDto> = emptyMap(),
        private val sessionPages: Map<String?, HostedWorkspaceDto> = emptyMap(),
    ) : KiloHostedRpcApi {
        override suspend fun workspaceChanges(ref: HostedWorkspaceRefDto, organizationID: String?): Nothing = error("unused")
        override suspend fun refreshWorkspaceChanges(ref: HostedWorkspaceRefDto, organizationID: String?): Nothing = error("unused")
        override suspend fun workspaceChangeFile(ref: HostedWorkspaceRefDto, path: String, scope: String?, expectedRevision: Long, organizationID: String?): Nothing = error("unused")
        override suspend fun workspacePullRequestDiff(ref: HostedWorkspaceRefDto, organizationID: String?): Nothing = error("unused")
        override suspend fun workspacePullRequestDiffFile(ref: HostedWorkspaceRefDto, path: String, expectedHeadSha: String, organizationID: String?): Nothing = error("unused")
        override suspend fun workspacePullRequest(ref: HostedWorkspaceRefDto, organizationID: String?): Nothing = error("unused")
        override suspend fun refreshWorkspacePullRequest(ref: HostedWorkspaceRefDto, organizationID: String?): Nothing = error("unused")

        var workspaceCalls = 0
            private set
        val requests = mutableListOf<Pair<String?, String?>>()
        val cursors = mutableListOf<String?>()
        val events = MutableSharedFlow<HostedSystemEventDto>(extraBufferCapacity = 16, replay = 16)
        val opened = Channel<Unit>(Channel.UNLIMITED)
        val closed = Channel<Unit>(Channel.UNLIMITED)
        val reading = Channel<Unit>(Channel.UNLIMITED)
        val received = Channel<HostedSystemEventDto>(Channel.UNLIMITED)
        var gate: CompletableDeferred<Unit>? = null
        var status: HostedWorkspaceStatusDto? = null
        var fail = false
        var mutation = HostedMutationResultDto()
        @Volatile var statusDelay = 0L
        @Volatile var maxStatuses = 0
        private val activeStatuses = java.util.concurrent.atomic.AtomicInteger()

        suspend fun send(event: HostedSystemEventDto) {
            val count = withTimeout(WAIT) { events.subscriptionCount.first { it > 0 } }
            events.emit(event)
            repeat(count) { withTimeout(WAIT) { assertEquals(event, received.receive()) } }
        }

        override suspend fun providers(): List<HostedProviderDto> =
            pages.values.firstOrNull()?.providers ?: emptyList()

        override suspend fun workspaces(
            repositoryUrl: String?,
            cursor: String?,
            organizationID: String?,
        ): HostedWorkspaceListDto {
            requests += repositoryUrl to cursor
            return pages.getValue(cursor)
        }

        override suspend fun workspace(
            ref: HostedWorkspaceRefDto,
            sessionCursor: String?,
            organizationID: String?,
        ): HostedWorkspaceDto {
            workspaceCalls++
            cursors += sessionCursor
            return sessionPages.getValue(sessionCursor)
        }

        override suspend fun workspaceStatus(
            ref: HostedWorkspaceRefDto,
            organizationID: String?,
        ): HostedWorkspaceStatusDto {
            maxStatuses = maxOf(maxStatuses, activeStatuses.incrementAndGet())
            try {
                if (statusDelay > 0) delay(statusDelay)
                reading.send(Unit)
                gate?.await()
                return status ?: HostedWorkspaceStatusDto(
            ref = ref,
            deletionState = "active",
            computeStatus = "running",
            computeDetail = "ready",
            observedAt = 1.0,
            activeSessionCount = 1,
            rateMicrodollarsPerHour = 1_000_000,
        )
            } finally {
                activeStatuses.decrementAndGet()
            }
        }

        override suspend fun systemEvents(
            ref: HostedWorkspaceRefDto,
            sessionID: String,
            organizationID: String?,
        ): Flow<HostedSystemEventDto> = flow {
            try {
                opened.send(Unit)
                if (fail) { fail = false; error("connection lost during collection") }
                events.collect { emit(it); received.send(it) }
            } finally { closed.trySend(Unit) }
        }

        override suspend fun workspaceProfiles(organizationID: String?) =
            ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto()
        override suspend fun setPersonalDefaultProfile(profileID: String) =
            ai.kilocode.rpc.dto.HostedProfileDefaultDto(success = true)

        override suspend fun createWorkspace(request: ai.kilocode.rpc.dto.HostedCreateWorkspaceDto) =
            mutation

        override suspend fun startWorkspaceSession(
            ref: HostedWorkspaceRefDto,
            request: ai.kilocode.rpc.dto.HostedStartSessionDto,
        ) = mutation

        override suspend fun deleteWorkspace(ref: HostedWorkspaceRefDto, organizationID: String?) =
            ai.kilocode.rpc.dto.HostedDeleteResultDto(ref)
    }
}
