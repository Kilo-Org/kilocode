package ai.kilocode.client.session.ui.header

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.SpinnerIcon
import ai.kilocode.client.session.background.BackgroundAgent
import ai.kilocode.client.session.background.BackgroundAgentStatus
import ai.kilocode.client.session.ui.style.SessionUiStyle
import ai.kilocode.client.session.views.todo.TodoListPanel
import ai.kilocode.client.testing.fire
import ai.kilocode.client.testing.lineColor
import ai.kilocode.client.testing.rowTitle
import ai.kilocode.client.ui.PlainLabel
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.active.ActiveItem
import ai.kilocode.client.ui.list.ActiveList
import ai.kilocode.client.ui.picker.popupBackground
import ai.kilocode.rpc.dto.TodoDto
import com.intellij.icons.AllIcons
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.UiInterceptors
import com.intellij.ui.components.JBList
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.NamedColorUtil
import com.intellij.util.ui.UIUtil
import java.awt.BorderLayout
import java.awt.Component
import java.awt.Container
import java.awt.event.MouseEvent
import java.awt.image.BufferedImage
import javax.swing.Icon
import javax.swing.JComponent
import javax.swing.JRootPane

class TodoToolbarTest : BasePlatformTestCase() {

    fun `test trigger excludes cancelled and prefers in progress title`() {
        val toolbar = TodoToolbar()
        toolbar.setBusy(true)

        toolbar.update(listOf(todo("ignored", "cancelled")))
        assertFalse(toolbar.isVisible)

        toolbar.update(
            listOf(
                todo("Done", "completed"),
                todo("Next", "pending"),
                todo("Assign agent to task", "in_progress"),
                todo("Cancelled", "cancelled"),
            ),
        )

        assertTrue(toolbar.isVisible)
        assertEquals("1/3", toolbar.countText())
        assertEquals("Assign agent to task", toolbar.currentText())
        assertTrue(toolbar.currentVisible())
        assertEquals("1/3 todos complete", toolbar.ringComponent().toolTipText)
    }

    fun `test active title shows only while the session is busy`() {
        val toolbar = TodoToolbar()
        toolbar.setBusy(true)
        toolbar.update(
            listOf(
                todo("Done", "completed"),
                todo("Rebuild plugin ZIP", "in_progress"),
                todo("Next", "pending"),
            ),
        )
        assertTrue(toolbar.currentVisible())

        toolbar.setBusy(false)

        assertTrue(toolbar.isVisible)
        assertFalse(toolbar.currentVisible())
        assertEquals("1/3", toolbar.countText())
        assertEquals("Rebuild plugin ZIP", toolbar.currentText())

        toolbar.setBusy(true)

        assertTrue(toolbar.currentVisible())
    }

    fun `test progress ring paints completed active and pending sectors`() {
        val toolbar = TodoToolbar()
        toolbar.update(
            listOf(
                todo("Done", "completed"),
                todo("Working", "in_progress"),
                todo("Pending", "pending"),
            ),
        )

        val colors = paint(checkNotNull(toolbar.ringIcon())).colors()

        assertTrue(SessionUiStyle.Timeline.SUCCESS.rgb in colors)
        assertTrue(JBUI.CurrentTheme.Link.Foreground.ENABLED.rgb in colors)
        assertTrue(NamedColorUtil.getInactiveTextColor().rgb in colors)
    }

    fun `test all completed uses checked ring and hides current title`() {
        val toolbar = TodoToolbar()
        toolbar.update(
            listOf(
                todo("One", "completed"),
                todo("Two", "completed"),
                todo("Cancelled", "cancelled"),
            ),
        )

        assertEquals("2/2", toolbar.countText())
        assertFalse(toolbar.currentVisible())
        assertEquals(SessionUiStyle.Timeline.SUCCESS, toolbar.countForeground())
        assertEquals("All 2 todos complete", toolbar.ringComponent().toolTipText)
        assertSame(toolbar.ringIcon(), Tree(toolbar.popupContent()).labels().last().icon)
        val image = paint(checkNotNull(toolbar.ringIcon()))
        val green = SessionUiStyle.Timeline.SUCCESS.rgb
        assertTrue(green in image.colors())
        val middle = image.width / 3 until image.width * 2 / 3
        assertTrue("checkmark inside ring", middle.any { x -> middle.any { y -> image.getRGB(x, y) == green } })
    }

