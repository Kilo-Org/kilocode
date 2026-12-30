package ai.kilocode.backend.rpc

import ai.kilocode.backend.app.KiloAppState
import ai.kilocode.backend.app.KiloBackendAppService
import ai.kilocode.backend.testing.FakeCliServer
import ai.kilocode.backend.testing.MockCliServer
import ai.kilocode.backend.testing.TestLog
import ai.kilocode.jetbrains.api.infrastructure.ClientException
import ai.kilocode.jetbrains.api.infrastructure.ServerException
import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.DiffFileDto
import ai.kilocode.rpc.dto.SessionVisibilityStatusDto
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.SerializationException
import java.net.URLDecoder
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.io.path.createTempDirectory
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class KiloSessionRpcApiImplTest {
    private val mock = MockCliServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val apps = mutableListOf<KiloBackendAppService>()
    private val timeout = 10_000L

    @AfterTest
    fun tearDown() = runBlocking {
        apps.forEach { it.dispose() }
        apps.clear()
        scope.cancel()
        mock.close()
    }

    private fun app(log: TestLog): KiloBackendAppService {
        return KiloBackendAppService.create(scope, FakeCliServer(mock), log).also { apps.add(it) }
    }

    private suspend fun ready(app: KiloBackendAppService) {
        app.connect()
        withTimeout(10_000) {
            app.appState.first { it is KiloAppState.Ready }
        }
    }

    @Test
    fun `recent leaves caller dispatcher free while status and session responses wait`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)
        val status = CountDownLatch(1)
        val response = CountDownLatch(1)
        mock.statusGate = status
        mock.recentGate = response
        val gates = listOf("/session/status" to status, "/experimental/session" to response)
        val counts = gates.associate { (path, _) -> path to (mock.requestCount(path) + 1) }

        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val call = async(dispatcher) { api.recent("/test", 5) }
            try {
                for ((path, gate) in gates) {
                    assertTrue(mock.awaitRequestCount(path, counts.getValue(path), timeout), "Request did not reach $path")
                    val progress = CountDownLatch(1)
                    launch(dispatcher) { progress.countDown() }
                    assertTrue(progress.await(timeout, TimeUnit.MILLISECONDS), "Caller dispatcher blocked while waiting for $path")
                    assertFalse(call.isCompleted, "Recent sessions completed before releasing $path")
                    gate.countDown()
                }
                assertTrue(withTimeout(timeout) { call.await() }.sessions.isEmpty())
            } finally {
                status.countDown()
                response.countDown()
                call.cancelAndJoin()
            }
        }
    }

    @Test
    fun `events logs normal completion`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val api = KiloSessionRpcApiImpl(log = log, source = flowOf(ChatEventDto.TurnOpen("ses_test")))

        api.events("ses_test", "/test").toList()

        assertTrue(log.messages.any { it.contains("route=rpc-events start=true") }, log.messages.joinToString("\n"))
        assertTrue(log.messages.any { it.contains("route=rpc-events stop=true cancelled=false") }, log.messages.joinToString("\n"))
    }

    @Test
    fun `events logs cancelled completion`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val api = KiloSessionRpcApiImpl(log = log, source = flow { kotlinx.coroutines.awaitCancellation() })
        val job = launch { api.events("ses_test", "/test").collect {} }
        assertTrue(log.awaitMessage { it.contains("route=rpc-events start=true") })

        job.cancelAndJoin()

        assertTrue(log.messages.any { it.contains("route=rpc-events stop=true cancelled=true") }, log.messages.joinToString("\n"))
    }

    @Test
    fun `events logs failed completion`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val api = KiloSessionRpcApiImpl(log = log, source = flow { throw IllegalStateException("stream failed") })

        assertFailsWith<IllegalStateException> {
            api.events("ses_test", "/test").toList()
        }

        assertTrue(log.messages.any { it.contains("route=rpc-events stop=true failed message=stream failed") }, log.messages.joinToString("\n"))
    }

    @Test
    fun `create logs created session id`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        mock.sessionCreate = """{"id":"ses_created","slug":"created","projectID":"prj_test","directory":"/test","title":"Created","version":"1.0.0","time":{"created":1000,"updated":1000}}"""
        val app = app(log)
        ready(app)
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        api.create("/test")

        assertTrue(log.messages.any { it.contains("create session: id=ses_created") }, log.messages.joinToString("\n"))
    }

    @Test
    fun `fork forks into the requested directory and hands the note to the new session`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        mock.sessionFork = """{"id":"ses_forked","slug":"forked","projectID":"prj_test","directory":"/worktree","title":"Forked","version":"1.0.0","time":{"created":1000,"updated":1000}}"""
        val app = app(log)
        ready(app)
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        val forked = api.fork("ses_source", "/worktree", null)

        assertEquals("ses_forked", forked.id)
        // The fork targets the directory the caller asked for, not the source session's own.
        assertTrue(mock.lastForkPath.orEmpty().startsWith("/session/ses_source/fork?"), mock.lastForkPath.orEmpty())
        assertEquals("", mock.lastForkBody)
        // The handoff must land on the forked session, never the source.
        assertTrue(mock.lastPromptPath.orEmpty().startsWith("/session/ses_forked/prompt_async?"), mock.lastPromptPath.orEmpty())
        assertTrue(mock.lastPromptBody.orEmpty().contains(""""noReply":true"""), mock.lastPromptBody.orEmpty())
    }

    @Test
    fun `fork passes a message id through for a per-message fork`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        api.fork("ses_source", "/worktree", "msg_9")

        assertEquals("""{"messageID":"msg_9"}""", mock.lastForkBody)
    }

    @Test
    fun `fork refuses before the app is ready`() = runBlocking<Unit>(Dispatchers.Default) {
        val log = TestLog()
        val api = KiloSessionRpcApiImpl(appOverride = app(log), log = log)

        assertFailsWith<IllegalStateException> { api.fork("ses_source", "/worktree", null) }
        assertNull(mock.lastForkPath)
    }

    @Test
    fun `find loads a child omitted from root lists through its effective directory`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        mock.sessionCreate = """{"id":"ses_child","slug":"child","projectID":"prj","directory":"/work tree","parentID":"ses_root","title":"Child","version":"1","time":{"created":1,"updated":2},"share":{"url":"https://example.com/shared"}}"""
        app.sessions.setDirectory("ses_child", "/work tree")
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        val session = assertNotNull(api.find("ses_child", "/fallback"))

        assertEquals("ses_child", session.id)
        assertEquals("ses_root", session.parentID)
        assertEquals("/work tree", session.directory)
        assertEquals("https://example.com/shared", session.share?.url)
        assertEquals(1.0, session.time.created)
        assertEquals(2.0, session.time.updated)
        assertTrue(mock.paths.any { URLDecoder.decode(it, "UTF-8") == "/session/ses_child?directory=/work tree" })
        assertEquals(1, mock.requestCount("/session/ses_child"))
    }

    @Test
    fun `find returns null only for confirmed HTTP404`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        mock.sessionGetStatus = 404
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        assertNull(api.find("ses_deleted", "/test"))
        assertEquals(1, mock.requestCount("/session/ses_deleted"))
    }

    @Test
    fun `find propagates other HTTP failures even when body says not found`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        mock.sessionCreate = """{"message":"Session ses_live not found while backend unavailable"}"""
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        for (code in listOf(400, 401, 403)) {
            mock.sessionGetStatus = code
            assertEquals(code, assertFailsWith<ClientException> { api.find("ses_live", "/test") }.statusCode)
        }
        for (code in listOf(500, 503)) {
            mock.sessionGetStatus = code
            assertEquals(code, assertFailsWith<ServerException> { api.find("ses_live", "/test") }.statusCode)
        }
    }

    @Test
    fun `find propagates decoding failure rather than reporting absence`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        mock.sessionCreate = "invalid JSON"
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        assertFailsWith<SerializationException> { api.find("ses_live", "/test") }
    }

    @Test
    fun `visibility returns Core decision for the resolved session directory`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        mock.sessionVisibility = """{"status":"restricted"}"""
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        val result = api.visibility("ses_test", "/test")

        assertEquals(SessionVisibilityStatusDto.RESTRICTED, result.status)
        assertNull(result.expiresAt)
        assertTrue(mock.paths.any { URLDecoder.decode(it, "UTF-8").startsWith("/session/ses_test/visibility?directory=/test") })
    }

    @Test
    fun `visibility keeps the visible expiry and treats lookup failures as unavailable`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        mock.sessionVisibility = """{"status":"visible","expiresAt":1700000000000}"""
        val visible = api.visibility("ses_test", "/test")
        assertEquals(SessionVisibilityStatusDto.VISIBLE, visible.status)
        assertEquals(1700000000000L, visible.expiresAt)

        mock.sessionVisibilityStatus = 500
        assertEquals(SessionVisibilityStatusDto.UNAVAILABLE, api.visibility("ses_test", "/test").status)
    }

    @Test
    fun `visibility uses Cloud visibility for hosted sessions`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        mock.cloudVisibility = """{"status":"unavailable"}"""
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        val result = api.visibility("hosted:kilo:ws:sess", "/hosted")

        assertEquals(SessionVisibilityStatusDto.UNAVAILABLE, result.status)
        assertEquals("/kilocode/session-visibility/cloud/sess", mock.lastCloudVisibilityPath?.substringBefore("?"))
        assertEquals(0, mock.requestCount("/session/hosted:kilo:ws:sess/visibility"))
    }

    @Test
    fun `visibility forwards hosted Cloud approvals, restrictions and failures`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        mock.cloudVisibility = """{"status":"visible","expiresAt":1700000000000}"""
        val visible = api.visibility("hosted:kilo-cloud:ws:sess", "/hosted")
        assertEquals(SessionVisibilityStatusDto.VISIBLE, visible.status)
        assertEquals(1700000000000L, visible.expiresAt)

        mock.cloudVisibility = """{"status":"restricted"}"""
        val restricted = api.visibility("hosted:kilo-cloud:ws:sess", "/hosted")
        assertEquals(SessionVisibilityStatusDto.RESTRICTED, restricted.status)
        assertNull(restricted.expiresAt)

        mock.cloudVisibilityStatus = 503
        val failed = api.visibility("hosted:kilo-cloud:ws:sess", "/hosted")
        assertEquals(SessionVisibilityStatusDto.UNAVAILABLE, failed.status)
        assertNull(failed.expiresAt)

        mock.cloudVisibilityStatus = 200
        mock.cloudVisibility = """{"status":"visible","expiresAt":"soon"}"""
        val malformed = api.visibility("hosted:kilo-cloud:ws:sess", "/hosted")
        assertEquals(SessionVisibilityStatusDto.UNAVAILABLE, malformed.status)
        assertNull(malformed.expiresAt)
        assertEquals(0, mock.requestCount("/session/hosted:kilo-cloud:ws:sess/visibility"))
    }

    @Test
    fun `visibility keeps local sessions on the local route only`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        mock.sessionVisibility = """{"status":"visible","expiresAt":1700000000000}"""
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        val local = api.visibility("ses_local", "/worktree")

        assertEquals(SessionVisibilityStatusDto.VISIBLE, local.status)
        assertTrue(mock.paths.any { URLDecoder.decode(it, "UTF-8").startsWith("/session/ses_local/visibility?directory=/worktree") })
        assertNull(mock.lastCloudVisibilityPath)
    }

    @Test
    fun `delete logs deleted session id`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        api.delete("ses_deleted", "/test")

        assertTrue(log.messages.any { it.contains("delete session: id=ses_deleted") }, log.messages.joinToString("\n"))
    }

    @Test
    fun `diffSides rebuilds full before by reverse-applying the patch to the working tree`() = runBlocking(Dispatchers.Default) {
        val dir = createTempDirectory("kilo-diff")
        try {
            val file = "src/Main.kt"
            Files.createDirectories(dir.resolve("src"))
            Files.writeString(dir.resolve(file), "a\nB2\nc\n")
            val patch = "--- a/$file\n+++ b/$file\n@@ -1,3 +1,3 @@\n a\n-b2\n+B2\n c\n"

            val diff = KiloSessionRpcApiImpl().diffSides(null, dir.toString(), DiffFileDto(file, 1, 1, patch, "modified"), null)

            assertNotNull(diff)
            assertEquals("a\nb2\nc\n", diff.before)
            assertEquals("a\nB2\nc\n", diff.after)
        } finally {
            delete(dir)
        }
    }

    @Test
    fun `diffSides returns null when the working tree drifted from the patch`() = runBlocking(Dispatchers.Default) {
        val dir = createTempDirectory("kilo-diff")
        try {
            val file = "src/Main.kt"
            Files.createDirectories(dir.resolve("src"))
            Files.writeString(dir.resolve(file), "a\nUNRELATED\nc\n")
            val patch = "--- a/$file\n+++ b/$file\n@@ -1,3 +1,3 @@\n a\n-b2\n+B2\n c\n"

            assertNull(KiloSessionRpcApiImpl().diffSides(null, dir.toString(), DiffFileDto(file, 1, 1, patch, "modified"), null))
        } finally {
            delete(dir)
        }
    }

    @Test
    fun `diffSides returns null for added files and missing patches`() = runBlocking(Dispatchers.Default) {
        val dir = createTempDirectory("kilo-diff")
        try {
            Files.writeString(dir.resolve("new.kt"), "hello\n")
            val added = "--- /dev/null\n+++ b/new.kt\n@@ -0,0 +1 @@\n+hello\n"

            assertNull(KiloSessionRpcApiImpl().diffSides(null, dir.toString(), DiffFileDto("new.kt", 1, 0, added, "added"), null))
            assertNull(KiloSessionRpcApiImpl().diffSides(null, dir.toString(), DiffFileDto("new.kt", 1, 0, null, "added"), null))
        } finally {
            delete(dir)
        }
    }

    @Test
    fun `diffSides prefers authoritative CLI content over local reconstruction`() = runBlocking(Dispatchers.Default) {
        val server = MockCliServer()
        try {
            server.sessionDiff =
                """[{"file":"src/Main.kt","additions":1,"deletions":1,"status":"modified","patch":"p","before":"OLD\n","after":"NEW\n"}]"""
            val api = KiloSessionRpcApiImpl(app(server))

            // No working-tree file exists here, so a non-null result can only come from the CLI path.
            val diff = api.diffSides("ses_test", "/does-not-exist", DiffFileDto("src/Main.kt", 1, 1, "p", "modified"), "msg1")

            assertNotNull(diff)
            assertEquals("OLD\n", diff.before)
            assertEquals("NEW\n", diff.after)
            val path = assertNotNull(server.lastSessionDiffPath)
            assertTrue(path.contains("full=true"), path)
            assertTrue(path.contains("file=src%2FMain.kt"), path)
            assertTrue(path.contains("messageID=msg1"), path)
        } finally {
            server.close()
        }
    }

    @Test
    fun `diffSides falls back to local reconstruction when the CLI omits full content`() = runBlocking(Dispatchers.Default) {
        val server = MockCliServer()
        val dir = createTempDirectory("kilo-diff")
        try {
            // A CLI without full/file support returns the file entry but no before/after.
            server.sessionDiff = """[{"file":"src/Main.kt","additions":1,"deletions":1,"status":"modified","patch":"p"}]"""
            Files.createDirectories(dir.resolve("src"))
            Files.writeString(dir.resolve("src/Main.kt"), "a\nB2\nc\n")
            val patch = "--- a/src/Main.kt\n+++ b/src/Main.kt\n@@ -1,3 +1,3 @@\n a\n-b2\n+B2\n c\n"
            val api = KiloSessionRpcApiImpl(app(server))

            val diff = api.diffSides("ses_test", dir.toString(), DiffFileDto("src/Main.kt", 1, 1, patch, "modified"), "msg1")

            assertNotNull(diff)
            assertEquals("a\nb2\nc\n", diff.before)
            assertEquals("a\nB2\nc\n", diff.after)
        } finally {
            delete(dir)
            server.close()
        }
    }

    @Test
    fun `events replays pending question before live events`() = runBlocking(Dispatchers.Default) {
        mock.pendingQuestions = """[{
            "id": "q_pending",
            "sessionID": "ses_test",
            "questions": [{"question": "Ready?", "header": "Plan"}]
        }]"""
        val log = TestLog()
        val app = app(log)
        ready(app)
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        val first = withTimeout(10_000) {
            api.events("ses_test", "/test").first()
        }

        assertIs<ChatEventDto.QuestionAsked>(first)
        assertEquals("q_pending", first.request.id)
        assertEquals("ses_test", first.request.sessionID)
    }

    @Test
    fun `events replays pending permission before live events`() = runBlocking(Dispatchers.Default) {
        mock.pendingPermissions = """[{
            "id": "p_pending",
            "sessionID": "ses_test",
            "permission": "write",
            "patterns": ["*.ts"]
        }]"""
        val log = TestLog()
        val app = app(log)
        ready(app)
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        val first = withTimeout(10_000) {
            api.events("ses_test", "/test").first()
        }

        assertIs<ChatEventDto.PermissionAsked>(first)
        assertEquals("p_pending", first.request.id)
        assertEquals("ses_test", first.request.sessionID)
    }

    @Test
    fun `events does not replay prompts from other sessions`() = runBlocking(Dispatchers.Default) {
        mock.pendingQuestions = """[{
            "id": "q_other",
            "sessionID": "ses_other",
            "questions": [{"question": "Ready?", "header": "Plan"}]
        }]"""
        val log = TestLog()
        val app = app(log)
        ready(app)
        val api = KiloSessionRpcApiImpl(appOverride = app, log = log)

        // The replay should filter out the other session's question. Collecting should
        // block indefinitely (no matching events), so a short timeout proves nothing was emitted.
        val result = withTimeoutOrNull(1_000) {
            api.events("ses_test", "/test").first()
        }

        assertNull(result)
    }

    private suspend fun app(server: MockCliServer): KiloBackendAppService {
        val app = KiloBackendAppService.create(scope, FakeCliServer(server), TestLog()).also { apps.add(it) }
        app.connect()
        val state = assertNotNull(
            withTimeoutOrNull(35_000) {
                app.appState.first {
                    it is KiloAppState.Ready || it is KiloAppState.Error || it is KiloAppState.MigrationRequired
                }
            },
            "App startup timed out in ${app.appState.value}",
        )
        assertIs<KiloAppState.Ready>(state, "App startup failed")
        return app
    }

    private fun delete(dir: java.nio.file.Path) {
        Files.walk(dir).use { paths ->
            paths.sorted(Comparator.reverseOrder()).forEach { Files.deleteIfExists(it) }
        }
    }
}
