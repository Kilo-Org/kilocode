package ai.kilocode.backend.testing

import java.io.BufferedWriter
import java.io.OutputStreamWriter
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.ConcurrentHashMap
import kotlin.io.path.createTempDirectory

/**
 * Lightweight mock HTTP server simulating the Kilo CLI server.
 *
 * Handles REST endpoints with configurable JSON responses and provides
 * full control over the SSE `/global/event` stream. Uses raw sockets
 * so SSE connections can be held open and events pushed on demand.
 *
 * Supports restart: [start] can be called after [shutdown] to bind a new port.
 * Call [close] for final cleanup (shuts down the thread pool).
 */
class MockCliServer : AutoCloseable {

    val password = "test-password"

    // Configurable REST responses — can be changed between requests
    @Volatile var health = """{"healthy":true,"version":"1.0.0"}"""
    @Volatile var config = """{"model":"test/model"}"""
    @Volatile var workspaceConfig = """{}"""
    @Volatile var warnings = "[]"
    @Volatile var notifications = "[]"
    @Volatile var profile = """{"profile":{"email":"test@test.com","name":"Test"},"balance":null,"currentOrgId":null}"""
    @Volatile var path = """{"home":"/tmp","state":"${createTempDirectory("kilo-model-state").toAbsolutePath()}","config":"/tmp","worktree":"/tmp","directory":"/tmp"}"""
    @Volatile var profileStatus = 200
    @Volatile var profileEntered: CountDownLatch? = null
    @Volatile var profileRelease: CountDownLatch? = null
    @Volatile var transcriptionModels = """[{"id":"openai/whisper-1","name":"Whisper"}]"""
    @Volatile var transcriptionModelsStatus = 200
    @Volatile var transcription = """{"text":"transcribed prompt"}"""
    @Volatile var transcriptionStatus = 200
    @Volatile var lastTranscriptionModelsPath: String? = null
    @Volatile var lastTranscriptionPath: String? = null
    @Volatile var lastTranscriptionBody: String? = null
    @Volatile var transcriptionEntered: CountDownLatch? = null
    @Volatile var transcriptionRelease: CountDownLatch? = null
    @Volatile var configStatus = 200
    @Volatile var workspaceConfigStatus = 200
    @Volatile var configOverlayStatus = 200

    // When set, the overlay's `project` member returns this body instead of [workspaceConfig], so a
    // test can make the raw project file differ from the resolved `/config` body.
    @Volatile var configOverlayProject: String? = null
    @Volatile var warningsStatus = 200
    @Volatile var notificationsStatus = 200

    /** `GET /kilo/auth-status`; the managed projection lives in the optional `uts` member. */
    @Volatile var authStatus = """{"authenticated":false}"""
    @Volatile var authStatusStatus = 200

    // Auth / OAuth responses
    @Volatile var authorizeResponse = """{"url":"https://auth.kilo.ai/device","method":"code","instructions":"Open URL and enter code: TEST-1234"}"""
    @Volatile var authorizeStatus = 200
    @Volatile var callbackStatus = 200
    @Volatile var callbackBody = "true"

    /** Response headers for the OAuth endpoints (for example a bounded Retry-After). */
    @Volatile var authorizeHeaders: Map<String, String> = emptyMap()
    @Volatile var callbackHeaders: Map<String, String> = emptyMap()

    /** Holds the callback open like the real long poll; null = answer immediately. */
    @Volatile var callbackEntered: java.util.concurrent.CountDownLatch? = null
    @Volatile var callbackRelease: java.util.concurrent.CountDownLatch? = null
    @Volatile var callbackDelayMs = 0L

    /** Holds the global config PATCH open before it merges, for an independent probe mid-save. */
    @Volatile var patchEntered: java.util.concurrent.CountDownLatch? = null
    @Volatile var patchRelease: java.util.concurrent.CountDownLatch? = null

    /** Last exact-cancel request (`DELETE /provider/kilo/oauth?attemptID=...`) and its status. */
    @Volatile var lastCancelPath: String? = null
    @Volatile var cancelStatus = 200
    @Volatile var cancelBody = "true"
    @Volatile var cancelEntered: java.util.concurrent.CountDownLatch? = null
    @Volatile var cancelRelease: java.util.concurrent.CountDownLatch? = null

    /** Last confirmation (`POST /provider/kilo/oauth/confirm`) and its status. */
    @Volatile var lastConfirmBody: String? = null
    @Volatile var confirmStatus = 200
    @Volatile var confirmBody = "true"
    @Volatile var authRemoveStatus = 200

    /** Response body of `DELETE /auth/{id}`; `false` models a CLI that refused the removal. */
    @Volatile var authRemoveBody = "true"
    @Volatile var authRemoveEntered: java.util.concurrent.CountDownLatch? = null
    @Volatile var authRemoveRelease: java.util.concurrent.CountDownLatch? = null
    @Volatile var authPutStatus = 200
    @Volatile var disposeStatus = 200
    @Volatile var organizationSetStatus = 200
    @Volatile var organizationSetResponseBody = """{"status":"completed"}"""
    @Volatile var organizationCompleteStatus = 200
    @Volatile var organizationCompleteResponse = "true"
    @Volatile var lastOrganizationComplete: String? = null
    @Volatile var lastOrganizationCancel: String? = null
    @Volatile var lastAuthorizeBody: String? = null
    @Volatile var lastCallbackBody: String? = null
    @Volatile var lastAuthPutBody: String? = null
    @Volatile var lastAuthDeletePath: String? = null
    @Volatile var lastConfigPatchBody: String? = null
    @Volatile var lastTelemetryLevelBody: String? = null
    val telemetryPosted = CompletableDeferred<Unit>()
    @Volatile var telemetryGate: CountDownLatch? = null
    @Volatile var telemetryStatus = 200
    @Volatile var telemetryAllowed = true
    val captured = CompletableDeferred<String>()
    @Volatile var lastWorkspaceConfigPatchPath: String? = null
    @Volatile var lastWorkspaceConfigPatchBody: String? = null
    @Volatile var lastOrganizationSetBody: String? = null
    @Volatile var lastOrganizationSetPath: String? = null
    @Volatile var lastProfilePath: String? = null
    @Volatile var mcp = "[]"
    @Volatile var mcpStatus = 200
    @Volatile var mcpActionStatus = 200
    @Volatile var mcpAuthenticateResponse = """{"status":"connected"}"""
    @Volatile var mcpAuthRemoveStatus = 200
    @Volatile var mcpAuthCancelStatus = 200
    @Volatile var agentRemoveStatus = 200
    @Volatile var commandRemoveStatus = 200
    @Volatile var skillRemoveStatus = 200
    @Volatile var agentBuilderStatus = 200
    @Volatile var lastMcpActionPath: String? = null
    @Volatile var lastMcpAuthDeletePath: String? = null
    @Volatile var lastMcpAuthCancelPath: String? = null
    @Volatile var lastMcpAuthenticateBody: String? = null
    @Volatile var lastAgentRemoveBody: String? = null
    @Volatile var sessionBoard = """{"ownerSessionID":"ses_root","revision":1,"hasMore":false,"messages":[]}"""
    @Volatile var sessionBoardStatus = 200
    @Volatile var resetSessionBoardResponse = """{"ownerSessionID":"ses_root","revision":2,"hasMore":false,"messages":[]}"""
    @Volatile var resetSessionBoardStatus = 200
    @Volatile var lastSessionBoardPath: String? = null
    @Volatile var lastResetSessionBoardPath: String? = null
    @Volatile var lastResetSessionBoardBody: String? = null
    @Volatile var backgroundJobs = "[]"
    @Volatile var backgroundJobsStatus = 200
    @Volatile var backgroundJobCancelResult = "true"
    @Volatile var backgroundJobCancelStatus = 200
    @Volatile var backgroundJobPromoteResult = "true"
    @Volatile var retentionStatus = """{"policy":{"enabled":false,"maxAgeDays":30},"last":null,"progress":null}"""
    @Volatile var retentionRun = retentionStatus
    @Volatile var retentionStatusCode = 200
    @Volatile var retentionRunStatus = 200
    @Volatile var lastRetentionRunBody: String? = null
    @Volatile var backgroundJobPromoteStatus = 200
    @Volatile var lastBackgroundJobsPath: String? = null
    @Volatile var lastBackgroundJobCancelPath: String? = null
    @Volatile var lastBackgroundJobPromotePath: String? = null
    val backgroundJobsRequests = java.util.concurrent.CopyOnWriteArrayList<String>()
    @Volatile var lastCommandRemoveBody: String? = null
    @Volatile var lastSkillRemoveBody: String? = null
    @Volatile var lastAgentBuilderPath: String? = null
    @Volatile var lastAgentBuilderBody: String? = null
    @Volatile var lastAgentBuilderMethod: String? = null
    @Volatile var marketplaceList = """{"items":[],"installed":{"project":{},"global":{}}}"""
    @Volatile var marketplaceListStatus = 200
    @Volatile var marketplaceInstallResult = """{"success":true,"slug":"test"}"""
    @Volatile var marketplaceInstallStatus = 200
    @Volatile var marketplaceRemoveResult = """{"success":true,"slug":"test"}"""
    @Volatile var marketplaceRemoveStatus = 200
    @Volatile var lastMarketplaceListPath: String? = null
    @Volatile var lastMarketplaceInstallBody: String? = null
    @Volatile var lastMarketplaceRemoveBody: String? = null