    fun `test completed todos stay dismissed until the todo list changes`() {
        val toolbar = TodoToolbar()
        val done = listOf(todo("One", "completed"), todo("Two", "completed"))
        toolbar.update(done)

        toolbar.dismissCompleted()

        assertFalse(toolbar.isVisible)
        toolbar.update(
            done,
            listOf(BackgroundAgent("job", "session", "Agent", BackgroundAgentStatus.RUNNING)),
        )
        assertFalse(toolbar.isVisible)

        toolbar.update(listOf(todo("Next", "pending")))
        assertTrue(toolbar.isVisible)
    }

    fun `test incomplete todos are not dismissed`() {
        val toolbar = TodoToolbar()
        toolbar.update(listOf(todo("Done", "completed"), todo("Next", "pending")))

        toolbar.dismissCompleted()

        assertTrue(toolbar.isVisible)
    }

    fun `test more than twelve todos paint a continuous progress arc over the track`() {
        val toolbar = TodoToolbar()
        toolbar.update(List(7) { todo("Done $it", "completed") } + List(7) { todo("Working $it", "in_progress") })
        val image = paint(checkNotNull(toolbar.ringIcon()))
        val colors = image.colors()
        assertTrue(SessionUiStyle.Timeline.SUCCESS.rgb in colors)
        assertTrue(NamedColorUtil.getInactiveTextColor().rgb in colors)
        assertFalse(JBUI.CurrentTheme.Link.Foreground.ENABLED.rgb in colors)
        assertEquals(0, image.getRGB(image.width / 2, image.height / 2))
    }

    fun `test popup uses transcript checkboxes and retains activity indicators`() {
        val toolbar = TodoToolbar()
        val todos = listOf(
            todo("Done", "completed"),
            todo("Assign agent to task", "in_progress"),
            todo("Next", "pending"),
            todo("Cancelled", "cancelled"),
        )
        toolbar.update(todos)
        val transcript = TodoListPanel(todos).components.filterIsInstance<PlainLabel>().associateBy { it.text }
        val tree = Tree(toolbar.popupContent())
        val rows = tree.items().associateBy { it.title }

        assertEquals(transcript.getValue("Done").icon, rows.getValue("Done").icon)
        assertTrue(rows["Done"]?.muted == true)
        assertSame(SpinnerIcon.icon, rows.getValue("Assign agent to task").icon)
        assertEquals(transcript.getValue("Next").icon, rows.getValue("Next").icon)
        assertEquals(AllIcons.Actions.Cancel, rows["Cancelled"]?.icon)
        assertTrue(rows["Cancelled"]?.muted == true)
        assertEquals("Assign agent to task", (tree.list().selectedValue as ActiveItem).title)
        assertEquals(popupBackground, tree.activeList().background)
        assertEquals(popupBackground, tree.list().background)
        val header = tree.header()
        val listInsets = tree.activeList().border.getBorderInsets(tree.activeList())
        val labels = tree.labels()
        assertEquals(0, header.border.getBorderInsets(header).left)
        assertEquals(
            listInsets.left + JBUI.CurrentTheme.Popup.Selection.innerInsets().left,
            labels.first().border.getBorderInsets(labels.first()).left,
        )
        assertEquals(
            listInsets.right + JBUI.CurrentTheme.Popup.Selection.innerInsets().right,
            labels.last().border.getBorderInsets(labels.last()).right,
        )
        assertEquals(
            listOf(KiloBundle.message("session.part.todo.title"), "1/3"),
            labels.map { it.text },
        )
    }

    fun `test todo popup header matches the agent toolbar header`() {
        val agents = BackgroundAgentToolbar(false, { _, _ -> }, {}, {}, {})
        agents.update(listOf(BackgroundAgent("job", "child", "Research", BackgroundAgentStatus.COMPLETED)))
        val todos = TodoToolbar()
        todos.update(listOf(todo("Research", "completed")))

        val reference = Tree(agents.popupContent())
        val popup = Tree(todos.popupContent())
        val status = reference.labels().single()
        assertEquals(reference.header().preferredSize.height, popup.header().preferredSize.height)
        assertEquals(reference.header().insets, popup.header().insets)
        for (label in popup.labels()) {
            assertEquals(status.font, label.font)
            assertEquals(status.foreground, label.foreground)
            assertEquals(status.insets.left, label.insets.left + label.insets.right)
        }
    }

