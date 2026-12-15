package ai.kilocode.client.session.ui.header

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.background.BackgroundAgent
import ai.kilocode.client.session.background.BackgroundAgentStatus
import ai.kilocode.client.testing.fire
import ai.kilocode.client.ui.active.ActiveItem
import ai.kilocode.client.ui.list.activeListCellBounds
import com.intellij.icons.AllIcons
import com.intellij.openapi.actionSystem.impl.ActionButton
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.AnimatedIcon
import com.intellij.ui.UiInterceptors
import com.intellij.ui.components.JBList
import java.awt.Component
import java.awt.Container
import java.awt.Point
import java.awt.event.InputEvent
import java.awt.event.MouseEvent
import javax.swing.JComponent

class BackgroundAgentToolbarTest : BasePlatformTestCase() {

    fun `test hidden with no agents and visible with one`() {
        val toolbar = toolbar()

        toolbar.update(emptyList())
        assertFalse(toolbar.isVisible)

        toolbar.update(listOf(agent("job1", BackgroundAgentStatus.RUNNING)))
        assertTrue(toolbar.isVisible)
    }

    fun `test trigger shows up to three avatars and an overflow count`() {
        val toolbar = toolbar()

        toolbar.update((1..5).map { agent("job$it", BackgroundAgentStatus.RUNNING) })
        layout(toolbar, 400)

        assertEquals(3, toolbar.visibleTriggerJobs().size)
        assertEquals("+2", toolbar.triggerCountText())
    }

    fun `test trigger falls back to a total count when narrow`() {
        val toolbar = toolbar()

        toolbar.update((1..5).map { agent("job$it", BackgroundAgentStatus.RUNNING) })
        layout(toolbar, 22)

        assertEquals(0, toolbar.visibleTriggerJobs().size)
        assertEquals("5", toolbar.triggerCountText())
    }

    fun `test three or fewer avatars keep their positions when one finishes`() {
        val toolbar = toolbar()

        toolbar.update(
            listOf(
                agent("done", BackgroundAgentStatus.COMPLETED),
                agent("running", BackgroundAgentStatus.RUNNING),
            ),
        )
        layout(toolbar, 400)

        assertEquals(listOf("done", "running"), toolbar.visibleTriggerJobs())
    }

    fun `test overflowing trigger prioritizes active agents`() {
        val toolbar = toolbar()

        toolbar.update(
            listOf(
                agent("done1", BackgroundAgentStatus.COMPLETED),
                agent("running", BackgroundAgentStatus.RUNNING),
                agent("done2", BackgroundAgentStatus.CANCELLED),
                agent("done3", BackgroundAgentStatus.ERROR),
            ),
        )
        layout(toolbar, 400)

        assertEquals(listOf("running", "done1", "done2"), toolbar.visibleTriggerJobs())
        assertEquals("+1", toolbar.triggerCountText())
    }

    fun `test row click opens its session`() {
        val opened = mutableListOf<Pair<String, String>>()
        val toolbar = toolbar(onOpen = { session, title -> opened.add(session to title) })

        toolbar.update(listOf(agent("job1", BackgroundAgentStatus.RUNNING, title = "Refactor", session = "ses_child1")))
        clickRow(popup(toolbar))

        assertEquals(listOf("ses_child1" to "Refactor"), opened)
    }

    fun `test row uses the standard list row shape`() {
        val toolbar = toolbar()
        toolbar.update(listOf(agent("job1", BackgroundAgentStatus.RUNNING, title = null)))

        val rows = popup(toolbar).items()

        assertEquals(1, rows.size)
        assertEquals(KiloBundle.message("session.header.agents.untitled"), rows.single().title)
        assertEquals(KiloBundle.message("session.header.agents.status.running"), rows.single().trailing)
        assertNotNull(rows.single().icon)
    }