    // Project-scoped REST responses
    @Volatile var providers = """{"all":[],"default":{},"connected":[],"failed":[]}"""
    @Volatile var providerAuth = "{}"
    @Volatile var providersAfterAuthPut: String? = null
    @Volatile var agents = "[]"
    @Volatile var commands = "[]"
    @Volatile var commandFiles = "[]"
    @Volatile var skills = "[]"
    @Volatile var providersStatus = 200
    @Volatile var providerAuthStatus = 200
    @Volatile var agentsStatus = 200
    @Volatile var commandsStatus = 200
    @Volatile var commandFilesStatus = 200
    @Volatile var skillsStatus = 200

    // File search responses
    @Volatile var findFiles = "[]"
    @Volatile var findDirectories = "[]"
    @Volatile var findFileStatus = 200
    val findFilePaths = CopyOnWriteArrayList<String>()

    // Hosted Session Host responses
    @Volatile var hostedProviders = """{"providers":[]}"""
    @Volatile var hostedWorkspaces = """{"items":[],"cursor":null}"""
    @Volatile var hostedWorkspace = """{"id":{"providerID":"cloud","workspaceID":"wrk_1"},"name":"Cloud Workspace","repository":{"provider":"github","url":"https://github.com/Kilo-Org/kilocode","branch":"main"},"deletionState":"active","created":1.0,"updated":2.0,"lastActivity":3.0,"sessions":[]}"""
    @Volatile var hostedWorkspaceStatus = """{"id":{"providerID":"cloud","workspaceID":"wrk_1"},"deletionState":"active","compute":{"status":"active","detailCode":"sandbox_ready","observedAt":1.0,"estimatedSleepAt":null},"activity":{"activeSessionCount":1,"hasActiveTurn":false},"wakeOnInput":{"available":true,"blockedReason":null},"billing":{"payer":null,"sku":null,"blocked":false,"enforcementRequested":false,"intervalStartedAt":null,"rate":{"rateCentsPerSecond":"0","estimatedHourlyMicrodollars":1000000}},"observedAt":1.0,"deletion":{"started":false,"completed":false,"startedAt":null,"phase":"not_started","sessionCount":0,"runtimeLocationCount":0,"completedRuntimeLocationCount":0,"remainingRuntimeLocationCount":0}}"""
    @Volatile var hostedProfiles = """{"personalProfiles":[{"id":"00000000-0000-4000-8000-000000000001","name":"Default","description":null,"ownerType":"user","isPersonalDefault":true,"isOrganizationDefault":false}],"organizationProfiles":[{"id":"00000000-0000-4000-8000-000000000002","name":"Org","description":null,"ownerType":"organization","isPersonalDefault":false,"isOrganizationDefault":true}],"personalDefaultProfileID":"00000000-0000-4000-8000-000000000001","organizationDefaultProfileID":"00000000-0000-4000-8000-000000000002","effectiveDefaultProfileID":"00000000-0000-4000-8000-000000000001"}"""
    @Volatile var hostedProfileDefault = """{"success":true}"""
    @Volatile var hostedRepositories = "{}"
    @Volatile var hostedRepositoriesStatus = 200
    val hostedRepositoryCalls = CopyOnWriteArrayList<PullRequestCall>()
    @Volatile var hostedEnvironments = "{}"
    @Volatile var hostedEnvironmentsStatus = 200
    @Volatile var beforeHostedEnvironmentResponse: (() -> Unit)? = null
    val hostedEnvironmentCalls = CopyOnWriteArrayList<PullRequestCall>()
    @Volatile var hostedCreate = """{"workspace":{"providerID":"cloud","workspaceID":"wrk_1"},"session":{"providerID":"cloud","sessionID":"ses_cloud"},"messageID":"msg_create","replayed":false}"""
    @Volatile var hostedCreateStatus: Int? = null
    val hostedCreateCalls = CopyOnWriteArrayList<PullRequestCall>()
    val hostedCreateBodies: List<String> get() = hostedCreateCalls.map { it.body }
    @Volatile var beforeHostedResponse: (() -> Unit)? = null
    @Volatile var hostedStart = """{"workspace":{"providerID":"cloud","workspaceID":"wrk_1"},"session":{"providerID":"cloud","sessionID":"ses_cloud_2"},"messageID":"msg_start","replayed":false}"""
    @Volatile var hostedDelete = """{"workspace":{"providerID":"cloud","workspaceID":"wrk_1"},"success":true}"""
    @Volatile var hostedManagementStatus = 200
    @Volatile var hostedPullRequest = """{"id":{"providerID":"cloud","workspaceID":"wrk_1"},"state":"no_pr","pullRequest":null}"""
    @Volatile var hostedPullRequestStatus = 200
    @Volatile var hostedPullRequestHandler: ((Socket, BufferedWriter) -> Unit)? = null
    data class PullRequestCall(val method: String, val path: String, val body: String, val authorization: String?)
    val hostedPullRequestCalls = CopyOnWriteArrayList<PullRequestCall>()
    @Volatile var hostedDiff = "{}"
    @Volatile var hostedDiffStatus = 200
    @Volatile var hostedDiffHandler: ((Socket, BufferedWriter) -> Unit)? = null
    val hostedDiffCalls = CopyOnWriteArrayList<PullRequestCall>()
    @Volatile var lastHostedCreateBody: String? = null
    @Volatile var lastHostedStartBody: String? = null
    @Volatile var lastHostedDeletePath: String? = null
    @Volatile var lastHostedProfilesPath: String? = null
    @Volatile var lastHostedProfileDefaultPath: String? = null
    @Volatile var lastHostedProfileDefaultBody: String? = null
    @Volatile var hostedAttach = """{"attachmentID":"wrk_att_test","session":{"providerID":"cloud","sessionID":"ses_cloud"},"expiresAt":${System.currentTimeMillis() + 600_000}}"""
    @Volatile var hostedAttachStatus = 200
    val hostedAttachStatuses = ConcurrentLinkedQueue<Int>()
    val hostedAttachments = ConcurrentHashMap<String, String>()
    val hostedStreamStatus = ConcurrentHashMap<String, Int>()
    @Volatile var statusGate: CountDownLatch? = null
    @Volatile var hostedMessages = "[]"
    val hostedMessageStatuses = ConcurrentLinkedQueue<Int>()
    @Volatile var hostedPromptStatus = 200
    @Volatile var hostedPromptResponse = "true"
    @Volatile var lastHostedWorkspacePath: String? = null
    @Volatile var lastHostedAttachPath: String? = null
    @Volatile var lastHostedMessagePath: String? = null
    @Volatile var lastHostedPromptPath: String? = null
    @Volatile var lastHostedPromptBody: String? = null
    @Volatile var lastHostedCommandPath: String? = null
    @Volatile var lastHostedCommandBody: String? = null
    @Volatile var lastHostedDetachPath: String? = null

