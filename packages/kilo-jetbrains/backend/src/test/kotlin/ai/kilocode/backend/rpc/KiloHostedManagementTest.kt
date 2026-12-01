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
import ai.kilocode.rpc.dto.HostedRepositoryCatalogDto
import ai.kilocode.rpc.dto.HostedPullRequestChecksDto
import ai.kilocode.rpc.dto.HostedPullRequestConversationsDto
import ai.kilocode.rpc.dto.HostedPullRequestMergeabilityDto
import ai.kilocode.rpc.dto.HostedPullRequestReviewDto
import ai.kilocode.rpc.dto.HostedPullRequestSummaryDto
import ai.kilocode.rpc.dto.HostedRepositoryDto
import ai.kilocode.rpc.dto.HostedStartSessionDto
import ai.kilocode.rpc.dto.HostedWorkspaceListDto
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
        private const val PERSONAL = "$CATALOG/catalog?personal=true"
        private const val ACCOUNT = "test@test.com"
        private const val ORG = "00000000-0000-4000-8000-000000000001"
        private const val PIN = "00000000-0000-4000-8000-000000000002"
        private const val ORGANIZATION = "$CATALOG/catalog?organizationID=$ORG"
        private const val SCOPE_REQUIRED = "hosted_workspace_repository_scope_required"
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
    fun `Personal repository catalog is passive and sends only local CLI authentication`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        val empty = api.repositoryCatalog(ACCOUNT, null)
        assertEquals(HostedRepositoryCatalogDto(), empty)

        mock.hostedRepositoryCatalog = """{
            "repositories":[
                {"id":9007199254740991,"fullName":"Kilo-Org/Private","private":true,"token":"not forwarded"},
                {"id":8,"fullName":"Kilo-Org/Public","private":false}
            ],"hasIntegration":true,"partial":true
        }""".trimIndent()
        assertEquals(
            HostedRepositoryCatalogDto(
                repositories = listOf(
                    HostedWorkspaceRepositoryDto(9_007_199_254_740_991L, "Kilo-Org/Private", true),
                    HostedWorkspaceRepositoryDto(8L, "Kilo-Org/Public", false),
                ),
                hasIntegration = true,
                partial = true,
            ),
            api.repositoryCatalog(ACCOUNT, null),
        )

        val call = MockCliServer.PullRequestCall("GET", PERSONAL, "", okhttp3.Credentials.basic("kilo", mock.password))
        assertEquals(listOf(call, call), mock.hostedRepositoryCatalogCalls)
        assertEquals(listOf(PERSONAL, PERSONAL), mock.paths.filter { it.startsWith("/kilocode/session-host/") })
    }

    @Test
    fun `Personal repository catalog distinguishes an older CLI from transient and malformed responses`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        val unsupported = "hosted_workspace_repository_unsupported"
        val cases = listOf(
            Triple(404, "404 Not Found", unsupported to false),
            Triple(503, """{"message":"Session host provider is not registered: repositories","service":"session-host"}""", unsupported to false),
            Triple(503, """{"message":"unavailable"}""", "unavailable" to true),
            Triple(401, """{"message":"signed out"}""", "signed_out" to false),
            Triple(200, """{"repositories":[],"hasIntegration":true}""", "invalid_response" to true),
            Triple(200, """{"repositories":[{"id":1,"fullName":"org/repo"}],"hasIntegration":true,"partial":false}""", "invalid_response" to true),
            Triple(200, """{"organizationID":"$ORG","repositories":[],"hasIntegration":true,"partial":false}""", "invalid_response" to true),
        )
        for ((status, body, expected) in cases) {
            mock.hostedRepositoryCatalogStatus = status
            mock.hostedRepositoryCatalog = body
            val actual = api.repositoryCatalog(ACCOUNT, null)
            val failure = assertNotNull(actual.failure, body)
            assertEquals(expected, failure.code to failure.retryable, body)
            assertEquals(HostedRepositoryCatalogDto(failure = failure), actual)
        }
        assertEquals(List(cases.size) { PERSONAL }, mock.hostedRepositoryCatalogCalls.map { it.path })
        assertTrue(mock.hostedRepositoryCalls.isEmpty())
    }

    @Test
    fun `organization repository catalog requires a matching response scope and never falls back to Personal`() = runBlocking(Dispatchers.Default) {
        val api = KiloHostedRpcApiImpl(scoped())
        val response = """{
            "organizationID":"$ORG","repositories":[{"id":8,"fullName":"other-owner/nonlocal","private":true}],
            "hasIntegration":true,"partial":false
        }""".trimIndent()
        mock.hostedRepositoryCatalog = response
        assertEquals(
            HostedRepositoryCatalogDto(
                repositories = listOf(HostedWorkspaceRepositoryDto(8L, "other-owner/nonlocal", true)),
                hasIntegration = true,
                organizationID = ORG,
            ),
            api.repositoryCatalog(ACCOUNT, ORG),
        )

        for (body in listOf(response.replace(ORG, PIN), response.replace("\"organizationID\":\"$ORG\",", ""))) {
            mock.hostedRepositoryCatalog = body
            val result = api.repositoryCatalog(ACCOUNT, ORG)
            val failure = assertNotNull(result.failure, body)
            assertEquals("invalid_response", failure.code)
            assertEquals(HostedRepositoryCatalogDto(failure = failure), result)
        }

        val denied = "hosted_workspace_repository_access_denied"
        mock.hostedRepositoryCatalogStatus = 403
        for (body in listOf("""{"_tag":"ForbiddenError","message":"$denied"}""", "Forbidden")) {
            mock.hostedRepositoryCatalog = body
            assertEquals(HostedRepositoryCatalogDto(failure = HostedFailureDto(denied, denied)), api.repositoryCatalog(ACCOUNT, ORG))
        }

        val call = MockCliServer.PullRequestCall("GET", ORGANIZATION, "", okhttp3.Credentials.basic("kilo", mock.password))
        assertEquals(List(5) { call }, mock.hostedRepositoryCatalogCalls)
        assertEquals(List(5) { ORGANIZATION }, mock.paths.filter { it.startsWith("/kilocode/session-host/") })
    }

    @Test
    fun `Personal workspace discovery sends explicit scope and preserves cursor even after filtering a whole page`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        val legacy = Json.parseToJsonElement(mock.hostedWorkspace).jsonObject
        val org = JsonObject(legacy + ("organizationID" to JsonPrimitive(ORG)) + ("name" to JsonPrimitive("Org")))
        val personal = JsonObject(legacy + ("organizationID" to JsonNull) + ("name" to JsonPrimitive("Personal")))
        val cursor = "next/+&"
        mock.hostedWorkspaces = """{"items":[$org,$legacy,$personal],"cursor":"$cursor"}"""
        val first = api.personalWorkspaces(ACCOUNT, null)
        assertNull(first.failure)
        assertEquals("Personal", first.items.single().name)
        assertEquals(cursor, first.cursor)

        mock.hostedWorkspaces = """{"items":[$org],"cursor":"more"}"""
        val second = api.personalWorkspaces(ACCOUNT, first.cursor)
        assertEquals(HostedWorkspaceListDto(cursor = "more"), second)

        val path = "/kilocode/session-host/workspace?personal=true&limit=50&sessionLimit=50"
        val auth = okhttp3.Credentials.basic("kilo", mock.password)
        assertEquals(
            listOf(
                MockCliServer.PullRequestCall("GET", path, "", auth),
                MockCliServer.PullRequestCall("GET", "$path&cursor=next%2F%2B%26", "", auth),
            ),
            mock.hostedWorkspaceCalls,
        )
    }

    @Test
    fun `Personal workspace discovery reports an older CLI without returning any unscoped rows`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        mock.hostedWorkspaces = """{"items":[${mock.hostedWorkspace}],"cursor":"unscoped"}"""
        val result = api.personalWorkspaces(ACCOUNT, null)
        val failure = assertNotNull(result.failure)
        assertEquals("hosted_workspace_repository_unsupported", failure.code)
        assertFalse(failure.retryable)
        assertEquals(HostedWorkspaceListDto(failure = failure), result)
        assertEquals(1, mock.hostedWorkspaceCalls.size)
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
        assertTrue(mock.hostedRepositoryCatalogCalls.isEmpty())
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
        assertTrue(mock.hostedRepositoryCatalogCalls.isEmpty())
        assertTrue(mock.hostedRepositoryCalls.isEmpty())
    }

    @Test
    fun `Personal hosted RPCs reject invalid account and organization scope before dispatch`() = runBlocking(Dispatchers.Default) {
        val app = app(TestLog())
        ready(app)
        val api = KiloHostedRpcApiImpl(app)
        val request = personal()
        assertEquals(SCOPE_REQUIRED, api.repositoryCatalog("", null).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.personalWorkspaces("", null).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(request.copy(account = null)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(request.copy(organizationID = ORG)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(request.copy(additionalRepositoryIDs = listOf(1L))).failure?.code)
        assertEquals("account_mismatch", api.repositoryCatalog("other@test.com", null).failure?.code)
        assertEquals("account_mismatch", api.personalWorkspaces("other@test.com", null).failure?.code)
        assertEquals("account_mismatch", api.createWorkspace(request.copy(account = "other@test.com")).failure?.code)

        mock.profile = mock.profile.replace("\"currentOrgId\":null", "\"currentOrgId\":\"$ORG\"")
        app.refreshProfile()
        assertEquals("organization_mismatch", api.repositoryCatalog(ACCOUNT, null).failure?.code)
        assertEquals("organization_mismatch", api.personalWorkspaces(ACCOUNT, null).failure?.code)
        assertEquals("organization_mismatch", api.createWorkspace(request).failure?.code)

        mock.profileStatus = 401
        app.refreshProfile()
        assertEquals("signed_out", api.repositoryCatalog(ACCOUNT, null).failure?.code)
        assertTrue(api.personalWorkspaces(ACCOUNT, null).signedOut)
        assertEquals("signed_out", api.createWorkspace(request).failure?.code)
        assertTrue(mock.paths.none { it.startsWith("/kilocode/session-host/") })
    }

    @Test
    fun `scoped hosted RPCs discard responses after the account or organization changes`() = runBlocking(Dispatchers.Default) {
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

        mock.hostedRepositoryCatalog = """{
            "repositories":[{"id":1,"fullName":"org/private","private":true}],"hasIntegration":true,"partial":false
        }""".trimIndent()
        val list = switch(profile.replace(ACCOUNT, "other@test.com")) { api.repositoryCatalog(ACCOUNT, null) }
        assertEquals("account_mismatch", list.failure?.code)
        assertEquals(HostedRepositoryCatalogDto(failure = list.failure), list)

        val org = profile.replace("\"currentOrgId\":null", "\"currentOrgId\":\"$ORG\"")
        mock.profile = profile
        app.refreshProfile()
        val created = switch(org) { api.createWorkspace(personal()) }
        assertEquals("organization_mismatch", created.failure?.code)
        assertEquals(HostedMutationResultDto(failure = created.failure), created)

        mock.profile = profile
        app.refreshProfile()
        val personal = JsonObject(Json.parseToJsonElement(mock.hostedWorkspace).jsonObject + ("organizationID" to JsonNull))
        mock.hostedWorkspaces = """{"items":[$personal],"cursor":"stale"}"""
        val page = switch(profile.replace(ACCOUNT, "other@test.com")) { api.personalWorkspaces(ACCOUNT, null) }
        assertEquals("account_mismatch", page.failure?.code)
        assertEquals(HostedWorkspaceListDto(failure = page.failure), page)

        mock.profile = org
        app.refreshProfile()
        mock.hostedRepositoryCatalog = """{
            "organizationID":"$ORG","repositories":[{"id":1,"fullName":"org/private","private":true}],
            "hasIntegration":true,"partial":false
        }""".trimIndent()
        val changed = org.replace(ORG, PIN)
        val catalog = switch(changed) { api.repositoryCatalog(ACCOUNT, ORG) }
        assertEquals("organization_mismatch", catalog.failure?.code)
        assertEquals(HostedRepositoryCatalogDto(failure = catalog.failure), catalog)

        mock.profile = org
        app.refreshProfile()
        val rejected = switch(changed) { api.createWorkspace(primary()) }
        assertEquals("organization_mismatch", rejected.failure?.code)
        assertEquals(HostedMutationResultDto(failure = rejected.failure), rejected)
        assertEquals(listOf(PERSONAL, ORGANIZATION), mock.hostedRepositoryCatalogCalls.map { it.path })
        assertEquals(2, mock.hostedCreateCalls.size)
        assertTrue(mock.paths.none { it.startsWith("/kilocode/session-host/workspace/cloud/wrk_1") })
        assertEquals(1, mock.hostedWorkspaceCalls.size)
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
            Triple(503, """{"message":{"unexpected":"not forwarded"}}""", "unavailable" to true),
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
    fun `organization catalogs and explicit creates refuse stale signed out or incomplete scopes without dispatch`() = runBlocking(Dispatchers.Default) {
        val app = scoped()
        val api = KiloHostedRpcApiImpl(app)
        val request = HostedWorkspaceRepositoryRequestDto(ACCOUNT, ORG, "Kilo-Org/kilocode")
        val selected = selection()

        assertEquals(SCOPE_REQUIRED, api.workspaceRepositories(request.copy(organizationID = "")).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.workspaceRepositories(request.copy(page = 2)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.repositoryCatalog(ACCOUNT, "").failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(primary().copy(organizationID = null)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(selected.copy(account = null)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(selected.copy(organizationID = null)).failure?.code)
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(selected.copy(integrationID = null)).failure?.code)
        val primary = HostedRepositoryDto("github", url = "https://github.com/Kilo-Org/kilocode")
        assertEquals(SCOPE_REQUIRED, api.createWorkspace(selected.copy(repository = primary)).failure?.code)

        mock.profile = mock.profile.replace(ORG, PIN)
        app.refreshProfile()
        assertEquals("organization_mismatch", api.workspaceRepositories(request).failure?.code)
        assertEquals("organization_mismatch", api.repositoryCatalog(ACCOUNT, ORG).failure?.code)
        assertEquals("organization_mismatch", api.createWorkspace(primary()).failure?.code)
        assertEquals("organization_mismatch", api.createWorkspace(selected).failure?.code)

        mock.profile = mock.profile.replace(PIN, ORG).replace(ACCOUNT, "other@test.com")
        app.refreshProfile()
        assertEquals("account_mismatch", api.workspaceRepositories(request).failure?.code)
        assertEquals("account_mismatch", api.repositoryCatalog(ACCOUNT, ORG).failure?.code)
        assertEquals("account_mismatch", api.createWorkspace(primary()).failure?.code)
        assertEquals("account_mismatch", api.createWorkspace(selected).failure?.code)

        mock.profileStatus = 401
        app.refreshProfile()
        assertEquals("signed_out", api.workspaceRepositories(request).failure?.code)
        assertEquals("signed_out", api.repositoryCatalog(ACCOUNT, ORG).failure?.code)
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