    fun `test running row action stops only that agent`() {
        val cancelled = mutableListOf<String>()
        val toolbar = toolbar(onCancel = { cancelled.add(it) })

        toolbar.update(listOf(agent("job1", BackgroundAgentStatus.RUNNING)))
        val popup = popup(toolbar)
        val cell = popup.items().single().cells.single()

        assertEquals(KiloBundle.message("session.header.agents.stop"), cell.label)
        assertNull(cell.icon)
        assertFalse(cell.iconOnly)
        assertFalse(cell.alwaysVisible)
        assertNull(cell.action)
        popup.clickCell("job1", "stop")

        assertEquals(listOf("job1"), cancelled)
    }

    fun `test finished row action dismisses only that agent`() {
        val dismissed = mutableListOf<Set<String>>()
        val toolbar = toolbar(onDismiss = { dismissed.add(it) })

        toolbar.update(listOf(agent("job1", BackgroundAgentStatus.COMPLETED)))
        val popup = popup(toolbar)
        val cell = popup.items().single().cells.single()

        assertEquals(KiloBundle.message("session.header.agents.dismiss"), cell.label)
        assertEquals(AllIcons.Actions.Close, cell.icon)
        assertTrue(cell.iconOnly)
        assertFalse(cell.alwaysVisible)
        assertNull(cell.action)
        popup.clickCell("job1", "dismiss")

        assertEquals(listOf(setOf("job1")), dismissed)
    }

    fun `test stop all cancels only running jobs`() {
        val cancelled = mutableListOf<List<String>>()
        val toolbar = toolbar(onCancelAll = { cancelled.add(it) })

        toolbar.update(
            listOf(
                agent("job1", BackgroundAgentStatus.RUNNING),
                agent("job2", BackgroundAgentStatus.COMPLETED),
                agent("job3", BackgroundAgentStatus.RUNNING),
            ),
        )
        popup(toolbar).buttons().single { it.label() == KiloBundle.message("session.header.agents.stopAll", 2) }.click()

        assertEquals(listOf(listOf("job1", "job3")), cancelled)
    }

    fun `test clear finished dismisses only terminal jobs`() {
        val dismissed = mutableListOf<Set<String>>()
        val toolbar = toolbar(onDismiss = { dismissed.add(it) })

        toolbar.update(
            listOf(
                agent("job1", BackgroundAgentStatus.RUNNING),
                agent("job2", BackgroundAgentStatus.COMPLETED),
                agent("job3", BackgroundAgentStatus.CANCELLED),
            ),
        )
        popup(toolbar).buttons().single { it.label() == KiloBundle.message("session.header.agents.clearFinished") }.click()

        assertEquals(listOf(setOf("job2", "job3")), dismissed)
    }

    fun `test open all opens every listed agent`() {
        val opened = mutableListOf<String>()
        val toolbar = toolbar(onOpen = { session, _ -> opened.add(session) })

        toolbar.update(
            listOf(
                agent("job1", BackgroundAgentStatus.RUNNING, session = "ses1"),
                agent("job2", BackgroundAgentStatus.COMPLETED, session = "ses2"),
            ),
        )
        popup(toolbar).buttons().single { it.label() == KiloBundle.message("session.header.agents.openAll") }.click()

        assertEquals(listOf("ses1", "ses2"), opened)
    }

    fun `test readonly hides stop and dismiss but keeps open all`() {
        val toolbar = toolbar(readonly = true)

        toolbar.update(
            listOf(
                agent("job1", BackgroundAgentStatus.RUNNING),
                agent("job2", BackgroundAgentStatus.COMPLETED),
            ),
        )
        val content = popup(toolbar)

        assertTrue(content.items().all { it.cells.isEmpty() })
        assertEquals(listOf(KiloBundle.message("session.header.agents.openAll")), content.buttons().map { it.label() })
    }

    fun `test active rows come before terminal rows`() {
        val toolbar = toolbar()

        toolbar.update(
            listOf(
                agent("done", BackgroundAgentStatus.COMPLETED),
                agent("running", BackgroundAgentStatus.RUNNING),
            ),
        )
        val titles = popup(toolbar).items().map { it.title }

        assertEquals(listOf("Agent running", "Agent done"), titles)
    }