    // Session REST responses
    @Volatile var sessions = "[]"
    @Volatile var recentSessions = "[]"
    @Volatile var recentGate: CountDownLatch? = null
    @Volatile var sessionCreate = """{"id":"ses_test","slug":"test","projectID":"prj_test","directory":"/test","title":"New Session","version":"1.0.0","time":{"created":1000,"updated":1000}}"""
    @Volatile var sessionFork = """{"id":"ses_forked","slug":"forked","projectID":"prj_test","directory":"/worktree","title":"Forked Session","version":"1.0.0","time":{"created":1000,"updated":1000}}"""
    @Volatile var sessionForkStatus = 200
    @Volatile var lastForkPath: String? = null
    @Volatile var lastForkBody: String? = null
    @Volatile var sessionShare = """{"id":"ses_test","slug":"test","projectID":"prj_test","directory":"/test","title":"New Session","version":"1.0.0","time":{"created":1000,"updated":1000},"share":{"url":"https://app.kilo.ai/s/tok"}}"""
    @Volatile var sessionUnshare = """{"id":"ses_test","slug":"test","projectID":"prj_test","directory":"/test","title":"New Session","version":"1.0.0","time":{"created":1000,"updated":1000}}"""
    @Volatile var sessionShareStatus = 200
    @Volatile var lastSharePath: String? = null
    @Volatile var lastShareMethod: String? = null
    @Volatile var sessionStatuses = "{}"
    @Volatile var sessionDiff = "[]"
    @Volatile var lastSessionDiffPath: String? = null
    @Volatile var summarizeResponse = "true"
    @Volatile var sessionsStatus = 200
    @Volatile var recentSessionsStatus = 200
    @Volatile var moveSessionStatus = 200
    val moveSessionBodies = CopyOnWriteArrayList<String>()
    @Volatile var sessionCreateStatus = 200
    @Volatile var sessionGetStatus = 200
    @Volatile var sessionDeleteStatus = 200
    @Volatile var sessionVisibility = """{"status":"visible"}"""
    @Volatile var sessionVisibilityStatus = 200
    @Volatile var lastVisibilityPath: String? = null
    @Volatile var cloudVisibility = """{"status":"unavailable"}"""
    @Volatile var lastCloudVisibilityPath: String? = null
    @Volatile var sessionStatusesStatus = 200
    @Volatile var cloudSessions = """{"cliSessions":[],"nextCursor":null}"""
    @Volatile var cloudSessionImport = """{"id":"ses_imported","slug":"imported","projectID":"prj_test","directory":"/test","title":"Imported Session","version":"1.0.0","time":{"created":1000,"updated":1000}}"""
    @Volatile var cloudSessionsStatus = 200
    @Volatile var cloudSessionImportStatus = 200
    @Volatile var lastCloudSessionsPath: String? = null
    @Volatile var lastCloudSessionImportPath: String? = null
    @Volatile var lastCloudSessionImportBody: String? = null
    @Volatile var summarizeStatus = 200
    @Volatile var revertStatus = 200
    @Volatile var messageDeleteStatus = 200
    @Volatile var messageDeleteResponse = "true"
    @Volatile var unrevertStatus = 200
    @Volatile var lastSummarizePath: String? = null
    @Volatile var lastSummarizeBody: String? = null
    @Volatile var lastRevertPath: String? = null
    @Volatile var lastRevertBody: String? = null
    @Volatile var lastMessageDeletePath: String? = null
    @Volatile var lastUnrevertPath: String? = null
    @Volatile var lastUnrevertBody: String? = null
    @Volatile var promptStatus = 200
    @Volatile var promptResponse = "true"
    @Volatile var lastPromptPath: String? = null
    @Volatile var lastPromptBody: String? = null
    @Volatile var enhanced = """{"text":"Enhanced prompt"}"""
    @Volatile var enhanceStatus = 200
    @Volatile var lastEnhancePath: String? = null
    @Volatile var lastEnhanceBody: String? = null
    @Volatile var sessionRenameStatus = 200
    @Volatile var sessionRenameResponse = """{"id":"ses_test","slug":"test","projectID":"prj_test","directory":"/test","title":"Renamed","version":"1.0.0","time":{"created":1000,"updated":2000}}"""
    @Volatile var lastSessionRenamePath: String? = null
    @Volatile var lastSessionRenameBody: String? = null
    @Volatile var lastSessionRenameMethod: String? = null
    @Volatile var pendingPermissions = "[]"
    @Volatile var pendingPermissionsStatus = 200
    val pendingPermissionsStatuses = ConcurrentLinkedQueue<Int>()
    @Volatile var pendingQuestions = "[]"
    @Volatile var pendingQuestionsStatus = 200
    val pendingQuestionsStatuses = ConcurrentLinkedQueue<Int>()
    @Volatile var permissionReplyStatus = 200
    @Volatile var permissionRulesStatus = 200
    @Volatile var permissionAccepted = true
    @Volatile var policy = """{"status":"personal"}"""
    @Volatile var policyStatus = 200
    @Volatile var policyEntered: CountDownLatch? = null
    @Volatile var policyRelease: CountDownLatch? = null
    @Volatile var questionReplyStatus = 200
    @Volatile var questionRejectStatus = 200
    @Volatile var lastPermissionReplyPath: String? = null
    @Volatile var lastPermissionReplyBody: String? = null
    @Volatile var lastPermissionRulesPath: String? = null
    @Volatile var lastPermissionRulesBody: String? = null
    @Volatile var lastQuestionReplyPath: String? = null
    @Volatile var lastQuestionReplyBody: String? = null
    @Volatile var lastQuestionRejectPath: String? = null
    @Volatile var lastQuestionRejectBody: String? = null
    @Volatile var instanceReloadStatus = 200
    @Volatile var lastInstanceReloadPath: String? = null

