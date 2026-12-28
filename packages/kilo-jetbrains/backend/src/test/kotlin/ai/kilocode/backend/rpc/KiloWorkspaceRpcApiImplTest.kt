package ai.kilocode.backend.rpc

import ai.kilocode.backend.app.KiloAppState
import ai.kilocode.backend.app.KiloBackendAppService
import ai.kilocode.backend.testing.FakeCliServer
import ai.kilocode.backend.testing.MockCliServer
import ai.kilocode.backend.testing.TestLog
import ai.kilocode.rpc.dto.WorkspaceFileDto
import ai.kilocode.rpc.dto.ConfigPatchDto
import ai.kilocode.rpc.dto.KiloWorkspaceStatusDto
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class KiloWorkspaceRpcApiImplTest {
    private val mock = MockCliServer()
    private val log = TestLog()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val apps = mutableListOf<KiloBackendAppService>()

    @AfterTest
    fun tearDown() = runBlocking {
        apps.forEach { it.dispose() }
        apps.clear()
        scope.cancel()
        mock.close()
    }

    @Test
    fun `searches files and directories through core`() = runBlocking {
        mock.findFiles = """["src/Main.kt",".kilo/worktrees/hidden.kt"]"""
        mock.findDirectories = """["src/","docs/"]"""
        val dir = Files.createTempDirectory("kilo-search")
        try {
            val app = app()

            val result = KiloWorkspaceRpcApiImpl(app).searchFiles(dir.toString(), "src", 3)

            assertEquals(
                listOf(
                    WorkspaceFileDto("src", "src", directory = true),
                    WorkspaceFileDto("docs", "docs", directory = true),
                    WorkspaceFileDto("src/Main.kt", "Main.kt"),
                ),
                result.files,
            )
            assertEquals(2, mock.requestCount("/find/file"))
            assertTrue(mock.findFilePaths.any { it.contains("type=file") && it.contains("query=src") })
            assertTrue(mock.findFilePaths.any { it.contains("type=directory") && it.contains("query=src") })
        } finally {
            delete(dir)
        }
    }

    @Test
    fun `state maps unsupported workspace`() = runBlocking {
        val app = app()
        val rpc = KiloWorkspaceRpcApiImpl(app)

        val state = withTimeoutOrNull(15_000) {
            rpc.state("/${'$'}devcontainer.ij/abc@u~run~user~1001~podman~podman.sock/workspaces/project")
                .first { it.status == KiloWorkspaceStatusDto.UNSUPPORTED }
        }

        assertNotNull(state)
        assertEquals(KiloWorkspaceStatusDto.UNSUPPORTED, state.status)
        assertEquals("devcontainer_virtual_filesystem", state.error)
    }

    @Test
    fun `workspace config update patches project scope and reloads effective config`() = runBlocking {
        mock.workspaceConfig = """{"snapshot":false}"""
        val app = app()
        val rpc = KiloWorkspaceRpcApiImpl(app)

        assertEquals(false, rpc.config("/repo").snapshot)
        val config = rpc.updateConfig("/repo", ConfigPatchDto(snapshot = true))

        assertTrue(requireNotNull(mock.lastWorkspaceConfigPatchPath).contains("directory=%2Frepo"))
        assertEquals("{\"snapshot\":true}", mock.lastWorkspaceConfigPatchBody)
        assertEquals(true, config.snapshot)
    }

    @Test
    fun `reload replaces scoped restrictions without changing stored telemetry or granting unknown status`() = runBlocking {
        mock.config = """{"experimental":{"openTelemetry":false}}"""
        val app = app()
        val rpc = KiloWorkspaceRpcApiImpl(app)
        fun status() = appStateDto(app.appState.value).policy
        assertTrue(status().automatic && status().credentials)
        mock.policy = """{"status":"active","organization":"org","revision":0,"unrestricted":false,
            "client_configuration":{"disable_auto_approve":true,"disable_client_byok":true,"disable_telemetry":true}}"""
        assertTrue(rpc.reloadCoreSettings("/repo"))
        assertEquals("org", status().organization)
        assertEquals(0L, status().revision)
        assertFalse(status().automatic || status().credentials || status().telemetry || status().unrestricted)
        app.setTelemetryLevel(true)
        assertEquals(null, mock.lastTelemetryLevelBody)
        assertEquals(false, app.config?.telemetry)

        mock.policy = """{"status":"active","organization":"org","revision":1,"unrestricted":false,"client_configuration":{}}"""
        assertTrue(rpc.reloadCoreSettings("/repo"))
        assertTrue(status().automatic && status().credentials && status().telemetry)
        assertFalse(status().unrestricted)
        assertEquals(false, app.config?.telemetry)

        for (reason in listOf("update-required", "invalid", "unauthorized", "unavailable")) {
            mock.policy = """{"status":"unavailable","reason":"$reason","organization":"org"}"""
            assertTrue(rpc.reloadCoreSettings("/repo"))
            assertEquals(reason, status().reason)
            assertFalse(status().automatic || status().credentials || status().telemetry)
        }
        mock.policy = """{"status":"unavailable","organization":"org"}"""
        assertTrue(rpc.reloadCoreSettings("/repo"))
        assertEquals("unavailable", status().reason)
        assertEquals("org", status().organization)
        for (state in listOf("active", "disabled")) {
            mock.policy = """{"status":"$state","revision":-1}"""
            assertTrue(rpc.reloadCoreSettings("/repo"))
            assertFalse(status().available)
            assertEquals("invalid", status().reason)
        }
        mock.policy = """{"status":"personal"}"""
        assertTrue(rpc.reloadCoreSettings("/repo"))
        assertTrue(status().automatic && status().credentials && status().telemetry)
        assertEquals(null, status().organization)
        assertEquals(false, app.config?.telemetry)
    }

    @Test
    fun `reload core settings calls instance reload for the workspace`() = runBlocking {
        val app = app()

        assertTrue(KiloWorkspaceRpcApiImpl(app).reloadCoreSettings("/test project"))

        assertEquals(1, mock.requestCount("/instance/reload"))
        assertTrue(requireNotNull(mock.lastInstanceReloadPath).contains("directory="))
    }

    @Test
    fun `reload core settings reports a running session conflict`() = runBlocking {
        mock.instanceReloadStatus = 409
        val app = app()

        assertFalse(KiloWorkspaceRpcApiImpl(app).reloadCoreSettings("/repo"))
    }

    private suspend fun app(): KiloBackendAppService {
        val app = KiloBackendAppService.create(scope, FakeCliServer(mock), log).also { apps.add(it) }
        app.connect()
        val state = assertNotNull(
            withTimeoutOrNull(35_000) {
                app.appState.first {
                    it is KiloAppState.Ready || it is KiloAppState.Error || it is KiloAppState.MigrationRequired
                }
            },
            "App startup timed out in ${app.appState.value}; logs=${log.messages}",
        )
        assertIs<KiloAppState.Ready>(state, "App startup failed; logs=${log.messages}")
        return app
    }

    private fun delete(dir: java.nio.file.Path) {
        Files.walk(dir).use { paths ->
            paths.sorted(Comparator.reverseOrder()).forEach { Files.deleteIfExists(it) }
        }
    }
}