    fun `test dynamically added avatar opens and closes the popup`() {
        val toolbar = toolbar()
        toolbar.update(listOf(agent("job1", BackgroundAgentStatus.RUNNING)))
        layout(toolbar, 400)
        var intercepted: JBPopup? = null
        UiInterceptors.register(object : UiInterceptors.UiInterceptor<JBPopup>(JBPopup::class.java) {
            override fun doIntercept(component: JBPopup) {
                intercepted = component
            }
        })

        click(checkNotNull(toolbar.triggerAvatar("job1")))

        assertNotNull(intercepted)
        click(checkNotNull(toolbar.triggerAvatar("job1")))
        assertTrue(intercepted!!.isDisposed)
    }

    fun `test host padding ignores double click and opens on single click`() {
        val toolbar = toolbar()
        toolbar.update(listOf(agent("job1", BackgroundAgentStatus.RUNNING)))
        layout(toolbar, 400)
        var intercepted: JBPopup? = null
        val interceptor = object : UiInterceptors.UiInterceptor<JBPopup>(JBPopup::class.java) {
            override fun doIntercept(component: JBPopup) {
                intercepted = component
            }
        }
        val possible = Disposer.newDisposable()
        UiInterceptors.registerPossible(possible, interceptor)

        click(toolbar, count = 2, x = toolbar.width - 1)
        assertNull(intercepted)
        Disposer.dispose(possible)

        UiInterceptors.register(interceptor)
        click(toolbar, x = toolbar.width - 1)
        assertNotNull(intercepted)
        intercepted!!.cancel()
    }

    fun `test detached popup content does not steal live popup sync state`() {
        val toolbar = toolbar()
        toolbar.update(listOf(agent("job1", BackgroundAgentStatus.RUNNING)))
        layout(toolbar, 400)
        var intercepted: JBPopup? = null
        UiInterceptors.register(object : UiInterceptors.UiInterceptor<JBPopup>(JBPopup::class.java) {
            override fun doIntercept(component: JBPopup) {
                intercepted = component
            }
        })
        click(checkNotNull(toolbar.triggerAvatar("job1")))
        val live = Tree(checkNotNull(intercepted).content)
        val detached = popup(toolbar)

        toolbar.update(
            listOf(
                agent("job1", BackgroundAgentStatus.COMPLETED),
                agent("job2", BackgroundAgentStatus.RUNNING),
            ),
        )

        assertEquals(2, live.items().size)
        assertEquals(KiloBundle.message("session.header.agents.status.completed"), live.items().last().trailing)
        assertEquals(1, detached.items().size)

        toolbar.update(emptyList())
        assertTrue(intercepted!!.isDisposed)
    }

    fun `test waiting agent is prioritized and excluded from clear finished`() {
        val dismissed = mutableListOf<Set<String>>()
        val colors = mutableListOf<String>()
        val toolbar = toolbar(
            onDismiss = { dismissed.add(it) },
            avatarColor = { id -> colors.add(id).let { 3 } },
        )
        toolbar.update(
            listOf(
                agent("done", BackgroundAgentStatus.COMPLETED),
                agent("waiting", BackgroundAgentStatus.COMPLETED, session = "ses_waiting", waiting = true),
                agent("running", BackgroundAgentStatus.RUNNING),
            ),
        )
        layout(toolbar, 400)
        val popup = popup(toolbar)

        assertEquals(listOf("Agent waiting", "Agent running", "Agent done"), popup.items().map { it.title })
        assertEquals(KiloBundle.message("session.header.agents.needsInput"), popup.items().first().trailing)
        assertFalse(popup.items().first().icon is AnimatedIcon)
        assertTrue(popup.items()[1].icon is AnimatedIcon)
        assertEquals(KiloBundle.message("session.header.agents.waiting"), toolbar.triggerAvatar("waiting")?.toolTipText)
        assertTrue("ses_waiting" in colors)

        popup.buttons().single { it.label() == KiloBundle.message("session.header.agents.clearFinished") }.click()
        assertEquals(listOf(setOf("done")), dismissed)
    }