    /** Configurable delay for all endpoint responses (ms). 0 = no delay. */
    @Volatile var responseDelay: Long = 0

    /** Optional gate for REST responses; SSE stays unblocked so the app can enter Loading. */
    @Volatile var responseGate: CountDownLatch? = null

    /** Optional gate for `POST /global/dispose`, so a stalled CLI can be modelled. */
    @Volatile var disposeGate: CountDownLatch? = null

    /** Optional gate for config warnings only. */
    @Volatile var warningsGate: CountDownLatch? = null

    /** Holds `/experimental/capabilities` so a test can simulate a hung optional probe. */
    @Volatile var capabilitiesGate: CountDownLatch? = null
    @Volatile var healthGate: CountDownLatch? = null

    /** Request counts by bare path (e.g. "/session" or "/global/config"). Thread-safe. */
    private val counts = ConcurrentHashMap<String, AtomicInteger>()
    private val requests = Object()

    /** Every request path, including its query string, in arrival order. */
    val paths = CopyOnWriteArrayList<String>()
    private val streams = Object()
    private val sse = AtomicInteger(0)
    private class Feed(val socket: Socket, val writer: BufferedWriter) {
        val latch = CountDownLatch(1)
    }
    private val feeds = ConcurrentHashMap<String, Feed>()
    private val openings = ConcurrentHashMap<String, AtomicInteger>()
    private val closings = ConcurrentHashMap<String, AtomicInteger>()

    fun awaitFeed(path: String, target: Int = 1, timeout: Long = 5_000): Boolean {
        val end = System.currentTimeMillis() + timeout
        synchronized(streams) {
            while ((openings[path]?.get() ?: 0) < target) {
                val wait = end - System.currentTimeMillis()
                if (wait <= 0) return false
                streams.wait(wait)
            }
            return true
        }
    }

    /** Number of times the SSE feed for [path] opened, so a test can spot a re-open. */
    fun feedCount(path: String): Int = openings[path]?.get() ?: 0

    /** Number of times the client closed the SSE feed for [path]. */
    fun feedClosedCount(path: String): Int = closings[path]?.get() ?: 0

    /** Waits until the client has closed the SSE feed for [path] [target] times. */
    fun awaitFeedClosed(path: String, target: Int = 1, timeout: Long = 5_000): Boolean {
        val end = System.currentTimeMillis() + timeout
        synchronized(streams) {
            while (feedClosedCount(path) < target) {
                val wait = end - System.currentTimeMillis()
                if (wait <= 0) return false
                streams.wait(wait)
            }
            return true
        }
    }

    fun pushFeed(path: String, data: String, type: String? = null) {
        val feed = checkNotNull(feeds[path]) { "No SSE feed for $path" }
        synchronized(feed.writer) {
            if (type != null) feed.writer.write("event: $type\n")
            feed.writer.write("data: $data\n\n")
            feed.writer.flush()
        }
    }

    fun closeFeed(path: String) {
        feeds.remove(path)?.let {
            it.socket.close()
            it.latch.countDown()
        }
    }

    val sseConnectionCount: Int
        get() = sse.get()

    /** Return the number of requests received for [path] (bare, no query). */
    fun requestCount(path: String): Int = counts[path]?.get() ?: 0

    fun awaitRequestCount(path: String, target: Int, timeout: Long = 5_000): Boolean {
        val end = System.currentTimeMillis() + timeout
        synchronized(requests) {
            while (requestCount(path) < target) {
                val wait = end - System.currentTimeMillis()
                if (wait <= 0) return false
                requests.wait(wait)
            }
            return true
        }
    }

    fun awaitSseConnections(target: Int, timeout: Long = 5_000): Boolean {
        val end = System.currentTimeMillis() + timeout
        synchronized(streams) {
            while (sse.get() < target) {
                val wait = end - System.currentTimeMillis()
                if (wait <= 0) return false
                streams.wait(wait)
            }
            return true
        }
    }

    @Volatile var lastExperimentalSessionPath: String? = null
    @Volatile var lastCapabilitiesPath: String? = null
    @Volatile var capabilities = """{"backgroundSubagents":true}"""
    @Volatile var capabilitiesStatus = 200

    /** Reset all request counters. */
    fun resetCounts() { counts.clear() }

    private val executor = Executors.newThreadPerTaskExecutor(
        Thread.ofVirtual().name("mock-cli-", 0).factory(),
    )
    private val closed = AtomicBoolean(false)

    private var server: ServerSocket? = null
    private val connections = ConcurrentLinkedQueue<Socket>()
    private var port = 0

    // SSE stream control — reset on each start()
    @Volatile private var sseWriter: BufferedWriter? = null
    private var sseLatch = CountDownLatch(1)
    private var sseConnected = CountDownLatch(1)

    /** Start (or restart) the mock server. Returns the port. */
    fun start(): Int {
        // Clean up any previous instance
        shutdownServer()

        val latch = CountDownLatch(1)
        sseLatch = latch
        sseConnected = CountDownLatch(1)
        sseWriter = null

        // A wildcard ephemeral port on macOS can overlap a service bound to 127.0.0.1.
        val srv = ServerSocket(0, 0, InetAddress.getByName("127.0.0.1"))
        server = srv
        port = srv.localPort
        val ready = CountDownLatch(1)
        executor.submit { acceptLoop(srv, ready) }
        // LLM note: tests connect immediately after start(), so publish accept-loop readiness instead of racing CI scheduling.
        check(ready.await(5, TimeUnit.SECONDS)) { "Mock CLI accept loop did not start" }
        return port
    }

    /** Stop the server socket and SSE without killing the thread pool. */
    fun shutdown() {
        shutdownServer()
    }

    /** Wait until an SSE client has connected (up to [timeout] ms). */
    fun awaitSseConnection(timeout: Long = 30_000): Boolean =
        sseConnected.await(timeout, TimeUnit.MILLISECONDS)

    /** Push an SSE event to the connected client. */
    fun pushEvent(type: String, data: String) {
        val w = sseWriter ?: return
        synchronized(w) {
            w.write("event: $type\n")
            w.write("data: $data\n")
            w.write("\n")
            w.flush()
        }
    }

    /** Close the SSE stream to simulate a server-side disconnect. */
    fun closeSse() {
        val w = sseWriter
        sseWriter = null
        runCatching { w?.close() }
        sseLatch.countDown()
    }