    fun `test hover selects completed rows and assigned todo opens its agent`() {
        val opened = mutableListOf<Pair<String, String>>()
        lateinit var popup: JBPopup
        val toolbar = TodoToolbar { session, title ->
            assertTrue("close before navigating", popup.isDisposed)
            opened.add(session to title)
        }
        toolbar.update(
            listOf(
                todo("Research and summarize Apple", "in_progress"),
                todo("Verify all artifacts", "pending"),
            ),
            listOf(
                BackgroundAgent(
                    job = "job1",
                    session = "ses_apple",
                    title = "Research Apple company overview",
                    status = BackgroundAgentStatus.RUNNING,
                ),
            ),
        )
        // The child can disappear from the latest job snapshot after completion; keep the assignment
        // with the retained todo so the completed row still opens the same transcript.
        toolbar.update(
            listOf(
                todo("Research and summarize Apple", "completed"),
                todo("Verify all artifacts", "completed"),
            ),
            emptyList(),
        )
        layout(toolbar)
        popup = checkNotNull(capturePopup { click(toolbar.ringComponent()) })
        try {
            val tree = Tree(popup.content)
            tree.clickRow("Verify all artifacts")
            assertTrue(opened.isEmpty())
            assertFalse(popup.isDisposed)
            val tip = tree.hoverRow("Research and summarize Apple")
            assertTrue(tip.orEmpty().contains(KiloBundle.message("session.header.agents.open", "Research Apple company overview")))
            assertEquals("Research and summarize Apple", (tree.list().selectedValue as ActiveItem).title)
            tree.clickRow("Research and summarize Apple")
            tree.clickRow("Research and summarize Apple")
            assertEquals(listOf("ses_apple" to "Research Apple company overview"), opened)
        } finally {
            toolbar.closePopup()
        }
    }

    fun `test muted todo titles use the selection foreground only while selected`() {
        val toolbar = TodoToolbar()
        toolbar.update(listOf(todo("Done", "completed"), todo("Cancelled", "cancelled")))
        val tree = Tree(toolbar.popupContent())
        @Suppress("UNCHECKED_CAST")
        val list = tree.list() as JBList<ActiveItem>
        tree.items().forEachIndexed { index, item ->
            fun color(selected: Boolean) = lineColor(rowTitle(
                list.cellRenderer.getListCellRendererComponent(list, item, index, selected, selected),
            ))
            assertEquals(UiStyle.Colors.weak(), color(false))
            assertEquals(UIUtil.getListForeground(true, true), color(true))
            assertEquals(UiStyle.Colors.weak(), color(false))
        }
    }

    fun `test resizing above the trigger preserves the bottom edge and gap`() {
        assertEquals(170, PopupChrome.popupY(top = 250, trigger = 320, height = 60, next = 140))
        assertEquals(250, PopupChrome.popupY(top = 170, trigger = 320, height = 140, next = 60))
    }

    fun `test resizing below the trigger preserves the top edge`() {
        assertEquals(360, PopupChrome.popupY(top = 360, trigger = 320, height = 60, next = 140))
        assertEquals(360, PopupChrome.popupY(top = 360, trigger = 320, height = 140, next = 60))
    }

    fun `test live popup fits every row until reaching two thirds of the frame`() {
        val toolbar = TodoToolbar()
        val one = listOf(todo("Working", "in_progress"))
        toolbar.update(one)
        val root = layout(toolbar)
        val popup = checkNotNull(capturePopup { click(toolbar.ringComponent()) })
        try {
            val tree = Tree(popup.content)
            val list = tree.activeList()
            val initial = list.preferredSize.height
            val height = list.parent.preferredSize.height
            val chrome = height - initial
            val many = List(30) { todo("Task $it", "pending") }
            toolbar.update(many.take(3))
            assertTrue(list.preferredSize.height > initial)
            assertEquals(list.preferredHeight(list.preferredSize.width), list.preferredSize.height)
            assertTrue(popup.size.height > height)
            toolbar.update(many)
            assertEquals(root.height * 2 / 3 - chrome, list.preferredSize.height)
            assertEquals(root.height * 2 / 3, popup.size.height)
            assertEquals(list.parent.preferredSize, popup.size)
            toolbar.update(one)
            assertEquals(initial, list.preferredSize.height)
            assertEquals(height, popup.size.height)
        } finally {
            toolbar.closePopup()
        }
    }

