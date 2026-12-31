package ai.kilocode.backend.app

import ai.kilocode.backend.app.KiloAppState
import ai.kilocode.backend.app.KiloBackendAppService
import ai.kilocode.backend.cli.CliServer
import ai.kilocode.backend.cli.CliDownload
import ai.kilocode.backend.rpc.KiloAppRpcApiImpl
import ai.kilocode.backend.rpc.appStateDto
import ai.kilocode.backend.testing.FakeCliServer
import ai.kilocode.backend.testing.MockCliServer
import ai.kilocode.backend.testing.TestLog
import ai.kilocode.rpc.dto.AgentConfigPatchDto
import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.CompactionPatchDto
import ai.kilocode.rpc.dto.ConfigPatchDto
import ai.kilocode.rpc.dto.HostedIDs
import ai.kilocode.rpc.dto.HostedWorkspaceRefDto
import ai.kilocode.rpc.dto.ManagedAccountWire
import ai.kilocode.rpc.dto.RetentionPatchDto
import ai.kilocode.rpc.dto.SessionActivityKindDto
import ai.kilocode.rpc.dto.WatcherPatchDto
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.assertContains

class KiloBackendAppServiceTest {

    private val mock = MockCliServer()
    private val log = TestLog()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @AfterTest
    fun tearDown() {
        scope.cancel()
        mock.close()
    }

    private fun create(loadTimeoutMs: Long = 30_000L): KiloBackendAppService =
        KiloBackendAppService.create(scope, FakeCliServer(mock), log, loadTimeoutMs)

    private suspend fun ready(svc: KiloBackendAppService): KiloAppState.Ready {
        val state = assertNotNull(
            withTimeoutOrNull(35_000) {
                svc.appState.first {
                    it is KiloAppState.Ready || it is KiloAppState.Error || it is KiloAppState.MigrationRequired
                }
            },
            "App startup timed out in ${svc.appState.value}; logs=${log.messages}",
        )
        return assertIs<KiloAppState.Ready>(state, "App startup failed in $state; logs=${log.messages}")
    }

    private class StallingServer(private val mock: MockCliServer) : CliServer {
        override var forceExtract = false
        private val starts = AtomicInteger()
        private var srv: ServerSocket? = null

        val count: Int get() = starts.get()

        override fun process(): Process? = null

        override suspend fun init(onProgress: (CliDownload) -> Unit, onResolved: () -> Unit): CliServer.State {
            onResolved()
            if (starts.getAndIncrement() == 0) {
                val socket = ServerSocket(0)
                srv = socket
                return CliServer.State.Ready(socket.localPort, mock.password)
            }
            return CliServer.State.Ready(mock.start(), mock.password)
        }

        override fun exited(proc: Process) {}

        override fun stop() {
            srv?.close()
            srv = null
            mock.shutdown()
        }

        override fun dispose() {
            stop()
            mock.close()
        }
    }