    /** Final cleanup — shuts down the thread pool. Not restartable after this. */
    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        shutdownServer()
        try {
            executor.shutdownNow()
            check(executor.awaitTermination(5, TimeUnit.SECONDS)) { "Mock CLI executor did not terminate" }
        } finally {
            // A socket accepted while shutting down may have missed the sweep above. Its client
            // (no read timeout) would block forever and keep the test scope from completing.
            drain()
        }
    }

    private fun shutdownServer() {
        feeds.values.forEach { it.latch.countDown() }
        feeds.clear()
        sseLatch.countDown()
        val w = sseWriter
        sseWriter = null
        runCatching { w?.close() }
        // Stop accepting before the sweep so no socket is added after it.
        runCatching { server?.close() }
        server = null
        drain()
    }

    private fun drain() {
        while (true) {
            val socket = connections.poll() ?: return
            runCatching { socket.close() }
        }
    }

    private fun acceptLoop(srv: ServerSocket, ready: CountDownLatch) {
        ready.countDown()
        while (!closed.get() && !srv.isClosed) {
            try {
                val socket = srv.accept()
                connections.add(socket)
                // Accepted right before shutdown: the sweep may already have run.
                if (srv.isClosed) {
                    runCatching { socket.close() }
                    break
                }
                try {
                    executor.submit { handle(socket) }
                } catch (_: RejectedExecutionException) {
                    runCatching { socket.close() }
                    break
                }
            } catch (_: SocketException) {
                break
            }
        }
    }

    private fun handle(socket: Socket) {
        try {
            val input = socket.getInputStream().bufferedReader()
            val line = input.readLine() ?: return
            val parts = line.split(" ")
            if (parts.size < 2) return
            val method = parts[0]
            val path = parts[1]

            var len = 0
            var authorization: String? = null
            while (true) {
                val header = input.readLine()
                if (header.isNullOrBlank()) break
                val parts = header.split(":", limit = 2)
                if (parts.size == 2 && parts[0].equals("Content-Length", ignoreCase = true)) {
                    len = parts[1].trim().toIntOrNull() ?: 0
                }
                if (parts.size == 2 && parts[0].equals("Authorization", ignoreCase = true)) {
                    authorization = parts[1].trim()
                }
            }
            val body = if (len > 0) CharArray(len).also { input.read(it, 0, len) }.concatToString() else ""

            val output = BufferedWriter(OutputStreamWriter(socket.getOutputStream()))
            val bare = path.substringBefore("?")
            paths.add(path)
            val latch = sseLatch

            // Track request counts
            counts.computeIfAbsent(bare) { AtomicInteger(0) }.incrementAndGet()
            synchronized(requests) { requests.notifyAll() }

            // Optional delay for race condition testing
            val delay = responseDelay
            if (delay > 0) Thread.sleep(delay)
            if (bare !in setOf("/global/event", "/event", "/cloud-agent/event")) responseGate?.await()
            if (bare.startsWith("/config/warnings")) warningsGate?.await()
            if (bare == "/experimental/capabilities") capabilitiesGate?.await()
            if (bare == "/global/health") healthGate?.await()

            when {
                path == "/global/health" -> respond(output, 200, health)
                bare == "/global/config" && method == "GET" -> respond(output, configStatus, config)
                bare == "/global/config" && method == "PATCH" -> {
                    lastConfigPatchBody = body
                    patchEntered?.countDown()
                    patchRelease?.await()
                    config = mergeConfig(config, body)
                    respond(output, configStatus, config)
                }
                bare == "/telemetry/capture" && method == "POST" -> {
                    captured.complete(body)
                    respond(output, 200, "true")
                }
                bare == "/telemetry/level" && telemetryStatus != 200 -> respond(output, telemetryStatus, "{}")
                bare == "/telemetry/level" && method == "GET" -> {
                    val prefs = JSON.parseToJsonElement(config).jsonObject["experimental"] as? JsonObject
                    val enabled = telemetryAllowed && prefs?.get("openTelemetry") != JsonPrimitive(false)
                    respond(output, 200, """{"enabled":$enabled}""")
                }
                bare == "/telemetry/level" && method == "POST" -> {
                    lastTelemetryLevelBody = body
                    telemetryPosted.complete(Unit)
                    telemetryGate?.await()
                    val enabled = JSON.parseToJsonElement(body).jsonObject.getValue("enabled")
                    config = mergeConfig(config, """{"experimental":{"openTelemetry":$enabled}}""")
                    respond(output, 200, """{"enabled":${telemetryAllowed && enabled == JsonPrimitive(true)}}""")
                }
                bare == "/global/dispose" && method == "POST" -> {
                    disposeGate?.await()
                    respond(output, disposeStatus, "true")
                }
                path.startsWith("/config/warnings") -> respond(output, warningsStatus, warnings)
                bare == "/config/overlay" && method == "GET" -> {
                    // Reports each config file's raw content so a caller can tell a project-scope
                    // setting from one inherited from the global file. A non-200 answer has no body.
                    if (configOverlayStatus == 200) {
                        val project = configOverlayProject ?: workspaceConfig
                        respond(output, configOverlayStatus, """{"scope":"project","global":$config,"project":$project}""")
                    } else {
                        respond(output, configOverlayStatus, "")
                    }
                }
                bare == "/config/overlay" && method == "PATCH" -> {
                    if (body.contains("\"scope\":\"global\"")) {
                        lastConfigPatchBody = body
                    } else {
                        lastWorkspaceConfigPatchPath = path
                        lastWorkspaceConfigPatchBody = body
                    }
                    respond(output, workspaceConfigStatus, "{}")
                }
                bare == "/config" && method == "PATCH" -> {
                    lastWorkspaceConfigPatchPath = path
                    lastWorkspaceConfigPatchBody = body
                    workspaceConfig = mergeConfig(workspaceConfig, body)
                    respond(output, workspaceConfigStatus, workspaceConfig)
                }
                bare == "/config" -> respond(output, workspaceConfigStatus, workspaceConfig)
                path.startsWith("/kilo/notifications") -> respond(output, notificationsStatus, notifications)
                bare == "/kilo/auth-status" && method == "GET" -> respond(output, authStatusStatus, authStatus)
                path.startsWith("/kilo/profile") && method == "GET" -> {
                    lastProfilePath = path
                    val status = profileStatus
                    // Mirror the real CLI: organizations and the selected organization are
                    // only present on the policy-scoped profile.
                    val body = if (status == 401) """{"message":"Unauthorized"}"""
                        else if (path.contains("scope=policy")) profile
                        else personalProfile(profile)
                    profileRelease?.let { release ->
                        profileEntered?.countDown()
                        release.await()
                    }
                    respond(output, status, body)
                }
                bare == "/kilo/models/transcriptions" && method == "GET" -> {
                    lastTranscriptionModelsPath = path
                    respond(output, transcriptionModelsStatus, transcriptionModels)
                }
                bare == "/kilo/audio/transcriptions" && method == "POST" -> {
                    lastTranscriptionPath = path
                    lastTranscriptionBody = body
                    transcriptionEntered?.countDown()
                    transcriptionRelease?.await(10, TimeUnit.SECONDS)
                    respond(output, transcriptionStatus, transcription)
                }
                path.matches(Regex("/provider/[^/]+/oauth/authorize.*")) && method == "POST" -> {
                    lastAuthorizeBody = body
                    respond(output, authorizeStatus, authorizeResponse, authorizeHeaders)
                }
                path.matches(Regex("/provider/[^/]+/oauth/callback.*")) && method == "POST" -> {
                    lastCallbackBody = body
                    val status = callbackStatus
                    val reply = callbackBody
                    val headers = callbackHeaders
                    callbackEntered?.countDown()
                    callbackRelease?.await(60, TimeUnit.SECONDS)
                    if (callbackDelayMs > 0) Thread.sleep(callbackDelayMs)
                    respond(output, status, reply, headers)
                }
                bare == "/provider/kilo/oauth" && method == "DELETE" -> {
                    lastCancelPath = path
                    cancelEntered?.countDown()
                    cancelRelease?.await()
                    respond(output, cancelStatus, cancelBody)
                }
                bare == "/provider/kilo/oauth/confirm" && method == "POST" -> {
                    lastConfirmBody = body
                    respond(output, confirmStatus, confirmBody)
                }
                bare.matches(Regex("/auth/[^/]+")) && method == "DELETE" -> {
                    lastAuthDeletePath = bare
                    authRemoveEntered?.countDown()
                    authRemoveRelease?.await()
                    respond(output, authRemoveStatus, authRemoveBody)
                }
                bare.matches(Regex("/auth/[^/]+")) && method == "PUT" -> {
                    lastAuthPutBody = body
                    providersAfterAuthPut?.let { providers = it }
                    respond(output, authPutStatus, "true")
                }
                bare == "/kilo/organization/start" && method == "POST" -> {
                    lastOrganizationSetPath = path
                    lastOrganizationSetBody = body
                    // Mirror the real CLI: a scopeless organization switch is refused in managed mode.
                    if (!path.contains("scope=policy")) {
                        respond(output, 403, """{"error":"not_available_in_this_mode"}""")
                    } else {
                        respond(output, organizationSetStatus, organizationSetResponseBody)
                    }
                }
                path == "/kilo/organization/complete?scope=policy" && method == "POST" -> {
                    lastOrganizationComplete = body
                    respond(output, organizationCompleteStatus, organizationCompleteResponse)
                }
                bare == "/kilo/organization" && method == "DELETE" -> {
                    lastOrganizationCancel = path
                    cancelEntered?.countDown()
                    cancelRelease?.await()
                    respond(output, cancelStatus, cancelBody)
                }
                path == "/global/event" -> handleSse(output, latch)
                bare in setOf("/event", "/cloud-agent/event") -> {
                    val status = hostedStreamStatus[path] ?: 200
                    if (status != 200) respond(output, status, """{"error":"attachment unavailable"}""")
                    else handleFeed(path, socket, output)
                }
                bare == "/path" -> respond(output, 200, this.path)
                bare == "/provider" -> respond(output, providersStatus, providers)
                bare == "/provider/auth" -> respond(output, providerAuthStatus, providerAuth)
                bare == "/agent" -> respond(output, agentsStatus, agents)
                bare == "/agent-builder" || bare.startsWith("/agent-builder/") -> {
                    lastAgentBuilderPath = path
                    lastAgentBuilderBody = body
                    lastAgentBuilderMethod = method
                    respond(output, agentBuilderStatus, """{"id":"test","scope":"project","path":"/tmp/test.md","markdown":"---\n---\n"}""")
                }
                bare == "/kilocode/agent/remove" && method == "POST" -> {
                    lastAgentRemoveBody = body
                    respond(output, agentRemoveStatus, if (agentRemoveStatus == 200) "true" else """{"error":"Agent not found"}""")
                }
                bare == "/kilocode/command/files" -> respond(output, commandFilesStatus, commandFiles)
                bare == "/kilocode/command/remove" && method == "POST" -> {
                    lastCommandRemoveBody = body
                    respond(output, commandRemoveStatus, if (commandRemoveStatus == 200) "true" else """{"error":"Command not found"}""")
                }
                bare == "/kilocode/skill/remove" && method == "POST" -> {
                    lastSkillRemoveBody = body
                    respond(output, skillRemoveStatus, if (skillRemoveStatus == 200) "true" else """{"error":"Skill not found"}""")
                }
                bare == "/kilocode/marketplace" && method == "GET" -> {
                    lastMarketplaceListPath = path
                    respond(output, marketplaceListStatus, marketplaceList)
                }
                bare == "/kilocode/marketplace/install" && method == "POST" -> {
                    lastMarketplaceInstallBody = body
                    respond(output, marketplaceInstallStatus, marketplaceInstallResult)
                }
                bare == "/kilocode/marketplace/remove" && method == "POST" -> {
                    lastMarketplaceRemoveBody = body
                    respond(output, marketplaceRemoveStatus, marketplaceRemoveResult)
                }
                bare.matches(Regex("/kilocode/session/ses_[^/]+/board")) && method == "GET" -> {
                    lastSessionBoardPath = path
                    respond(output, sessionBoardStatus, sessionBoard)
                }
                bare.matches(Regex("/kilocode/session/ses_[^/]+/board/reset")) && method == "POST" -> {
                    lastResetSessionBoardPath = path
                    lastResetSessionBoardBody = body
                    respond(output, resetSessionBoardStatus, resetSessionBoardResponse)
                }
                bare == "/kilocode/background-jobs" && method == "GET" -> {
                    lastBackgroundJobsPath = path
                    backgroundJobsRequests.add(path)
                    respond(output, backgroundJobsStatus, backgroundJobs)
                }
                bare.matches(Regex("/kilocode/background-jobs/[^/]+/cancel")) && method == "POST" -> {
                    lastBackgroundJobCancelPath = path
                    respond(output, backgroundJobCancelStatus, backgroundJobCancelResult)
                }
                bare.matches(Regex("/kilocode/background-jobs/[^/]+/promote")) && method == "POST" -> {
                    lastBackgroundJobPromotePath = path
                    respond(output, backgroundJobPromoteStatus, backgroundJobPromoteResult)
                }
                bare == "/kilocode/retention" && method == "GET" ->
                    respond(output, retentionStatusCode, retentionStatus)
                bare == "/kilocode/retention/run" && method == "POST" -> {
                    lastRetentionRunBody = body
                    respond(output, retentionRunStatus, retentionRun)
                }
                bare == "/instance/reload" && method == "POST" -> {
                    lastInstanceReloadPath = path
                    respond(output, instanceReloadStatus, "true")
                }
                bare == "/command" -> respond(output, commandsStatus, commands)
                bare == "/skill" -> respond(output, skillsStatus, skills)
                bare == "/find/file" -> {
                    findFilePaths.add(path)
                    val body = if (path.contains("type=directory")) findDirectories else findFiles
                    respond(output, findFileStatus, body)
                }
                bare == "/mcp" -> respond(output, mcpStatus, mcp)
                bare.matches(Regex("/mcp/[^/]+/(connect|disconnect)")) && method == "POST" -> {
                    lastMcpActionPath = path
                    respond(output, mcpActionStatus, "true")
                }
                bare.matches(Regex("/mcp/[^/]+/auth/authenticate")) && method == "POST" -> {
                    lastMcpActionPath = path
                    lastMcpAuthenticateBody = body
                    respond(output, mcpActionStatus, mcpAuthenticateResponse)
                }
                bare.matches(Regex("/mcp/[^/]+/auth/cancel")) && method == "POST" -> {
                    lastMcpAuthCancelPath = bare
                    respond(output, mcpAuthCancelStatus, """{"success":true}""")
                }
                bare.matches(Regex("/mcp/[^/]+/auth")) && method == "DELETE" -> {
                    lastMcpAuthDeletePath = bare
                    respond(output, mcpAuthRemoveStatus, "true")
                }
                bare == "/experimental/session" -> {
                    lastExperimentalSessionPath = path
                    recentGate?.await()
                    respond(output, recentSessionsStatus, recentSessions)
                }
                bare == "/experimental/control-plane/move-session" && method == "POST" -> {
                    moveSessionBodies.add(body)
                    respond(output, moveSessionStatus, "")
                }
                bare == "/experimental/capabilities" -> {
                    lastCapabilitiesPath = path
                    respond(output, capabilitiesStatus, capabilities)
                }
                bare == "/kilo/cloud-sessions" -> {
                    lastCloudSessionsPath = path
                    respond(output, cloudSessionsStatus, cloudSessions)
                }
                bare == "/kilo/cloud/session/import" && method == "POST" -> {
                    lastCloudSessionImportPath = path
                    lastCloudSessionImportBody = body
                    respond(output, cloudSessionImportStatus, cloudSessionImport)
                }
                bare == "/kilocode/session-host/provider" -> respond(output, 200, hostedProviders)
                bare.matches(Regex("/kilocode/session-host/workspace/[^/]+/[^/]+/(changes(/refresh|/file)?|pull-request-diff(/file)?)")) -> {
                    hostedDiffCalls.add(PullRequestCall(method, path, body, authorization))
                    val handler = hostedDiffHandler
                    if (handler != null) handler(socket, output) else respond(output, hostedDiffStatus, hostedDiff)
                }
                bare.matches(Regex("/kilocode/session-host/workspace/[^/]+/[^/]+/pull-request(/refresh)?")) -> {
                    hostedPullRequestCalls.add(PullRequestCall(method, path, body, authorization))
                    val handler = hostedPullRequestHandler
                    if (handler != null) handler(socket, output) else respond(output, hostedPullRequestStatus, hostedPullRequest)
                }
                bare == "/kilocode/session-host/workspace/profiles" && method == "GET" -> {
                    lastHostedProfilesPath = path
                    respond(output, hostedManagementStatus, hostedProfiles)
                }
                bare == "/kilocode/session-host/workspace/repositories" && method == "GET" -> {
                    hostedRepositoryCalls.add(PullRequestCall(method, path, body, authorization))
                    respond(output, hostedRepositoriesStatus, hostedRepositories)
                }
                bare == "/kilocode/session-host/workspace/environments" && method == "GET" -> {
                    hostedEnvironmentCalls.add(PullRequestCall(method, path, body, authorization))
                    beforeHostedEnvironmentResponse?.invoke()
                    respond(output, hostedEnvironmentsStatus, hostedEnvironments)
                }
                bare == "/kilocode/session-host/workspace/profiles/personal-default" && method == "POST" -> {
                    lastHostedProfileDefaultPath = path
                    lastHostedProfileDefaultBody = body
                    respond(output, hostedManagementStatus, hostedProfileDefault)
                }
                bare == "/kilocode/session-host/workspace" && method == "POST" -> {
                    lastHostedCreateBody = body
                    hostedCreateCalls.add(PullRequestCall(method, path, body, authorization))
                    beforeHostedResponse?.invoke()
                    respond(output, hostedCreateStatus ?: hostedManagementStatus, hostedCreate)
                }
                bare.matches(Regex("/kilocode/session-host/workspace/[^/]+/[^/]+/session")) && method == "POST" -> {
                    lastHostedStartBody = body
                    respond(output, hostedManagementStatus, hostedStart)
                }
                bare.matches(Regex("/kilocode/session-host/workspace/[^/]+/[^/]+")) && method == "DELETE" -> {
                    lastHostedDeletePath = path
                    respond(output, hostedManagementStatus, hostedDelete)
                }
                bare == "/kilocode/session-host/workspace" -> {
                    lastHostedWorkspacePath = path
                    respond(output, 200, hostedWorkspaces)
                }
                bare.matches(Regex("/kilocode/session-host/workspace/[^/]+/[^/]+/status")) -> {
                    lastHostedWorkspacePath = path
                    respond(output, 200, hostedWorkspaceStatus)
                }
                bare.matches(Regex("/kilocode/session-host/workspace/[^/]+/[^/]+")) -> {
                    lastHostedWorkspacePath = path
                    respond(output, 200, hostedWorkspace)
                }
                bare.matches(Regex("/kilocode/session-host/session/[^/]+/[^/]+/attach")) && method == "POST" -> {
                    lastHostedAttachPath = path
                    respond(output, hostedAttachStatuses.poll() ?: hostedAttachStatus, hostedAttachments[bare] ?: hostedAttach)
                }
                bare.matches(Regex("/kilocode/session-host/attachment/[^/]+")) && method == "DELETE" -> {
                    lastHostedDetachPath = bare
                    respond(output, 200, "true")
                }
                bare == "/session/ses_cloud/message" && method == "GET" -> {
                    lastHostedMessagePath = path
                    respond(output, hostedMessageStatuses.poll() ?: sessionGetStatus, hostedMessages)
                }
                bare == "/session/ses_cloud/prompt_async" && method == "POST" -> {
                    lastHostedPromptPath = path
                    lastHostedPromptBody = body
                    respond(output, hostedPromptStatus, hostedPromptResponse)
                }
                bare == "/session/ses_cloud/command" && method == "POST" -> {
                    lastHostedCommandPath = path
                    lastHostedCommandBody = body
                    respond(output, 200, "true")
                }
                bare == "/session/ses_cloud/abort" && method == "POST" -> respond(output, 200, "true")
                bare == "/session/status" -> {
                    statusGate?.await()
                    respond(output, sessionStatusesStatus, sessionStatuses)
                }
                bare == "/permission/policy" && method == "GET" -> {
                    val response = policy
                    val code = policyStatus
                    val entered = policyEntered
                    val gate = policyRelease
                    entered?.countDown()
                    gate?.await()
                    respond(output, code, response)
                }
                bare == "/permission" && method == "GET" ->
                    respond(output, pendingPermissionsStatuses.poll() ?: pendingPermissionsStatus, pendingPermissions)
                bare == "/question" && method == "GET" ->
                    respond(output, pendingQuestionsStatuses.poll() ?: pendingQuestionsStatus, pendingQuestions)
                bare.matches(Regex("/permission/[^/]+/reply")) && method == "POST" -> {
                    lastPermissionReplyPath = path
                    lastPermissionReplyBody = body
                    respond(output, permissionReplyStatus, if (permissionReplyStatus in 200..299) permissionAccepted.toString() else """{"error":"refused"}""")
                }
                bare.matches(Regex("/permission/[^/]+/always-rules")) && method == "POST" -> {
                    lastPermissionRulesPath = path
                    lastPermissionRulesBody = body
                    respond(output, permissionRulesStatus, if (permissionRulesStatus in 200..299) permissionAccepted.toString() else """{"error":"refused"}""")
                }
                bare.matches(Regex("/question/[^/]+/reply")) && method == "POST" -> {
                    lastQuestionReplyPath = path
                    lastQuestionReplyBody = body
                    respond(output, questionReplyStatus, if (questionReplyStatus in 200..299) "true" else """{"error":"refused"}""")
                }
                bare.matches(Regex("/question/[^/]+/reject")) && method == "POST" -> {
                    lastQuestionRejectPath = path
                    lastQuestionRejectBody = body
                    respond(output, questionRejectStatus, if (questionRejectStatus in 200..299) "true" else """{"error":"refused"}""")
                }
                bare == "/session" && method == "GET" -> respond(output, sessionsStatus, sessions)
                bare == "/session" && method == "POST" -> respond(output, sessionCreateStatus, sessionCreate)
                bare.matches(Regex("/session/ses_[^/]+")) && method == "GET" ->
                    respond(output, sessionGetStatus, sessionCreate)
                bare.matches(Regex("/session/ses_[^/]+/visibility")) && method == "GET" -> {
                    lastVisibilityPath = path
                    respond(output, sessionVisibilityStatus, sessionVisibility)
                }
                bare.matches(Regex("/kilocode/session-visibility/cloud/[^/]+")) && method == "GET" -> {
                    lastCloudVisibilityPath = path
                    respond(output, 200, cloudVisibility)
                }
                bare.matches(Regex("/session/ses_[^/]+")) && method == "DELETE" ->
                    respond(output, sessionDeleteStatus, "true")
                bare.matches(Regex("/session/ses_[^/]+")) && method == "PATCH" -> {
                    lastSessionRenamePath = path
                    lastSessionRenameBody = body
                    lastSessionRenameMethod = method
                    respond(output, sessionRenameStatus, sessionRenameResponse)
                }
                bare.matches(Regex("/session/ses_[^/]+/fork")) && method == "POST" -> {
                    lastForkPath = path
                    lastForkBody = body
                    respond(output, sessionForkStatus, sessionFork)
                }
                bare.matches(Regex("/session/ses_[^/]+/share")) && (method == "POST" || method == "DELETE") -> {
                    lastSharePath = path
                    lastShareMethod = method
                    respond(output, sessionShareStatus, if (method == "POST") sessionShare else sessionUnshare)
                }
                bare.matches(Regex("/session/ses_[^/]+/diff")) && method == "GET" -> {
                    lastSessionDiffPath = path
                    respond(output, 200, sessionDiff)
                }
                bare.matches(Regex("/session/ses_[^/]+/summarize")) && method == "POST" -> {
                    lastSummarizePath = path
                    lastSummarizeBody = body
                    respond(output, summarizeStatus, summarizeResponse)
                }
                bare.matches(Regex("/session/ses_[^/]+/revert")) && method == "POST" -> {
                    lastRevertPath = path
                    lastRevertBody = body
                    respond(output, revertStatus, sessionCreate)
                }
                bare.matches(Regex("/session/ses_[^/]+/message/[^/]+")) && method == "DELETE" -> {
                    lastMessageDeletePath = path
                    respond(output, messageDeleteStatus, messageDeleteResponse)
                }
                bare.matches(Regex("/session/ses_[^/]+/unrevert")) && method == "POST" -> {
                    lastUnrevertPath = path
                    lastUnrevertBody = body
                    respond(output, unrevertStatus, sessionCreate)
                }
                bare.matches(Regex("/session/ses_[^/]+/prompt_async")) && method == "POST" -> {
                    lastPromptPath = path
                    lastPromptBody = body
                    respond(output, promptStatus, promptResponse)
                }
                bare == "/enhance-prompt" && method == "POST" -> {
                    lastEnhancePath = path
                    lastEnhanceBody = body
                    respond(output, enhanceStatus, enhanced)
                }
                else -> respond(output, 404, """{"error":"Not found"}""")
            }
        } catch (_: SocketException) {
            // Client disconnected
        } catch (_: Exception) {
            // Ignore errors in test mock
        }
    }

    private fun respond(
        writer: BufferedWriter,
        status: Int,
        body: String,
        headers: Map<String, String> = emptyMap(),
    ) {
        val phrase = when (status) {
            200 -> "OK"
            401 -> "Unauthorized"
            404 -> "Not Found"
            409 -> "Conflict"
            500 -> "Internal Server Error"
            else -> "Error"
        }
        val bytes = body.toByteArray(Charsets.UTF_8)
        writer.write("HTTP/1.1 $status $phrase\r\n")
        writer.write("Content-Type: application/json\r\n")
        headers.forEach { (name, value) -> writer.write("$name: $value\r\n") }
        writer.write("Content-Length: ${bytes.size}\r\n")
        writer.write("Connection: close\r\n")
        writer.write("\r\n")
        writer.write(body)
        writer.flush()
    }

    private fun personalProfile(raw: String): String {
        val root = runCatching { JSON.parseToJsonElement(raw).jsonObject.toMutableMap() }.getOrNull() ?: return raw
        val inner = (root["profile"] as? JsonObject)?.toMutableMap()
        if (inner != null) {
            inner.remove("organizations")
            root["profile"] = JsonObject(inner)
        }
        if ("currentOrgId" in root) root["currentOrgId"] = JsonNull
        return JsonObject(root).toString()
    }

    private fun mergeConfig(raw: String, patch: String): String {
        val base = runCatching { JSON.parseToJsonElement(raw).jsonObject.toMutableMap() }.getOrNull()
            ?: mutableMapOf()
        val next = runCatching { JSON.parseToJsonElement(patch).jsonObject }.getOrNull() ?: return raw
        for ((key, value) in next) {
            if (value is JsonNull) {
                base.remove(key)
                continue
            }
            base[key] = merge(base[key], value)
        }
        return JsonObject(base).toString()
    }

    private fun merge(base: JsonElement?, patch: JsonElement): JsonElement {
        if (base !is JsonObject || patch !is JsonObject) return patch
        val out = base.toMutableMap()
        for ((key, value) in patch) {
            if (value is JsonNull) {
                out.remove(key)
                continue
            }
            out[key] = merge(out[key], value)
        }
        return JsonObject(out)
    }

    private fun handleSse(writer: BufferedWriter, latch: CountDownLatch) {
        writer.write("HTTP/1.1 200 OK\r\n")
        writer.write("Content-Type: text/event-stream\r\n")
        writer.write("Cache-Control: no-cache\r\n")
        writer.write("Connection: keep-alive\r\n")
        writer.write("\r\n")
        writer.flush()
        sseWriter = writer
        sse.incrementAndGet()
        synchronized(streams) { streams.notifyAll() }
        sseConnected.countDown()
        // Block until SSE is closed or server shuts down
        latch.await()
    }

    private fun handleFeed(path: String, socket: Socket, writer: BufferedWriter) {
        writer.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: keep-alive\r\n\r\n")
        writer.flush()
        val feed = Feed(socket, writer)
        feeds[path] = feed
        openings.computeIfAbsent(path) { AtomicInteger() }.incrementAndGet()
        synchronized(streams) { streams.notifyAll() }
        // Client cancellation must release passive discovery streams without a test-side close.
        socket.getInputStream().read()
        feeds.remove(path, feed)
        closings.computeIfAbsent(path) { AtomicInteger() }.incrementAndGet()
        synchronized(streams) { streams.notifyAll() }
        feed.latch.countDown()
    }

    private companion object {
        val JSON = Json { ignoreUnknownKeys = true }
    }
}
