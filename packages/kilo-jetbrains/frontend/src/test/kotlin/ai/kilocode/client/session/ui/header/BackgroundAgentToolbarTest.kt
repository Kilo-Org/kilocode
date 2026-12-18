package ai.kilocode.client.session.ui.header

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.background.BackgroundAgent
import ai.kilocode.client.session.background.BackgroundAgentStatus
import ai.kilocode.client.session.views.SessionViewIcons
import ai.kilocode.client.testing.fire
import ai.kilocode.client.ui.PlainLabel
import ai.kilocode.client.ui.active.ActiveItem
import ai.kilocode.client.ui.list.ActiveList
import ai.kilocode.client.ui.list.activeListCellBounds
import ai.kilocode.client.ui.picker.popupBackground
import com.intellij.openapi.actionSystem.impl.ActionButton
import com.intellij.openapi.actionSystem.ex.ActionUtil
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.AnimatedIcon
import com.intellij.ui.UiInterceptors
import com.intellij.ui.components.JBList
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import java.awt.Component
import java.awt.Container
import java.awt.Point
import java.awt.event.InputEvent
import java.awt.event.MouseEvent
import javax.swing.JComponent
import javax.swing.JRootPane
import javax.swing.SwingUtilities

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

    fun `test finished row has no dismiss action`() {
        val toolbar = toolbar()

        toolbar.update(listOf(agent("job1", BackgroundAgentStatus.COMPLETED)))

        assertTrue(popup(toolbar).items().single().cells.isEmpty())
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

    fun `test readonly hides stop and clear but keeps open all`() {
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
        val intercepted = checkNotNull(capturePopup { click(checkNotNull(toolbar.triggerAvatar("job1"))) })

        click(checkNotNull(toolbar.triggerAvatar("job1")))
        assertTrue(intercepted.isDisposed)
    }

    fun `test host padding ignores double click and opens on single click`() {
        val toolbar = toolbar()
        toolbar.update(listOf(agent("job1", BackgroundAgentStatus.RUNNING)))
        layout(toolbar, 400)

        assertNull(capturePopup { click(toolbar, count = 2, x = toolbar.width - 1) })

        val intercepted = checkNotNull(capturePopup { click(toolbar, x = toolbar.width - 1) })
        intercepted.cancel()
    }

    fun `test detached popup content does not steal live popup sync state`() {
        val toolbar = toolbar()
        toolbar.update(listOf(agent("job1", BackgroundAgentStatus.RUNNING)))
        layout(toolbar, 400)
        val intercepted = checkNotNull(capturePopup { click(checkNotNull(toolbar.triggerAvatar("job1"))) })
        val live = Tree(intercepted.content)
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
        assertTrue(intercepted.isDisposed)
    }

    fun `test waiting agent is prioritized and uses custom avatar color`() {
        val colors = mutableListOf<String>()
        val toolbar = toolbar(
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
    }

    fun `test popup aligns header actions with padded list`() {
        val toolbar = toolbar()
        toolbar.update(
            listOf(
                agent("job1", BackgroundAgentStatus.RUNNING),
                agent("job2", BackgroundAgentStatus.RUNNING),
                agent("job3", BackgroundAgentStatus.COMPLETED),
            ),
        )
        val popup = popup(toolbar)
        val root = popup.root
        val layout = root.layout as BorderLayout
        val header = layout.getLayoutComponent(BorderLayout.NORTH) as JComponent
        val active = popup.activeList()
        val listInsets = active.border.getBorderInsets(active)
        val headerInsets = header.border.getBorderInsets(header)
        val status = popup.headerLabels().single { it.text == KiloBundle.message("session.header.agents.runningCount.many", 2) }
        val statusInsets = status.border.getBorderInsets(status)
        val buttons = popup.buttons()
        val stop = buttons.single { it.label() == KiloBundle.message("session.header.agents.stopAll", 2) }
        val open = buttons.single { it.label() == KiloBundle.message("session.header.agents.openAll") }

        assertNull(layout.getLayoutComponent(BorderLayout.SOUTH))
        assertNull((header.layout as BorderLayout).getLayoutComponent(BorderLayout.CENTER))
        assertEquals(JBUI.CurrentTheme.Popup.Selection.LEFT_RIGHT_INSET.get(), listInsets.left)
        assertEquals(listInsets.left, listInsets.right)
        assertEquals(0, headerInsets.left)
        assertEquals(0, headerInsets.right)
        assertEquals(listInsets.left + JBUI.CurrentTheme.Popup.Selection.innerInsets().left, statusInsets.left)
        assertEquals(popupBackground, active.background)
        assertEquals(popupBackground, active.viewport().background)
        assertEquals(popupBackground, active.viewport().view.background)
        assertEquals(popupBackground, popup.list().background)
        assertTrue(SwingUtilities.isDescendingFrom(stop, (header.layout as BorderLayout).getLayoutComponent(BorderLayout.WEST)))
        assertTrue(SwingUtilities.isDescendingFrom(open, (header.layout as BorderLayout).getLayoutComponent(BorderLayout.EAST)))
        assertEquals(true, stop.action.templatePresentation.getClientProperty(ActionUtil.SHOW_TEXT_IN_TOOLBAR))
        assertNull(open.action.templatePresentation.getClientProperty(ActionUtil.SHOW_TEXT_IN_TOOLBAR))
        assertEquals(SessionViewIcons.openDiff, open.action.templatePresentation.icon)
    }

    fun `test popup status uses natural agent wording`() {
        val toolbar = toolbar()

        toolbar.update(listOf(agent("running", BackgroundAgentStatus.RUNNING)))
        assertEquals(
            listOf(KiloBundle.message("session.header.agents.runningCount.one")),
            popup(toolbar).visibleHeaderLabels().map { it.text },
        )

        toolbar.update(
            listOf(
                agent("done1", BackgroundAgentStatus.COMPLETED),
                agent("done2", BackgroundAgentStatus.COMPLETED),
            ),
        )
        assertEquals(
            listOf(KiloBundle.message("session.header.agents.done.many", 2)),
            popup(toolbar).visibleHeaderLabels().map { it.text },
        )
    }

    fun `test live popup keeps needs input beside stop and clears only finished jobs`() {
        val cleared = mutableListOf<Set<String>>()
        val toolbar = toolbar(onClear = { cleared.add(it) })
        val running = listOf(agent("a", BackgroundAgentStatus.RUNNING), agent("b", BackgroundAgentStatus.RUNNING))
        toolbar.update(running)
        layout(toolbar, 400)
        val popup = checkNotNull(capturePopup { click(checkNotNull(toolbar.triggerAvatar("a"))) })
        try {
            val clear = KiloBundle.message("session.header.agents.clear")
            val stop = KiloBundle.message("session.header.agents.stopAll", 2)
            val waiting = agent("waiting", BackgroundAgentStatus.COMPLETED, waiting = true)
            toolbar.update(running + waiting)
            assertFalse(Tree(popup.content).buttons().any { it.label() == clear })

            toolbar.update(running + waiting + agent("done", BackgroundAgentStatus.COMPLETED))
            val tree = Tree(popup.content)
            val notice = tree.labels().single { it.text == KiloBundle.message("session.header.agents.needsInput") }
            assertTrue(notice.isVisible && notice.parent.isVisible)
            assertTrue(tree.buttons().any { it.label() == stop })
            tree.buttons().single { it.label() == clear }.click()
            assertEquals(listOf(setOf("done")), cleared)
            assertFalse(popup.isDisposed)

            toolbar.update(running)
            assertFalse(notice.isVisible)
        } finally {
            toolbar.closePopup()
        }
    }

    fun `test live popup fits every row until reaching two thirds of the frame`() {
        val toolbar = toolbar()
        val one = listOf(agent("a", BackgroundAgentStatus.RUNNING))
        toolbar.update(one)
        val root = layout(toolbar, 400)
        val popup = checkNotNull(capturePopup { click(checkNotNull(toolbar.triggerAvatar("a"))) })
        try {
            val list = Tree(popup.content).activeList()
            val initial = list.preferredSize.height
            val height = list.parent.preferredSize.height

            toolbar.update((1..3).map { agent("j$it", BackgroundAgentStatus.RUNNING) })
            assertTrue(list.preferredSize.height > initial)
            assertEquals(list.preferredHeight(list.preferredSize.width), list.preferredSize.height)
            assertTrue(popup.size.height > height)

            toolbar.update((1..40).map { agent("j$it", BackgroundAgentStatus.RUNNING) })
            assertEquals(root.height * 2 / 3, popup.size.height)
            assertEquals(list.parent.preferredSize, popup.size)

            toolbar.update(one)
            assertEquals(initial, list.preferredSize.height)
            assertEquals(height, popup.size.height)
        } finally {
            toolbar.closePopup()
        }
    }

    fun `test live popup expands to the widest agent until reaching two thirds of the frame`() {
        val toolbar = toolbar()
        toolbar.update(listOf(agent("a", BackgroundAgentStatus.RUNNING, title = "Short agent")))
        val root = layout(toolbar, 1200)
        val popup = checkNotNull(capturePopup { click(checkNotNull(toolbar.triggerAvatar("a"))) })
        try {
            val list = Tree(popup.content).activeList()
            val initial = list.parent.preferredSize.width
            assertEquals(JBUI.scale(380), initial)

            toolbar.update(
                listOf(agent("a", BackgroundAgentStatus.RUNNING, title = "Plan a picnic location everyone can reach comfortably")),
            )
            val resized = list.parent.preferredSize.width
            assertTrue("resized=$resized measured=${list.preferredWidth()} initial=$initial", resized > initial)
            assertEquals(resized, popup.size.width)

            toolbar.update(
                listOf(agent("a", BackgroundAgentStatus.RUNNING, title = "Extremely wide background agent ".repeat(100))),
            )
            assertEquals(root.width * 2 / 3, popup.size.width)
        } finally {
            popup.cancel()
        }
    }

    fun `test clear beside done label clears every agent`() {
        val cleared = mutableListOf<Set<String>>()
        val toolbar = toolbar(onClear = { cleared.add(it) })
        toolbar.update(
            listOf(
                agent("done1", BackgroundAgentStatus.COMPLETED),
                agent("done2", BackgroundAgentStatus.CANCELLED),
                agent("done3", BackgroundAgentStatus.ERROR),
            ),
        )
        val popup = popup(toolbar)
        val label = popup.visibleHeaderLabels().single()
        val clear = popup.buttons().single { it.label() == KiloBundle.message("session.header.agents.clear") }

        assertEquals(KiloBundle.message("session.header.agents.done.many", 3), label.text)
        assertTrue(SwingUtilities.isDescendingFrom(clear, label.parent))
        clear.click()

        assertEquals(listOf(setOf("done1", "done2", "done3")), cleared)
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

    private fun layout(toolbar: BackgroundAgentToolbar, width: Int, height: Int = 600): JRootPane {
        val root = JRootPane()
        root.contentPane.layout = null
        root.contentPane.add(toolbar)
        root.setSize(width, height)
        toolbar.setSize(width, 40)
        toolbar.doLayout()
        layoutTree(toolbar)
        return root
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
        onClear: (Set<String>) -> Unit = {},
        avatarColor: (String) -> Int? = { null },
    ) = BackgroundAgentToolbar(readonly, onOpen, onCancel, onCancelAll, onClear, avatarColor)

    private fun agent(
        job: String,
        status: BackgroundAgentStatus,
        title: String? = "Agent $job",
        session: String = "${job}_session",
        waiting: Boolean = false,
    ) = BackgroundAgent(job = job, session = session, title = title, status = status, waiting = waiting)

    private inner class Tree(val root: JComponent) {
        private val items = buildList {
            fun visit(component: Component) {
                add(component)
                if (component is Container) component.components.forEach(::visit)
            }
            visit(root)
        }

        fun list(): JBList<*> = items.filterIsInstance<JBList<*>>().single()

        fun activeList(): ActiveList = items.filterIsInstance<ActiveList>().single()

        fun labels(): List<PlainLabel> = items.filterIsInstance<PlainLabel>()

        fun headerLabels(): List<PlainLabel> = labels().filter { SwingUtilities.isDescendingFrom(it, header()) }

        fun visibleHeaderLabels(): List<PlainLabel> = headerLabels().filter(::shown)

        private fun header(): Component =
            (root.layout as BorderLayout).getLayoutComponent(BorderLayout.NORTH)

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
