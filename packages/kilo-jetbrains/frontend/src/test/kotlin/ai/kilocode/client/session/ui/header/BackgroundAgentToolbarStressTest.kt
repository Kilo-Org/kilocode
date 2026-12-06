package ai.kilocode.client.session.ui.header

import ai.kilocode.client.session.background.BackgroundAgent
import ai.kilocode.client.session.background.BackgroundAgentStatus
import com.intellij.testFramework.fixtures.BasePlatformTestCase

/**
 * Streaming-UI churn test for [BackgroundAgentToolbar], per this plugin's stress + leak requirement
 * for retained Swing surfaces that update their list on every poll.
 */
class BackgroundAgentToolbarStressTest : BasePlatformTestCase() {

    fun `test agent churn retains stable avatar controls and stays bounded`() {
        val toolbar = BackgroundAgentToolbar(false, { _, _ -> }, {}, {}, {})
        toolbar.update(listOf(agent("job1"), agent("job2"), agent("job3")))
        val first = toolbar.triggerAvatar("job1")
        val second = toolbar.triggerAvatar("job2")
        val third = toolbar.triggerAvatar("job3")
        assertNotNull(first)
        assertNotNull(second)
        assertNotNull(third)

        repeat(200) { i ->
            val count = 3 + i % 18
            toolbar.update((1..count).map { agent("job$it") })
            assertSame(first, toolbar.triggerAvatar("job1"))
            assertSame(second, toolbar.triggerAvatar("job2"))
            assertSame(third, toolbar.triggerAvatar("job3"))
            layout(toolbar)
            assertTrue(toolbar.visibleTriggerJobs().size <= 3)
        }

        toolbar.update(listOf(agent("job1"), agent("job2")))
        layout(toolbar)
        assertSame(first, toolbar.triggerAvatar("job1"))
        assertSame(second, toolbar.triggerAvatar("job2"))
        assertNull(toolbar.triggerAvatar("job3"))
        assertEquals(2, toolbar.visibleTriggerJobs().size)
    }

    private fun layout(toolbar: BackgroundAgentToolbar) {
        toolbar.setSize(400, 40)
        toolbar.doLayout()
        layoutTree(toolbar)
    }

    private fun layoutTree(component: java.awt.Component) {
        if (component !is javax.swing.JComponent) return
        component.doLayout()
        component.components.forEach { layoutTree(it) }
    }

    private fun agent(job: String) =
        BackgroundAgent(job = job, session = "${job}_session", title = "Agent $job", status = BackgroundAgentStatus.RUNNING)
}
