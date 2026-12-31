package ai.kilocode.backend.mcp

import com.intellij.ide.util.PropertiesComponent
import com.intellij.testFramework.fixtures.BasePlatformTestCase

class KiloAgentManagerMcpSettingsTest : BasePlatformTestCase() {
    override fun setUp() {
        super.setUp()
        PropertiesComponent.getInstance().unsetValue(KEY)
    }

    override fun tearDown() {
        try {
            PropertiesComponent.getInstance().unsetValue(KEY)
        } finally {
            super.tearDown()
        }
    }

    fun `test mcp server is enabled by default and persists opt-out`() {
        val store = PropertiesAgentManagerMcpStore { PropertiesComponent.getInstance() }
        assertTrue(store.enabled())
        store.setEnabled(false)
        assertFalse(store.enabled())
        store.setEnabled(true)
        assertTrue(store.enabled())
    }

    private companion object {
        const val KEY = "kilo.agentManager.mcp.enabled"
    }
}
