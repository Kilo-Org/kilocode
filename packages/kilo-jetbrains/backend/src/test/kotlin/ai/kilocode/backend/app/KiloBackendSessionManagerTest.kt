package ai.kilocode.backend.app

import ai.kilocode.backend.app.KiloAppState
import ai.kilocode.backend.app.KiloBackendAppService
import ai.kilocode.backend.app.KiloBackendSessionManager
import ai.kilocode.backend.testing.FakeCliServer
import ai.kilocode.backend.testing.MockCliServer
import ai.kilocode.backend.testing.TestLog
import ai.kilocode.rpc.dto.SessionChangeDto
import ai.kilocode.rpc.dto.SessionChangeKindDto
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import java.net.URLDecoder
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class KiloBackendSessionManagerTest {

    companion object {
        private const val WAIT_MS = 10_000L
    }

    private val mock = MockCliServer()
    private val log = TestLog()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val apps = mutableListOf<KiloBackendAppService>()

    @AfterTest
    fun tearDown() {
        apps.forEach { it.dispose() }
        apps.clear()
        scope.cancel()
        mock.close()
    }

    private fun setup(): KiloBackendAppService {
        return KiloBackendAppService.create(scope, FakeCliServer(mock), log).also { apps.add(it) }
    }

    private suspend fun ready(app: KiloBackendAppService) {
        app.connect()
        withTimeout(10_000) {
            app.appState.first { it is KiloAppState.Ready }
        }
    }

    /**
     * Runs [push] once a collector is attached to the change stream and returns the first change.
     * The stream has no replay, so pushing before subscription would drop the event.
     */
    private suspend fun awaitChange(app: KiloBackendAppService, push: () -> Unit): SessionChangeDto =
        withTimeout(10_000) {
            val ready = CompletableDeferred<Unit>()
            val change = scope.async {
                app.sessions.changes.onSubscription { ready.complete(Unit) }.first()
            }
            ready.await()
            push()
            change.await()
        }

    /** One SSE `data:` frame, which must stay on a single line or the frame is truncated. */
    private fun lifecycle(type: String, id: String, dir: String): String =
        """{"type":"$type","properties":{"sessionID":"$id","info":""" +
            """{"id":"$id","projectID":"prj","directory":"$dir","title":"T","version":"1",""" +
            """"time":{"created":1,"updated":2}}}}"""

    // ------ Lifecycle ------

    @Test
    fun `session manager starts when app reaches Ready`() = runBlocking {
        mock.sessions = """[
            {"id":"ses_1","slug":"s","projectID":"p","directory":"/d","title":"T","version":"1","time":{"created":1,"updated":1}}
        ]"""
        val app = setup()
        ready(app)

        // Manager was started by app service — CRUD works without manual start()
        val result = app.sessions.list("/d")
        assertEquals(1, result.sessions.size)
        assertEquals("ses_1", result.sessions[0].id)
    }

    @Test
    fun `worktree sessions move to the project root`() = runBlocking {
        mock.recentSessions = """[
            {"id":"ses_a","slug":"a","projectID":"p","directory":"/worktree","title":"A","version":"1","time":{"created":1,"updated":1}},
            {"id":"ses_b","slug":"b","projectID":"p","directory":"/worktree","title":"B","version":"1","time":{"created":1,"updated":1}}
        ]"""
        val app = setup()
        ready(app)
        app.sessions.setDirectory("ses_a", "/stale-override")

        val moved = app.sessions.rehome("/worktree", "/root")

        assertEquals(2, moved)
        assertTrue(mock.moveSessionBodies.any { it.contains("\"sessionID\":\"ses_a\"") })
        assertTrue(mock.moveSessionBodies.any { it.contains("\"sessionID\":\"ses_b\"") })
        assertTrue(mock.moveSessionBodies.all { it.contains("\"directory\":\"/root\"") })
        assertTrue(mock.moveSessionBodies.all { it.contains("\"moveChanges\":false") })
        val path = mock.lastExperimentalSessionPath ?: error("missing experimental session request")
        assertTrue(path.contains("roots=false"), path)
        assertTrue(path.contains("archived=true"), path)
        assertTrue(URLDecoder.decode(path, "UTF-8").contains("directory=/worktree"), path)
        // A session turned active before the next listing must not be attributed to the old path.
        assertEquals("/root", app.sessions.sessionDirectory("ses_a"))
    }

    @Test
    fun `session manager throws when not started`() = runBlocking<Unit> {
        val app = setup()
        // Don't connect — manager is not started

        assertFailsWith<IllegalStateException> {
            app.sessions.list("/test")
        }
    }

    @Test
    fun `session manager stops on app disconnect`() = runBlocking<Unit> {
        val app = setup()
        ready(app)

        // Verify it works
        app.sessions.list("/test")

        // Dispose triggers clear() which calls sessions.stop()
        app.dispose()

        assertFailsWith<IllegalStateException> {
            app.sessions.list("/test")
        }
    }

    // ------ Session list ------

    @Test
    fun `list returns sessions from server`() = runBlocking {
        mock.sessions = """[
            {
                "id":"ses_1","slug":"s1","projectID":"prj","directory":"/test","title":"Session 1","version":"1",
                "time":{"created":1000,"updated":2000},"share":{"url":"https://app.kilo.ai/s/tok"}
            },
            {"id":"ses_2","slug":"s2","projectID":"prj","directory":"/test","title":"Session 2","version":"1","time":{"created":3000,"updated":4000}}
        ]"""
        val app = setup()
        ready(app)

        val result = app.sessions.list("/test")
        assertEquals(2, result.sessions.size)
        assertEquals("ses_1", result.sessions[0].id)
        assertEquals("Session 1", result.sessions[0].title)
        assertEquals(1000.0, result.sessions[0].time.created)
        assertEquals("ses_2", result.sessions[1].id)
        assertEquals("https://app.kilo.ai/s/tok", result.sessions.first().share?.url)
        assertNull(result.sessions.last().share)
    }

    @Test
    fun `get preserves the share link when reopening a session`() = runBlocking {
        mock.sessions = """[
            {
                "id":"ses_unshared","slug":"unshared","projectID":"prj","directory":"/test",
                "title":"Unshared","version":"1","time":{"created":1000,"updated":2000}
            },
            {
                "id":"ses_shared","slug":"shared","projectID":"prj","directory":"/test",
                "title":"Shared","version":"1","time":{"created":1000,"updated":2000},
                "share":{"url":"https://app.kilo.ai/s/tok"}
            }
        ]"""
        val app = setup()
        ready(app)

        val session = app.sessions.get("ses_shared", "/test")

        assertEquals("ses_shared", session.id)
        assertEquals("https://app.kilo.ai/s/tok", session.share?.url)
        assertNull(app.sessions.get("ses_unshared", "/test").share)
    }

    @Test
    fun `session loaders treat null and blank share links as unshared`() = runBlocking {
        val app = setup()
        ready(app)

        for (share in listOf("null", """{"url":""}""", """{"url":" "}""")) {
            mock.sessions = """[{
                "id":"ses_1","slug":"s1","projectID":"prj","directory":"/test","title":"T","version":"1",
                "time":{"created":1000,"updated":2000},"project":{"id":"prj","worktree":"/test","name":"Repo"},
                "share":$share
            }]"""
            mock.recentSessions = mock.sessions

            assertNull(app.sessions.list("/test").sessions.single().share, "list: $share")
            assertNull(app.sessions.get("ses_1", "/test").share, "get: $share")
            assertNull(app.sessions.recent("/test", 5).sessions.single().share, "recent: $share")
        }
    }

    @Test
    fun `list includes session statuses`() = runBlocking {
        mock.sessions = """[
            {"id":"ses_1","slug":"s","projectID":"p","directory":"/d","title":"T","version":"1","time":{"created":1,"updated":1}}
        ]"""
        mock.sessionStatuses = """{"ses_1":{"type":"busy","attempt":0,"message":"","next":0,"requestID":""}}"""
        val app = setup()
        ready(app)

        app.sessions.seed("/d")
        val result = app.sessions.list("/d")
        assertEquals(1, result.sessions.size)
        assertEquals("busy", result.statuses["ses_1"]?.type)
    }

    @Test
    fun `recent returns global sessions from experimental endpoint`() = runBlocking {
        mock.recentSessions = """[
            {
                "id":"ses_1","slug":"s1","projectID":"prj","directory":"/repo","title":"Session 1","version":"1",
                "time":{"created":1000,"updated":5000},"project":{"id":"prj","worktree":"/repo","name":"Repo"},
                "summary":{"additions":10,"deletions":2,"files":3},"share":{"url":"https://app.kilo.ai/s/tok"}
            },
            {"id":"ses_2","slug":"s2","projectID":"prj","directory":"/repo-wt","title":"Session 2","version":"1","time":{"created":2000,"updated":4000},"project":{"id":"prj","worktree":"/repo","name":"Repo"},"parentID":"ses_parent"}
        ]"""
        val app = setup()
        ready(app)

        val result = app.sessions.recent("/repo", 5)

        assertEquals(2, result.sessions.size)
        assertEquals("ses_1", result.sessions[0].id)
        assertEquals("Session 1", result.sessions[0].title)
        assertEquals("/repo", result.sessions[0].directory)
        assertEquals(10, result.sessions[0].summary?.additions)
        assertEquals("ses_parent", result.sessions[1].parentID)
        assertEquals("https://app.kilo.ai/s/tok", result.sessions.first().share?.url)
        assertNull(result.sessions.last().share)
    }

    @Test
    fun `recent passes worktree filters and limit`() = runBlocking {
        val app = setup()
        ready(app)

        app.sessions.recent("/repo path", 5)

        val path = mock.lastExperimentalSessionPath ?: error("missing experimental session request")
        assertTrue(path.startsWith("/experimental/session?"))
        assertTrue(URLDecoder.decode(path, "UTF-8").contains("directory=/repo path"), path)
        assertTrue(path.contains("worktrees=true"), path)
        assertTrue(path.contains("roots=true"), path)
        assertTrue(path.contains("limit=5.0"), path)
        assertTrue(path.contains("archived=false"), path)
    }

    @Test
    fun `recent narrows the worktree family to the current worktree`() = runBlocking {
        val app = setup()
        ready(app)

        app.sessions.recent("/repo/.kilo/worktrees/feature", 5)

        val path = mock.lastExperimentalSessionPath ?: error("missing experimental session request")
        // current=true is what keeps a worktree chat from listing the main checkout's sessions.
        assertTrue(path.contains("current=true"), path)
        assertFalse(path.contains("current=false"), path)
    }

    @Test
    fun `recent filters statuses to returned sessions`() = runBlocking {
        mock.recentSessions = """[
            {"id":"ses_1","slug":"s1","projectID":"prj","directory":"/repo","title":"Session 1","version":"1","time":{"created":1,"updated":1},"project":{"id":"prj","worktree":"/repo","name":"Repo"}}
        ]"""
        mock.sessionStatuses = """{
            "ses_1": {"type":"busy","attempt":0,"message":"running","next":0,"requestID":""},
            "ses_other": {"type":"idle","attempt":0,"message":"","next":0,"requestID":""}
        }"""
        val app = setup()
        ready(app)

        val result = app.sessions.recent("/repo", 5)

        assertEquals(setOf("ses_1"), result.statuses.keys)
        assertEquals("busy", result.statuses["ses_1"]?.type)
        assertEquals("running", result.statuses["ses_1"]?.message)
    }

    @Test
    fun `recent throws when not started`() = runBlocking<Unit> {
        val app = setup()

        assertFailsWith<IllegalStateException> {
            app.sessions.recent("/test", 5)
        }
    }

    @Test
    fun `cloudSessions returns cloud sessions from server`() = runBlocking {
        mock.cloudSessions = """{
            "cliSessions": [
                {"session_id":"cloud_1","title":"Cloud One","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-02T00:00:00Z","version":2}
            ],
            "nextCursor": "next_1"
        }"""
        val app = setup()
        ready(app)

        val result = app.sessions.cloudSessions("/repo", null, 50, null)

        assertEquals(1, result.sessions.size)
        assertEquals("cloud_1", result.sessions[0].id)
        assertEquals("Cloud One", result.sessions[0].title)
        assertEquals("next_1", result.nextCursor)
    }

    @Test
    fun `cloudSessions passes filters and cursor`() = runBlocking {
        val app = setup()
        ready(app)

        app.sessions.cloudSessions("/repo path", "cur 1", 25, "git@github.com:Kilo-Org/kilo.git")

        val path = mock.lastCloudSessionsPath ?: error("missing cloud sessions request")
        assertTrue(path.startsWith("/kilo/cloud-sessions?"))
        val decoded = URLDecoder.decode(path, "UTF-8")
        assertTrue(decoded.contains("directory=/repo path"), path)
        assertTrue(decoded.contains("cursor=cur 1"), path)
        assertTrue(decoded.contains("limit=25"), path)
        assertTrue(decoded.contains("gitUrl=git@github.com:Kilo-Org/kilo.git"), path)
    }

    @Test
    fun `cloudSessions throws when not started`() = runBlocking<Unit> {
        val app = setup()

        assertFailsWith<IllegalStateException> {
            app.sessions.cloudSessions("/test", null, 50, null)
        }
    }

    @Test
    fun `cloudSessions surfaces server failure`() = runBlocking {
        mock.cloudSessionsStatus = 500
        mock.cloudSessions = """{"error":"boom"}"""
        val app = setup()
        ready(app)

        val err = assertFailsWith<RuntimeException> {
            app.sessions.cloudSessions("/test", null, 50, null)
        }

        assertTrue(err.message.orEmpty().contains("HTTP 500"))
        assertTrue(err.message.orEmpty().contains("boom"))
    }

    @Test
    fun `importCloudSession posts cloud id and returns local session`() = runBlocking {
        mock.cloudSessionImport = """{
            "id":"ses_imported",
            "slug":"imported",
            "projectID":"prj_test",
            "directory":"/repo",
            "title":"Imported Cloud",
            "version":"1.0.0",
            "time":{"created":1000,"updated":2000}
        }"""
        val app = setup()
        ready(app)

        val session = app.sessions.importCloudSession("cloud_1", "/repo path")

        assertEquals("ses_imported", session.id)
        assertEquals("Imported Cloud", session.title)
        val path = mock.lastCloudSessionImportPath ?: error("missing cloud import request")
        assertTrue(path.startsWith("/kilo/cloud/session/import?"))
        assertTrue(URLDecoder.decode(path, "UTF-8").contains("directory=/repo path"), path)
        assertEquals("""{"sessionId":"cloud_1"}""", mock.lastCloudSessionImportBody)
    }

    @Test
    fun `importCloudSession surfaces server failure`() = runBlocking {
        mock.cloudSessionImportStatus = 500
        mock.cloudSessionImport = """{"error":"boom"}"""
        val app = setup()
        ready(app)

        val err = assertFailsWith<RuntimeException> {
            app.sessions.importCloudSession("cloud_1", "/test")
        }

        assertTrue(err.message.orEmpty().contains("HTTP 500"))
        assertTrue(err.message.orEmpty().contains("boom"))
    }

    // ------ Session create ------

    @Test
    fun `create returns new session`() = runBlocking {
        mock.sessionCreate = """{
            "id": "ses_new",
            "slug": "new",
            "projectID": "prj_test",
            "directory": "/test",
            "title": "New Session",
            "version": "1.0.0",
            "time": {"created": 5000, "updated": 5000}
        }"""
        val app = setup()
        ready(app)

        val session = app.sessions.create("/test")
        assertEquals("ses_new", session.id)
        assertEquals("New Session", session.title)
        assertEquals("/test", session.directory)
    }

    // ------ Session fork ------

    @Test
    fun `fork posts to fork endpoint with empty body and directory override`() = runBlocking {
        mock.sessionFork = """{
            "id": "ses_forked",
            "slug": "forked",
            "projectID": "prj_test",
            "directory": "/worktree/path",
            "title": "Forked",
            "version": "1.0.0",
            "time": {"created": 1000, "updated": 1000}
        }"""
        val app = setup()
        ready(app)

        val session = app.sessions.fork("ses_source", "/worktree/path")

        assertEquals("ses_forked", session.id)
        assertEquals("/worktree/path", session.directory)
        val path = mock.lastForkPath ?: error("missing fork request")
        assertTrue(path.startsWith("/session/ses_source/fork?"), "Expected fork path, got $path")
        assertTrue(URLDecoder.decode(path, "UTF-8").contains("directory=/worktree/path"), path)
        // The CLI accepts a bodyless fork; a non-empty body would be rejected.
        assertEquals("", mock.lastForkBody)
    }

    @Test
    fun `fork sends the message id as a json body for a per-message fork`() = runBlocking {
        val app = setup()
        ready(app)

        app.sessions.fork("ses_source", "/worktree/path", "msg_7")

        assertEquals("""{"messageID":"msg_7"}""", mock.lastForkBody)
    }

    @Test
    fun `fork handoff records a hidden synthetic note for the forked session`() = runBlocking {
        val app = setup()
        ready(app)

        ForkHandoff.record(app.chat, "ses_forked", "/worktree/path")

        val path = mock.lastPromptPath ?: error("missing prompt request")
        assertTrue(path.startsWith("/session/ses_forked/prompt_async?"), "Expected prompt path, got $path")
        assertTrue(URLDecoder.decode(path, "UTF-8").contains("directory=/worktree/path"), path)
        val body = mock.lastPromptBody ?: error("missing prompt body")
        // noReply keeps the note from starting a turn; synthetic keeps it out of the transcript.
        assertTrue(body.contains(""""noReply":true"""), body)
        assertTrue(body.contains(""""synthetic":true"""), body)
        assertTrue(body.contains("<system-reminder>"), body)
        assertTrue(body.contains("This session was forked from an existing session"), body)
        // The fork may live in another directory than the context it copied, so the note names it.
        assertTrue(body.contains("Use this as the current working directory: /worktree/path"), body)
    }

    @Test
    fun `fork handoff failure does not propagate`() = runBlocking<Unit> {
        mock.promptStatus = 500
        val app = setup()
        ready(app)

        // The forked session is already usable without the note, so a failed handoff must not surface.
        ForkHandoff.record(app.chat, "ses_forked", "/worktree/path")

        assertNotNull(mock.lastPromptBody)
    }

    @Test
    fun `fork surfaces server failure`() = runBlocking {
        mock.sessionForkStatus = 500
        mock.sessionFork = """{"error":"boom"}"""
        val app = setup()
        ready(app)

        val err = assertFailsWith<RuntimeException> {
            app.sessions.fork("ses_source", "/worktree")
        }

        assertTrue(err.message.orEmpty().contains("HTTP 500"))
        assertTrue(err.message.orEmpty().contains("boom"))
    }

    @Test
    fun `fork throws before start`() = runBlocking<Unit> {
        val app = setup()

        assertFailsWith<IllegalStateException> {
            app.sessions.fork("ses_source", "/worktree")
        }
    }

    // ------ Session share ------

    @Test
    fun `share posts to share endpoint and returns the share url`() = runBlocking {
        val app = setup()
        ready(app)

        val session = app.sessions.share("ses_1", "/my dir/project")

        assertEquals("https://app.kilo.ai/s/tok", session.share?.url)
        assertEquals("POST", mock.lastShareMethod)
        val path = mock.lastSharePath ?: error("missing share request")
        assertTrue(path.startsWith("/session/ses_1/share?"), "Expected share path, got $path")
        assertTrue(path.contains("directory=%2Fmy%20dir%2Fproject"), "Expected encoded directory in $path")
    }

    @Test
    fun `unshare deletes the share and clears the url`() = runBlocking {
        val app = setup()
        ready(app)

        val session = app.sessions.unshare("ses_1", "/test")

        assertNull(session.share)
        assertEquals("DELETE", mock.lastShareMethod)
        val path = mock.lastSharePath ?: error("missing unshare request")
        assertTrue(path.startsWith("/session/ses_1/share?"), "Expected share path, got $path")
    }

    @Test
    fun `share surfaces server failure`() = runBlocking {
        // The CLI collapses "not signed in" and "sharing disabled" into a bare 500; all the UI can do
        // is report that it failed, so the manager must at least propagate the status.
        mock.sessionShareStatus = 500
        mock.sessionShare = """{"error":"boom"}"""
        val app = setup()
        ready(app)

        val err = assertFailsWith<RuntimeException> {
            app.sessions.share("ses_1", "/test")
        }

        assertTrue(err.message.orEmpty().contains("HTTP 500"))
        assertTrue(err.message.orEmpty().contains("boom"))
    }

    @Test
    fun `share throws before start`() = runBlocking<Unit> {
        val app = setup()

        assertFailsWith<IllegalStateException> {
            app.sessions.share("ses_1", "/test")
        }
    }

    // ------ Session delete ------

    @Test
    fun `delete removes directory override`() = runBlocking {
        val app = setup()
        ready(app)

        app.sessions.setDirectory("ses_1", "/worktree/path")
        assertEquals("/worktree/path", app.sessions.getDirectory("ses_1", "/default"))

        app.sessions.delete("ses_1", "/test")
        assertEquals("/default", app.sessions.getDirectory("ses_1", "/default"))
    }

    // ------ Worktree directory management ------

    @Test
    fun `directory override returns worktree path`() = runBlocking {
        val app = setup()
        app.sessions.setDirectory("ses_abc", "/worktree/feature")
        assertEquals("/worktree/feature", app.sessions.getDirectory("ses_abc", "/workspace"))
    }

    @Test
    fun `directory without override returns fallback`() = runBlocking {
        val app = setup()
        assertEquals("/workspace", app.sessions.getDirectory("ses_unknown", "/workspace"))
    }

    // ------ SSE status tracking ------

    @Test
    fun `start subscribes before returning and preserves immediate session events`() = runBlocking {
        val app = setup()
        ready(app)
        val events = MutableSharedFlow<SseEvent>(extraBufferCapacity = 2)
        // This scope queues dispatched coroutines until the test suspends.
        val manager = KiloBackendSessionManager(this, log)
        try {
            manager.start(app.api!!, app.http!!, app.port, events)
            assertEquals(1, events.subscriptionCount.value, "start must subscribe before returning")

            assertTrue(events.tryEmit(
                SseEvent("session.created", lifecycle("session.created", "ses_immediate", "/repo/wt")),
            ))
            assertTrue(events.tryEmit(
                SseEvent(
                    "session.status",
                    """{"type":"session.status","properties":{"sessionID":"ses_immediate","status":{"type":"busy"}}}""",
                ),
            ))

            withTimeout(WAIT_MS) {
                manager.statuses.first { it["ses_immediate"]?.type == "busy" }
            }
            assertEquals("/repo/wt", manager.sessionDirectory("ses_immediate"))
        } finally {
            manager.stop()
        }
    }

    @Test
    fun `SSE session status events update status map`() = runBlocking {
        val app = setup()
        ready(app)

        mock.awaitSseConnection()
        mock.pushEvent(
            "session.status",
            """{"type":"session.status","properties":{"sessionID":"ses_live","status":{"type":"busy","attempt":0,"message":"processing","next":0,"requestID":""}}}""",
        )

        withTimeout(5_000) {
            app.sessions.statuses.first { it.containsKey("ses_live") }
        }

        val status = app.sessions.statuses.value["ses_live"]
        assertNotNull(status)
        assertEquals("busy", status.type)
    }

    @Test
    fun `SSE status updates replace previous status`() = runBlocking {
        val app = setup()
        ready(app)

        mock.awaitSseConnection()
        mock.pushEvent(
            "session.status",
            """{"type":"session.status","properties":{"sessionID":"ses_x","status":{"type":"busy"}}}""",
        )

        withTimeout(5_000) {
            app.sessions.statuses.first { it["ses_x"]?.type == "busy" }
        }

        mock.pushEvent(
            "session.status",
            """{"type":"session.status","properties":{"sessionID":"ses_x","status":{"type":"idle"}}}""",
        )

        withTimeout(5_000) {
            app.sessions.statuses.first { it["ses_x"]?.type == "idle" }
        }

        assertEquals("idle", app.sessions.statuses.value["ses_x"]?.type)
    }

    // ------ SSE session lifecycle tracking ------

    @Test
    fun `SSE session created is republished on changes`() = runBlocking {
        val app = setup()
        ready(app)
        mock.awaitSseConnection()

        val result = awaitChange(app) {
            mock.pushEvent("session.created", lifecycle("session.created", "ses_live", "/repo/wt"))
        }

        assertEquals("ses_live", result.id)
        assertEquals("/repo/wt", result.directory)
        assertEquals(SessionChangeKindDto.CREATED, result.kind)
    }

    @Test
    fun `SSE session lifecycle records and clears the directory for activity lookups`() = runBlocking {
        val app = setup()
        ready(app)
        mock.awaitSseConnection()

        // The change is published only after the directory is recorded, so awaiting the event is
        // enough — no polling. A session this frame never listed must still resolve a directory,
        // otherwise the Agent Manager worktree row cannot be badged.
        awaitChange(app) {
            mock.pushEvent("session.created", lifecycle("session.created", "ses_elsewhere", "/repo/wt"))
        }
        assertEquals("/repo/wt", app.sessions.sessionDirectory("ses_elsewhere"))

        awaitChange(app) {
            mock.pushEvent("session.deleted", lifecycle("session.deleted", "ses_elsewhere", "/repo/wt"))
        }
        assertNull(app.sessions.sessionDirectory("ses_elsewhere"))
    }

    @Test
    fun `SSE session lifecycle records the parent and direct delete clears every cache`() = runBlocking {
        val app = setup()
        ready(app)
        mock.awaitSseConnection()

        awaitChange(app) {
            mock.pushEvent(
                "session.created",
                """{"type":"session.created","properties":{"sessionID":"ses_child","info":""" +
                    """{"id":"ses_child","projectID":"prj","directory":"/repo/wt","title":"T","version":"1",""" +
                    """"parentID":"ses_root","time":{"created":1,"updated":2}}}}""",
            )
        }
        assertEquals("ses_root", app.sessions.sessionParent("ses_child"))
        assertEquals("/repo/wt", app.sessions.sessionDirectory("ses_child"))

        // Deleting through the RPC path must not wait for the echoed SSE event to drop the parent.
        app.sessions.delete("ses_child", "/repo/wt")
        assertNull(app.sessions.sessionParent("ses_child"))
        assertNull(app.sessions.sessionDirectory("ses_child"))
    }

    @Test
    fun `activity badges a session this frame only learned about from events`() = runBlocking {
        val app = setup()
        ready(app)
        assertTrue(mock.awaitSseConnection(), "SSE client did not connect")

        mock.pushEvent("session.created", lifecycle("session.created", "ses_other_frame", "/repo/wt"))
        mock.pushEvent(
            "session.status",
            """{"type":"session.status","properties":{"sessionID":"ses_other_frame","status":{"type":"busy"}}}""",
        )

        val snap = withTimeout(WAIT_MS) {
            app.activity.activity.first { it.containsKey("ses_other_frame") }
        }
        assertEquals("/repo/wt", snap["ses_other_frame"]?.directory)
    }

    @Test
    fun `seed populates status map from server`() = runBlocking {
        mock.sessionStatuses = """{
            "ses_a": {"type":"idle","attempt":0,"message":"","next":0,"requestID":""},
            "ses_b": {"type":"busy","attempt":0,"message":"","next":0,"requestID":""}
        }"""
        val app = setup()
        ready(app)

        app.sessions.seed("/test")
        assertEquals("idle", app.sessions.statuses.value["ses_a"]?.type)
        assertEquals("busy", app.sessions.statuses.value["ses_b"]?.type)
    }

    @Test
    fun `statuses cleared on stop`() = runBlocking {
        mock.sessionStatuses = """{"ses_1":{"type":"busy","attempt":0,"message":"","next":0,"requestID":""}}"""
        val app = setup()
        ready(app)

        app.sessions.seed("/test")
        assertTrue(app.sessions.statuses.value.isNotEmpty())

        app.sessions.stop()
        assertTrue(app.sessions.statuses.value.isEmpty())
    }

    // ------ Concurrency ------

    @Test
    fun `concurrent status updates are not lost`() = runBlocking {
        mock.sessionStatuses = "{}"
        val app = setup()
        ready(app)

        // Seed statuses from multiple coroutines while SSE events arrive
        val ids = (1..20).map { "ses_concurrent_$it" }
        val half = ids.size / 2

        // First half: seed via SSE events
        mock.awaitSseConnection()
        ids.take(half).forEach { id ->
            mock.pushEvent(
                "session.status",
                """{"type":"session.status","properties":{"sessionID":"$id","status":{"type":"busy"}}}""",
            )
        }

        // Second half: seed via server-side status endpoint
        val statusJson = ids.drop(half).joinToString(",") { id ->
            """"$id":{"type":"idle","attempt":0,"message":"","next":0,"requestID":""}"""
        }
        mock.sessionStatuses = "{$statusJson}"
        app.sessions.seed("/test")

        // Wait for all statuses to be present
        withTimeout(10_000) {
            while (true) {
                val statuses = app.sessions.statuses.value
                val found = ids.count { it in statuses }
                if (found == ids.size) break
                delay(100)
            }
        }

        val statuses = app.sessions.statuses.value
        ids.forEach { id -> assertTrue(id in statuses, "Missing status for $id") }
    }

    @Test
    fun `start after stop re-activates`() = runBlocking<Unit> {
        val app = setup()
        ready(app)

        // Verify it works
        app.sessions.list("/test")

        // Stop and restart
        app.sessions.stop()
        assertFailsWith<IllegalStateException> { app.sessions.list("/test") }

        // Re-start (simulate what app service does on reconnect)
        app.sessions.start(app.api!!, app.http!!, app.port, app.events)

        // CRUD should work again
        val result = app.sessions.list("/test")
        assertNotNull(result)
    }

    // ------ Session rename ------

    @Test
    fun `rename patches session title and returns updated session`() = runBlocking {
        mock.sessionRenameResponse = """{
            "id": "ses_1",
            "slug": "s1",
            "projectID": "prj_test",
            "directory": "/test",
            "title": "New Name",
            "version": "1.0.0",
            "time": {"created": 1000, "updated": 2000}
        }"""
        val app = setup()
        ready(app)

        val session = app.sessions.rename("ses_1", "/test", "New Name")

        assertEquals("ses_1", session.id)
        assertEquals("New Name", session.title)
        val path = mock.lastSessionRenamePath ?: error("missing rename request")
        assertTrue(path.startsWith("/session/ses_1?"), "Expected /session/ses_1?... got $path")
        assertTrue(path.contains("directory=%2Ftest"), "Expected directory=/test in $path")
        assertEquals("PATCH", mock.lastSessionRenameMethod)
        assertEquals("""{"title":"New Name"}""", mock.lastSessionRenameBody)
    }

    @Test
    fun `rename response preserves directory parentId summary and timestamps`() = runBlocking {
        mock.sessionRenameResponse = """{
            "id": "ses_1",
            "slug": "s1",
            "projectID": "prj_test",
            "directory": "/worktree/path",
            "title": "Renamed",
            "version": "2.0.0",
            "time": {"created": 1000, "updated": 9999},
            "parentID": "ses_parent",
            "summary": {"additions": 5, "deletions": 3, "files": 2}
        }"""
        val app = setup()
        ready(app)

        val session = app.sessions.rename("ses_1", "/test", "Renamed")

        assertEquals("/worktree/path", session.directory)
        assertEquals("ses_parent", session.parentID)
        assertEquals(1000.0, session.time.created)
        assertEquals(9999.0, session.time.updated)
        assertNotNull(session.summary)
        assertEquals(5, session.summary!!.additions)
        assertEquals(3, session.summary!!.deletions)
        assertEquals(2, session.summary!!.files)
    }

    @Test
    fun `rename url-encodes session id and directory for special characters`() = runBlocking {
        // Session IDs/directories may contain spaces, slashes, plus signs, and ampersands
        val app = setup()
        ready(app)

        app.sessions.rename("ses_a/b c", "/my dir/project", "New Name")

        val path = mock.lastSessionRenamePath ?: error("missing rename request")
        assertTrue(path.startsWith("/session/ses_a%2Fb%20c?"), "Expected encoded session path in $path")
        assertTrue(path.contains("directory=%2Fmy%20dir%2Fproject"), "Expected encoded directory in $path")
    }

    @Test
    fun `rename url-encodes ampersand plus and query separators`() = runBlocking {
        val app = setup()
        ready(app)

        app.sessions.rename("ses_a+b&c?d", "/path?a=1&b=2", "Title")

        val path: String = mock.lastSessionRenamePath ?: error("missing rename request")
        val bare = path.substringBefore("?")
        val query = path.substringAfter("?", "")
        assertTrue(path.contains("/session/ses_a+b&c%3Fd?"), "Unexpected encoded session id: $path")
        assertFalse(query.contains("/path?a=1&b=2"), "Directory must be encoded as one query value: $query")
        assertTrue(query.contains("directory=%2Fpath%3Fa%3D1%26b%3D2"), "Unexpected encoded directory: $query")
    }

    @Test
    fun `rename encodes title in json body`() = runBlocking {
        val app = setup()
        ready(app)

        app.sessions.rename("ses_1", "/test", "Has \"quotes\" and \\ backslash")

        assertEquals("""{"title":"Has \"quotes\" and \\ backslash"}""", mock.lastSessionRenameBody)
    }

    @Test
    fun `rename encodes title control characters in json body`() = runBlocking {
        val app = setup()
        ready(app)

        app.sessions.rename("ses_1", "/test", "Line\nTab\tReturn\rBell\u0007")

        assertEquals("""{"title":"Line\nTab\tReturn\rBell\u0007"}""", mock.lastSessionRenameBody)
    }

    @Test
    fun `rename surfaces server failure`() = runBlocking {
        mock.sessionRenameStatus = 500
        mock.sessionRenameResponse = """{"error":"boom"}"""
        val app = setup()
        ready(app)

        val err = assertFailsWith<RuntimeException> {
            app.sessions.rename("ses_1", "/test", "New Name")
        }

        assertTrue(err.message.orEmpty().contains("HTTP 500"))
        assertTrue(err.message.orEmpty().contains("boom"))
    }

    @Test
    fun `rename throws before start`() = runBlocking<Unit> {
        val app = setup()
        // Don't connect — manager is not started

        assertFailsWith<IllegalStateException> {
            app.sessions.rename("ses_1", "/test", "Title")
        }
    }

    // ------ Session with summary ------

    @Test
    fun `session summary maps correctly`() = runBlocking {
        mock.sessions = """[{
            "id": "ses_sum",
            "slug": "sum",
            "projectID": "prj",
            "directory": "/d",
            "title": "With Summary",
            "version": "1",
            "time": {"created": 1, "updated": 1},
            "summary": {"additions": 42, "deletions": 7, "files": 3},
            "revert": {"messageID":"msg_1","partID":"prt_1","snapshot":"snap_1","diff":"patch","workspace":"not-a-git-repo"}
        }]"""
        val app = setup()
        ready(app)

        val result = app.sessions.list("/d")
        val session = result.sessions[0]
        assertNotNull(session.summary)
        assertEquals(42, session.summary!!.additions)
        assertEquals(7, session.summary!!.deletions)
        assertEquals(3, session.summary!!.files)
        assertEquals("msg_1", session.revert?.messageID)
        assertEquals("prt_1", session.revert?.partID)
        assertEquals("not-a-git-repo", session.revert?.workspace)
    }

    @Test
    fun `status and summary long values clamp to shared dto int range`() = runBlocking {
        mock.sessions = """[{
            "id": "ses_big",
            "slug": "big",
            "projectID": "prj",
            "directory": "/d",
            "title": "Big",
            "version": "1",
            "time": {"created": 1, "updated": 1},
            "summary": {"additions": 2147483648, "deletions": 9223372036854775807, "files": 3}
        }]"""
        mock.sessionStatuses = """{
            "ses_big": {"type":"retry","attempt":2147483648,"message":"retrying","next":9223372036854775807,"requestID":"req"}
        }"""
        val app = setup()
        ready(app)

        val result = app.sessions.list("/d")
        val session = result.sessions[0]
        val status = result.statuses["ses_big"] ?: error("missing status")

        assertEquals(Int.MAX_VALUE, session.summary?.additions)
        assertEquals(Int.MAX_VALUE, session.summary?.deletions)
        assertEquals(Int.MAX_VALUE, status.attempt)
        assertEquals(Long.MAX_VALUE, status.next)
    }
}