    fun `test live popup expands to the widest todo until reaching two thirds of the frame`() {
        val toolbar = TodoToolbar()
        toolbar.update(listOf(todo("Short task", "pending")))
        val root = layout(toolbar, width = 900)
        val popup = checkNotNull(capturePopup { click(toolbar.ringComponent()) })
        try {
            val list = Tree(popup.content).activeList()
            val initial = list.parent.preferredSize.width
            assertEquals(JBUI.scale(300), initial)

            toolbar.update(listOf(todo("Plan a picnic location that everyone can reach comfortably", "pending")))
            val resized = list.parent.preferredSize.width
            assertTrue("resized=$resized measured=${list.preferredWidth()} initial=$initial", resized > initial)
            assertEquals(resized, popup.size.width)

            toolbar.update(listOf(todo("Extremely wide task ".repeat(100), "pending")))
            assertEquals(root.width * 2 / 3, popup.size.width)
        } finally {
            popup.cancel()
        }
    }

    fun `test live popup updates and closes when todos clear`() {
        val toolbar = TodoToolbar()
        toolbar.update(listOf(todo("Working", "in_progress")))
        layout(toolbar)
        val popup = checkNotNull(capturePopup { click(checkNotNull(toolbar.ringComponent())) })
        val tree = Tree(popup.content)
        val progress = tree.labels().last()
        assertNull(progress.icon)

        toolbar.update(listOf(todo("Working", "completed")))
        assertSame(toolbar.ringIcon(), progress.icon)

        toolbar.update(
            listOf(
                todo("Done", "completed"),
                todo("Next", "pending"),
            ),
        )

        assertEquals(listOf("Done", "Next"), tree.items().map { it.title })
        assertEquals(listOf("To-dos", "1/2"), tree.labels().map { it.text })
        assertNull(progress.icon)
        assertEquals(-1, tree.list().selectedIndex)

        toolbar.update(emptyList())
        assertTrue(popup.isDisposed)
        assertFalse(toolbar.isVisible)
    }

    private fun todo(content: String, status: String) = TodoDto(content, status, "medium")

    private fun layout(toolbar: TodoToolbar, width: Int = 400, height: Int = 600): JRootPane {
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
        component.components.forEach(::layoutTree)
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

    private fun paint(icon: Icon): BufferedImage {
        val image = BufferedImage(icon.iconWidth, icon.iconHeight, BufferedImage.TYPE_INT_ARGB)
        val g = image.createGraphics()
        try {
            icon.paintIcon(null, g, 0, 0)
        } finally {
            g.dispose()
        }
        return image
    }

    private fun BufferedImage.colors() = buildSet {
        repeat(height) { y -> repeat(width) { x ->
            val rgb = getRGB(x, y)
            if (rgb ushr 24 != 0) add(rgb)
        } }
    }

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

        fun items(): List<ActiveItem> {
            val model = list().model
            return (0 until model.size).map { model.getElementAt(it) as ActiveItem }
        }

        fun header(): JComponent = (root.layout as BorderLayout).getLayoutComponent(BorderLayout.NORTH) as JComponent

        fun labels() = items.filterIsInstance<PopupChrome.Label>()

        fun hoverRow(title: String): String? {
            val list = list()
            list.setSize(300, 300)
            list.doLayout()
            val index = items().indexOfFirst { it.title == title }
            val bounds = checkNotNull(list.getCellBounds(index, index))
            val event = MouseEvent(
                list, MouseEvent.MOUSE_MOVED, 0, 0, bounds.x + 8, bounds.y + bounds.height / 2,
                0, false, MouseEvent.NOBUTTON,
            )
            repeat(2) { list.dispatchEvent(event) }
            return list.getToolTipText(event)
        }

        fun clickRow(title: String) {
            val list = list()
            list.setSize(300, 300)
            list.doLayout()
            val index = items().indexOfFirst { it.title == title }
            val bounds = checkNotNull(list.getCellBounds(index, index))
            fire(
                list,
                MouseEvent(
                    list,
                    MouseEvent.MOUSE_CLICKED,
                    System.currentTimeMillis(),
                    0,
                    bounds.x + 8,
                    bounds.y + bounds.height / 2,
                    1,
                    false,
                    MouseEvent.BUTTON1,
                ),
            )
        }
    }
}
