package ai.kilocode.backend.mcp

import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity

class KiloAgentManagerMcpStartupActivity : ProjectActivity {
    override suspend fun execute(project: Project) {
        val server = service<KiloAgentManagerMcpService>()
        project.basePath?.takeIf { it.isNotBlank() }?.let { server.registerDirectory(it) }
        server.start()
    }
}
