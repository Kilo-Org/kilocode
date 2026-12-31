@file:Suppress("UnstableApiUsage")

package ai.kilocode.rpc

import ai.kilocode.rpc.dto.AgentManagerMcpRequestDto
import ai.kilocode.rpc.dto.AgentManagerMcpResponseDto
import ai.kilocode.rpc.dto.AgentManagerMcpStatusDto
import com.intellij.platform.rpc.RemoteApiProviderService
import fleet.rpc.RemoteApi
import fleet.rpc.Rpc
import fleet.rpc.remoteApiDescriptor
import kotlinx.coroutines.flow.Flow

/**
 * Control surface for the JetBrains Agent Manager MCP server.
 *
 * The backend owns the loopback HTTP server, its persisted enabled flag, and dynamic CLI MCP
 * registration. The frontend collects [requests] to execute tool calls with its Agent Manager
 * services and answers with [respond].
 */
@Rpc
interface KiloAgentManagerMcpRpcApi : RemoteApi<Unit> {
    companion object {
        suspend fun getInstance(): KiloAgentManagerMcpRpcApi =
            RemoteApiProviderService.resolve(remoteApiDescriptor<KiloAgentManagerMcpRpcApi>())
    }

    suspend fun status(): AgentManagerMcpStatusDto

    suspend fun start(): AgentManagerMcpStatusDto

    suspend fun setEnabled(enabled: Boolean): AgentManagerMcpStatusDto

    suspend fun registerDirectory(directory: String): AgentManagerMcpStatusDto

    suspend fun requests(): Flow<AgentManagerMcpRequestDto>

    suspend fun respond(response: AgentManagerMcpResponseDto)
}
