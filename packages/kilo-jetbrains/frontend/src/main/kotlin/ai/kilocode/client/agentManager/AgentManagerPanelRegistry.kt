package ai.kilocode.client.agentManager

import com.intellij.openapi.components.Service
import java.util.concurrent.atomic.AtomicReference

/** Lets project-level automation reach the open Agent Manager panel without making it a service. */
@Service(Service.Level.PROJECT)
internal class AgentManagerPanelRegistry {
    private val current = AtomicReference<AgentManagerPanel?>()

    fun register(panel: AgentManagerPanel) {
        current.set(panel)
    }

    fun unregister(panel: AgentManagerPanel) {
        current.compareAndSet(panel, null)
    }

    val panel: AgentManagerPanel?
        get() = current.get()
}
