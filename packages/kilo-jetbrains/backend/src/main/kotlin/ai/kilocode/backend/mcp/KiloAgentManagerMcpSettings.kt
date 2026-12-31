package ai.kilocode.backend.mcp

import com.intellij.ide.util.PropertiesComponent

internal interface AgentManagerMcpStore {
    fun enabled(): Boolean
    fun setEnabled(value: Boolean)
}

private const val MCP_ENABLED_KEY = "kilo.agentManager.mcp.enabled"

internal class PropertiesAgentManagerMcpStore(
    private val properties: () -> PropertiesComponent = { PropertiesComponent.getInstance() },
) : AgentManagerMcpStore {
    override fun enabled(): Boolean = properties().getBoolean(MCP_ENABLED_KEY, true)

    override fun setEnabled(value: Boolean) {
        properties().setValue(MCP_ENABLED_KEY, value, true)
    }
}
