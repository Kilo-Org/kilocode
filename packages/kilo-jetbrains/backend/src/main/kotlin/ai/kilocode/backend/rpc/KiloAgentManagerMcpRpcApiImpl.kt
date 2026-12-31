package ai.kilocode.backend.rpc

import ai.kilocode.backend.mcp.KiloAgentManagerMcpService
import ai.kilocode.rpc.KiloAgentManagerMcpRpcApi
import ai.kilocode.rpc.dto.AgentManagerMcpRequestDto
import ai.kilocode.rpc.dto.AgentManagerMcpResponseDto
import ai.kilocode.rpc.dto.AgentManagerMcpStatusDto
import com.intellij.openapi.components.service
import kotlinx.coroutines.flow.Flow

internal class KiloAgentManagerMcpRpcApiImpl : KiloAgentManagerMcpRpcApi {
    private fun service(): KiloAgentManagerMcpService = service<KiloAgentManagerMcpService>()

    override suspend fun status(): AgentManagerMcpStatusDto = service().status()

    override suspend fun start(): AgentManagerMcpStatusDto = service().start()

    override suspend fun setEnabled(enabled: Boolean): AgentManagerMcpStatusDto = service().setEnabled(enabled)

    override suspend fun registerDirectory(directory: String): AgentManagerMcpStatusDto =
        service().registerDirectory(directory)

    override suspend fun requests(): Flow<AgentManagerMcpRequestDto> = service().requests()

    override suspend fun respond(response: AgentManagerMcpResponseDto) {
        service().respond(response)
    }
}
