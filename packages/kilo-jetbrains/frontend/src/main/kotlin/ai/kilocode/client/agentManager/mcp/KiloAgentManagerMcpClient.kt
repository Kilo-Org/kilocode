@file:Suppress("UnstableApiUsage")

package ai.kilocode.client.agentManager.mcp

import ai.kilocode.client.app.kiloRoot
import ai.kilocode.log.KiloLog
import ai.kilocode.rpc.KiloAgentManagerMcpRpcApi
import ai.kilocode.rpc.dto.AgentManagerMcpRequestDto
import ai.kilocode.rpc.dto.AgentManagerMcpResponseDto
import ai.kilocode.rpc.dto.AgentManagerMcpStatusDto
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import fleet.rpc.client.durable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Frontend half of the Agent Manager MCP bridge.
 *
 * Collects tool calls sent by the backend HTTP server, executes them with Agent Manager services,
 * and returns JSON results. Also exposes status/toggle helpers for the Advanced settings UI.
 */
@Service(Service.Level.APP)
class KiloAgentManagerMcpClient internal constructor(
    private val cs: CoroutineScope,
    private val rpc: KiloAgentManagerMcpRpcApi?,
) {
    constructor(cs: CoroutineScope) : this(cs, null)

    private val started = AtomicBoolean()
    private val log = LOG
    private val handler = KiloAgentManagerMcpHandler()

    fun start() {
        if (!started.compareAndSet(false, true)) return
        cs.launch {
            while (isActive) {
                try {
                    collect()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    log.warn("Agent Manager MCP bridge disconnected", e)
                    delay(RETRY_MS)
                }
            }
        }
    }

    private suspend fun collect() {
        val api = rpc
        val block: suspend (KiloAgentManagerMcpRpcApi) -> Unit = { target ->
            target.requests().collect { request -> dispatch(target, request) }
        }
        if (api != null) block(api) else durable { block(KiloAgentManagerMcpRpcApi.getInstance()) }
    }

    private fun dispatch(api: KiloAgentManagerMcpRpcApi, request: AgentManagerMcpRequestDto) {
        cs.launch {
            val response = try {
                val payload = handler.handle(request.tool, request.arguments, request.directory)
                AgentManagerMcpResponseDto(request.id, ok = true, payload = payload)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log.warn("Agent Manager MCP tool ${request.tool} failed", e)
                AgentManagerMcpResponseDto(request.id, ok = false, error = e.message ?: "tool failed")
            }
            try {
                val block: suspend (KiloAgentManagerMcpRpcApi) -> Unit = { it.respond(response) }
                if (rpc != null) block(api) else durable { block(KiloAgentManagerMcpRpcApi.getInstance()) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                log.warn("Agent Manager MCP response could not be delivered", e)
            }
        }
    }

    suspend fun status(): AgentManagerMcpStatusDto = call { status() }

    suspend fun startServer(): AgentManagerMcpStatusDto = call { start() }

    suspend fun setEnabled(enabled: Boolean): AgentManagerMcpStatusDto = call { setEnabled(enabled) }

    suspend fun registerDirectory(directory: String): AgentManagerMcpStatusDto = call { registerDirectory(directory) }

    suspend fun ensureStarted() {
        runCatching { call { start() } }
    }

    suspend fun registerProject(project: Project) {
        val root = runCatching { project.kiloRoot() }.getOrNull() ?: return
        runCatching { registerDirectory(root) }.onFailure { err ->
            log.warn("Agent Manager MCP directory registration failed for $root", err)
        }
    }

    /** Kick off startup registration without delaying project open. */
    fun bootstrap(project: Project) {
        cs.launch {
            registerProject(project)
            ensureStarted()
        }
    }

    private suspend fun <T> call(block: suspend KiloAgentManagerMcpRpcApi.() -> T): T {
        val api = rpc
        return if (api != null) block(api) else durable { block(KiloAgentManagerMcpRpcApi.getInstance()) }
    }

    companion object {
        private val LOG = KiloLog.create(KiloAgentManagerMcpClient::class.java)
        private const val RETRY_MS = 500L
    }
}