    private fun popup(toolbar: BackgroundAgentToolbar) = Tree(toolbar.popupContent())

    private fun clickRow(tree: Tree) {
        val list = tree.list()
        list.setSize(400, 300)
        list.doLayout()
        val bounds = checkNotNull(list.getCellBounds(0, 0))
        val point = Point(bounds.x + 8, bounds.y + bounds.height / 2)
        list.dispatchEvent(
            MouseEvent(list, MouseEvent.MOUSE_CLICKED, 0, 0, point.x, point.y, 1, false, MouseEvent.BUTTON1),
        )
    }

    private fun click(component: Component, count: Int = 1, x: Int = component.width / 2) {
        component.dispatchEvent(
            MouseEvent(
                component,
                MouseEvent.MOUSE_CLICKED,
                0,
                0,
                x,
                component.height / 2,
                count,
                false,
                MouseEvent.BUTTON1,
            ),
        )
    }

    private fun layout(toolbar: BackgroundAgentToolbar, width: Int) {
        toolbar.setSize(width, 40)
        toolbar.doLayout()
        layoutTree(toolbar)
    }

    private fun layoutTree(component: Component) {
        if (component !is JComponent) return
        component.doLayout()
        component.components.forEach { layoutTree(it) }
    }

    private fun ActionButton.label(): String? = action.templatePresentation.text

    private fun toolbar(
        readonly: Boolean = false,
        onOpen: (String, String) -> Unit = { _, _ -> },
        onCancel: (String) -> Unit = {},
        onCancelAll: (List<String>) -> Unit = {},
        onDismiss: (Set<String>) -> Unit = {},
        avatarColor: (String) -> Int? = { null },
    ) = BackgroundAgentToolbar(readonly, onOpen, onCancel, onCancelAll, onDismiss, avatarColor)

    private fun agent(
        job: String,
        status: BackgroundAgentStatus,
        title: String? = "Agent $job",
        session: String = "${job}_session",
        waiting: Boolean = false,
    ) = BackgroundAgent(job = job, session = session, title = title, status = status, waiting = waiting)

    private inner class Tree(root: Component) {
        private val items = buildList {
            fun visit(component: Component) {
                add(component)
                if (component is Container) component.components.forEach(::visit)
            }
            visit(root)
        }

        fun list(): JBList<*> = items.filterIsInstance<JBList<*>>().single()

        fun items(): List<ActiveItem> {
            val model = list().model
            return (0 until model.size).map { model.getElementAt(it) as ActiveItem }
        }

        fun buttons(): List<ActionButton> = items.filterIsInstance<ActionButton>()
            .filter { shown(it) && !it.label().isNullOrBlank() }

        fun clickCell(job: String, id: String) {
            val list = list()
            list.setSize(400, 300)
            list.doLayout()
            val index = items().indexOfFirst { it.key == job }
            assertTrue(index >= 0)
            list.selectedIndex = index
            val bounds = checkNotNull(activeListCellBounds(list, index, selected = true)[id])
            val x = bounds.centerX.toInt()
            val y = bounds.centerY.toInt()
            fire(
                list,
                MouseEvent(
                    list,
                    MouseEvent.MOUSE_PRESSED,
                    System.currentTimeMillis(),
                    InputEvent.BUTTON1_DOWN_MASK,
                    x,
                    y,
                    1,
                    false,
                    MouseEvent.BUTTON1,
                ),
            )
            fire(
                list,
                MouseEvent(
                    list,
                    MouseEvent.MOUSE_RELEASED,
                    System.currentTimeMillis(),
                    0,
                    x,
                    y,
                    1,
                    false,
                    MouseEvent.BUTTON1,
                ),
            )
        }

        private fun shown(component: Component): Boolean =
            generateSequence(component) { it.parent }.all { it.isVisible }
    }
}
