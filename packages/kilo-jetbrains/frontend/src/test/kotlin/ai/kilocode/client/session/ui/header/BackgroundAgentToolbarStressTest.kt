package ai.kilocode.client.session.ui.header

import ai.kilocode.client.session.background.BackgroundAgent
import ai.kilocode.client.session.background.BackgroundAgentStatus
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.UiInterceptors
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBList
import java.awt.Component
import java.awt.Container
import java.awt.event.MouseEvent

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

    fun `test unique job churn keeps trigger and live popup bounded`() {
        var slot = 1
        val toolbar = BackgroundAgentToolbar(false, { _, _ -> }, {}, {}, {}, avatarColor = { slot })
        toolbar.update(listOf(agent("job0")))
        layout(toolbar)
        val retained = checkNotNull(toolbar.triggerAvatar("job0")) as JBLabel
        val first = retained.icon

        toolbar.update(listOf(agent("job0")))
        assertSame(first, retained.icon)

        slot = 2
        toolbar.update(listOf(agent("job0", session = "ses_changed")))
        assertSame(retained, toolbar.triggerAvatar("job0"))
        assertNotSame(first, retained.icon)

        val popup = checkNotNull(capturePopup { click(retained) })
        val list = findList(popup.content)

        repeat(100) { i ->
            val count = 1 + i % 7
            val batch = (0 until count).map { n -> agent("job_${i}_$n") }
            toolbar.update(batch)
            layout(toolbar)
            assertEquals(count, toolbar.cachedIconCount())
            assertEquals(count, list.model.size)
            if (i > 0) assertNull(toolbar.triggerAvatar("job_${i - 1}_0"))
        }

        toolbar.update(emptyList())
        assertEquals(0, toolbar.cachedIconCount())
        assertTrue(popup.isDisposed)
    }

    private fun layout(toolbar: BackgroundAgentToolbar) {
        toolbar.setSize(400, 40)
        toolbar.doLayout()
        layoutTree(toolbar)
    }

    private fun layoutTree(component: Component) {
        if (component !is javax.swing.JComponent) return
        component.doLayout()
        component.components.forEach { layoutTree(it) }
    }

    private fun click(component: Component) {
        component.dispatchEvent(
            MouseEvent(
                component,
                MouseEvent.MOUSE_CLICKED,
                0,
                0,
                component.width / 2,
                component.height / 2,
                1,
                false,
                MouseEvent.BUTTON1,
            ),
        )
    }

    private fun capturePopup(action: () -> Unit): JBPopup? {
        var captured: JBPopup? = null
        val disposable = Disposer.newDisposable()
        UiInterceptors.registerPossible(
            disposable,
            object : UiInterceptors.UiInterceptor<JBPopup>(JBPopup::class.java) {
                override fun doIntercept(component: JBPopup) {
                    captured = component
                }
            },
        )
        return try {
            action()
            captured
        } finally {
            Disposer.dispose(disposable)
        }
    }

    private fun findList(component: Component): JBList<*> = findListOrNull(component) ?: error("ActiveList not found")

    private fun findListOrNull(component: Component): JBList<*>? {
        if (component is JBList<*>) return component
        if (component is Container) component.components.forEach { child ->
            findListOrNull(child)?.let { return it }
        }
        return null
    }

    private fun agent(
        job: String,
        session: String = "${job}_session",
        status: BackgroundAgentStatus = BackgroundAgentStatus.RUNNING,
    ) = BackgroundAgent(job = job, session = session, title = "Agent $job", status = status)
}