    @Test
    fun `full lifecycle reaches Ready`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        val ready = svc.appState.value as KiloAppState.Ready
        assertNotNull(ready.data.config)
        assertNotNull(ready.data.notifications)
    }

    @Test
    fun `ready reports the background subagent capability`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        // The probe runs off the load's critical path, so Ready starts with it off and flips once
        // the answer lands.
        withTimeout(10_000) { svc.capabilities.first { it } }
        assertNotNull(mock.lastCapabilitiesPath)
    }

    @Test
    fun `background subagent capability is false when the CLI reports it off`() = runBlocking {
        mock.capabilities = """{"backgroundSubagents":false}"""
        val svc = create()
        svc.connect()

        ready(svc)
        awaitCapabilityProbe()

        assertFalse(svc.capabilities.value)
    }

    @Test
    fun `a hung capability probe still reaches Ready`() = runBlocking {
        // The probe's client call is blocking, so it cannot live inside the load's coroutineScope:
        // structured concurrency would wait on the socket and time the whole load out.
        val gate = java.util.concurrent.CountDownLatch(1)
        mock.capabilitiesGate = gate
        val svc = create()
        try {
            svc.connect()

            ready(svc)

            assertFalse(svc.capabilities.value)
        } finally {
            gate.countDown()
        }
    }

    @Test
    fun `unreadable capability leaves it off without failing the load`() = runBlocking {
        // An older CLI has no /experimental/capabilities route at all; that must not block Ready.
        mock.capabilitiesStatus = 404
        val svc = create()
        svc.connect()

        ready(svc)
        awaitCapabilityProbe()

        assertFalse(svc.capabilities.value)
    }

    private suspend fun awaitCapabilityProbe() {
        withTimeout(10_000) {
            while (mock.lastCapabilitiesPath == null) delay(20)
        }
    }

    @Test
    fun `download progress maps to app state before ready`() = runBlocking {
        val resolved = CompletableDeferred<Unit>()
        val signal = CompletableDeferred<Unit>()
        val server = object : CliServer {
            override var forceExtract = false
            override fun process(): Process? = null
            override suspend fun init(onProgress: (CliDownload) -> Unit, onResolved: () -> Unit): CliServer.State {
                onProgress(CliDownload(37, "1.2.3", "darwin-arm64"))
                resolved.await()
                onResolved()
                signal.await()
                return CliServer.State.Ready(mock.start(), mock.password)
            }
            override fun exited(proc: Process) {}
            override fun stop() {}
            override fun dispose() {}
        }
        val svc = KiloBackendAppService.create(scope, server, log)
        val job = scope.launch { svc.connect() }

        val downloading = withTimeout(5_000) {
            svc.appState.first { it is KiloAppState.Downloading }
        }
        assertEquals(KiloAppState.Downloading(37, "1.2.3", "darwin-arm64"), downloading)
        val dto = appStateDto(downloading)
        assertEquals(37, dto.downloadPercent)
        assertEquals("1.2.3", dto.downloadVersion)
        assertEquals("darwin-arm64", dto.downloadPlatform)

        resolved.complete(Unit)
        withTimeout(5_000) {
            svc.appState.first { it == KiloAppState.Connecting }
        }

        signal.complete(Unit)
        ready(svc)
        job.join()
    }

    @Test
    fun `shutdown for unload clears runtime and disposes server once`() = runBlocking {
        val server = FakeCliServer(mock)
        val svc = KiloBackendAppService.create(scope, server, log)
        svc.connect()

        ready(svc)

        svc.shutdownForUnload()
        svc.shutdownForUnload()
        svc.dispose()

        assertEquals(KiloAppState.Disconnected, svc.appState.value)
        assertNull(svc.profile)
        assertNull(svc.config)
        assertTrue(svc.notifications.isEmpty())
        assertEquals(1, server.disposeCount)
    }

    @Test
    fun `shutdown for app close fast-closes server once without blocking dispose`() {
        val server = FakeCliServer(mock)
        val svc = KiloBackendAppService.create(scope, server, log)

        svc.shutdownForAppClose()
        svc.shutdownForAppClose()
        svc.dispose()

        assertEquals(KiloAppState.Disconnected, svc.appState.value)
        // App close uses the non-blocking fast path, not the confirming dispose path.
        assertEquals(1, server.closeCount)
        assertEquals(0, server.disposeCount)
    }

    @Test
    fun `config is loaded`() = runBlocking {
        mock.config = """{"model":"claude-4","username":"testuser"}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertNotNull(svc.config)
        assertEquals("claude-4", svc.config!!.model)
    }

    @Test
    fun `update config patches model selections and reloads`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)

        val state = svc.updateConfig(ConfigPatchDto(
            values = linkedMapOf(
                "model" to "openai/gpt-5",
                "small_model" to "openai/gpt-5-mini",
                "subagent_model" to "anthropic/claude",
                "subagent_variant" to "high",
            ),
            agents = linkedMapOf("code" to AgentConfigPatchDto(model = "google/gemini", variant = "fast")),
        ))

        assertEquals(
            "{\"model\":\"openai/gpt-5\",\"small_model\":\"openai/gpt-5-mini\",\"subagent_model\":\"anthropic/claude\",\"subagent_variant\":\"high\",\"agent\":{\"code\":{\"model\":\"google/gemini\",\"variant\":\"fast\"}}}",
            mock.lastConfigPatchBody,
        )
        val cfg = appStateDto(state).config
        assertEquals("openai/gpt-5", cfg?.model)
        assertEquals("openai/gpt-5-mini", cfg?.smallModel)
        assertEquals("anthropic/claude", cfg?.subagentModel)
        assertEquals("high", cfg?.subagentVariant)
        assertEquals("google/gemini", cfg?.agent?.get("code")?.model)
        assertEquals("fast", svc.config?.agent?.get("code")?.variant)
    }

    @Test
    fun `update config patches context settings and reloads`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)

        val state = svc.updateConfig(ConfigPatchDto(
            watcher = WatcherPatchDto(ignore = listOf("**/dist/**", "tmp/**")),
            compaction = CompactionPatchDto(auto = false, threshold_percent = 75.5, prune = false),
        ))

        assertEquals(
            "{\"watcher\":{\"ignore\":[\"**/dist/**\",\"tmp/**\"]},\"compaction\":{\"auto\":false,\"threshold_percent\":75.5,\"prune\":false}}",
            mock.lastConfigPatchBody,
        )
        val cfg = appStateDto(state).config
        assertEquals(listOf("**/dist/**", "tmp/**"), cfg?.watcher?.ignore)
        assertEquals(false, cfg?.compaction?.auto)
        assertEquals(75.5, cfg?.compaction?.threshold_percent)
        assertEquals(false, svc.config?.compaction?.prune)
    }

    @Test
    fun `update config patches shared_agent_board and reloads`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)

        val state = svc.updateConfig(ConfigPatchDto(
            shared_agent_board = true,
        ))

        assertEquals(
            "{\"shared_agent_board\":true}",
            mock.lastConfigPatchBody,
        )
        val cfg = appStateDto(state).config
        assertEquals(true, cfg?.shared_agent_board)
        assertEquals(true, svc.config?.shared_agent_board)
    }

    @Test
    fun `update config publishes the saved config when the managed probe moved the projection`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)

        mock.authStatus = """{"authenticated":false,"legacyAccount":true,"uts":{"state":"failed","reason":"cancelled"}}"""
        mock.patchEntered = CountDownLatch(1)
        mock.patchRelease = CountDownLatch(1)

        val saved = async(Dispatchers.IO) { svc.updateConfig(ConfigPatchDto(snapshot = false)) }
        assertTrue(mock.patchEntered!!.await(5, TimeUnit.SECONDS), "the config patch reached the CLI")
        // The independent managed probe lands between the config read and its publish.
        svc.refreshManagedAccount()
        assertEquals("failed", svc.managedAccount?.state)
        mock.patchRelease!!.countDown()
        val state = saved.await()

        assertEquals(false, appStateDto(state).config?.snapshot, "the saved config is published")
        assertEquals("failed", appStateDto(state).managedAccount?.state, "the probe's projection is kept")
        assertEquals(false, svc.config?.snapshot)
    }

    @Test
    fun `update config patches snapshot and reloads`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)

        val state = svc.updateConfig(ConfigPatchDto(snapshot = false))

        assertEquals("{\"snapshot\":false}", mock.lastConfigPatchBody)
        val cfg = appStateDto(state).config
        assertEquals(false, cfg?.snapshot)
        assertEquals(false, svc.config?.snapshot)
    }

    @Test
    fun `startup reads the telemetry opt-out from the config file`() = runBlocking {
        mock.config = """{"experimental":{"openTelemetry":false}}"""
        val svc = create()
        svc.connect()

        withTimeout(5_000) {
            svc.appState.first { it is KiloAppState.Ready && it.data.config.telemetry == false }
        }

        assertEquals(false, svc.config?.telemetry)
    }

    @Test
    fun `older CLI still reaches ready with telemetry settings unavailable`() = runBlocking {
        mock.telemetryStatus = 404
        val svc = create()
        svc.connect()

        ready(svc)
        assertTrue(mock.awaitRequestCount("/telemetry/level", 1))
        assertEquals(null, svc.config?.telemetry)
        assertEquals(null, mock.lastTelemetryLevelBody)
    }

    @Test
    fun `effective level stays off after saving and refreshing an opt-in under a host opt-out`() = runBlocking {
        mock.telemetryAllowed = false
        mock.config = """{"model":"initial","experimental":{"openTelemetry":true}}"""
        val svc = create()
        svc.connect()
        withTimeout(5_000) {
            svc.appState.first { it is KiloAppState.Ready && it.data.config.telemetry == false }
        }

        val state = svc.setTelemetryLevel(true)
        assertEquals("""{"enabled":true}""", mock.lastTelemetryLevelBody)
        assertEquals(false, appStateDto(state).config?.telemetry)
        mock.awaitSseConnection()
        mock.config = """{"model":"updated","experimental":{"openTelemetry":true}}"""
        mock.pushEvent("global.config.updated", """{"type":"global.config.updated"}""")
        val refreshed = withTimeout(5_000) {
            svc.appState.first { it is KiloAppState.Ready && it.data.config.model == "updated" }
        }
        assertEquals(false, appStateDto(refreshed).config?.telemetry)
    }

    @Test
    fun `failed policy refresh rejects an unsaved telemetry opt-out and keeps collection off`() = runBlocking {
        mock.config = """{"experimental":{"openTelemetry":true}}"""
        val svc = create()
        svc.connect()
        withTimeout(5_000) {
            svc.appState.first { it is KiloAppState.Ready && it.data.config.telemetry == true }
        }

        mock.policyStatus = 503
        val failure = assertFailsWith<LoadFailure> { svc.setTelemetryLevel(false) }
        assertEquals("telemetry", failure.error.resource)
        assertEquals("unavailable", failure.error.detail)
        assertNull(mock.lastTelemetryLevelBody)
        assertFalse(ready(svc).data.policy.telemetry)
        assertEquals(false, svc.config?.telemetry)

        mock.policyStatus = 200
        svc.retry()
        assertEquals(true, svc.config?.telemetry)
        svc.setTelemetryLevel(false)
        assertEquals("""{"enabled":false}""", mock.lastTelemetryLevelBody)
        assertEquals(false, svc.config?.telemetry)
    }

    @Test
    fun `core telemetry save updates state even when config reads fail`() = runBlocking {
        mock.config = """{"model":"initial","experimental":{"openTelemetry":true}}"""
        val svc = create()
        svc.connect()
        ready(svc)
        mock.configStatus = 500
        val reads = mock.requestCount("/global/config")

        val state = svc.setTelemetryLevel(false)

        assertEquals("""{"enabled":false}""", mock.lastTelemetryLevelBody)
        assertEquals(false, appStateDto(state).config?.telemetry)
        assertEquals(false, svc.config?.telemetry)
        assertEquals("initial", svc.config?.model)
        assertEquals(reads, mock.requestCount("/global/config"))
    }

    @Test
    fun `telemetry save preserves config refreshed while the write was in flight`() = runBlocking {
        mock.config = """{"model":"initial","experimental":{"openTelemetry":true}}"""
        val svc = create()
        svc.connect()
        withTimeout(5_000) {
            svc.appState.first { it is KiloAppState.Ready && it.data.config.telemetry == true }
        }
        assertTrue(mock.awaitSseConnection())
        val gate = CountDownLatch(1)
        mock.telemetryGate = gate
        val save = async { svc.setTelemetryLevel(false) }

        try {
            withTimeout(5_000) { mock.telemetryPosted.await() }
            mock.config = """{"model":"updated","experimental":{"openTelemetry":true}}"""
            mock.pushEvent("global.config.updated", """{"type":"global.config.updated"}""")
            withTimeout(5_000) {
                svc.appState.first { it is KiloAppState.Ready && it.data.config.model == "updated" }
            }
        } finally {
            gate.countDown()
        }

        val cfg = appStateDto(save.await()).config
        assertEquals("updated", cfg?.model)
        assertEquals(false, cfg?.telemetry)
    }

    @Test
    fun `update config patches retention and reloads`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)

        val state = svc.updateConfig(ConfigPatchDto(
            retention = RetentionPatchDto(enabled = true, maxAgeDays = 30),
        ))

        assertEquals("{\"retention\":{\"enabled\":true,\"maxAgeDays\":30}}", mock.lastConfigPatchBody)
        val retention = appStateDto(state).config?.retention
        assertEquals(true, retention?.enabled)
        assertEquals(30, retention?.maxAgeDays)
    }

    @Test
    fun `retention status and forced run map generated responses`() = runBlocking {
        mock.retentionStatus = """
            {"policy":{"enabled":true,"maxAgeDays":45},"last":{"at":1000,"scanned":8,"deleted":3,"skippedActive":2,"failed":1,"durationMs":250},"progress":{"phase":"scanning","total":4,"processed":1,"deleted":0,"failed":0,"skippedActive":2}}
        """.trimIndent()
        mock.retentionRun = """
            {"policy":{"enabled":true,"maxAgeDays":45},"last":{"at":2000,"scanned":8,"deleted":4,"skippedActive":2,"failed":0,"durationMs":300},"progress":null}
        """.trimIndent()
        val svc = create()
        svc.connect()
        ready(svc)

        val status = svc.retention.status()
        val run = svc.retention.run(true)

        assertEquals(45, status.policy.maxAgeDays)
        assertEquals("scanning", status.progress?.phase)
        assertEquals(2, status.progress?.skippedActive)
        assertEquals(4, run.last?.deleted)
        assertEquals(300, run.last?.durationMs)
        assertEquals("{\"force\":true}", mock.lastRetentionRunBody)
    }

    @Test
    fun `ready dto maps model config`() = runBlocking {
        mock.config = """{"model":"openai/gpt","agent":{"plan":{"model":"anthropic/claude","variant":"high"}}}"""
        val svc = create()
        svc.connect()

        ready(svc)

        val dto = appStateDto(svc.appState.value)
        assertEquals("openai/gpt", dto.config?.model)
        assertEquals("anthropic/claude", dto.config?.agent?.get("plan")?.model)
        assertEquals("high", dto.config?.agent?.get("plan")?.variant)
    }

    @Test
    fun `mcp config is populated end to end`() = runBlocking {
        mock.config = """{"mcp":{"sample":{"type":"local","command":["node","s.js"]},"remote":{"type":"remote","url":"https://mcp.example.test"}}}"""
        val svc = create()
        svc.connect()

        ready(svc)

        val dto = appStateDto(svc.appState.value)
        assertEquals(listOf("node", "s.js"), dto.config?.mcp?.get("sample")?.command)
        assertEquals("https://mcp.example.test", dto.config?.mcp?.get("remote")?.url)
        assertEquals(listOf("node", "s.js"), svc.config?.mcp?.get("sample")?.command)
    }

    @Test
    fun `agent config is populated end to end`() = runBlocking {
        mock.config = """{"agent":{"build":{"model":"openai/gpt","mode":"subagent","permission":{"edit":"ask"}}}}"""
        val svc = create()
        svc.connect()

        ready(svc)

        val dto = appStateDto(svc.appState.value)
        assertEquals("openai/gpt", dto.config?.agent?.get("build")?.model)
        assertEquals("subagent", dto.config?.agent?.get("build")?.mode)
        assertNotNull(dto.config?.agent?.get("build")?.permission?.get("edit"))
    }

    @Test
    fun `disabled mcp config is populated end to end`() = runBlocking {
        mock.config = """{"mcp":{"sample":{"enabled":false}}}"""
        val svc = create()
        svc.connect()

        ready(svc)

        val mcp = appStateDto(svc.appState.value).config?.mcp?.get("sample")
        assertNotNull(mcp)
        assertNull(mcp.type)
        assertEquals(false, mcp.enabled)
    }

    @Test
    fun `malformed config body still reaches Ready`() = runBlocking {
        mock.config = "garbage"
        val svc = create()
        svc.connect()

        ready(svc)

        assertNull(svc.config?.model)
        assertTrue(svc.config?.mcp?.isEmpty() == true)
    }

    @Test
    fun `retry does not restart or refetch config when app is Ready`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        val before = mock.requestCount("/global/config")
        svc.retry()
        delay(500)

        assertEquals(before, mock.requestCount("/global/config"))
        assertFalse(log.messages.any { it.contains("retry: restarted connection") })
    }

    @Test
    fun `profile is loaded when available`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertNotNull(svc.profile)
        assertEquals("alice@test.com", svc.profile!!.profile.email)
    }

    @Test
    fun `profile ignores unconsumed client context union`() = runBlocking {
        mock.profile = """{
            "profile":{"email":"alice@test.com","name":"Alice","organizations":[],"hasPersonalAccount":true},
            "balance":null,
            "kiloPass":null,
            "currentOrgId":null,
            "accountVersion":"version-alice",
            "clientContext":{
                "status":"available",
                "organizations":[{"id":"org_1","managed":true}],
                "hasPersonalAccount":true,
                "lockedOrganizationId":null
            }
        }"""
        mock.authStatus = """{"authenticated":true,"uts":{"state":"signed_in","version":"version-alice"}}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertEquals("alice@test.com", svc.profile?.profile?.email)
        assertEquals("version-alice", svc.profile?.accountVersion)
    }

    @Test
    fun `organization challenge uses the exact pending attempt before publishing the fresh profile`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com"},"currentOrgId":"org_1"}"""
        val svc = create()
        svc.connect()
        ready(svc)
        mock.organizationSetResponseBody = """{"status":"pending","attemptID":"attempt_2","kind":"device",
            "url":"https://example.test/device","completeUrl":"https://example.test/confirm","code":"SAFE"}"""
        mock.profile = """{"profile":{"email":"alice@test.com"},"currentOrgId":"org_2"}"""
        mock.policy = """{"status":"active","organization":"org_2","revision":0,"unrestricted":false}"""
        val result = svc.setOrganization("org_2", device = true) { challenge ->
            assertEquals("org_1", svc.profile?.currentOrgId)
            assertEquals("https://example.test/confirm", challenge.verificationUrl)
            assertEquals("SAFE", challenge.code)
            assertEquals("attempt_2", challenge.attemptID)
            assertNull(mock.lastOrganizationComplete)
        }
        assertEquals("""{"organizationId":"org_2","flow":"device"}""", mock.lastOrganizationSetBody)
        assertEquals("""{"attemptID":"attempt_2"}""", mock.lastOrganizationComplete)
        assertEquals("org_2", result?.currentOrgId)
        withTimeout(5_000) { svc.appState.first { it is KiloAppState.Ready && it.data.policy.organization == "org_2" } }
        assertEquals(0L, appStateDto(svc.appState.value).policy.revision)
    }

    @Test
    fun `stale policy refresh from previous organization context is discarded`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com"},"currentOrgId":"org_1"}"""
        mock.policy = """{"status":"active","organization":"org_1","revision":1,"unrestricted":false}"""
        val svc = create()
        svc.connect()
        ready(svc)
        withTimeout(5_000) {
            svc.appState.first { it is KiloAppState.Ready && it.data.policy.organization == "org_1" }
        }

        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        mock.policyEntered = entered
        mock.policyRelease = release
        val stale = async(Dispatchers.IO) { svc.refreshPolicy() }
        val seen = mutableListOf<Pair<String, Long?>>()
        var watch: Job? = null
        try {
            assertTrue(entered.await(5, TimeUnit.SECONDS), "the pre-switch policy refresh never reached the server")
            mock.profile = """{"profile":{"email":"alice@test.com"},"currentOrgId":"org_2"}"""
            mock.policy = """{"status":"active","organization":"org_2","revision":2,"unrestricted":false}"""
            mock.policyEntered = null
            mock.policyRelease = null
            svc.setOrganization("org_2")
            watch = launch(Dispatchers.Default, start = CoroutineStart.UNDISPATCHED) {
                svc.appState.collect { state ->
                    if (state is KiloAppState.Ready) {
                        synchronized(seen) { seen.add(state.data.policy.organization.orEmpty() to state.data.policy.revision) }
                    }
                }
            }
            val baseline = synchronized(seen) { seen.size }
            release.countDown()
            withTimeout(5_000) {
                svc.appState.first { it is KiloAppState.Ready && it.data.policy.organization == "org_2" }
            }
            delay(100)
            val publishedStale = synchronized(seen) {
                seen.drop(baseline).any { it.first == "org_1" && it.second == 1L }
            }
            assertFalse(publishedStale, "the stale org_1 policy revision was published after the organization switch")
        } finally {
            mock.policyEntered = null
            mock.policyRelease = null
            release.countDown()
            watch?.cancel()
        }
        stale.await()
        val state = assertIs<KiloAppState.Ready>(svc.appState.value)
        assertEquals("org_2", state.data.policy.organization)
        assertEquals(2L, state.data.policy.revision)
    }

    @Test
    fun `declined and cancelled organization challenges preserve the confirmed account`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com"},"currentOrgId":"org_1"}"""
        val svc = create()
        svc.connect()
        ready(svc)
        val before = mock.requestCount("/kilo/profile")
        mock.organizationSetResponseBody = """{"status":"pending","attemptID":"opaque/1","kind":"browser","url":"https://example.test/confirm"}"""
        mock.organizationCompleteStatus = 409
        for (reason in listOf("denied", "cancelled")) {
            mock.organizationCompleteResponse = """{"error":"$reason"}"""
            val failure = assertFailsWith<LoadFailure> {
                svc.setOrganization("org_2") { challenge ->
                    assertNull(challenge.code)
                    if (reason == "cancelled") assertTrue(svc.cancelOrganization(requireNotNull(challenge.attemptID)))
                }
            }
            assertEquals(reason, failure.error.detail)
            assertEquals("org_1", svc.profile?.currentOrgId)
        }
        assertEquals("/kilo/organization?scope=policy&attemptID=opaque%2F1", mock.lastOrganizationCancel)
        assertEquals(before, mock.requestCount("/kilo/profile"))
    }

    @Test
    fun `cancelling a consent flow cannot hang on an unresponsive organization delete`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)
        mock.organizationSetResponseBody = """{"status":"pending","attemptID":"exact/1","kind":"browser","url":"https://example.test/confirm"}"""
        val gate = CountDownLatch(1)
        mock.cancelRelease = gate
        val started = CompletableDeferred<Unit>()
        val switch = launch(Dispatchers.Default) {
            svc.setOrganization("org") {
                started.complete(Unit)
                kotlinx.coroutines.awaitCancellation()
            }
        }
        try {
            withTimeout(10_000) {
                started.await()
                switch.cancel()
                switch.join()
            }
            assertTrue(switch.isCancelled)
            assertEquals("/kilo/organization?scope=policy&attemptID=exact%2F1", mock.lastOrganizationCancel)
            assertNull(mock.lastOrganizationComplete)
        } finally {
            gate.countDown()
        }
    }

    @Test
    fun `organization delete honors the Core boolean and rate limiting has a typed reason`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)
        mock.cancelBody = "false"
        assertFalse(svc.cancelOrganization("retired"))
        mock.organizationSetStatus = 429
        mock.organizationSetResponseBody = "{}"
        assertEquals("rate_limited", assertFailsWith<LoadFailure> { svc.setOrganization("org") }.error.detail)
    }

    @Test
    fun `set organization sends explicit null body for personal account`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        svc.setOrganization("org_1")
        assertEquals("""{"organizationId":"org_1"}""", mock.lastOrganizationSetBody)
        assertContains(mock.lastOrganizationSetPath.orEmpty(), "scope=policy")

        svc.setOrganization(null)
        assertEquals("""{"organizationId":null}""", mock.lastOrganizationSetBody)
        assertContains(mock.lastOrganizationSetPath.orEmpty(), "scope=policy")
    }

    @Test
    fun `refused organization switch surfaces the structured refusal reason`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        mock.organizationSetStatus = 409
        mock.organizationSetResponseBody =
            """{"reason":"organization_locked","message":"This account is restricted to its required organization."}"""
        val failure = assertFailsWith<LoadFailure> { svc.setOrganization(null) }
        assertEquals("organization", failure.error.resource)
        assertEquals(409, failure.error.status)
        assertEquals("This account is restricted to its required organization.", failure.error.detail)
    }

    @Test
    fun `profile 401 does not prevent Ready`() = runBlocking {
        mock.profileStatus = 401
        val svc = create()
        svc.connect()

        ready(svc)

        // Profile is null but we still reached Ready
        assertNull(svc.profile)
        assertIs<KiloAppState.Ready>(svc.appState.value)
    }

    @Test
    fun `profile 400 does not prevent Ready`() = runBlocking {
        mock.profileStatus = 400
        mock.profile = """{"message":"Bad Request"}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertNull(svc.profile)
        assertIs<KiloAppState.Ready>(svc.appState.value)
        assertTrue(log.messages.any { it.contains("Profile: unavailable (400)") })
    }

    @Test
    fun `config failure retries then transitions to Error`() = runBlocking {
        mock.configStatus = 500
        mock.config = """{"error":"internal"}"""
        val svc = create()
        svc.connect()

        withTimeout(15_000) {
            svc.appState.first { it is KiloAppState.Error }
        }

        val err = svc.appState.value as KiloAppState.Error
        assertEquals("Failed to load required data", err.message)
        assertTrue(err.errors.any { it.resource == "config" })
        val capture = withTimeout(5_000) { mock.captured.await() }
        assertContains(capture, "Backend Load Failed")
        assertFalse(capture.contains("internal"))
    }

    @Test
    fun `a restricted organization suppresses telemetry even before the app is ready`() = runBlocking {
        mock.configStatus = 400
        mock.policy = """{"status":"active","organization":"org","revision":3,"unrestricted":true,
            "client_configuration":{"disable_telemetry":true}}"""
        val svc = create()
        svc.connect()
        withTimeout(10_000) { svc.appState.first { it is KiloAppState.Error } }
        assertTrue(log.awaitMessage { it.contains("Skipping Backend Load Failed: telemetry blocked by policy") })
        assertFalse(mock.captured.isCompleted)
    }

    @Test
    fun `config fetch failure logs the status and size`() = runBlocking {
        mock.configStatus = 400
        mock.config = """{"name":"ConfigJsonError","data":{"message":"marker-7f3a9c"}}"""
        val svc = create()
        svc.connect()

        val state = assertNotNull(
            withTimeoutOrNull(35_000) {
                svc.appState.first { it is KiloAppState.Error }
            },
            "App startup did not fail in ${svc.appState.value}; logs=${log.messages}",
        )
        val err = assertIs<KiloAppState.Error>(state)

        assertTrue(log.messages.none { it.contains("marker-7f3a9c") }, log.messages.toString())
        assertTrue(
            log.messages.any {
                it.contains("Global config fetch failed: HTTP 400") &&
                    it.contains("chars=") &&
                    it.contains("ConfigJsonError")
            },
            log.messages.toString(),
        )
        val stateText = (listOf(err.message) + err.errors.mapNotNull { it.detail }).joinToString(" ")
        assertFalse(stateText.contains("marker-7f3a9c"), stateText)
        val detail = assertNotNull(err.errors.single { it.resource == "config" }.detail)
        assertTrue(detail.startsWith("HTTP 400"), detail)
        assertTrue(detail.contains("ConfigJsonError"), detail)
        assertFalse(detail.contains("chars="), detail)
        val lines = log.messages.count { it.contains("Global config fetch failed") }
        assertEquals(mock.requestCount("/global/config"), lines, log.messages.toString())
        assertTrue(log.messages.none { it.contains("response failed") }, log.messages.toString())
    }

    @Test
    fun `notifications failure transitions to Error`() = runBlocking {
        mock.notificationsStatus = 500
        mock.notifications = """{"error":"internal"}"""
        val svc = create()
        svc.connect()

        withTimeout(15_000) {
            svc.appState.first { it is KiloAppState.Error }
        }

        val err = svc.appState.value as KiloAppState.Error
        assertTrue(err.errors.any { it.resource == "notifications" })
    }

    @Test
    fun `notification fetch failure logs the status and size`() = runBlocking {
        mock.notificationsStatus = 500
        mock.notifications = """{"message":"marker-7f3a9c"}"""
        val svc = create()
        svc.connect()

        assertNotNull(
            withTimeoutOrNull(35_000) {
                svc.appState.first { it is KiloAppState.Error }
            },
            "App startup did not fail in ${svc.appState.value}; logs=${log.messages}",
        )

        assertTrue(log.messages.none { it.contains("marker-7f3a9c") }, log.messages.toString())
        assertTrue(log.throwables.none { it.contains("marker-7f3a9c") }, log.throwables.toString())
        assertTrue(
            log.messages.any {
                it.contains("Notifications fetch failed: HTTP 500:") && it.contains("chars=")
            },
            log.messages.toString(),
        )
    }

    @Test
    fun `fetch failure detail carries the error name without a size`() = runBlocking {
        mock.notificationsStatus = 500
        mock.notifications = """{"name":"ConfigJsonError"}"""
        val svc = create()
        svc.connect()

        val state = assertNotNull(
            withTimeoutOrNull(35_000) {
                svc.appState.first { it is KiloAppState.Error }
            },
            "App startup did not fail in ${svc.appState.value}; logs=${log.messages}",
        )
        val err = assertIs<KiloAppState.Error>(state)
        val detail = assertNotNull(err.errors.single { it.resource == "notifications" }.detail)

        assertEquals("HTTP 500 ConfigJsonError", detail)
        assertFalse(detail.contains("chars="), detail)
        assertTrue(
            log.messages.any { it.contains("Notifications fetch failed: HTTP 500:") && it.contains("chars=") },
            log.messages.toString(),
        )
    }

    @Test
    fun `profile decode failure logs no payload`() = runBlocking {
        mock.profile = """{"profile":"marker-7f3a9c"}"""
        val svc = create()
        svc.connect()

        // The profile body cannot be decoded, so the load reports a profile load error.
        assertNotNull(
            withTimeoutOrNull(35_000) {
                svc.appState.first { it is KiloAppState.Error }
            },
            "App startup did not fail in ${svc.appState.value}; logs=${log.messages}",
        )

        assertTrue(log.messages.none { it.contains("marker-7f3a9c") }, log.messages.toString())
        assertTrue(log.throwables.none { it.contains("marker-7f3a9c") }, log.throwables.toString())
        assertTrue(
            log.messages.any { it.contains("Profile fetch failed: Response parse error") },
            log.messages.toString(),
        )
        val err = assertIs<KiloAppState.Error>(svc.appState.value)
        val detail = assertNotNull(err.errors.single { it.resource == "profile" }.detail)
        assertTrue(detail.startsWith("Response parse error"), detail)
    }

    @Test
    fun `retry reruns load for app load error`() = runBlocking {
        mock.configStatus = 500
        mock.config = """{"error":"internal"}"""
        val svc = create()
        svc.connect()

        withTimeout(15_000) {
            svc.appState.first { it is KiloAppState.Error }
        }

        assertEquals(3, mock.requestCount("/global/config"))

        mock.configStatus = 200
        mock.config = """{"model":"retry/model"}"""
        svc.retry()

        ready(svc)

        assertEquals("retry/model", svc.config?.model)
        assertEquals(4, mock.requestCount("/global/config"))
    }

    @Test
    fun `connection error surfaces details as connection load error`() = runBlocking {
        val failing = object : ai.kilocode.backend.cli.CliServer {
            override var forceExtract = false
            override fun process(): Process? = null
            override suspend fun init(onProgress: (CliDownload) -> Unit, onResolved: () -> Unit) = ai.kilocode.backend.cli.CliServer.State.Error(
                message = "CLI startup failed",
                details = "stderr: missing dependency",
            )
            override fun exited(proc: Process) {}
            override fun stop() {}
            override fun dispose() {}
        }
        val svc = KiloBackendAppService.create(scope, failing, log)
        svc.connect()

        withTimeout(5_000) {
            svc.appState.first { it is KiloAppState.Error }
        }

        val err = svc.appState.value as KiloAppState.Error
        assertEquals("CLI startup failed", err.message)
        assertContains(err.errors.map { it.resource }, "connection")
        assertEquals("stderr: missing dependency", err.errors.first { it.resource == "connection" }.detail)
        assertTrue(log.messages.any { it.contains("App error: CLI startup failed") })
    }

    @Test
    fun `moved to v2 exit code reaches the app state and the DTO`() = runBlocking {
        val failing = object : ai.kilocode.backend.cli.CliServer {
            override var forceExtract = false
            override fun process(): Process? = null
            override suspend fun init(onProgress: (CliDownload) -> Unit, onResolved: () -> Unit) = ai.kilocode.backend.cli.CliServer.State.Error(
                message = "CLI process exited with code 78 before announcing a port",
                details = "You've moved to v2, please update",
                code = ai.kilocode.rpc.dto.KiloCliExit.MOVED_TO_V2,
            )
            override fun exited(proc: Process) {}
            override fun stop() {}
            override fun dispose() {}
        }
        val svc = KiloBackendAppService.create(scope, failing, log)
        svc.connect()

        withTimeout(5_000) {
            svc.appState.first { it is KiloAppState.Error }
        }

        val err = svc.appState.value as KiloAppState.Error
        val conn = err.errors.single { it.resource == "connection" }
        assertEquals(78, conn.status)
        assertEquals("You've moved to v2, please update", conn.detail)
        val dto = ai.kilocode.backend.rpc.appStateDto(err)
        assertEquals(78, dto.errors.single { it.resource == "connection" }.status)
    }

    @Test
    fun `app load error emits final warn log`() = runBlocking {
        mock.configStatus = 500
        mock.config = """{"error":"internal"}"""
        val svc = create()
        svc.connect()

        withTimeout(15_000) {
            svc.appState.first { it is KiloAppState.Error }
        }

        assertTrue(log.messages.any {
            it.contains("App error: Failed to load required data") && it.contains("config")
        })
        assertTrue(log.messages.any { it.contains("WARN: config: all 3 attempts failed") })
        assertTrue(log.messages.none { it.contains("ERROR: config: all 3 attempts failed") })
    }

    @Test
    fun `connect when already Ready is no-op`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        // Second connect should not change state
        svc.connect()
        assertIs<KiloAppState.Ready>(svc.appState.value)
    }

    @Test
    fun `health returns HealthDto when connected`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        val dto = svc.health()
        assertTrue(dto.healthy)
        assertEquals("1.0.0", dto.version)
    }

    @Test
    fun `health forwards healthy false from server`() = runBlocking {
        mock.health = """{"healthy":false,"version":"1.0.0"}"""
        val svc = create()
        svc.connect()

        ready(svc)

        val dto = svc.health()
        assertFalse(dto.healthy)
        assertEquals("1.0.0", dto.version)
    }

    @Test
    fun `profile 500 does not prevent Ready`() = runBlocking {
        mock.profileStatus = 500
        mock.profile = """{"error":"internal"}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertNull(svc.profile)
        assertIs<KiloAppState.Ready>(svc.appState.value)
        assertTrue(
            log.messages.any {
                it.contains("Profile fetch: server error — treating as unavailable: HTTP 500:") &&
                    it.contains("chars=")
            },
            log.messages.toString(),
        )
        assertTrue(log.messages.none { it.contains("response failed") }, log.messages.toString())
    }

    @Test
    fun `profile client failure logs one line without a second response line`() = runBlocking {
        mock.profileStatus = 403
        mock.profile = """{"name":"ForbiddenError"}"""
        val svc = create()
        svc.connect()

        assertNotNull(
            withTimeoutOrNull(35_000) {
                svc.appState.first { it is KiloAppState.Error }
            },
            "App startup did not fail in ${svc.appState.value}; logs=${log.messages}",
        )

        val lines = log.messages.count { it.contains("Profile fetch failed") }
        assertEquals(mock.requestCount("/kilo/profile"), lines, log.messages.toString())
        assertTrue(
            log.messages.any {
                it.contains("Profile fetch failed: HTTP 403:") && it.contains("chars=")
            },
            log.messages.toString(),
        )
        assertTrue(log.messages.none { it.contains("response failed") }, log.messages.toString())
    }

    @Test
    fun `dispose transitions to Disconnected`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        svc.dispose()
        assertEquals(KiloAppState.Disconnected, svc.appState.value)
    }

    @Test
    fun `loading tracks progress through Loading state`() = runBlocking {
        val gate = CountDownLatch(1)
        mock.responseGate = gate
        val svc = create()

        try {
            svc.connect()

            val loading = withTimeout(10_000) {
                svc.appState.first { it is KiloAppState.Loading }
            }
            assertIs<KiloAppState.Loading>(loading)

            gate.countDown()
            ready(svc)
        } finally {
            gate.countDown()
        }
    }

    @Test
    fun `hung app load transitions from Loading to Error`() = runBlocking {
        val gate = CountDownLatch(1)
        mock.responseGate = gate
        val svc = create(loadTimeoutMs = 300L)

        try {
            svc.connect()

            withTimeout(10_000) {
                svc.appState.first { it is KiloAppState.Loading }
            }

            val err = withTimeout(10_000) {
                svc.appState.first { it is KiloAppState.Error }
            } as KiloAppState.Error

            assertEquals("Failed to load required data", err.message)
            assertTrue(err.errors.any { it.detail?.contains("timeout", ignoreCase = true) == true })
        } finally {
            gate.countDown()
        }
    }

    @Test
    fun `restart during Loading cancels stale load and reaches Ready`() = runBlocking {
        val gate = CountDownLatch(1)
        mock.responseGate = gate
        val svc = create(loadTimeoutMs = 500L)

        try {
            svc.connect()

            withTimeout(10_000) {
                svc.appState.first { it is KiloAppState.Loading }
            }

            gate.countDown()
            svc.restart()

            ready(svc)

            assertIs<KiloAppState.Ready>(svc.appState.value)
            assertFalse(log.messages.any { it.contains("Application start timed out") })
            assertTrue(log.messages.any { it.contains("restart: requested") && it.contains("waiting for lifecycle mutex") })
            assertTrue(log.messages.any { it.contains("restart: acquired lifecycle mutex") })
            assertTrue(log.messages.any { it.contains("restart: complete") })
        } finally {
            gate.countDown()
        }
    }

    @Test
    fun `reinstall during Loading cancels stale load and reaches Ready`() = runBlocking {
        val gate = CountDownLatch(1)
        mock.responseGate = gate
        val svc = create(loadTimeoutMs = 500L)

        try {
            svc.connect()

            withTimeout(10_000) {
                svc.appState.first { it is KiloAppState.Loading }
            }

            gate.countDown()
            svc.reinstall()

            ready(svc)

            assertIs<KiloAppState.Ready>(svc.appState.value)
            assertFalse(log.messages.any { it.contains("Application start timed out") })
            assertTrue(log.messages.any { it.contains("reinstall: requested") && it.contains("waiting for lifecycle mutex") })
            assertTrue(log.messages.any { it.contains("reinstall: acquired lifecycle mutex") })
            assertTrue(log.messages.any { it.contains("reinstall: complete") })
        } finally {
            gate.countDown()
        }
    }

    @Test
    fun `SSE config updated event refreshes config`() = runBlocking {
        mock.config = """{"model":"initial"}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertEquals("initial", svc.config?.model)

        // Change the config response and push an SSE event
        mock.config = """{"model":"updated"}"""
        val before = mock.requestCount("/global/config")
        mock.awaitSseConnection()
        mock.pushEvent("global.config.updated", """{"type":"global.config.updated"}""")

        assertTrue(mock.awaitRequestCount("/global/config", before + 1))
        withTimeout(5_000) {
            svc.appState.first { state ->
                state is KiloAppState.Ready && state.data.config.model == "updated"
            }
        }

        assertEquals("updated", svc.config?.model)
    }

    // ------ Auth mapping tests ------

    @Test
    fun `start login maps device auth response`() = runBlocking<Unit> {
        // Default authorizeResponse: url=https://auth.kilo.ai/device, code=TEST-1234
        val svc = create()
        svc.connect()

        ready(svc)

        val auth = svc.startLogin(null)
        assertEquals("https://auth.kilo.ai/device", auth.verificationUrl)
        assertEquals("TEST-1234", auth.code)
        assertEquals(900, auth.expiresIn)
        assertNotNull(mock.lastAuthorizeBody)
    }

    @Test
    fun `managed callback long-polls past the legacy bound`() = runBlocking<Unit> {
        mock.authorizeResponse =
            """{"attemptID":"a1","url":"https://auth.kilo.ai/device","method":"auto","instructions":"Open URL and enter code: TEST-1234"}"""
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()
        ready(svc)

        val auth = svc.startLogin(null)
        assertEquals("a1", auth.attemptID)
        mock.callbackEntered = CountDownLatch(1)
        mock.callbackRelease = CountDownLatch(1)
        val call = async(Dispatchers.IO) { svc.completeLogin(null, auth.attemptID) }
        assertTrue(mock.callbackEntered!!.await(10, java.util.concurrent.TimeUnit.SECONDS), "callback never armed")
        // The legacy bound was 15s; hold the long poll past it, then let the user finish.
        delay(16_000)
        mock.callbackRelease!!.countDown()
        val profile = call.await()
        assertNotNull(profile, "a delayed approval must not be treated as a timeout")
        assertEquals("alice@test.com", profile.profile?.profile?.email)
        assertEquals("""{"method":0,"attemptID":"a1"}""", mock.lastCallbackBody)
    }

    @Test
    fun `managed authorize maps a bounded rate limit`() = runBlocking<Unit> {
        mock.authorizeStatus = 429
        mock.authorizeHeaders = mapOf("Retry-After" to "42")
        val svc = create()
        svc.connect()
        ready(svc)

        val failure = assertFailsWith<IllegalStateException> { svc.startLogin(null) }
        assertEquals(42, ManagedAccountWire.rateLimitedSeconds(failure.message))
        assertFalse(failure.message?.contains("attemptID") == true)
        assertEquals("""{"method":0,"flow":"device"}""", mock.lastAuthorizeBody, "authorize must name the device flow")
    }

    @Test
    fun `guided authorize marks the reconnect on the wire`() = runBlocking<Unit> {
        mock.authorizeStatus = 429
        val svc = create()
        svc.connect()
        ready(svc)

        assertFailsWith<IllegalStateException> { svc.startLogin(null, reconnect = true) }
        assertEquals("""{"method":0,"flow":"device","reconnect":true}""", mock.lastAuthorizeBody)
    }

    @Test
    fun `guided authorize requires a nonblank attempt id`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)

        for (attemptField in listOf("", ",\"attemptID\":\"  \"")) {
            mock.authorizeResponse = """{"url":"http://127.0.0.1:9/device","method":"auto"$attemptField}"""
            val failure = assertFailsWith<IllegalStateException> { svc.startLogin(null, reconnect = true) }
            assertEquals("not_available_in_this_mode", ManagedAccountWire.terminalOf(failure.message)?.reason)
        }
        assertNull(mock.lastCallbackBody)
        assertNull(svc.startLogin(null).attemptID, "ordinary sign-in must still accept a legacy authorization")
    }

    @Test
    fun `managed callback maps a bounded rate limit`() = runBlocking<Unit> {
        mock.authorizeResponse =
            """{"attemptID":"a1","url":"https://auth.kilo.ai/device","method":"auto","instructions":"Open URL and enter code: TEST-1234"}"""
        mock.callbackStatus = 429
        mock.callbackHeaders = mapOf("Retry-After" to "7")
        val svc = create()
        svc.connect()
        ready(svc)

        val auth = svc.startLogin(null)
        val failure = assertFailsWith<IllegalStateException> { svc.completeLogin(null, auth.attemptID) }
        assertEquals(7, ManagedAccountWire.rateLimitedSeconds(failure.message))
    }

    @Test
    fun `active or markerless managed states are never eligible`() = runBlocking<Unit> {
        val svc = create()
        svc.connect()
        ready(svc)

        mock.authStatus = """{"authenticated":true,"uts":{"state":"signed_in","displayName":"Alice"}}"""
        svc.refreshManagedAccount()
        assertFalse(svc.managedReconnectEligible, "an active managed account is never replaced")

        mock.authStatus = """{"authenticated":false,"uts":{"state":"failed","reason":"account_mismatch"}}"""
        svc.refreshManagedAccount()
        assertTrue(svc.managedReconnectEligible, "a settled failed account can reauthorize")

        mock.authStatus = """{"authenticated":false,"uts":{"state":"pending"}}"""
        svc.refreshManagedAccount()
        assertFalse(svc.managedReconnectEligible, "a pending attempt is not a new reconnect")
    }

    @Test
    fun `parseManagedAuthStatus treats unknown shapes as ineligible`() {
        assertNull(parseManagedAuthStatus("""{"authenticated":false}""")?.account)
        val failed = parseManagedAuthStatus("""{"legacyAccount":true,"uts":{"state":"failed","reason":"cancelled"}}""")
        assertEquals("failed", failed?.account?.state)
        assertEquals("cancelled", failed?.account?.reason)
        assertNull(parseManagedAuthStatus("""{"legacyAccount":true}""")?.account)
    }

    @Test
    fun `managed callback types a 400 failure reason`() = runBlocking<Unit> {
        mock.authorizeResponse =
            """{"attemptID":"a1","url":"https://auth.kilo.ai/device","method":"auto","instructions":"Open URL and enter code: TEST-1234"}"""
        mock.callbackStatus = 400
        mock.callbackBody = """{"name":"ProviderAuthOauthCallbackFailed","data":{"reason":"account_mismatch"}}"""
        val svc = create()
        svc.connect()
        ready(svc)

        val auth = svc.startLogin(null)
        val failure = assertFailsWith<IllegalStateException> { svc.completeLogin(null, auth.attemptID) }

        assertEquals("account_mismatch", ManagedAccountWire.terminalOf(failure.message)?.reason)
        assertFalse(failure.message.orEmpty().contains("ProviderAuthOauthCallbackFailed"))
    }

    @Test
    fun `cancel login sends the exact attempt to the managed CLI`() = runBlocking<Unit> {
        val svc = create()
        svc.connect()
        ready(svc)

        assertTrue(svc.cancelLogin("a1"))
        assertContains(mock.lastCancelPath.orEmpty(), "attemptID=a1")
    }

    @Test
    fun `managed auth status projects the uts account`() = runBlocking<Unit> {
        mock.authStatus =
            """{"authenticated":true,"type":"oauth","uts":{"state":"signed_in","displayName":"Alice"}}"""
        val svc = create()
        svc.connect()
        ready(svc)

        svc.refreshManagedAccount()

        val state = svc.managedAccount
        assertNotNull(state, "a managed CLI must project its account state")
        assertEquals("signed_in", state.state)
        assertEquals("Alice", state.displayName)
    }

    @Test
    fun `legacy auth status projects no managed account`() = runBlocking<Unit> {
        mock.authStatus = """{"authenticated":true,"type":"oauth"}"""
        val svc = create()
        svc.connect()
        ready(svc)

        svc.refreshManagedAccount()

        assertNull(svc.managedAccount, "an older CLI keeps the legacy store and gets no reconnect affordance")
    }

    @Test
    fun `managed authorize maps a typed terminal`() = runBlocking<Unit> {
        mock.authorizeStatus = 409
        mock.authorizeResponse = """{"name":"BadRequest","data":{"reason":"account_choice_required"}}"""
        val svc = create()
        svc.connect()
        ready(svc)

        val failure = assertFailsWith<IllegalStateException> { svc.startLogin(null) }
        assertEquals("account_choice_required", ManagedAccountWire.terminalOf(failure.message)?.reason)
        assertFalse(failure.message.orEmpty().contains("BadRequest"), "the RPC carries only the typed reason, never the body")
    }

    @Test
    fun `parseManagedAccount ignores a missing uts member`() {
        assertNull(parseManagedAccount("""{"authenticated":false}"""))
        assertEquals(
            "failed",
            parseManagedAccount("""{"authenticated":false,"uts":{"state":"failed","reason":"account_mismatch","retryAfterSeconds":7}}""")?.state,
        )
    }

    @Test
    fun `managed callback returns the account that needs confirmation`() = runBlocking<Unit> {
        mock.authorizeResponse =
            """{"attemptID":"a1","url":"https://auth.kilo.ai/device","method":"auto","instructions":"Open URL and enter code: TEST-1234"}"""
        mock.callbackBody =
            """{"displayName":"Alice","account":{"email":"alice@test.com","name":"Alice"},"confirmationRequired":true}"""
        val svc = create()
        svc.connect()
        ready(svc)

        val auth = svc.startLogin(null)
        val completion = svc.completeLogin(null, auth.attemptID)

        assertNull(completion.profile, "an unconfirmed attempt must publish no profile")
        assertEquals(true, completion.confirmation?.required)
        assertEquals("alice@test.com", completion.confirmation?.email)
        assertEquals("Alice", completion.confirmation?.name)
    }

    @Test
    fun `a legacy boolean callback completes without confirmation`() = runBlocking<Unit> {
        mock.authorizeResponse =
            """{"attemptID":"a1","url":"https://auth.kilo.ai/device","method":"auto","instructions":"Open URL and enter code: TEST-1234"}"""
        mock.callbackBody = "true"
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()
        ready(svc)

        val auth = svc.startLogin(null)
        val completion = svc.completeLogin(null, auth.attemptID)

        assertNull(completion.confirmation)
        assertEquals("alice@test.com", completion.profile?.profile?.email)
    }

    @Test
    fun `confirm posts the exact attempt and publishes the account`() = runBlocking<Unit> {
        mock.profileStatus = 401
        val svc = create()
        svc.connect()
        ready(svc)

        mock.profileStatus = 200
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        startManagedLogin(svc, "a-confirm")
        val profile = confirmWithProfileHeld(svc) {
            svc.updateConfig(ConfigPatchDto(snapshot = false))
        }

        assertEquals("alice@test.com", profile?.profile?.email)
        assertEquals("""{"attemptID":"a-confirm"}""", mock.lastConfirmBody)
        val state = appStateDto(svc.appState.value)
        assertEquals("alice@test.com", state.profile?.email)
        assertEquals(false, state.config?.snapshot)
    }

    @Test
    fun `confirm profile cannot restore the shared account after logout`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)
        assertNotNull(appStateDto(svc.appState.value).profile)

        val rpc = KiloAppRpcApiImpl(svc)
        startManagedLogin(svc, "a-confirm")
        val result = withProfileHeld({ rpc.confirmLogin("a-confirm") }) {
            mock.profileStatus = 401
            assertTrue(svc.logout())
            assertEquals("/auth/kilo", mock.lastAuthDeletePath)
            assertEquals(1, mock.requestCount("/global/dispose"))
            assertNull(appStateDto(svc.appState.value).profile)
        }

        assertNull(appStateDto(svc.appState.value).profile, "the delayed confirm republished the signed-out profile")
        assertNull(svc.profile)
        assertTrue(result.superseded)
        assertNull(result.profile)
    }

    @Test
    fun `confirm profile cannot replace a newer completed login`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)

        val rpc = KiloAppRpcApiImpl(svc)
        startManagedLogin(svc, "a-confirm")
        val result = withProfileHeld({ rpc.confirmLogin("a-confirm") }) {
            mock.profile = """{"profile":{"email":"bob@test.com","name":"Bob"},"balance":null,"currentOrgId":null}"""
            startManagedLogin(svc, "a-newer")
            assertEquals("bob@test.com", svc.completeLogin(null, "a-newer").profile?.profile?.email)
            assertEquals("bob@test.com", appStateDto(svc.appState.value).profile?.email)
        }

        assertEquals("bob@test.com", appStateDto(svc.appState.value).profile?.email)
        assertEquals("bob@test.com", svc.profile?.profile?.email)
        assertTrue(result.superseded)
    }

    @Test
    fun `a refused sign out replaces the held login read with a fresh read`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)
        startManagedLogin(svc, "a-confirm")

        val result = confirmWithProfileHeld(svc) {
            mock.authRemoveBody = "false"
            mock.authStatus = """{"authenticated":false,"uts":{"state":"failed","reason":"revocation_pending","version":null}}"""
            assertFalse(svc.logout())
            assertNotNull(appStateDto(svc.appState.value).profile)
            mock.profile = """{"profile":{"email":"fresh@test.com","name":"Fresh"},"balance":null,"currentOrgId":null}"""
        }
        assertEquals("fresh@test.com", result?.profile?.email)
        assertEquals("fresh@test.com", appStateDto(svc.appState.value).profile?.email)
    }

    @Test
    fun `ordinary refresh cannot restore an account after logout and a fresh 401 still publishes signed out`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)
        assertNotNull(appStateDto(svc.appState.value).profile)

        val delayed = withProfileHeld(svc::refreshProfile) {
            mock.profileStatus = 401
            assertTrue(svc.logout())
            assertEquals("/auth/kilo", mock.lastAuthDeletePath)
            assertEquals(1, mock.requestCount("/global/dispose"))
            svc.updateConfig(ConfigPatchDto(snapshot = false))
        }
        assertNull(delayed)
        val signedOut = appStateDto(svc.appState.value)
        assertNull(signedOut.profile)
        assertTrue(signedOut.profileSignedOut)
        assertEquals(false, signedOut.config?.snapshot)

        mock.profileStatus = 200
        assertNotNull(svc.refreshProfile())
        mock.profileStatus = 401
        mock.authStatusStatus = 404
        assertNull(svc.refreshProfile())
        assertTrue(appStateDto(svc.appState.value).profileSignedOut)
    }

    @Test
    fun `a held unauthorized refresh does not clear a current managed account`() = runBlocking {
        setVersionedAccount("bob")
        val svc = create()
        svc.connect()
        ready(svc)
        val rpc = KiloAppRpcApiImpl(svc)
        assertEquals("bob@test.com", appStateDto(svc.appState.value).profile?.email)

        for (strict in listOf(false, true)) {
            mock.profileStatus = 401
            mock.authStatus = """{"authenticated":false,"uts":{"state":"signed_out","version":null}}"""
            withProfileHeld({
                if (strict) assertTrue(rpc.refreshAccount().superseded) else assertNull(rpc.refreshProfile())
            }) {
                setVersionedAccount("bob")
            }
            val state = appStateDto(svc.appState.value)
            assertEquals("bob@test.com", state.profile?.email)
            assertFalse(state.profileSignedOut)
            assertEquals("signed_in", state.managedAccount?.state)
        }
    }

    @Test
    fun `startup does not publish signed out for a held unauthorized profile once a managed account is active`() = runBlocking {
        val svc = create()
        mock.profileStatus = 401
        mock.authStatus = """{"authenticated":false,"uts":{"state":"signed_out","version":null}}"""
        val state = withProfileHeld({
            svc.connect()
            appStateDto(ready(svc))
        }) {
            setVersionedAccount("bob")
        }

        assertFalse(state.profileSignedOut)
        assertEquals("signed_in", state.managedAccount?.state)
        assertEquals("bob@test.com", svc.refreshProfile()?.profile?.email)
    }

    @Test
    fun `unauthorized refresh distinguishes managed signed out from inconclusive status`() = runBlocking {
        setVersionedAccount("bob")
        val svc = create()
        svc.connect()
        ready(svc)
        val rpc = KiloAppRpcApiImpl(svc)
        val rows = listOf(
            """{"authenticated":false,"uts":{"state":"pending"}}""" to false,
            """{"authenticated":true,"uts":{"state":"signed_in"}}""" to false,
            """{"authenticated":false,"uts":null}""" to false,
            """{"authenticated":false,"uts":{"state":"failed","reason":"revocation_pending","version":null}}""" to false,
            """{"authenticated":false,"uts":{"state":"signed_out","version":null}}""" to true,
            """{"authenticated":false,"uts":{"state":"signed_out"}}""" to true,
            """{"authenticated":true,"type":"oauth"}""" to false,
        )
        for ((status, cleared) in rows) {
            setVersionedAccount("bob")
            assertNotNull(svc.refreshProfile())
            mock.profileStatus = 401
            mock.authStatus = status
            assertEquals(!cleared, rpc.refreshAccount().superseded, status)
            val state = appStateDto(svc.appState.value)
            assertEquals(cleared, state.profileSignedOut, status)
            assertEquals(if (cleared) null else "bob@test.com", state.profile?.email, status)
        }
    }

    @Test
    fun `managed mode survives failed status reads until the CLI transport is replaced`() = runBlocking {
        mock.profileStatus = 401
        mock.authStatus = """{"authenticated":false,"uts":{"state":"signed_out","version":null}}"""
        val svc = create()
        svc.connect()
        assertEquals("signed_out", ready(svc).data.managedAccount?.state)
        startManagedLogin(svc, "cancel-mode")
        setVersionedAccount("bob")
        assertEquals("bob@test.com", svc.refreshProfile()?.profile?.email)

        mock.authStatusStatus = 503
        assertTrue(svc.cancelLogin("cancel-mode"))
        assertContains(mock.lastCancelPath.orEmpty(), "attemptID=cancel-mode")
        assertNull(appStateDto(svc.appState.value).managedAccount, "the optional projection was not refreshed")

        mock.profileStatus = 401
        val rpc = KiloAppRpcApiImpl(svc)
        val legacyStatus = """{"authenticated":true,"type":"oauth"}"""
        for ((status, body) in listOf(503 to "", 200 to "{}", 200 to legacyStatus)) {
            mock.authStatusStatus = status
            mock.authStatus = body
            assertTrue(rpc.refreshAccount().superseded)
            val current = appStateDto(svc.appState.value)
            assertEquals("bob@test.com", current.profile?.email)
            assertFalse(current.profileSignedOut)
        }

        mock.profileStatus = 200
        mock.profile = """{"profile":{"email":"legacy@test.com","name":"Legacy"}}"""
        mock.authStatus = legacyStatus
        svc.restart()
        assertEquals("legacy@test.com", ready(svc).data.profile?.profile?.email)

        mock.profileStatus = 401
        assertFalse(rpc.refreshAccount().superseded)
        val signedOut = appStateDto(svc.appState.value)
        assertNull(signedOut.profile)
        assertTrue(signedOut.profileSignedOut)
    }

    @Test
    fun `ordinary refresh reconciles its version against the current account`() = runBlocking {
        setVersionedAccount("alice")
        val svc = create()
        svc.connect()
        ready(svc)

        for (observeBeforeRelease in listOf(true, false)) {
            setVersionedAccount("alice")
            assertEquals("alice@test.com", svc.refreshProfile()?.profile?.email)
            val late = withProfileHeld(svc::refreshProfile) {
                setVersionedAccount("bob")
                if (observeBeforeRelease) {
                    assertEquals("bob@test.com", svc.refreshProfile()?.profile?.email)
                }
            }
            assertNull(late, "the earlier account read no longer owns publication")
            if (observeBeforeRelease) assertEquals("bob@test.com", appStateDto(svc.appState.value).profile?.email)
            assertEquals("bob@test.com", svc.refreshProfile()?.profile?.email)
        }

        mock.authStatus = """{"authenticated":true,"type":"oauth"}"""
        mock.profile = """{"profile":{"email":"legacy@test.com","name":"Legacy"}}"""
        assertEquals("legacy@test.com", svc.refreshProfile()?.profile?.email)
    }

    @Test
    fun `a reconnect across sign out settles only from the same attempt`() = runBlocking {
        setVersionedAccount("prior")
        val svc = create()
        svc.connect()
        ready(svc)
        val rpc = KiloAppRpcApiImpl(svc)
        val path = "/provider/kilo/oauth/callback"
        val success = """{"displayName":"Alice","account":{"email":"alice@test.com"},"confirmationRequired":false}"""

        for (sameAttempt in listOf(false, true)) {
            setVersionedAccount("prior")
            assertNotNull(svc.refreshProfile())
            val id = "reconnect-$sameAttempt"
            mock.authorizeResponse = """{"attemptID":"$id","url":"http://127.0.0.1:9/device","method":"auto"}"""
            assertEquals(id, svc.startLogin(null, reconnect = true).attemptID)
            mock.callbackStatus = 200
            mock.callbackBody = success
            val entered = CountDownLatch(1)
            val release = CountDownLatch(1)
            mock.callbackEntered = entered
            mock.callbackRelease = release
            val before = mock.requestCount(path)
            val completed = async(Dispatchers.IO) { rpc.completeLogin(null, id) }
            val current = if (sameAttempt) "alice" else "bob"
            try {
                assertTrue(entered.await(5, TimeUnit.SECONDS))
                mock.profileStatus = 401
                mock.authStatus = """{"authenticated":false,"uts":{"state":"signed_out","version":null}}"""
                assertTrue(svc.logout())
                assertNull(appStateDto(svc.appState.value).profile)
                setVersionedAccount(current)
                if (!sameAttempt) {
                    mock.callbackStatus = 400
                    mock.callbackBody = """{"name":"BadRequest","data":{"reason":"cancelled"}}"""
                }
            } finally {
                mock.callbackRelease = null
                release.countDown()
            }
            val result = completed.await()
            assertEquals(!sameAttempt, result.superseded)
            assertEquals(if (sameAttempt) "alice@test.com" else null, result.profile?.email)
            assertEquals("$current@test.com", appStateDto(svc.appState.value).profile?.email)
            assertEquals(before + 2, mock.requestCount(path))
            assertEquals("""{"method":0,"attemptID":"$id"}""", mock.lastCallbackBody)
        }
    }

    private fun setVersionedAccount(account: String) {
        mock.profileStatus = 200
        mock.profile = """{"profile":{"email":"$account@test.com","name":"$account"},"accountVersion":"version-$account"}"""
        mock.authStatus = """{"authenticated":true,"uts":{"state":"signed_in","version":"version-$account"}}"""
    }

    @Test
    fun `a late removal response publishes the current versioned CLI account`() = runBlocking {
        reconcileLateRemoval("""{"authenticated":true,"uts":{"state":"signed_in","version":"newer"}}""")
    }

    @Test
    fun `a late removal response publishes the current older CLI account without a version`() = runBlocking {
        reconcileLateRemoval("""{"authenticated":true,"type":"oauth"}""")
    }

    private suspend fun reconcileLateRemoval(status: String) = coroutineScope {
        val svc = create()
        svc.connect()
        ready(svc)
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        mock.authRemoveEntered = entered
        mock.authRemoveRelease = release
        val logout = async(Dispatchers.IO) { svc.logout() }
        try {
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            mock.authStatus = status
            mock.profile = """{"profile":{"email":"newer@test.com","name":"Newer"},"balance":null,"currentOrgId":null}"""
        } finally {
            release.countDown()
        }
        assertTrue(logout.await())
        val state = appStateDto(svc.appState.value)
        assertEquals("newer@test.com", state.profile?.email)
        assertFalse(state.profileSignedOut)
    }

    @Test
    fun `an exact cancel completing late cannot replace another attempt projection`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)
        startManagedLogin(svc, "a-old")
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        mock.cancelEntered = entered
        mock.cancelRelease = release
        val cancel = async(Dispatchers.IO) { svc.cancelLogin("a-old") }
        try {
            assertTrue(entered.await(4, TimeUnit.SECONDS))
            startManagedLogin(svc, "a-new")
            mock.authStatus = """{"authenticated":false,"uts":{"state":"pending"}}"""
            svc.refreshManagedAccount()
            mock.authStatus = """{"authenticated":false,"uts":{"state":"failed","reason":"cancelled"}}"""
        } finally {
            release.countDown()
        }
        assertTrue(cancel.await())
        assertContains(mock.lastCancelPath.orEmpty(), "attemptID=a-old")
        assertEquals("pending", appStateDto(svc.appState.value).managedAccount?.state)
    }

    private suspend fun startManagedLogin(svc: KiloBackendAppService, id: String) {
        mock.authorizeResponse = """{"attemptID":"$id","url":"http://127.0.0.1:9/device","method":"auto"}"""
        assertEquals(id, svc.startLogin(null).attemptID)
    }

    private suspend fun confirmWithProfileHeld(svc: KiloBackendAppService, whileHeld: suspend () -> Unit) =
        withProfileHeld({ svc.confirmLogin("a-confirm") }, whileHeld)

    private suspend fun <T> withProfileHeld(read: suspend () -> T, whileHeld: suspend () -> Unit) = coroutineScope {
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        mock.profileEntered = entered
        mock.profileRelease = release
        val answer = async(Dispatchers.IO) { read() }
        try {
            assertTrue(entered.await(5, TimeUnit.SECONDS), "the action never reached its profile read")
            // The server has captured this response; further profile requests are not held.
            mock.profileRelease = null
            whileHeld()
        } finally {
            release.countDown()
        }
        answer.await()
    }

    @Test
    fun `complete login calls callback and refreshes profile`() = runBlocking<Unit> {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        val profile = svc.completeLogin(null)
        assertNotNull(profile)
        assertEquals("alice@test.com", profile.profile?.profile?.email)
        assertNotNull(mock.lastCallbackBody)
    }

    // ------ Concurrency & lifecycle tests ------

    @Test
    fun `rapid disposed events produce single valid Ready`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        mock.awaitSseConnection()

        // Fire rapid global.disposed events to trigger concurrent load() calls
        repeat(5) {
            mock.pushEvent("global.disposed", """{"type":"global.disposed"}""")
        }

        // Wait for the app to settle back to Ready
        withTimeout(15_000) {
            // Allow transient Loading states, wait for final Ready
            while (true) {
                val state = svc.appState.value
                if (state is KiloAppState.Ready) {
                    // Verify it's stable
                    delay(500)
                    if (svc.appState.value is KiloAppState.Ready) break
                }
                delay(100)
            }
        }

        assertIs<KiloAppState.Ready>(svc.appState.value)
        assertNotNull(svc.config)
    }

    /**
     * Disposing an instance cancels every runner it owns, and the CLI reports that as the same
     * `MessageAbortedError` a user Stop produces. Naming the cause here is the only thing that lets the
     * UI explain the lost turn instead of reporting it as "Stopped" — three sessions once died to a
     * config reload with no trace the user could see.
     */
    @Test
    fun `disposal while a session is busy names the reason for that session`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)
        mock.awaitSseConnection()

        mock.pushEvent("session.status", """{"sessionID":"ses_abc","status":{"type":"busy","message":"Running..."}}""")
        withTimeout(5_000) { svc.sessions.statuses.first { it["ses_abc"]?.type == "busy" } }

        val received = scope.async(start = CoroutineStart.UNDISPATCHED) {
            svc.chat.events.first { it is ChatEventDto.SessionInterrupted }
        }
        mock.pushEvent("global.disposed", """{"type":"global.disposed"}""")

        val event = assertIs<ChatEventDto.SessionInterrupted>(withTimeout(15_000) { received.await() })
        assertEquals("ses_abc", event.sessionID)
        assertEquals(ChatEventDto.SessionInterrupted.RELOAD, event.reason)
    }

    /**
     * The reload a disposal triggers restarts the activity collector, so the badge has to be recorded in
     * a way that survives it — otherwise a worktree row rests as if its cancelled turn had finished.
     */
    @Test
    fun `disposal badges the cancelled session after the reload settles`() = runBlocking {
        // A badge needs a resolvable directory, which a status event alone does not carry.
        mock.sessions = """[{"id":"ses_abc","slug":"abc","projectID":"prj_test","directory":"/test/project","title":"Work","version":"1.0.0","time":{"created":1000,"updated":1000}}]"""
        val svc = create()
        svc.connect()
        ready(svc)
        mock.awaitSseConnection()
        svc.sessions.list("/test/project")

        mock.pushEvent("session.status", """{"sessionID":"ses_abc","status":{"type":"busy","message":"Running..."}}""")
        withTimeout(5_000) { svc.sessions.statuses.first { it["ses_abc"]?.type == "busy" } }

        mock.pushEvent("global.disposed", """{"type":"global.disposed"}""")
        // Disposal badges the session and then reloads, and the reload is what restarts the activity
        // collector — so the restart proves the badge was already taken, and waiting for it is what
        // makes the assertion below about surviving the restart instead of racing it. Reporting idle
        // before that point would race too: the status map is fed by a separate collector that can
        // reach it before the disposal watcher runs, leaving the cancelled turn looking finished.
        assertTrue(
            log.awaitMessage(20_000, count = 2) { it == "INFO: Activity manager started" },
            "Disposal must reload the app and restart the activity collector; logs=${log.messages}",
        )

        // The cancelled turn then reports idle, which is what lets the badge show: live work
        // deliberately outranks a past error so a resumed row keeps spinning instead.
        mock.pushEvent("session.status", """{"sessionID":"ses_abc","status":{"type":"idle"}}""")

        val badged = withTimeoutOrNull(20_000) {
            svc.activity.activity.first { it["ses_abc"]?.kind == SessionActivityKindDto.ERROR }
        }
        assertNotNull(badged, "Disposal must leave a badge on the session it cancelled; logs=${log.messages}")
        assertEquals("/test/project", badged["ses_abc"]?.directory)
    }

    @Test
    fun `disposal with no busy session names nothing`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)
        mock.awaitSseConnection()

        val received = scope.async(start = CoroutineStart.UNDISPATCHED) {
            svc.chat.events.first { it is ChatEventDto.SessionInterrupted }
        }
        mock.pushEvent("global.disposed", """{"type":"global.disposed"}""")

        assertNull(withTimeoutOrNull(2_000) { received.await() })
        received.cancel()
    }

    /**
     * Deleting a worktree disposes only that worktree's CLI instance, and the global SSE stream
     * reports it as `server.instance.disposed` with the worktree's directory. Treating that as a
     * full app reload put every worktree into Loading and marked every running session interrupted.
     */
    @Test
    fun `instance disposal only interrupts its directory and does not reload the app`() = runBlocking {
        val svc = create()
        svc.connect()
        ready(svc)
        assertTrue(mock.awaitSseConnection(), "SSE client did not connect")

        mock.pushEvent("session.created", sessionLifecycle("session.created", "ses_wt", "/repo/wt"))
        mock.pushEvent("session.created", sessionLifecycle("session.created", "ses_main", "/repo/main"))
        withTimeout(5_000) {
            while (
                svc.sessions.sessionDirectory("ses_wt") != "/repo/wt" ||
                svc.sessions.sessionDirectory("ses_main") != "/repo/main"
            ) delay(10)
        }

        mock.pushEvent("session.status", sessionStatus("ses_wt", "busy"))
        mock.pushEvent("session.status", sessionStatus("ses_main", "busy"))
        withTimeout(5_000) {
            svc.sessions.statuses.first { it["ses_wt"]?.type == "busy" && it["ses_main"]?.type == "busy" }
        }

        val interrupted = Channel<String>(Channel.UNLIMITED)
        val events = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            svc.chat.events.collect {
                if (it is ChatEventDto.SessionInterrupted) interrupted.trySend(it.sessionID)
            }
        }
        val states = mutableListOf<KiloAppState>()
        val watch = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            svc.appState.collect { states.add(it) }
        }
        val configBefore = mock.requestCount("/global/config")

        mock.pushEvent(
            "server.instance.disposed",
            """{"directory":"/repo/wt","payload":{"type":"server.instance.disposed","properties":{"directory":"/repo/wt"}}}""",
        )

        assertEquals("ses_wt", withTimeout(5_000) { interrupted.receive() })
        assertNull(withTimeoutOrNull(300) { interrupted.receive() }, "sessions outside the disposed directory must not be interrupted")
        assertTrue(
            log.messages.any { it.contains("scoped to /repo/wt; skipping application reload") },
            "instance disposal must not trigger an app reload; logs=${log.messages}",
        )
        assertEquals(configBefore, mock.requestCount("/global/config"))
        assertTrue(states.none { it is KiloAppState.Loading }, "instance disposal must not put the app into Loading: $states")
        assertIs<KiloAppState.Ready>(svc.appState.value)

        events.cancel()
        watch.cancel()
    }

    @Test
    fun `directory-less instance disposal keeps the full reload fallback`() = runBlocking {
        val svc = create()
        svc.connect()
        val initial = ready(svc)
        assertTrue(mock.awaitSseConnection(), "SSE client did not connect")

        mock.pushEvent("session.created", sessionLifecycle("session.created", "ses_a", "/repo/a"))
        mock.pushEvent("session.created", sessionLifecycle("session.created", "ses_b", "/repo/b"))
        withTimeout(5_000) {
            while (
                svc.sessions.sessionDirectory("ses_a") != "/repo/a" ||
                svc.sessions.sessionDirectory("ses_b") != "/repo/b"
            ) delay(10)
        }
        mock.pushEvent("session.status", sessionStatus("ses_a", "busy"))
        mock.pushEvent("session.status", sessionStatus("ses_b", "busy"))
        withTimeout(5_000) {
            svc.sessions.statuses.first { it["ses_a"]?.type == "busy" && it["ses_b"]?.type == "busy" }
        }

        val interrupted = Channel<String>(Channel.UNLIMITED)
        val events = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            svc.chat.events.collect {
                if (it is ChatEventDto.SessionInterrupted) interrupted.trySend(it.sessionID)
            }
        }
        val before = mock.requestCount("/global/config")

        mock.pushEvent("server.instance.disposed", """{"type":"server.instance.disposed"}""")

        val ids = setOf(withTimeout(5_000) { interrupted.receive() }, withTimeout(5_000) { interrupted.receive() })
        assertEquals(setOf("ses_a", "ses_b"), ids)
        assertTrue(
            mock.awaitRequestCount("/global/config", before + 1),
            "directory-less disposal must trigger a full reload; logs=${log.messages}",
        )
        withTimeout(15_000) { svc.appState.first { it is KiloAppState.Ready && it.rev > initial.rev } }
        events.cancel()
    }

    /** One wrapped `session.created` GlobalEvent the CLI's global SSE endpoint would send. */
    private fun sessionLifecycle(type: String, id: String, dir: String): String =
        """{"directory":"$dir","payload":{"type":"$type","properties":{"sessionID":"$id","info":""" +
            """{"id":"$id","projectID":"prj","directory":"$dir","title":"T","version":"1",""" +
            """"time":{"created":1,"updated":2}}}}}"""

    private fun sessionStatus(id: String, type: String): String =
        """{"payload":{"type":"session.status","properties":{"sessionID":"$id","status":{"type":"$type","message":"Running..."}}}}"""

    @Test
    fun `restart lifecycle transitions correctly`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        // Restart should tear down and reconnect
        svc.restart()

        // Should transition back to Ready after restart
        ready(svc)

        assertIs<KiloAppState.Ready>(svc.appState.value)
        assertNotNull(svc.config)
        assertTrue(log.messages.any { it.contains("restart: requested") && it.contains("waiting for lifecycle mutex") })
        assertTrue(log.messages.any { it.contains("restart: acquired lifecycle mutex") })
        assertTrue(log.messages.any { it.contains("restart: complete") })
    }

    @Test
    fun `reconnect after SSE close restores Ready state`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        // Close SSE to trigger reconnect path
        mock.closeSse()

        // Should eventually recover to Connected/Ready through reconnect
        // (connection service reconnects SSE if process is alive — but
        // FakeCliServer returns no process, so it delegates to onReconnect
        // which calls reconnect() under mutex)
        withTimeout(15_000) {
            svc.appState.first { it is KiloAppState.Ready }
        }

        assertIs<KiloAppState.Ready>(svc.appState.value)
    }

    @Test
    fun `startup SSE timeout reconnects from Connecting`() = runBlocking {
        val server = StallingServer(mock)
        val svc = KiloBackendAppService.create(scope, server, log)
        svc.connect()

        ready(svc)

        assertTrue(server.count >= 2)
        assertTrue(log.messages.any { it.contains("SSE: connection timed out") })
        assertIs<KiloAppState.Ready>(svc.appState.value)
    }

    // ------ Profile DTO mapping tests ------

    @Test
    fun `ready dto maps profile fields`() = runBlocking {
        mock.profile = """{
            "profile":{
                "email":"alice@test.com",
                "name":"Alice",
                "organizations":[{"id":"org_1","name":"Acme","role":"ADMIN"}]
            },
            "balance":{"balance":42.5},
            "currentOrgId":"org_1"
        }""".trimIndent()
        val svc = create()
        svc.connect()

        ready(svc)

        val dto = appStateDto(svc.appState.value)
        // The mock only returns organizations and currentOrgId on the policy-scoped profile,
        // so these assertions fail if the backend drops the scope again.
        assertContains(mock.lastProfilePath.orEmpty(), "scope=policy")
        assertEquals("alice@test.com", dto.profile?.email)
        assertEquals("Alice", dto.profile?.name)
        assertEquals("ADMIN", dto.profile?.organizations?.firstOrNull()?.role)
        // The pinned CLI does not expose hasPersonalAccount yet; the mapper defaults it to true.
        assertTrue(dto.profile?.hasPersonalAccount ?: false)
        assertEquals(42.5, dto.profile?.balance?.balance)
        assertEquals("org_1", dto.profile?.currentOrgId)
    }

    @Test
    fun `ready dto honors hasPersonalAccount false from the policy profile`() = runBlocking {
        mock.profile = """{
            "profile":{
                "email":"alice@test.com",
                "name":"Alice",
                "organizations":[{"id":"org_1","name":"Acme","role":"ADMIN"}],
                "hasPersonalAccount":false
            },
            "balance":null,
            "currentOrgId":"org_1"
        }""".trimIndent()
        val svc = create()
        svc.connect()

        ready(svc)

        val dto = appStateDto(svc.appState.value)
        assertContains(mock.lastProfilePath.orEmpty(), "scope=policy")
        assertFalse(dto.profile?.hasPersonalAccount ?: true)
        assertEquals("org_1", dto.profile?.currentOrgId)
    }

    @Test
    fun `ready dto hides unknown profile amounts`() = runBlocking {
        mock.profile = """{
            "profile":{"email":"alice@test.com","name":"Alice"},
            "balance":{"balance":null},
            "kiloPass":{
                "currentPeriodBaseCreditsUsd":null,
                "currentPeriodUsageUsd":null,
                "currentPeriodBonusCreditsUsd":null,
                "nextBillingAt":null
            },
            "currentOrgId":null
        }""".trimIndent()
        val svc = create()
        svc.connect()

        ready(svc)

        val dto = appStateDto(svc.appState.value)
        assertEquals("alice@test.com", dto.profile?.email)
        assertNull(dto.profile?.balance)
        assertNull(dto.profile?.kiloPass)
    }

    @Test
    fun `refresh profile updates ready dto profile`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        // Update mock to return different profile
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Updated Alice"},"balance":{"balance":99.0},"currentOrgId":null}"""

        val fresh = svc.refreshProfile()
        assertNotNull(fresh)
        assertEquals("Updated Alice", fresh.profile.name)
        assertEquals("Updated Alice", appStateDto(svc.appState.value).profile?.name)
        assertEquals(99.0, appStateDto(svc.appState.value).profile?.balance?.balance)
    }

    @Test
    fun `logout clears ready profile on success`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertNotNull(svc.profile)
        mock.authRemoveStatus = 200
        val ok = svc.logout()

        assertTrue(ok)
        assertNull(svc.profile)
        assertNull(appStateDto(svc.appState.value).profile)
    }

    private val hostedSession = HostedIDs.session("cloud", "wrk_1", "ses_cloud")
    private val hostedNativeFeed = "/event?workspace=wrk_att_test"
    private val hostedSystemFeed = "/cloud-agent/event?workspace=wrk_att_test"
    private val hostedAttachPath = "/kilocode/session-host/session/cloud/ses_cloud/attach"

    /** Opens both hosted SSE feeds for one retained session, so logout has live state to drop. */
    private suspend fun hostedLive(svc: KiloBackendAppService, organization: String? = null) {
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            svc.hosted.systemEvents(HostedWorkspaceRefDto("cloud", "wrk_1"), "ses_cloud", organization).collect {}
        }
        svc.hosted.retain(hostedSession, organization)
        svc.hosted.messages(hostedSession, organization)
        assertTrue(mock.awaitFeed(hostedNativeFeed), "native stream did not open")
        assertTrue(mock.awaitFeed(hostedSystemFeed), "system stream did not open")
        assertTrue(mock.requestCount(hostedAttachPath) >= 1, "no attachment was minted")
    }

    @Test
    fun `logout resets hosted session state and asks the CLI to rebuild`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()
        ready(svc)
        hostedLive(svc)

        mock.authRemoveStatus = 200
        val ok = svc.logout()

        assertTrue(ok)
        assertEquals("/auth/kilo", mock.lastAuthDeletePath)
        assertEquals(1, mock.requestCount("/global/dispose"))
        assertTrue(mock.awaitRequestCount("/kilocode/session-host/attachment/wrk_att_test", 1), "attachment was not detached")
        assertTrue(svc.hosted.statuses.value.isEmpty(), "hosted statuses survived the sign-out")
        // The manager cancelled both transports, so the mock observes the client closing each feed.
        assertTrue(mock.awaitFeedClosed(hostedNativeFeed), "native stream stayed open")
        assertTrue(mock.awaitFeedClosed(hostedSystemFeed), "system stream stayed open")
        assertNull(svc.profile)
        assertNull(appStateDto(svc.appState.value).profile)
    }

    @Test
    fun `logout leaves the hosted manager usable for the next sign-in`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()
        ready(svc)
        hostedLive(svc)
        val attaches = mock.requestCount(hostedAttachPath)

        svc.logout()
        assertTrue(mock.awaitFeedClosed(hostedNativeFeed), "native stream stayed open")

        // A later sign-in is a different account: a fresh attachment must be minted through the
        // restarted manager and stream from it, not from the signed-out one.
        mock.hostedAttach =
            """{"attachmentID":"wrk_att_next","session":{"providerID":"cloud","sessionID":"ses_cloud"},"expiresAt":${System.currentTimeMillis() + 600_000}}"""
        svc.hosted.retain(hostedSession, null)
        svc.hosted.messages(hostedSession, null)

        assertTrue(mock.awaitFeed("/event?workspace=wrk_att_next"), "restarted manager did not open a native stream")
        assertTrue(mock.lastHostedMessagePath.orEmpty().contains("workspace=wrk_att_next"))
        assertEquals(attaches + 1, mock.requestCount(hostedAttachPath))
        assertEquals(1, mock.feedCount(hostedNativeFeed), "signed-out native feed reopened")
    }

    @Test
    fun `refused logout leaves hosted state and CLI untouched`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()
        ready(svc)
        hostedLive(svc)
        val attaches = mock.requestCount(hostedAttachPath)

        mock.authRemoveStatus = 200
        mock.authRemoveBody = "false"
        assertFalse(svc.logout())

        assertEquals("/auth/kilo", mock.lastAuthDeletePath)
        assertEquals(0, mock.requestCount("/global/dispose"))
        assertEquals(0, mock.feedClosedCount(hostedNativeFeed))
        assertEquals(0, mock.feedClosedCount(hostedSystemFeed))
        // The still-valid attachment keeps serving the retained session.
        svc.hosted.messages(hostedSession, null)
        assertTrue(mock.lastHostedMessagePath.orEmpty().contains("workspace=wrk_att_test"))
        assertEquals(attaches, mock.requestCount(hostedAttachPath))
        assertEquals("alice@test.com", svc.profile?.profile?.email)
    }

    @Test
    fun `logout completes while the CLI stalls the global dispose`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()
        ready(svc)
        hostedLive(svc)

        // A stalled CLI must not hold sign-out open: the dispose call runs on a bounded client, so
        // logout returns and the hosted state is dropped regardless.
        val gate = CountDownLatch(1)
        mock.disposeGate = gate
        try {
            assertTrue(
                withTimeout(20_000) { svc.logout() },
                "logout did not return while the CLI stalled the dispose",
            )
            assertTrue(mock.awaitFeedClosed(hostedNativeFeed), "native stream stayed open")
            assertTrue(svc.hosted.statuses.value.isEmpty(), "hosted statuses survived the sign-out")
            assertNull(svc.profile)
        } finally {
            gate.countDown()
        }
    }

    @Test
    fun `logout clears the signed-in snapshot before the global dispose`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()
        ready(svc)
        hostedLive(svc)

        // The dispose is held open, so the snapshot must already be cleared by the time the CLI
        // receives it: the rebuild is best-effort, the credential removal is final.
        val gate = CountDownLatch(1)
        mock.disposeGate = gate
        val call = async(Dispatchers.IO) { svc.logout() }
        try {
            assertTrue(mock.awaitRequestCount("/global/dispose", 1), "the dispose request never arrived")
            assertNull(svc.profile, "the signed-in profile survived the stalled dispose")
            assertNull(appStateDto(svc.appState.value).profile, "the ready snapshot kept the profile")
            assertTrue(svc.hosted.statuses.value.isEmpty(), "hosted statuses survived the sign-out")
        } finally {
            gate.countDown()
        }
        assertTrue(call.await(), "logout reported failure")
    }

    @Test
    fun `logout propagates cancellation while the global dispose is stalled`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()
        ready(svc)
        hostedLive(svc)

        // A cancelled caller must not be reported as a completed sign-out.
        val gate = CountDownLatch(1)
        mock.disposeGate = gate
        val reached = CompletableDeferred<Boolean>()
        val job = scope.launch {
            svc.logout()
            reached.complete(true)
        }
        try {
            assertTrue(mock.awaitRequestCount("/global/dispose", 1), "the dispose request never arrived")
            job.cancel()
        } finally {
            gate.countDown()
        }
        job.join()
        assertFalse(reached.isCompleted, "sign-out swallowed the cancellation")
        assertTrue(job.isCancelled, "sign-out swallowed the cancellation")
    }

    @Test
    fun `logout clears hosted session state while a restart holds the lifecycle mutex`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()
        ready(svc)
        hostedLive(svc)
        // A live status makes the "cleared" assertion below about state that really existed.
        mock.pushFeed(
            hostedNativeFeed,
            """{"type":"session.status","properties":{"sessionID":"ses_cloud","status":{"type":"busy"}}}""",
        )
        withTimeout(10_000) { svc.hosted.statuses.first { it[hostedSession]?.type == "busy" } }

        val profiles = mock.requestCount("/kilo/profile")
        val gate = CountDownLatch(1)
        var restarter: Job? = null
        try {
            // Park an app reload behind the gate. A reload already blocked in a CLI call cannot be
            // cancelled, so the restart's cancelAndJoin keeps the lifecycle mutex held.
            mock.responseGate = gate
            mock.pushEvent("global.disposed", "{}")
            assertTrue(mock.awaitRequestCount("/kilo/profile", profiles + 1), "the reload never reached the CLI")

            restarter = scope.launch { svc.restart() }
            val held = withTimeoutOrNull(10_000) {
                while (log.messages.none { it.contains("restart: acquired lifecycle mutex") }) delay(10)
                true
            }
            assertNotNull(held, "the restart never took the lifecycle mutex; logs=${log.messages}")

            // Release the field only: the parked request keeps its latch, so the mutex stays held
            // while sign-out's own calls are free to complete.
            mock.responseGate = null
            assertTrue(svc.logout(), "sign-out reported failure while the lifecycle was busy")
            assertTrue(restarter.isActive, "the restart had already finished, so the mutex was not held")
            assertTrue(
                log.messages.any { it.contains("Sign-out: lifecycle busy") },
                "sign-out waited for the mutex instead of dropping the hosted state",
            )
            assertNull(appStateDto(svc.appState.value).profile, "the signed-out snapshot kept the profile")
            assertTrue(svc.hosted.statuses.value.isEmpty(), "hosted statuses survived the sign-out")
            assertTrue(mock.awaitFeedClosed(hostedNativeFeed), "native stream stayed open")
            assertTrue(mock.awaitFeedClosed(hostedSystemFeed), "system stream stayed open")
            assertTrue(
                mock.awaitRequestCount("/kilocode/session-host/attachment/wrk_att_test", 1),
                "attachment was not detached",
            )
        } finally {
            mock.responseGate = null
            gate.countDown()
            restarter?.let { withTimeoutOrNull(20_000) { it.join() } }
        }
    }

    @Test
    fun `successful organization switch starts a fresh hosted context`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()
        ready(svc)
        hostedLive(svc)
        mock.pushFeed(
            hostedNativeFeed,
            """{"type":"session.status","properties":{"sessionID":"ses_cloud","status":{"type":"busy"}}}""",
        )
        withTimeout(10_000) { svc.hosted.statuses.first { it[hostedSession]?.type == "busy" } }
        val attaches = mock.requestCount(hostedAttachPath)

        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":"org_1"}"""
        svc.setOrganization("org_1")

        // A switch starts a fresh hosted context: the earlier streams stop and are not reused.
        assertTrue(mock.awaitFeedClosed(hostedNativeFeed), "native stream stayed open")
        assertTrue(mock.awaitFeedClosed(hostedSystemFeed), "system stream stayed open")
        assertTrue(svc.hosted.statuses.value.isEmpty(), "hosted statuses survived the switch")
        assertTrue(
            mock.awaitRequestCount("/kilocode/session-host/attachment/wrk_att_test", 1),
            "attachment was not detached",
        )
        assertEquals(attaches, mock.requestCount(hostedAttachPath), "old hosted owners survived the scope switch")

        svc.hosted.retain(hostedSession, "org_1")
        svc.hosted.messages(hostedSession, "org_1")

        assertEquals(attaches + 1, mock.requestCount(hostedAttachPath))
        assertTrue(mock.lastHostedAttachPath.orEmpty().contains("organizationID=org_1"))
    }

    @Test
    fun `same organization reauthorization rebinds hosted owners`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":"org_1"}"""
        val svc = create()
        svc.connect()
        ready(svc)
        hostedLive(svc, "org_1")
        val attaches = mock.requestCount(hostedAttachPath)

        mock.hostedAttach =
            """{"attachmentID":"wrk_att_next","session":{"providerID":"cloud","sessionID":"ses_cloud"},"expiresAt":${System.currentTimeMillis() + 600_000}}"""
        svc.setOrganization("org_1")

        assertTrue(mock.awaitFeedClosed(hostedNativeFeed), "retired native stream stayed open")
        assertTrue(mock.awaitFeedClosed(hostedSystemFeed), "retired system stream stayed open")
        assertTrue(mock.awaitRequestCount("/kilocode/session-host/attachment/wrk_att_test", 1))
        assertTrue(mock.awaitFeed("/event?workspace=wrk_att_next"), "replacement native stream did not reopen")
        assertTrue(mock.awaitFeed("/cloud-agent/event?workspace=wrk_att_next"), "replacement system stream did not reopen")
        assertEquals(attaches + 1, mock.requestCount(hostedAttachPath))
        assertTrue(mock.lastHostedAttachPath.orEmpty().contains("organizationID=org_1"))
    }

    @Test
    fun `refused organization switch leaves hosted state intact`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()
        ready(svc)
        hostedLive(svc)
        mock.pushFeed(
            hostedNativeFeed,
            """{"type":"session.status","properties":{"sessionID":"ses_cloud","status":{"type":"busy"}}}""",
        )
        withTimeout(10_000) { svc.hosted.statuses.first { it[hostedSession]?.type == "busy" } }
        val attaches = mock.requestCount(hostedAttachPath)

        mock.organizationSetStatus = 500
        var thrown = false
        try {
            svc.setOrganization("org_1")
        } catch (_: Exception) {
            thrown = true
        }

        assertTrue(thrown, "setOrganization with 500 should throw")
        assertEquals(0, mock.feedClosedCount(hostedNativeFeed))
        assertEquals(0, mock.feedClosedCount(hostedSystemFeed))
        assertEquals("busy", svc.hosted.statuses.value[hostedSession]?.type)
        assertEquals(attaches, mock.requestCount(hostedAttachPath))
    }

    @Test
    fun `set organization failure leaves profile unchanged`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        val before = svc.profile
        assertNotNull(before)

        mock.organizationSetStatus = 500
        var thrown = false
        try {
            svc.setOrganization("org_1")
        } catch (_: Exception) {
            thrown = true
        }
        assertTrue(thrown, "setOrganization with 500 should throw")
        // Profile should remain unchanged because organization switch failed before refreshProfile
        assertEquals(before.profile.email, svc.profile?.profile?.email)
    }

    @Test
    fun `start login failure propagates`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        mock.authorizeStatus = 500
        var thrown = false
        try {
            svc.startLogin(null)
        } catch (_: Exception) {
            thrown = true
        }
        assertTrue(thrown, "startLogin with 500 status should throw")
    }

    @Test
    fun `start login without code returns null code but url present`() = runBlocking {
        // Instructions without 'code:' — the regex match should return null
        mock.authorizeResponse = """{"url":"https://auth.kilo.ai/device","method":"code","instructions":"Open the URL in your browser to sign in"}"""
        val svc = create()
        svc.connect()

        ready(svc)

        val auth = svc.startLogin(null)
        assertNull(auth.code, "code should be null when instructions have no code: prefix")
        assertEquals("https://auth.kilo.ai/device", auth.verificationUrl)
    }

    @Test
    fun `complete login callback failure propagates`() = runBlocking {
        val svc = create()
        svc.connect()

        ready(svc)

        mock.callbackStatus = 500
        var thrown = false
        try {
            svc.completeLogin(null)
        } catch (_: Exception) {
            thrown = true
        }
        assertTrue(thrown, "completeLogin with 500 callback status should throw")
    }

    // ------ Account step profile sync tests ------

    @Test
    fun `complete login keeps the account when the profile read fails`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        mock.profileStatus = 500
        val failure = assertFailsWith<LoadFailure> { svc.completeLogin(null) }
        assertEquals("profile", failure.error.resource)
        assertEquals("alice@test.com", svc.profile?.profile?.email)
        assertEquals("alice@test.com", appStateDto(svc.appState.value).profile?.email)
    }

    @Test
    fun `set organization keeps the account when the profile read fails`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        mock.profileStatus = 500
        val failure = assertFailsWith<LoadFailure> { svc.setOrganization("org_1") }
        assertEquals("profile", failure.error.resource)
        assertEquals("alice@test.com", svc.profile?.profile?.email)
        assertEquals("alice@test.com", appStateDto(svc.appState.value).profile?.email)
    }

    @Test
    fun `complete login keeps the account when the profile read returns 400`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        mock.profileStatus = 400
        val failure = assertFailsWith<LoadFailure> { svc.completeLogin(null) }
        assertEquals("profile", failure.error.resource)
        assertEquals(400, failure.error.status)
        assertEquals("alice@test.com", svc.profile?.profile?.email)
        assertEquals("alice@test.com", appStateDto(svc.appState.value).profile?.email)
    }

    @Test
    fun `set organization keeps the account when the profile read returns 400`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        mock.profileStatus = 400
        val failure = assertFailsWith<LoadFailure> { svc.setOrganization("org_1") }
        assertEquals("profile", failure.error.resource)
        assertEquals(400, failure.error.status)
        assertEquals("alice@test.com", svc.profile?.profile?.email)
        assertEquals("alice@test.com", appStateDto(svc.appState.value).profile?.email)
    }

    @Test
    fun `complete login clears the account when nobody is signed in`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertNotNull(svc.profile, "the account must be published before the step")
        assertNotNull(appStateDto(svc.appState.value).profile, "the account must be published before the step")
        mock.profileStatus = 401
        assertNull(svc.completeLogin(null).profile)
        assertNull(svc.profile)
        assertNull(appStateDto(svc.appState.value).profile)
    }

    @Test
    fun `set organization clears the account when nobody is signed in`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertNotNull(svc.profile, "the account must be published before the step")
        assertNotNull(appStateDto(svc.appState.value).profile, "the account must be published before the step")
        mock.profileStatus = 401
        assertNull(svc.setOrganization("org_1"))
        assertNull(svc.profile)
        assertNull(appStateDto(svc.appState.value).profile)
    }

    @Test
    fun `refresh profile publishes no account when the profile read fails`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        mock.profileStatus = 500
        assertNull(svc.refreshProfile())
        assertNull(svc.profile)
        assertNull(appStateDto(svc.appState.value).profile)
    }

    @Test
    fun `startup keeps the app ready when the profile read fails`() = runBlocking {
        mock.profileStatus = 500
        val svc = create()
        svc.connect()

        ready(svc)

        assertNull(svc.profile)
        assertNull(appStateDto(svc.appState.value).profile)
    }

    // ------ Reload after an account step ------

    /**
     * An account step is followed by a CLI instance disposal, and the reload it triggers re-reads
     * the profile. A read that does not complete keeps the account the service already holds.
     */
    @Test
    fun `reload after an account step keeps the account when the profile read fails`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)
        assertEquals("alice@test.com", svc.profile?.profile?.email, "the account must be published before the reload")
        mock.awaitSseConnection()

        mock.profileStatus = 503
        mock.pushEvent("global.disposed", """{"type":"global.disposed"}""")
        awaitReload()

        assertIs<KiloAppState.Ready>(svc.appState.value, "the reload must not fail the app; logs=${log.messages}")
        assertEquals("alice@test.com", svc.profile?.profile?.email)
        assertEquals("alice@test.com", appStateDto(svc.appState.value).profile?.email)
    }

    @Test
    fun `reload after an account step keeps the account when the profile read returns 400`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)
        assertEquals("alice@test.com", svc.profile?.profile?.email, "the account must be published before the reload")
        mock.awaitSseConnection()

        mock.profileStatus = 400
        mock.pushEvent("global.disposed", """{"type":"global.disposed"}""")
        awaitReload()

        assertIs<KiloAppState.Ready>(svc.appState.value, "the reload must not fail the app; logs=${log.messages}")
        assertEquals("alice@test.com", svc.profile?.profile?.email)
        assertEquals("alice@test.com", appStateDto(svc.appState.value).profile?.email)
    }

    /**
     * A read that reports an error is a read that could not complete, not a signed-out answer, so a
     * reload keeps the account it holds instead of failing the whole load over an optional resource.
     */
    @Test
    fun `reload after an account step keeps the account when the profile read reports an error`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)
        assertEquals("alice@test.com", svc.profile?.profile?.email, "the account must be published before the reload")
        mock.awaitSseConnection()

        // A status the tolerant read does not map to a signed-out answer, so it reports an error.
        mock.profileStatus = 429
        mock.pushEvent("global.disposed", """{"type":"global.disposed"}""")
        awaitReload()

        assertIs<KiloAppState.Ready>(svc.appState.value, "the reload must not fail the app; logs=${log.messages}")
        assertEquals("alice@test.com", svc.profile?.profile?.email)
        assertEquals("alice@test.com", appStateDto(svc.appState.value).profile?.email)
    }

    /**
     * A definitive 401 is a signed-out answer: the reload publishes no account.
     */
    @Test
    fun `reload clears the account when the profile read answers signed out`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)
        assertNotNull(svc.profile, "the account must be published before the reload")
        mock.awaitSseConnection()

        mock.profileStatus = 401
        mock.pushEvent("global.disposed", """{"type":"global.disposed"}""")
        awaitReload()

        assertIs<KiloAppState.Ready>(svc.appState.value, "the reload must not fail the app; logs=${log.messages}")
        assertNull(svc.profile)
        assertNull(appStateDto(svc.appState.value).profile)
    }

    /**
     * Wait for the reload a disposed event triggers. The completion log lands after Ready is
     * published, so it also settles the state before a test reads it.
     */
    private suspend fun awaitReload() {
        assertTrue(
            log.awaitMessage(20_000, count = 2) { it == "INFO: Application started — config, profile, notifications loaded" },
            "a disposed event must reload the app; logs=${log.messages}",
        )
    }

    // ------ Refresh account tests ------

    @Test
    fun `refresh account keeps the account when the profile read fails`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertEquals("alice@test.com", svc.profile?.profile?.email)

        mock.profileStatus = 500
        val failure = assertFailsWith<LoadFailure> { svc.refreshAccount() }
        assertEquals("profile", failure.error.resource)
        assertEquals(500, failure.error.status)
        assertEquals("alice@test.com", svc.profile?.profile?.email)
        assertEquals("alice@test.com", appStateDto(svc.appState.value).profile?.email)
    }

    @Test
    fun `refresh account keeps the account when the profile read returns 400`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertEquals("alice@test.com", svc.profile?.profile?.email)

        mock.profileStatus = 400
        val failure = assertFailsWith<LoadFailure> { svc.refreshAccount() }
        assertEquals("profile", failure.error.resource)
        assertEquals(400, failure.error.status)
        assertEquals("alice@test.com", svc.profile?.profile?.email)
        assertEquals("alice@test.com", appStateDto(svc.appState.value).profile?.email)
    }

    @Test
    fun `refresh account clears the account when nobody is signed in`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        assertNotNull(svc.profile, "the account must be published before the refresh")
        assertNotNull(appStateDto(svc.appState.value).profile, "the account must be published before the refresh")
        mock.profileStatus = 401
        assertNull(svc.refreshAccount())
        assertNull(svc.profile)
        assertNull(appStateDto(svc.appState.value).profile)
    }

    @Test
    fun `refresh account publishes the account when the read succeeds`() = runBlocking {
        mock.profile = """{"profile":{"email":"alice@test.com","name":"Alice"},"balance":null,"currentOrgId":null}"""
        val svc = create()
        svc.connect()

        ready(svc)

        mock.profile = """{"profile":{"email":"bob@test.com","name":"Bob"},"balance":null,"currentOrgId":null}"""
        val fresh = svc.refreshAccount()
        assertNotNull(fresh)
        assertEquals("bob@test.com", fresh.profile.email)
        assertEquals("bob@test.com", svc.profile?.profile?.email)
        assertEquals("bob@test.com", appStateDto(svc.appState.value).profile?.email)
    }
}
