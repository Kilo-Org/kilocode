package ai.kilocode.backend.mcp

import ai.kilocode.backend.testing.TestLog
import ai.kilocode.rpc.dto.AgentManagerMcpResponseDto
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class KiloAgentManagerMcpServiceTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val services = mutableListOf<KiloAgentManagerMcpService>()

    @AfterTest
    fun tearDown() {
        services.forEach { it.dispose() }
        services.clear()
        scope.cancel()
    }

    private class Store(var value: Boolean = true) : AgentManagerMcpStore {
        override fun enabled(): Boolean = value
        override fun setEnabled(value: Boolean) {
            this.value = value
        }
    }

    private fun service(store: Store) = KiloAgentManagerMcpService(
        cs = scope,
        store = store,
        app = { null },
        createServer = { token, tools, invoke -> KiloAgentManagerMcpServer(token, tools, invoke) },
        log = TestLog(),
    ).also { services += it }

    @Test
    fun `defaults to enabled and starts and stops the loopback server`() = runBlocking {
        val store = Store()
        val service = service(store)
        val initial = service.status()
        assertTrue(initial.enabled)
        assertFalse(initial.running)
        assertEquals(null, initial.url)

        val started = service.start()
        assertTrue(started.enabled)
        assertTrue(started.running)
        assertTrue(started.url!!.startsWith("http://127.0.0.1:"))
        assertTrue(started.token!!.isNotBlank())
        assertTrue(started.config!!.contains(started.url!!))
        assertTrue(started.config!!.contains(started.token!!))

        val disabled = service.setEnabled(false)
        assertFalse(store.value)
        assertFalse(disabled.enabled)
        assertFalse(disabled.running)
        assertEquals(null, disabled.url)

        val enabled = service.setEnabled(true)
        assertTrue(store.value)
        assertTrue(enabled.enabled)
        assertTrue(enabled.running)
    }

    @Test
    fun `registration backoff grows with consecutive failures and caps`() {
        assertEquals(0L, mcpRegistrationBackoff(0))
        assertEquals(5_000L, mcpRegistrationBackoff(1))
        assertEquals(10_000L, mcpRegistrationBackoff(2))
        assertEquals(40_000L, mcpRegistrationBackoff(4))
        assertEquals(60_000L, mcpRegistrationBackoff(5))
        assertEquals(60_000L, mcpRegistrationBackoff(10))
    }

    @Test
    fun `active directories distinguish unavailable project manager from no open projects`() {
        assertEquals(listOf("/a", "/b"), activeKnownDirectories(null, listOf("/a", "/b")))
        assertEquals(emptyList(), activeKnownDirectories(emptyList(), listOf("/a", "/b")))
        assertEquals(listOf("/b"), activeKnownDirectories(listOf("/b"), listOf("/a", "/b")))
    }

    @Test
    fun `bridges tool calls to the frontend and returns its payload`() = runBlocking {
        val store = Store(value = true)
        val service = service(store)
        val status = service.start()
        assertTrue(status.running)
        val collector = scope.launch {
            service.requests().collect { request ->
                assertEquals("agent_manager_workflow_list", request.tool)
                assertEquals("/repo", request.directory)
                service.respond(
                    AgentManagerMcpResponseDto(
                        id = request.id,
                        ok = true,
                        payload = """{"workflows":[{"name":"pr-address-reviews"}]}""",
                    ),
                )
            }
        }
        // The service waits for a frontend subscriber before emitting requests.
        val client = HttpClient.newHttpClient()
        val body =
            """{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"agent_manager_workflow_list","arguments":{"directory":"/repo"}}}"""
        val request = HttpRequest.newBuilder(URI.create(status.url!!))
            .header("Authorization", "Bearer ${status.token}")
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .POST(HttpRequest.BodyPublishers.ofString(body))
            .build()
        val response = client.send(request, HttpResponse.BodyHandlers.ofString())
        assertEquals(200, response.statusCode())
        assertTrue(response.body().contains("pr-address-reviews"))
        collector.cancel()
    }

    @Test
    fun `returns a tool error when the frontend reports failure`() = runBlocking {
        val store = Store(value = true)
        val service = service(store)
        val status = service.start()
        val collector = scope.launch {
            service.requests().collect { request ->
                service.respond(AgentManagerMcpResponseDto(id = request.id, ok = false, error = "no project open"))
            }
        }
        val client = HttpClient.newHttpClient()
        val body = """{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"agent_manager_pr_status","arguments":{}}}"""
        val request = HttpRequest.newBuilder(URI.create(status.url!!))
            .header("Authorization", "Bearer ${status.token}")
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .POST(HttpRequest.BodyPublishers.ofString(body))
            .build()
        val response = client.send(request, HttpResponse.BodyHandlers.ofString())
        assertEquals(200, response.statusCode())
        assertTrue(response.body().contains("isError"))
        assertTrue(response.body().contains("no project open"))
        collector.cancel()
    }
}
