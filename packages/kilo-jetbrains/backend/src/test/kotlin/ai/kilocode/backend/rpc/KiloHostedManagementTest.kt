package ai.kilocode.backend.rpc

import ai.kilocode.backend.app.KiloAppState
import ai.kilocode.backend.app.KiloBackendAppService
import ai.kilocode.backend.testing.FakeCliServer
import ai.kilocode.backend.testing.MockCliServer
import ai.kilocode.backend.testing.TestLog
import ai.kilocode.rpc.dto.HostedAgentDto
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedIDs
import ai.kilocode.rpc.dto.HostedMutationResultDto
import ai.kilocode.rpc.dto.HostedPullRequestChecksDto
import ai.kilocode.rpc.dto.HostedPullRequestConversationsDto
import ai.kilocode.rpc.dto.HostedPullRequestMergeabilityDto
import ai.kilocode.rpc.dto.HostedPullRequestReviewDto
import ai.kilocode.rpc.dto.HostedPullRequestSummaryDto
import ai.kilocode.rpc.dto.HostedRepositoryDto
import ai.kilocode.rpc.dto.HostedStartSessionDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentSelectionDto
import ai.kilocode.rpc.dto.HostedWorkspaceRefDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class KiloHostedManagementTest {
    companion object {
        private const val WAIT = 10_000L
        private const val PATH = "/kilocode/session-host/workspace/cloud/wrk_1/pull-request"
        private const val CATALOG = "/kilocode/session-host/workspace/repositories"
        private const val ENVIRONMENTS = "/kilocode/session-host/workspace/environments"
        private const val ACCOUNT = "test@test.com"
        private const val ORG = "00000000-0000-4000-8000-000000000001"
        private const val PIN = "00000000-0000-4000-8000-000000000002"
        private const val ENVIRONMENT = "00000000-0000-4000-8000-000000000011"
        private const val SCOPE_REQUIRED = "hosted_workspace_repository_scope_required"
        private const val ENVIRONMENT_SCOPE_REQUIRED = "hosted_workspace_environment_scope_required"
        private const val LIMIT = 65_536
    }

    private val mock = MockCliServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val apps = mutableListOf<KiloBackendAppService>()
    private val ref = HostedWorkspaceRefDto("cloud", "wrk_1")

    @AfterTest
    fun tearDown() = runBlocking {
        apps.forEach { it.dispose() }
        apps.clear()
        scope.cancel()
        mock.close()
    }

    private fun app(log: TestLog): KiloBackendAppService =
        KiloBackendAppService.create(scope, FakeCliServer(mock), log).also { apps.add(it) }

    private suspend fun ready(app: KiloBackendAppService) {
        app.connect()
        withTimeout(WAIT) { app.appState.first { it is KiloAppState.Ready } }
    }

    private suspend fun scoped(): KiloBackendAppService {
        mock.profile = """{"profile":{"email":"$ACCOUNT","name":"Test"},"balance":null,"currentOrgId":"$ORG"}"""
        return app(TestLog()).also { ready(it) }
    }

    private fun selection() = HostedCreateWorkspaceDto(
        repository = HostedRepositoryDto("github", repo = "Kilo-Org/kilocode", branch = "main"),
        profileID = "00000000-0000-4000-8000-000000000003",
        prompt = "Build it",
        agent = HostedAgentDto("code", "kilo/kilo-auto/free", "high"),
        operationKey = "00000000-0000-4000-8000-000000000004",
        messageID = "msg_create",
        organizationID = ORG,
        additionalRepositoryIDs = listOf(9_007_199_254_740_991L, 21L),
        integrationID = PIN,
        account = ACCOUNT,
    )

    private fun personal() = selection().copy(
        organizationID = null, additionalRepositoryIDs = emptyList(), integrationID = null, personal = true,
    )

    private fun primary() = selection().copy(
        repository = HostedRepositoryDto("github", repo = "other-owner/nonlocal"),
        additionalRepositoryIDs = emptyList(),
        integrationID = null,
    )

    private fun summary(): JsonObject = Json.parseToJsonElement(
        """{
            "url":"https://github.com/Kilo-Org/cloud/pull/142","number":9007199254740991,"state":"open",
            "title":"Hosted PR status","headSha":"${"a".repeat(40)}","lastSyncedAt":"original source timestamp",
            "review":{"decision":"approved","available":true,"pending":false},
            "checks":{"total":21,"passed":6,"failed":5,"pending":4,"skipped":3,"unknown":3,"complete":true,"available":true},
            "conversations":{"unresolved":9007199254740991,"complete":true},
            "mergeability":{"mergeable":true,"state":"clean","complete":true},
            "partial":false,"unavailable":[]
        }""".trimIndent(),
    ).jsonObject

    private fun result(state: String = "available", summary: JsonElement = summary(), refresh: JsonElement? = null): String =
        JsonObject(buildMap {
            put("id", JsonObject(mapOf("providerID" to JsonPrimitive("cloud"), "workspaceID" to JsonPrimitive("wrk_1"))))
            put("state", JsonPrimitive(state))
            put("pullRequest", summary)
            refresh?.let { put("refresh", it) }
        }).toString()

    private fun refresh(status: String, retry: JsonElement = JsonNull) =
        JsonObject(mapOf("status" to JsonPrimitive(status), "retryAt" to retry))

    @Test
    fun `PR read preserves complete evidence through authenticated local RPC without native work`() = runBlocking(Dispatchers.Default) {
        mock.hostedPullRequest = result()
        val app = app(TestLog())
        ready(app)

        val result = KiloHostedRpcApiImpl(app).workspacePullRequest(ref, null)

        assertEquals(ref, result.ref)
        assertEquals("available", result.state)
        assertNull(result.refresh)
        assertEquals(
            HostedPullRequestSummaryDto(
                "https://github.com/Kilo-Org/cloud/pull/142", 9_007_199_254_740_991L, "open", "Hosted PR status",
                "a".repeat(40), "original source timestamp", HostedPullRequestReviewDto("approved", true, false),
                HostedPullRequestChecksDto(21, 6, 5, 4, 3, 3, true, true),
                HostedPullRequestConversationsDto(9_007_199_254_740_991L, true),
                HostedPullRequestMergeabilityDto(true, "clean", true), false, emptyList(),
            ),
            result.pullRequest,
        )
        val call = mock.hostedPullRequestCalls.single()
        assertEquals("GET", call.method)
        assertEquals(PATH, call.path)
        assertEquals("", call.body)
        assertEquals(okhttp3.Credentials.basic("kilo", mock.password), call.authorization)
        assertEquals(listOf(PATH), mock.paths.filter { it.startsWith("/kilocode/session-host/") })
        assertNull(mock.lastHostedAttachPath)
        assertNull(mock.lastHostedDetachPath)
        assertTrue(mock.paths.none { it.contains("wake") || it.contains("/worktree/") || it.contains("/gh/") })
    }

    @Test
    fun `PR read preserves unknown nullable and partial evidence without synthesizing green counts`() = runBlocking(Dispatchers.Default) {
        val value = JsonObject(summary() + mapOf(
            "state" to JsonPrimitive("unknown"), "title" to JsonNull, "headSha" to JsonNull,
            "review" to Json.parseToJsonElement("""{"decision":null,"available":false,"pending":true}"""),
            "checks" to Json.parseToJsonElement("""{"total":0,"passed":0,"failed":0,"pending":0,"skipped":0,"unknown":0,"complete":false,"available":false}"""),
            "conversations" to Json.parseToJsonElement("""{"unresolved":null,"complete":false}"""),
            "mergeability" to Json.parseToJsonElement("""{"mergeable":null,"state":null,"complete":false}"""),
            "partial" to JsonPrimitive(true), "unavailable" to JsonArray(listOf(JsonPrimitive("checks"), JsonPrimitive("statuses"), JsonPrimitive("reviews"))),
        ))
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        mock.hostedPullRequest = result(summary = value)

        val actual = assertNotNull(api.workspacePullRequest(ref, null).pullRequest)

        assertEquals("unknown", actual.state)
        assertNull(actual.title)
        assertNull(actual.headSha)
        assertEquals(HostedPullRequestReviewDto(null, false, true), actual.review)
        assertEquals(HostedPullRequestChecksDto(0, 0, 0, 0, 0, 0, false, false), actual.checks)
        assertEquals(HostedPullRequestConversationsDto(null, false), actual.conversations)
        assertEquals(HostedPullRequestMergeabilityDto(null, null, false), actual.mergeability)
        assertTrue(actual.partial)
        assertEquals(listOf("checks", "statuses", "reviews"), actual.unavailable)

        val checks = JsonObject(value.getValue("checks").jsonObject + mapOf("available" to JsonPrimitive(true), "complete" to JsonPrimitive(true)))
        mock.hostedPullRequest = result(summary = JsonObject(value + mapOf("checks" to checks, "unavailable" to JsonArray(emptyList()))))
        val zero = assertNotNull(api.workspacePullRequest(ref, null).pullRequest)
        assertEquals(HostedPullRequestChecksDto(0, 0, 0, 0, 0, 0, true, true), zero.checks)
        assertTrue(zero.partial)
        assertEquals(emptyList(), zero.unavailable)
    }

    @Test
    fun `PR result distinguishes authoritative absence and every unavailable state`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        listOf("no_pr", "signed_out", "rejected", "unreachable", "rate_limited", "unavailable", "unsupported").forEach { state ->
            mock.hostedPullRequest = result(state, JsonNull)
            val actual = api.workspacePullRequest(ref, null)
            assertEquals(ref, actual.ref)
            assertEquals(state, actual.state)
            assertNull(actual.pullRequest)
        }
    }

    @Test
    fun `PR reads never merge prior account organization workspace PR or head evidence`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        mock.hostedPullRequest = result()
        val initial = api.workspacePullRequest(ref, "org_one")
        assertNotNull(initial.pullRequest)

        val next = JsonObject(summary() + mapOf("headSha" to JsonPrimitive("b".repeat(40)), "title" to JsonNull))
        mock.hostedPullRequest = result(summary = next)
        val changed = assertNotNull(api.workspacePullRequest(ref, "org_two").pullRequest)
        assertEquals("b".repeat(40), changed.headSha)
        assertNull(changed.title)

        mock.hostedPullRequest = result("signed_out", JsonNull)
        assertNull(api.workspacePullRequest(ref, "org_two").pullRequest)
        mock.hostedPullRequest = result()
        assertEquals("unavailable", api.workspacePullRequest(ref.copy(workspaceID = "wrk_other"), "org_one").state)
        assertEquals("unavailable", api.workspacePullRequest(ref.copy(providerID = "other"), "org_one").state)
        mock.hostedPullRequest = result("no_pr", JsonNull)
        val absent = api.workspacePullRequest(ref, "org_one")
        assertEquals("no_pr", absent.state)
        assertNull(absent.pullRequest)
    }

    @Test
    fun `PR refresh retains complete cached evidence and exact retry metadata for every outcome`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        mock.hostedPullRequest = result()
        val cached = api.workspacePullRequest(ref, null).pullRequest
        mapOf("refreshed" to "available", "no_integration" to "unavailable", "failed" to "unavailable",
            "unavailable" to "unavailable", "rate_limited" to "rate_limited", "throttled" to "rate_limited").forEach { (status, state) ->
            mock.hostedPullRequest = result(state, refresh = refresh(status, JsonPrimitive("original retry timestamp")))
            val actual = api.refreshWorkspacePullRequest(ref, null)
            assertEquals(state, actual.state, status)
            assertEquals(cached, actual.pullRequest, status)
            assertEquals(status, actual.refresh?.status)
            assertEquals("original retry timestamp", actual.refresh?.retryAt)
        }
        mock.hostedPullRequest = result("no_pr", JsonNull, refresh("no_pr"))
        val absent = api.refreshWorkspacePullRequest(ref, null)
        assertEquals("no_pr", absent.state)
        assertNull(absent.pullRequest)
        assertEquals("no_pr", absent.refresh?.status)
        assertNull(absent.refresh?.retryAt)
        assertTrue(mock.hostedPullRequestCalls.drop(1).all { it.method == "POST" && it.path == "$PATH/refresh" && it.body.isEmpty() })

        mock.hostedPullRequest = result("rate_limited", refresh = refresh("throttled", JsonPrimitive("cached retry timestamp")))
        val passive = api.workspacePullRequest(ref, null)
        assertEquals("rate_limited", passive.state)
        assertEquals(cached, passive.pullRequest)
        assertEquals("throttled", passive.refresh?.status)
        assertEquals("cached retry timestamp", passive.refresh?.retryAt)
        assertEquals("GET", mock.hostedPullRequestCalls.last().method)
    }

    @Test
    fun `PR transport preserves provider-neutral HTTPS links and rejects unsafe schemes and userinfo`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        listOf(
            "https://gitlab.com/group/project/-/merge_requests/142",
            "https://git.example.test:8443/team/repo/pulls/142",
        ).forEach { url ->
            mock.hostedPullRequest = result(summary = JsonObject(summary() + ("url" to JsonPrimitive(url))))
            val actual = api.workspacePullRequest(ref, null)
            assertEquals("available", actual.state, url)
            assertEquals(url, actual.pullRequest?.url)
        }
        listOf(
            "http://github.com/Kilo-Org/cloud/pull/142",
            "javascript:alert(1)",
            "file:///private/repo/pull/142",
            "https://token:secret@github.com/Kilo-Org/cloud/pull/142",
        ).forEach { url ->
            mock.hostedPullRequest = result(summary = JsonObject(summary() + ("url" to JsonPrimitive(url))))
            val actual = api.workspacePullRequest(ref, null)
            assertEquals("unavailable", actual.state, url)
            assertNull(actual.pullRequest, url)
        }
    }

    @Test
    fun `PR organization query uses explicit then current scope while personal calls omit it`() = runBlocking(Dispatchers.Default) {
        mock.profile = """{"profile":{"email":"test@test.com","name":"Test"},"balance":null,"currentOrgId":"org_current"}"""
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        api.workspacePullRequest(ref, null)
        api.refreshWorkspacePullRequest(ref, null)
        api.workspacePullRequest(ref, "org_explicit")
        api.refreshWorkspacePullRequest(ref, "org_explicit")
        assertEquals(listOf("$PATH?organizationID=org_current", "$PATH/refresh?organizationID=org_current",
            "$PATH?organizationID=org_explicit", "$PATH/refresh?organizationID=org_explicit"), mock.hostedPullRequestCalls.map { it.path })

        mock.profile = """{"profile":{"email":"test@test.com","name":"Test"},"balance":null,"currentOrgId":null}"""
        app.refreshProfile()
        api.workspacePullRequest(ref, null)
        api.refreshWorkspacePullRequest(ref, null)
        assertEquals(listOf(PATH, "$PATH/refresh"), mock.hostedPullRequestCalls.takeLast(2).map { it.path })
    }

    @Test
    fun `PR malformed required nullable properties states and identities never become no PR`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        val raw = Json.parseToJsonElement(result()).jsonObject
        val invalid = buildList {
            raw.keys.forEach { add(JsonObject(raw - it).toString()) }
            add(result("unknown"))
            add(result("available", JsonNull))
            add(result("no_pr"))
            add(result().replace("wrk_1", "wrk_other"))
            add(result().replace("\"cloud\"", "\"other\""))
            add(result(refresh = JsonNull))
            add(result(refresh = JsonObject(mapOf("status" to JsonPrimitive("refreshed")))))
            add(result(refresh = refresh("unknown")))
            add(result(refresh = refresh("no_pr")))
            add("not JSON credential-secret")
            add("[]")
            add("null")
            add(result(summary = JsonObject(summary() + ("number" to JsonPrimitive(0)))))
            add(result(summary = JsonObject(summary() + ("number" to JsonPrimitive(9_007_199_254_740_992L)))))
            add(result(summary = JsonObject(summary() + ("headSha" to JsonPrimitive("bad")))))
            add(result(summary = JsonObject(summary() + ("lastSyncedAt" to JsonPrimitive("")))))
            add(result(summary = JsonObject(summary() + ("url" to JsonPrimitive("https://token:secret@example.com/pull/1")))))
            add(result(summary = JsonObject(summary() + ("state" to JsonPrimitive("invalid")))))
            add(result(summary = JsonObject(summary() + ("unavailable" to JsonArray(listOf(JsonPrimitive("invalid")))))))
            add(result(summary = JsonObject(summary() + ("number" to JsonPrimitive(1.5)))))
            add(result(summary = JsonObject(summary() + ("partial" to JsonNull))))
            listOf("total", "passed", "failed", "pending", "skipped", "unknown").forEach { key ->
                val counts = summary().getValue("checks").jsonObject
                add(result(summary = JsonObject(summary() + ("checks" to JsonObject(counts + (key to JsonPrimitive(-1)))))))
            }
            summary().forEach { (key, value) ->
                add(result(summary = JsonObject(summary() - key)))
                if (value is JsonObject) value.keys.forEach { nested ->
                    add(result(summary = JsonObject(summary() + (key to JsonObject(value - nested)))))
                }
            }
        }
        invalid.forEach { value ->
            mock.hostedPullRequest = value
            val actual = api.refreshWorkspacePullRequest(ref, null)
            assertEquals("unavailable", actual.state, value)
            assertNull(actual.pullRequest, value)
        }
    }

    @Test
    fun `PR response byte limit accepts valid JSON at the boundary and rejects one extra byte`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        val body = result().padEnd(LIMIT, ' ')
        val oversized = "$body "
        assertEquals(LIMIT, body.toByteArray(Charsets.UTF_8).size)
        assertEquals(LIMIT + 1, oversized.toByteArray(Charsets.UTF_8).size)
        assertEquals(Json.parseToJsonElement(body), Json.parseToJsonElement(oversized))

        mock.hostedPullRequest = body
        val accepted = api.workspacePullRequest(ref, null)
        assertEquals("available", accepted.state)
        assertNotNull(accepted.pullRequest)

        mock.hostedPullRequest = oversized
        val rejected = api.workspacePullRequest(ref, null)
        assertEquals("unavailable", rejected.state)
        assertNull(rejected.pullRequest)
    }

    @Test
    fun `PR transport bounds the existing authenticated client without changing its global budget`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val http = assertNotNull(app.http)
        assertEquals(0, http.callTimeoutMillis)
        assertEquals(0, http.readTimeoutMillis)
        val budgets = java.util.concurrent.CopyOnWriteArrayList<Long>()
        val client = http.newBuilder().addInterceptor { chain ->
            budgets.add(chain.call().timeout().timeoutNanos())
            assertEquals(180_000, chain.readTimeoutMillis())
            assertEquals(180_000, chain.writeTimeoutMillis())
            assertEquals(180_000, chain.connectTimeoutMillis())
            chain.proceed(chain.request())
        }.build()
        app.hosted.start(assertNotNull(app.api), client, app.port, app.chat)

        val api = KiloHostedRpcApiImpl(app)
        api.workspacePullRequest(ref, null)
        api.refreshWorkspacePullRequest(ref, null)

        assertEquals(listOf(180_000_000_000L, 180_000_000_000L), budgets)
        assertEquals(0, http.callTimeoutMillis)
        assertEquals(0, http.readTimeoutMillis)
    }

    @Test
    fun `PR local HTTP failures are generic typed states and never expose response bodies`() = runBlocking(Dispatchers.Default) {
        val log = TestLog()
        val app = app(log)
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        mock.hostedPullRequest = "credential-secret provider-origin private-path"
        mapOf(401 to "rejected", 403 to "rejected", 409 to "rejected", 404 to "unsupported", 405 to "unsupported",
            429 to "rate_limited", 500 to "unavailable", 503 to "unavailable").forEach { (status, state) ->
            mock.hostedPullRequestStatus = status
            val actual = api.refreshWorkspacePullRequest(ref, null)
            assertEquals(state, actual.state)
            assertNull(actual.pullRequest)
            assertFalse(actual.toString().contains("credential-secret"))
        }
        assertTrue(log.messages.none { it.contains("credential-secret") || it.contains("provider-origin") || it.contains("private-path") })
    }

    @Test
    fun `PR refresh dispatches only once after losing its response and does not follow redirects`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        mock.hostedPullRequestHandler = { socket, _ -> socket.close() }
        assertEquals("unreachable", api.refreshWorkspacePullRequest(ref, null).state)
        assertEquals(1, mock.requestCount("$PATH/refresh"))

        mock.hostedPullRequestHandler = { socket, writer ->
            writer.write("HTTP/1.1 307 Temporary Redirect\r\nLocation: /must-not-follow\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            writer.flush()
            socket.close()
        }
        assertEquals("unavailable", api.refreshWorkspacePullRequest(ref, null).state)
        assertEquals(0, mock.requestCount("/must-not-follow"))
        assertEquals(2, mock.requestCount("$PATH/refresh"))

        mock.hostedPullRequestHandler = { socket, writer ->
            writer.write("HTTP/1.1 503 Unavailable\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            writer.flush()
            socket.close()
        }
        assertEquals("unavailable", api.refreshWorkspacePullRequest(ref, null).state)
        assertEquals(3, mock.requestCount("$PATH/refresh"))
    }

    @Test
    fun `PR RPC cancellation cancels the underlying call before headers and during response body`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        listOf(false, true).forEach { headers ->
            val entered = CompletableDeferred<Unit>()
            val closed = CompletableDeferred<Int>()
            mock.hostedPullRequestHandler = { socket, writer ->
                if (headers) {
                    writer.write("HTTP/1.1 200 OK\r\nContent-Length: 10000\r\n\r\n{")
                    writer.flush()
                }
                entered.complete(Unit)
                closed.complete(socket.getInputStream().read())
            }
            val pending = async { api.refreshWorkspacePullRequest(ref, null) }
            withTimeout(WAIT) { entered.await() }
            pending.cancel()
            assertFailsWith<CancellationException> { withTimeout(WAIT) { pending.await() } }
            assertEquals(-1, withTimeout(WAIT) { closed.await() })
        }
        assertEquals(2, mock.requestCount("$PATH/refresh"))
    }

    @Test
    fun `personal default carries the current organization`() = runBlocking(Dispatchers.Default) {
        mock.profile = """{"profile":{"email":"test@test.com","name":"Test"},"balance":null,"currentOrgId":"org_1"}"""
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)

        assertTrue(api.setPersonalDefaultProfile("00000000-0000-4000-8000-000000000001").success)
        val body = Json.parseToJsonElement(assertNotNull(mock.lastHostedProfileDefaultBody)).jsonObject
        assertEquals("org_1", body["organizationID"]?.jsonPrimitive?.content)
    }

    @Test
    fun `missing personal defaults return the server error without reporting success`() = runBlocking(Dispatchers.Default) {
        mock.hostedManagementStatus = 404
        mock.hostedProfileDefault = """{"message":"Profile not found"}"""
        val app = app(TestLog())
        ready(app)

        val result = KiloHostedRpcApiImpl(app).setPersonalDefaultProfile("00000000-0000-4000-8000-000000000001")

        assertFalse(result.success)
        val failure = assertNotNull(result.failure)
        assertEquals("not_found", failure.code)
        assertEquals("Profile not found", failure.message)
        assertFalse(failure.retryable)
        assertEquals(
            "/kilocode/session-host/workspace/profiles/personal-default",
            mock.lastHostedProfileDefaultPath,
        )
        val body = Json.parseToJsonElement(assertNotNull(mock.lastHostedProfileDefaultBody)).jsonObject
        assertEquals("00000000-0000-4000-8000-000000000001", body["id"]?.jsonPrimitive?.content)
    }

    @Test
    fun `Personal create posts the exact explicit scope with local CLI authentication`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val request = personal()
        val result = KiloHostedRpcApiImpl(app).createWorkspace(request)

        assertNull(result.failure)
        assertEquals(HostedIDs.session("cloud", "wrk_1", "ses_cloud"), result.session?.id)
        val call = mock.hostedCreateCalls.single()
        assertEquals("POST", call.method)
        assertEquals("/kilocode/session-host/workspace", call.path)
        assertEquals(okhttp3.Credentials.basic("kilo", mock.password), call.authorization)
        assertEquals(
            Json.parseToJsonElement("""{
                "repository":{"type":"github","repo":"Kilo-Org/kilocode","branch":"main"},
                "profile":{"id":"${request.profileID}"},"prompt":"Build it","messageID":"${request.messageID}",
                "agent":{"mode":"code","model":"kilo/kilo-auto/free","variant":"high"},
                "operationKey":"${request.operationKey}","personal":true
            }""".trimIndent()),
            Json.parseToJsonElement(call.body),
        )
        val workspace = assertNotNull(mock.lastHostedWorkspacePath)
        assertEquals("/kilocode/session-host/workspace/cloud/wrk_1", workspace.substringBefore('?'))
        assertFalse(workspace.contains("organizationID="))
        assertTrue(mock.hostedRepositoryCalls.isEmpty())
    }

    @Test
    fun `organization create posts an explicit scope for a nonlocal primary without a branch or additional repositories`() = runBlocking(Dispatchers.Default) {
        val api = KiloHostedRpcApiImpl(scoped())
        val request = primary()
        val result = api.createWorkspace(request)

        assertNull(result.failure)
        assertEquals(HostedIDs.session("cloud", "wrk_1", "ses_cloud"), result.session?.id)
        val call = mock.hostedCreateCalls.single()
        assertEquals("POST", call.method)
        assertEquals("/kilocode/session-host/workspace", call.path)
        assertEquals(okhttp3.Credentials.basic("kilo", mock.password), call.authorization)
        assertEquals(
            Json.parseToJsonElement("""{
                "repository":{"type":"github","repo":"other-owner/nonlocal"},
                "profile":{"id":"${request.profileID}"},"prompt":"Build it","messageID":"${request.messageID}",
                "agent":{"mode":"code","model":"kilo/kilo-auto/free","variant":"high"},
                "operationKey":"${request.operationKey}","organizationID":"$ORG"
            }""".trimIndent()),
            Json.parseToJsonElement(call.body),
        )
        assertTrue(assertNotNull(mock.lastHostedWorkspacePath).contains("organizationID=$ORG"))
        assertTrue(mock.hostedRepositoryCalls.isEmpty())
    }

    @Test
    fun `Personal create rejects invalid account and organization scope before dispatch`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        val request = personal()
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(request.copy(account = null)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(request.copy(organizationID = ORG)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(request.copy(additionalRepositoryIDs = listOf(1L))).failure?.code)
        assertEquals("account_mismatch", api.createWorkspace(request.copy(account = "other@test.com")).failure?.code)

        mock.profile = mock.profile.replace("\"currentOrgId\":null", "\"currentOrgId\":\"$ORG\"")
        app.refreshProfile()
        assertEquals("organization_mismatch", api.createWorkspace(request).failure?.code)

        mock.profileStatus = 401
        app.refreshProfile()
        assertEquals("signed_out", api.createWorkspace(request).failure?.code)
        assertTrue(mock.paths.none { it.startsWith("/kilocode/session-host/") })
    }

    @Test
    fun `scoped creates discard responses after the organization changes`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        val profile = mock.profile

        suspend fun <T> switch(profile: String, call: suspend () -> T): T {
            val entered = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            mock.beforeHostedResponse = {
                entered.complete(Unit)
                runBlocking { withTimeout(WAIT) { release.await() } }
            }
            val pending = async { call() }
            try {
                withTimeout(WAIT) { entered.await() }
                mock.profile = profile
                assertNotNull(app.refreshProfile())
            } finally {
                release.complete(Unit)
                mock.beforeHostedResponse = null
            }
            return withTimeout(WAIT) { pending.await() }
        }

        val org = profile.replace("\"currentOrgId\":null", "\"currentOrgId\":\"$ORG\"")
        val created = switch(org) { api.createWorkspace(personal()) }
        assertEquals("organization_mismatch", created.failure?.code)
        assertEquals(HostedMutationResultDto(failure = created.failure), created)

        val changed = org.replace(ORG, PIN)
        val rejected = switch(changed) { api.createWorkspace(primary()) }
        assertEquals("organization_mismatch", rejected.failure?.code)
        assertEquals(HostedMutationResultDto(failure = rejected.failure), rejected)
        assertEquals(2, mock.hostedCreateCalls.size)
        assertTrue(mock.paths.none { it.startsWith("/kilocode/session-host/workspace/cloud/wrk_1") })
    }

    @Test
    fun `repository catalog is passive and carries the exact integration pin to subsequent pages`() = runBlocking(Dispatchers.Default) {
        val api = KiloHostedRpcApiImpl(scoped())
        val request = HostedWorkspaceRepositoryRequestDto(ACCOUNT, ORG, "Kilo-Org/kilocode")
        mock.hostedRepositories = """{
            "hostedAdditionalRepositoriesVersion":1,"integrationID":"$PIN","nextPage":2,
            "repositories":[{"id":9007199254740991,"fullName":"Kilo-Org/Private","private":true,"token":"not forwarded"}]
        }""".trimIndent()

        val first = api.workspaceRepositories(request)
        assertEquals(HostedWorkspaceRepositoryPageDto(listOf(HostedWorkspaceRepositoryDto(9_007_199_254_740_991L, "Kilo-Org/Private", true)), PIN, 2), first)

        mock.hostedRepositories = """{"hostedAdditionalRepositoriesVersion":1,"integrationID":"$PIN","repositories":[]}"""
        assertEquals(HostedWorkspaceRepositoryPageDto(integrationID = PIN), api.workspaceRepositories(
            request.copy(integrationID = first.integrationID, page = first.nextPage),
        ))
        val base = "$CATALOG?organizationID=$ORG&primaryRepo=Kilo-Org%2Fkilocode"
        val calls = mock.hostedRepositoryCalls
        assertEquals(listOf(base, "$base&integrationID=$PIN&page=2"), calls.map { it.path })
        assertTrue(calls.all { it.method == "GET" && it.body.isEmpty() && it.authorization == okhttp3.Credentials.basic("kilo", mock.password) })
        assertEquals(calls.map { it.path }, mock.paths.filter { it.startsWith("/kilocode/session-host/") })
    }

    @Test
    fun `repository catalog distinguishes unsupported transient and scoped failures from an empty page`() = runBlocking(Dispatchers.Default) {
        val api = KiloHostedRpcApiImpl(scoped())
        val request = HostedWorkspaceRepositoryRequestDto(ACCOUNT, ORG, "Kilo-Org/kilocode", PIN, 2)
        val page = """{"hostedAdditionalRepositoriesVersion":1,"integrationID":"$PIN","repositories":[]}"""
        val unsupported = "hosted_workspace_repository_unsupported"
        val unavailable = "hosted_workspace_repository_catalog_unavailable"
        val inaccessible = "hosted_workspace_repository_unavailable"
        val cases = listOf(
            Triple(200, page.replace("\"hostedAdditionalRepositoriesVersion\":1,", ""), unsupported to false),
            Triple(200, page.replace("Version\":1", "Version\":2"), unsupported to false),
            Triple(200, page.replace("Version\":1", "Version\":\"1\""), unsupported to false),
            Triple(200, page.replace(PIN, ORG), "invalid_response" to true),
            Triple(200, page.replace("\"integrationID\":\"$PIN\",", ""), "invalid_response" to true),
            Triple(200, page.replace("[]", """[{"id":7,"fullName":"Kilo-Org/missing-privacy"}]"""), "invalid_response" to true),
            Triple(200, page.replace("[]", """[{"id":9007199254740992,"fullName":"Kilo-Org/bad-id","private":false}]"""), "invalid_response" to true),
            Triple(503, """{"message":"$unsupported","service":"session-host"}""", unsupported to false),
            Triple(503, """{"message":"$unavailable","service":"session-host"}""", unavailable to true),
            Triple(503, """{"message":"not forwarded"}""", "unavailable" to true),
            Triple(404, """{"name":"NotFoundError","data":{"message":"$inaccessible"}}""", inaccessible to false),
        )
        for ((status, body, expected) in cases) {
            mock.hostedRepositoriesStatus = status
            mock.hostedRepositories = body
            val actual = api.workspaceRepositories(request)
            val failure = assertNotNull(actual.failure, body)
            assertEquals(expected, failure.code to failure.retryable, body)
            assertEquals(HostedWorkspaceRepositoryPageDto(failure = failure), actual)
            assertFalse(failure.message.contains("not forwarded"))
        }
        assertTrue(mock.hostedCreateBodies.isEmpty())
    }

    @Test
    fun `hosted reads preserve the selected organization authorization remedy`() = runBlocking(Dispatchers.Default) {
        val api = KiloHostedRpcApiImpl(scoped())
        val request = HostedWorkspaceRepositoryRequestDto(ACCOUNT, ORG, "Kilo-Org/kilocode")
        val failures = mapOf(
            "organization_sign_in_required" to "Authorize the selected organization again to use hosted sessions",
            "organization_mismatch" to "The active organization has changed",
        )

        for ((code, message) in failures) {
            val body = """{"_tag":"InvalidRequestError","message":"$message","kind":"$code"}"""
            val expected = HostedFailureDto(code, message)
            mock.hostedManagementStatus = 400
            mock.hostedProfiles = body
            assertEquals(expected, api.workspaceProfiles(null).error)
            mock.hostedRepositoriesStatus = 400
            mock.hostedRepositories = body
            assertEquals(expected, api.workspaceRepositories(request).failure)
        }

        mock.hostedProfiles = """{"_tag":"InvalidRequestError","message":"Malformed request","kind":"unknown"}"""
        assertEquals(HostedFailureDto("invalid_request", "Malformed request"), api.workspaceProfiles(null).error)
        mock.hostedRepositories = mock.hostedProfiles
        assertEquals(
            HostedFailureDto("invalid_request", "repository catalog failed: HTTP 400"),
            api.workspaceRepositories(request).failure,
        )
    }

    @Test
    fun `additional repository catalog and explicit creates refuse stale signed out or incomplete scopes without dispatch`() = runBlocking(Dispatchers.Default) {
        val app = scoped()
        val api = KiloHostedRpcApiImpl(app)
        val request = HostedWorkspaceRepositoryRequestDto(ACCOUNT, ORG, "Kilo-Org/kilocode")
        val selected = selection()

        assertEquals(SCOPE_REQUIRED, api.workspaceRepositories(request.copy(organizationID = "")).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.workspaceRepositories(request.copy(page = 2)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(primary().copy(organizationID = null)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(selected.copy(account = null)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(selected.copy(organizationID = null)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(selected.copy(integrationID = null)).failure?.code)
        val primary = HostedRepositoryDto("github", url = "https://github.com/Kilo-Org/kilocode")
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(selected.copy(repository = primary)).failure?.code)

        mock.profile = mock.profile.replace(ORG, PIN)
        app.refreshProfile()
        assertEquals("organization_mismatch", api.workspaceRepositories(request).failure?.code)
        assertEquals("organization_mismatch", api.createWorkspace(primary()).failure?.code)
        assertEquals("organization_mismatch", api.createWorkspace(selected).failure?.code)

        mock.profile = mock.profile.replace(PIN, ORG).replace(ACCOUNT, "other@test.com")
        app.refreshProfile()
        assertEquals("account_mismatch", api.workspaceRepositories(request).failure?.code)
        assertEquals("account_mismatch", api.createWorkspace(primary()).failure?.code)
        assertEquals("account_mismatch", api.createWorkspace(selected).failure?.code)

        mock.profileStatus = 401
        app.refreshProfile()
        assertEquals("signed_out", api.workspaceRepositories(request).failure?.code)
        assertEquals("signed_out", api.createWorkspace(primary()).failure?.code)
        assertEquals("signed_out", api.createWorkspace(selected).failure?.code)
        assertTrue(mock.paths.none { it.startsWith("/kilocode/session-host/") })
    }

    @Test
    fun `selected create preserves typed conflicts and retries the identical payload without downgrade`() = runBlocking(Dispatchers.Default) {
        val api = KiloHostedRpcApiImpl(scoped())
        val request = selection()
        val success = mock.hostedCreate
        mock.hostedCreateStatus = 409
        val conflicts = mapOf("creation_in_progress" to true, "operation_key_reuse_mismatch" to false, "session_create_intent_conflict" to false)
        for ((code, retryable) in conflicts) {
            mock.hostedCreate = """{"code":"$code","message":"$code","retryable":$retryable}"""
            val result = api.createWorkspace(request)
            assertEquals(HostedFailureDto(code, code, retryable), result.failure)
            assertNull(result.workspace)
            assertNull(result.session)
        }

        mock.hostedCreateStatus = 503
        val unsupported = "hosted_workspace_repository_unsupported"
        mock.hostedCreate = """{"message":"$unsupported","service":"session-host"}"""
        assertEquals(HostedFailureDto(unsupported, unsupported), api.createWorkspace(request).failure)
        mock.hostedCreateStatus = 403
        val denied = "hosted_workspace_repository_access_denied"
        mock.hostedCreate = """{"message":"$denied"}"""
        assertEquals(HostedFailureDto(denied, denied), api.createWorkspace(request).failure)
        assertEquals(5, mock.hostedCreateBodies.size)

        mock.hostedCreateStatus = 200
        mock.hostedCreate = success.replace("\"replayed\":false", "\"replayed\":true")
        val retried = api.createWorkspace(request)
        assertNull(retried.failure)
        assertTrue(retried.replayed)
        assertEquals(request.messageID, retried.messageID)
        assertEquals(HostedIDs.session("cloud", "wrk_1", "ses_cloud"), retried.session?.id)

        val bodies = mock.hostedCreateBodies
        assertEquals(6, bodies.size)
        val body = Json.parseToJsonElement(bodies.distinct().single()).jsonObject
        val expected = Json.parseToJsonElement("""{
            "repository":{"type":"github","repo":"Kilo-Org/kilocode","branch":"main"},
            "profile":{"id":"${request.profileID}"},"prompt":"Build it","messageID":"${request.messageID}",
            "agent":{"mode":"code","model":"kilo/kilo-auto/free","variant":"high"},
            "operationKey":"${request.operationKey}","organizationID":"$ORG",
            "additionalRepositoryIDs":[9007199254740991,21],"integrationID":"$PIN"
        }""".trimIndent()).jsonObject
        assertEquals(expected, body)
        assertTrue(mock.hostedRepositoryCalls.isEmpty())
    }

    @Test
    fun `selected empty create omits prompt and legacy create omits all selection fields`() = runBlocking(Dispatchers.Default) {
        val api = KiloHostedRpcApiImpl(scoped())
        val request = selection().copy(prompt = "", profileID = null)
        mock.hostedCreate = mock.hostedCreate.replace("\"messageID\":\"msg_create\",", "")
        assertNull(api.createWorkspace(request).failure)
        assertNull(api.createWorkspace(request.copy(additionalRepositoryIDs = emptyList(), organizationID = null, account = null)).failure)

        val bodies = mock.hostedCreateBodies.map { Json.parseToJsonElement(it).jsonObject }
        assertEquals(2, bodies.size)
        assertEquals(setOf("repository", "agent", "operationKey", "organizationID", "additionalRepositoryIDs", "integrationID"), bodies.first().keys)
        assertEquals(setOf("repository", "agent", "operationKey", "organizationID"), bodies.last().keys)
        assertEquals(JsonPrimitive(ORG), bodies.last()["organizationID"])
    }

    @Test
    fun `environment catalog lists personal and organization scopes with the exact local query`() = runBlocking(Dispatchers.Default) {
        val page = """{
            "hostedEnvironmentsVersion":1,"nextPage":2,
            "environments":[{
                "id":"$ENVIRONMENT","name":"Platform","description":"Default setup",
                "configurationRevision":9007199254740991,
                "repositories":[
                    {"platform":"github","repoFullName":"Kilo-Org/private"},
                    {"platform":"gitlab","repoFullName":"group/project"}
                ],
                "token":"not forwarded"
            }]
        }""".trimIndent()
        mock.hostedEnvironments = page
        val api = KiloHostedRpcApiImpl(scoped())
        val org = HostedWorkspaceEnvironmentRequestDto(ACCOUNT, ORG, "Kilo-Org/kilocode")
        val expected = HostedWorkspaceEnvironmentPageDto(
            environments = listOf(
                HostedWorkspaceEnvironmentDto(
                    ENVIRONMENT, "Platform", "Default setup", 9_007_199_254_740_991L,
                    listOf(
                        HostedWorkspaceEnvironmentRepositoryDto("github", "Kilo-Org/private"),
                        HostedWorkspaceEnvironmentRepositoryDto("gitlab", "group/project"),
                    ),
                ),
            ),
            nextPage = 2,
        )
        assertEquals(expected, api.workspaceEnvironments(org))

        mock.hostedEnvironments = """{"hostedEnvironmentsVersion":1,"environments":[]}"""
        assertEquals(
            HostedWorkspaceEnvironmentPageDto(),
            api.workspaceEnvironments(org.copy(page = 2)),
        )

        mock.profile = """{"profile":{"email":"$ACCOUNT","name":"Test"},"balance":null,"currentOrgId":null}"""
        val personalApp = app(TestLog())
        ready(personalApp)
        val personalApi = KiloHostedRpcApiImpl(personalApp)
        mock.hostedEnvironments = page
        assertEquals(expected, personalApi.workspaceEnvironments(org.copy(organizationID = null)))

        val base = "$ENVIRONMENTS?organizationID=$ORG&primaryRepo=Kilo-Org%2Fkilocode"
        val personalBase = "$ENVIRONMENTS?personal=true&primaryRepo=Kilo-Org%2Fkilocode"
        val calls = mock.hostedEnvironmentCalls
        assertEquals(listOf(base, "$base&page=2", personalBase), calls.map { it.path })
        assertTrue(calls.all { it.method == "GET" && it.body.isEmpty() && it.authorization == okhttp3.Credentials.basic("kilo", mock.password) })
        assertTrue(mock.hostedRepositoryCalls.isEmpty())
        assertTrue(mock.hostedCreateBodies.isEmpty())
    }

    @Test
    fun `environment catalog rejects malformed pages and maps scoped failures without leaking messages`() = runBlocking(Dispatchers.Default) {
        val api = KiloHostedRpcApiImpl(scoped())
        val request = HostedWorkspaceEnvironmentRequestDto(ACCOUNT, ORG, "Kilo-Org/kilocode")
        val env = """{"id":"$ENVIRONMENT","name":"Platform","description":null,"configurationRevision":4,"repositories":[{"platform":"github","repoFullName":"Kilo-Org/private"}]}"""
        val page = """{"hostedEnvironmentsVersion":1,"environments":[$env]}"""
        val unsupported = "hosted_workspace_environment_unsupported"
        val unavailable = "hosted_workspace_environment_catalog_unavailable"
        val invalid = "invalid_response"
        val many = (1..51).joinToString(",") { index ->
            val id = "00000000-0000-4000-8000-${index.toString().padStart(12, '0')}"
            """{"id":"$id","name":"Env $index","description":null,"configurationRevision":1,"repositories":[{"platform":"github","repoFullName":"Kilo-Org/repo$index"}]}"""
        }
        val cases = listOf(
            Triple(200, page.replace("\"hostedEnvironmentsVersion\":1,", ""), unsupported to false),
            Triple(200, page.replace("Version\":1", "Version\":2"), unsupported to false),
            Triple(200, page.replace("Version\":1", "Version\":\"1\""), unsupported to false),
            Triple(200, page.replace("\"description\":null,", ""), invalid to true),
            Triple(200, page.replace(ENVIRONMENT, "not-a-uuid"), invalid to true),
            Triple(200, page.replace("\"name\":\"Platform\"", "\"name\":\"   \""), invalid to true),
            Triple(200, page.replace("\"name\":\"Platform\"", "\"name\":\"${"a".repeat(201)}\""), invalid to true),
            Triple(200, page.replace("\"description\":null", "\"description\":\"${"a".repeat(1001)}\""), invalid to true),
            Triple(200, page.replace("\"configurationRevision\":4", "\"configurationRevision\":0"), invalid to true),
            Triple(200, page.replace("\"configurationRevision\":4", "\"configurationRevision\":9007199254740992"), invalid to true),
            Triple(200, page.replace("""[{"platform":"github","repoFullName":"Kilo-Org/private"}]""", "[]"), invalid to true),
            Triple(200, page.replace("\"github\"", "\"azure\""), invalid to true),
            Triple(200, page.replace("Kilo-Org/private", " "), invalid to true),
            Triple(200, page.replace("""{"platform":"github","repoFullName":"Kilo-Org/private"}""", """{"platform":"github","repoFullName":"Kilo-Org/private"},{"platform":"github","repoFullName":"Kilo-Org/PRIVATE"}"""), invalid to true),
            Triple(200, """{"hostedEnvironmentsVersion":1,"environments":[$env,$env]}""", invalid to true),
            Triple(200, """{"hostedEnvironmentsVersion":1,"environments":[$many]}""", invalid to true),
            Triple(503, """{"message":"$unsupported","service":"session-host"}""", unsupported to false),
            Triple(400, """{"message":"$unsupported","kind":"$unsupported"}""", unsupported to false),
            Triple(503, """{"message":"$unavailable","service":"session-host"}""", unavailable to true),
            Triple(503, """{"message":"not forwarded","service":"session-host"}""", "unavailable" to true),
            Triple(400, """{"message":"hosted_workspace_environment_draft","kind":"hosted_workspace_environment_draft"}""", "hosted_workspace_environment_draft" to false),
            Triple(400, """{"message":"hosted_workspace_environment_incompatible","kind":"hosted_workspace_environment_incompatible"}""", "hosted_workspace_environment_incompatible" to false),
            Triple(400, """{"message":"hosted_workspace_environment_repository_conflict","kind":"hosted_workspace_environment_repository_conflict"}""", "hosted_workspace_environment_repository_conflict" to false),
            Triple(403, """{"message":"hosted_workspace_environment_foreign"}""", "hosted_workspace_environment_foreign" to false),
            Triple(404, """{"name":"NotFoundError","data":{"message":"hosted_workspace_environment_revoked"}}""", "hosted_workspace_environment_revoked" to false),
            Triple(409, """{"message":"hosted_workspace_environment_stale"}""", "hosted_workspace_environment_stale" to false),
            Triple(400, """{"_tag":"InvalidRequestError","message":"The active organization has changed","kind":"organization_mismatch"}""", "organization_mismatch" to false),
        )
        for ((status, body, expected) in cases) {
            mock.hostedEnvironmentsStatus = status
            mock.hostedEnvironments = body
            val actual = api.workspaceEnvironments(request)
            val failure = assertNotNull(actual.failure, body)
            assertEquals(expected, failure.code to failure.retryable, body)
            assertEquals(HostedWorkspaceEnvironmentPageDto(failure = failure), actual)
            assertFalse(failure.message.contains("not forwarded"))
        }
        mock.hostedEnvironmentsStatus = 200
        mock.hostedEnvironments = page
        assertNull(api.workspaceEnvironments(request).nextPage)
        mock.hostedEnvironments = page.replace("Version\":1", "Version\":1,\"nextPage\":2")
        assertEquals(invalid, api.workspaceEnvironments(request.copy(page = 2)).failure?.code)
        mock.hostedEnvironments = page.replace("Version\":1", "Version\":1,\"nextPage\":101")
        assertEquals(invalid, api.workspaceEnvironments(request).failure?.code)
        assertTrue(mock.hostedCreateBodies.isEmpty())
    }

    @Test
    fun `environment catalog and creates refuse stale signed out or incomplete scopes before and after loading`() = runBlocking(Dispatchers.Default) {
        val app = scoped()
        val api = KiloHostedRpcApiImpl(app)
        val request = HostedWorkspaceEnvironmentRequestDto(ACCOUNT, ORG, "Kilo-Org/kilocode")
        val selected = selection().copy(additionalRepositoryIDs = emptyList(), integrationID = null, environment = HostedWorkspaceEnvironmentSelectionDto(ENVIRONMENT, 4))

        assertEquals(SCOPE_REQUIRED, api.workspaceEnvironments(request.copy(organizationID = "")).failure?.code)
        assertEquals(ENVIRONMENT_SCOPE_REQUIRED, api.workspaceEnvironments(request.copy(primaryRepo = "https://github.com/Kilo-Org/kilocode")).failure?.code)
        assertEquals(ENVIRONMENT_SCOPE_REQUIRED, api.workspaceEnvironments(request.copy(page = 0)).failure?.code)
        assertEquals(ENVIRONMENT_SCOPE_REQUIRED, api.workspaceEnvironments(request.copy(page = 101)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.workspaceEnvironments(request.copy(account = "")).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(selected.copy(account = null)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(selected.copy(organizationID = null)).failure?.code)
        assertEquals("invalid_request", api.createWorkspace(selected.copy(environment = selected.environment?.copy(id = "bad"))).failure?.code)
        assertEquals("invalid_request", api.createWorkspace(selected.copy(environment = selected.environment?.copy(configurationRevision = 0))).failure?.code)
        assertEquals(ENVIRONMENT_SCOPE_REQUIRED, api.createWorkspace(selected.copy(repository = HostedRepositoryDto("git", url = "https://example.com/repo.git"))).failure?.code)
        assertTrue(mock.hostedEnvironmentCalls.isEmpty())
        assertTrue(mock.hostedCreateBodies.isEmpty())

        mock.profile = mock.profile.replace(ORG, PIN)
        app.refreshProfile()
        assertEquals("organization_mismatch", api.workspaceEnvironments(request).failure?.code)
        assertEquals("organization_mismatch", api.workspaceEnvironments(request.copy(organizationID = null)).failure?.code)
        assertEquals("organization_mismatch", api.createWorkspace(selected).failure?.code)

        mock.profile = mock.profile.replace(PIN, ORG).replace(ACCOUNT, "other@test.com")
        app.refreshProfile()
        assertEquals("account_mismatch", api.workspaceEnvironments(request).failure?.code)
        assertEquals("account_mismatch", api.createWorkspace(selected).failure?.code)

        mock.profileStatus = 401
        app.refreshProfile()
        assertEquals("signed_out", api.workspaceEnvironments(request).failure?.code)
        assertEquals("signed_out", api.createWorkspace(selected).failure?.code)
        assertTrue(mock.paths.none { it.startsWith("/kilocode/session-host/") })

        mock.profileStatus = 200
        mock.hostedEnvironmentsStatus = 200
        mock.hostedEnvironments = """{"hostedEnvironmentsVersion":1,"environments":[]}"""
        mock.profile = """{"profile":{"email":"$ACCOUNT","name":"Test"},"balance":null,"currentOrgId":null}"""
        val current = app(TestLog()).also { ready(it) }
        val fenced = KiloHostedRpcApiImpl(current)
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        mock.beforeHostedEnvironmentResponse = {
            entered.complete(Unit)
            runBlocking { withTimeout(WAIT) { release.await() } }
        }
        val pending = async { fenced.workspaceEnvironments(HostedWorkspaceEnvironmentRequestDto(ACCOUNT, null, "Kilo-Org/kilocode")) }
        try {
            withTimeout(WAIT) { entered.await() }
            mock.profile = """{"profile":{"email":"$ACCOUNT","name":"Test"},"balance":null,"currentOrgId":"$ORG"}"""
            assertNotNull(current.refreshProfile())
        } finally {
            release.complete(Unit)
            mock.beforeHostedEnvironmentResponse = null
        }
        val changed = withTimeout(WAIT) { pending.await() }
        assertEquals("organization_mismatch", changed.failure?.code)
        assertEquals(1, mock.hostedEnvironmentCalls.size)
    }

    @Test
    fun `environment create posts the exact selection and preserves typed failures and retry identity`() = runBlocking(Dispatchers.Default) {
        val api = KiloHostedRpcApiImpl(scoped())
        val environment = HostedWorkspaceEnvironmentSelectionDto(ENVIRONMENT, 4)
        val request = selection().copy(additionalRepositoryIDs = emptyList(), integrationID = null, environment = environment)
        val conflict = api.createWorkspace(request.copy(additionalRepositoryIDs = listOf(21L), integrationID = PIN))
        assertEquals("hosted_workspace_environment_repository_conflict", conflict.failure?.code)
        assertEquals(conflict.failure?.code, conflict.failure?.message)
        assertFalse(conflict.failure?.retryable == true)
        assertTrue(mock.hostedCreateBodies.isEmpty())

        val success = mock.hostedCreate
        val cases = listOf(
            Triple(409, """{"code":"session_create_intent_conflict","message":"session_create_intent_conflict","retryable":false}""", "session_create_intent_conflict" to false),
            Triple(409, """{"code":"creation_in_progress","message":"creation_in_progress","retryable":true}""", "creation_in_progress" to true),
            Triple(503, """{"message":"hosted_workspace_environment_unsupported","service":"session-host"}""", "hosted_workspace_environment_unsupported" to false),
            Triple(400, """{"message":"hosted_workspace_environment_incompatible","kind":"hosted_workspace_environment_incompatible"}""", "hosted_workspace_environment_incompatible" to false),
            Triple(409, """{"message":"hosted_workspace_environment_stale"}""", "hosted_workspace_environment_stale" to false),
            Triple(404, """{"name":"NotFoundError","data":{"message":"hosted_workspace_environment_revoked"}}""", "hosted_workspace_environment_revoked" to false),
            Triple(400, """{"message":"Authorize the selected organization again","kind":"organization_sign_in_required"}""", "organization_sign_in_required" to false),
        )
        for ((status, body, expected) in cases) {
            mock.hostedCreateStatus = status
            mock.hostedCreate = body
            val result = api.createWorkspace(request)
            assertEquals(expected, result.failure?.code to result.failure?.retryable, body)
            assertNull(result.workspace)
            assertNull(result.session)
        }

        mock.hostedCreateStatus = 200
        mock.hostedCreate = success.replace("\"replayed\":false", "\"replayed\":true")
        val retried = api.createWorkspace(request)
        assertNull(retried.failure)
        assertTrue(retried.replayed)
        assertEquals(request.messageID, retried.messageID)
        assertEquals(HostedIDs.session("cloud", "wrk_1", "ses_cloud"), retried.session?.id)
        assertEquals(8, mock.hostedCreateBodies.size)
        val body = Json.parseToJsonElement(mock.hostedCreateBodies.distinct().single()).jsonObject
        val expected = Json.parseToJsonElement("""{
            "repository":{"type":"github","repo":"Kilo-Org/kilocode","branch":"main"},
            "profile":{"id":"${request.profileID}"},
            "environment":{"id":"$ENVIRONMENT","configurationRevision":4},
            "prompt":"Build it","messageID":"${request.messageID}",
            "agent":{"mode":"code","model":"kilo/kilo-auto/free","variant":"high"},
            "operationKey":"${request.operationKey}","organizationID":"$ORG"
        }""".trimIndent()).jsonObject
        assertEquals(expected, body)
        assertTrue(mock.hostedEnvironmentCalls.isEmpty())

        mock.hostedCreateStatus = 200
        mock.hostedCreate = success
        mock.profile = """{"profile":{"email":"$ACCOUNT","name":"Test"},"balance":null,"currentOrgId":null}"""
        val personalApp = app(TestLog())
        ready(personalApp)
        val personalRequest = personal().copy(environment = environment)
        assertNull(KiloHostedRpcApiImpl(personalApp).createWorkspace(personalRequest).failure)
        val personalBody = Json.parseToJsonElement(mock.hostedCreateBodies.last()).jsonObject
        assertEquals(
            Json.parseToJsonElement("""{
                "repository":{"type":"github","repo":"Kilo-Org/kilocode","branch":"main"},
                "profile":{"id":"${personalRequest.profileID}"},
                "environment":{"id":"$ENVIRONMENT","configurationRevision":4},
                "prompt":"Build it","messageID":"${personalRequest.messageID}",
                "agent":{"mode":"code","model":"kilo/kilo-auto/free","variant":"high"},
                "operationKey":"${personalRequest.operationKey}","personal":true
            }""".trimIndent()),
            personalBody,
        )
    }

    @Test
    fun `profiles create start and delete use the local Session Host`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)

        val profiles = api.workspaceProfiles(null)
        assertEquals(listOf("Default", "Org"), profiles.items.map { it.name })
        assertEquals("00000000-0000-4000-8000-000000000001", profiles.personalDefaultProfileID)
        assertEquals("00000000-0000-4000-8000-000000000002", profiles.organizationDefaultProfileID)
        assertTrue(mock.lastHostedProfilesPath.orEmpty().contains("/kilocode/session-host/workspace/profiles"))

        val default = api.setPersonalDefaultProfile("00000000-0000-4000-8000-000000000001")
        assertTrue(default.success)
        assertEquals("/kilocode/session-host/workspace/profiles/personal-default", mock.lastHostedProfileDefaultPath)
        assertEquals(
            "00000000-0000-4000-8000-000000000001",
            Json.parseToJsonElement(assertNotNull(mock.lastHostedProfileDefaultBody)).jsonObject["id"]?.jsonPrimitive?.content,
        )

        val request = HostedCreateWorkspaceDto(
            repository = HostedRepositoryDto("github", repo = "Kilo-Org/kilocode", branch = "main"),
            profileID = "00000000-0000-4000-8000-000000000001",
            prompt = "Build it",
            agent = HostedAgentDto("code", "kilo/kilo-auto/free", "high"),
            operationKey = "00000000-0000-4000-8000-000000000002",
            messageID = "msg_create",
        )
        val created = api.createWorkspace(request)
        assertNull(created.failure)
        assertEquals(HostedIDs.session("cloud", "wrk_1", "ses_cloud"), created.session?.id)
        assertFalse(created.replayed)
        val createBody = Json.parseToJsonElement(assertNotNull(mock.lastHostedCreateBody)).jsonObject
        assertEquals("github", createBody["repository"]?.jsonObject?.get("type")?.jsonPrimitive?.content)
        assertEquals("Kilo-Org/kilocode", createBody["repository"]?.jsonObject?.get("repo")?.jsonPrimitive?.content)
        assertEquals("00000000-0000-4000-8000-000000000001", createBody["profile"]?.jsonObject?.get("id")?.jsonPrimitive?.content)
        assertEquals("high", createBody["agent"]?.jsonObject?.get("variant")?.jsonPrimitive?.content)
        assertEquals("msg_create", createBody["messageID"]?.jsonPrimitive?.content)

        val start = api.startWorkspaceSession(
            ref,
            HostedStartSessionDto(
                prompt = "Another",
                agent = HostedAgentDto("code", "kilo/kilo-auto/free", "low"),
                operationKey = "00000000-0000-4000-8000-000000000003",
                messageID = "msg_start",
            ),
        )
        assertEquals(HostedIDs.session("cloud", "wrk_1", "ses_cloud_2"), start.session?.id)
        val startBody = Json.parseToJsonElement(assertNotNull(mock.lastHostedStartBody)).jsonObject
        assertEquals(
            setOf("prompt", "agent", "operationKey", "messageID"),
            startBody.keys,
        )
        assertEquals("low", startBody["agent"]?.jsonObject?.get("variant")?.jsonPrimitive?.content)

        val status = api.workspaceStatus(ref, null)
        assertEquals("active", status.deletionState)
        assertEquals("not_started", status.deletion?.phase)
        assertEquals(0, status.deletion?.remainingRuntimeLocationCount)

        val deleted = api.deleteWorkspace(ref, null)
        assertTrue(deleted.success)
        assertTrue(mock.lastHostedDeletePath.orEmpty().startsWith("/kilocode/session-host/workspace/cloud/wrk_1"))
    }

    @Test
    fun `workspace creation omits an absent profile from the local Session Host request`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)

        val created = KiloHostedRpcApiImpl(app).createWorkspace(
            HostedCreateWorkspaceDto(
                repository = HostedRepositoryDto("git", url = "https://example.com/repo.git"),
                prompt = "Build it",
                agent = HostedAgentDto("code", "kilo/kilo-auto/free"),
                operationKey = "00000000-0000-4000-8000-000000000002",
                messageID = "msg_create",
            ),
        )

        assertNull(created.failure)
        val body = Json.parseToJsonElement(assertNotNull(mock.lastHostedCreateBody)).jsonObject
        assertEquals(setOf("repository", "prompt", "agent", "operationKey", "messageID"), body.keys)
        assertFalse(body.containsKey("profile"))
    }

    @Test
    fun `workspace creation omits an empty initial message`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)

        val created = KiloHostedRpcApiImpl(app).createWorkspace(
            HostedCreateWorkspaceDto(
                repository = HostedRepositoryDto("git", url = "https://example.com/repo.git"),
                prompt = "",
                agent = HostedAgentDto("code", "kilo/kilo-auto/free"),
                operationKey = "00000000-0000-4000-8000-000000000004",
                messageID = "msg_empty",
            ),
        )

        assertNull(created.failure)
        val body = Json.parseToJsonElement(assertNotNull(mock.lastHostedCreateBody)).jsonObject
        assertEquals(setOf("repository", "agent", "operationKey"), body.keys)
        assertFalse(body.containsKey("prompt"))
        assertFalse(body.containsKey("messageID"))
    }

    @Test
    fun `delete treats a missing workspace as already removed`() = runBlocking(Dispatchers.Default) {
        mock.hostedManagementStatus = 404
        val app = app(TestLog())
        ready(app)

        val deleted = KiloHostedRpcApiImpl(app).deleteWorkspace(ref, null)

        assertTrue(deleted.success)
        assertNull(deleted.failure)
        assertTrue(mock.lastHostedDeletePath.orEmpty().startsWith("/kilocode/session-host/workspace/cloud/wrk_1"))
    }

    @Test
    fun `management failures stay typed and retryable`() = runBlocking(Dispatchers.Default) {
        mock.hostedManagementStatus = 503
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)

        val created = api.createWorkspace(
            HostedCreateWorkspaceDto(
                repository = HostedRepositoryDto("git", url = "https://example.com/repo.git"),
                profileID = "00000000-0000-4000-8000-000000000001",
                prompt = "Build it",
                agent = HostedAgentDto("code", "kilo/kilo-auto/free"),
                operationKey = "00000000-0000-4000-8000-000000000002",
                messageID = "msg_create",
            ),
        )

        assertEquals("unavailable", created.failure?.code)
        assertTrue(created.failure?.retryable == true)
        assertTrue(created.failure?.message.orEmpty().startsWith("create workspace failed"))
    }
}
