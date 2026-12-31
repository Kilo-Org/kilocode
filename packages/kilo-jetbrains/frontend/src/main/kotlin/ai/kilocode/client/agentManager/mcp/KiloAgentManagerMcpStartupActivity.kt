package ai.kilocode.client.agentManager.mcp

import ai.kilocode.client.agentManager.AgentManagerPanelRegistry
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity

class KiloAgentManagerMcpStartupActivity : ProjectActivity {
    override suspend fun execute(project: Project) {
        val client = service<KiloAgentManagerMcpClient>()
        client.start()
        client.bootstrap(project)
    }
}
