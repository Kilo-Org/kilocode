package ai.kilocode.client.session.ui.header

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.SpinnerIcon
import ai.kilocode.client.session.background.BackgroundAgent
import ai.kilocode.client.session.ui.style.SessionEditorStyle
import ai.kilocode.client.session.ui.style.SessionEditorStyleTarget
import ai.kilocode.client.session.ui.style.SessionUiStyle
import ai.kilocode.client.session.views.todo.TodoListPanel.TodoCheckIcon
import ai.kilocode.client.ui.HoverArea
import ai.kilocode.client.ui.PlainLabel
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.active.ActiveConfig
import ai.kilocode.client.ui.active.ActiveItem
import ai.kilocode.client.ui.active.ActiveWeight
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.client.ui.list.ActiveList
import ai.kilocode.client.ui.picker.popupBackground
import ai.kilocode.rpc.dto.TodoDto
import com.intellij.icons.AllIcons
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.openapi.ui.popup.JBPopupListener
import com.intellij.openapi.ui.popup.LightweightWindowEvent
import com.intellij.openapi.ui.popup.PopupShowOptions
import com.intellij.openapi.ui.popup.util.PopupUtil
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBList
import com.intellij.ui.ListUtil
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.NamedColorUtil
import com.intellij.util.ui.SwingTextTrimmer
import java.awt.BasicStroke
import java.awt.BorderLayout
import java.awt.Component
import java.awt.Dimension
import java.awt.Graphics
import java.awt.Graphics2D
import java.awt.RenderingHints
import java.awt.geom.Arc2D
import javax.swing.Icon
import javax.swing.JComponent
import javax.swing.JPanel
import javax.swing.SwingUtilities

/** VS Code-style to-do progress control shown beside background agents in the chat action row. */
internal class TodoToolbar(
    private val onOpenAgent: (String, String) -> Unit = { _, _ -> },
) : JPanel(BorderLayout()), SessionEditorStyleTarget {
    private val ring = JBLabel()
    private val count = PlainLabel()
    private val current = PlainLabel().apply {
        putClientProperty(SwingTextTrimmer.KEY, SwingTextTrimmer.ELLIPSIS_AT_RIGHT)
    }
    private val trigger = Stack.fitHorizontal(UiStyle.Gap.sm())
        .next(ring)
        .next(count)
        .next(current)
    private val area = HoverArea(trigger)
    private var todos: List<TodoDto> = emptyList()
    private var agents: List<BackgroundAgent> = emptyList()
    private var busy = false
    private val assignments = linkedMapOf<String, Assignment>()
    private var style = SessionEditorStyle.current()
    private var popup: JBPopup? = null
    private var live: PopupContent? = null

    var onVisibilityChange: (() -> Unit)? = null

    init {
        isOpaque = false
        add(area, BorderLayout.WEST)
        isVisible = false
        area.action = ::togglePopup
    }

    override fun doLayout() {
        val ins = insets
        val availW = maxOf(0, width - ins.left - ins.right)
        val availH = maxOf(0, height - ins.top - ins.bottom)
        val pref = area.preferredSize
        val w = minOf(pref.width, availW)
        val h = minOf(pref.height, availH)
        area.setBounds(ins.left, ins.top + (availH - h) / 2, w, h)
    }

    override fun getMinimumSize() = Dimension(JBUI.scale(MIN_WIDTH), super.getPreferredSize().height)

    @RequiresEdt
    fun update(todos: List<TodoDto>, agents: List<BackgroundAgent> = this.agents) {
        val changed = todos != this.todos
        if (!changed && agents == this.agents) return
        this.todos = todos
        this.agents = agents
        syncAssignments()
        val stats = stats()
        ring.icon = TodoProgressIcon(stats.live)
        count.text = "${stats.done}/${stats.total}"
        count.foreground = if (stats.all) SessionUiStyle.Timeline.SUCCESS else style.editorForeground
        syncCurrent(stats)
        val summary = if (stats.all) {
            KiloBundle.message("session.header.todos.done", stats.total)
        } else {
            KiloBundle.message("session.header.todos.progress", stats.done, stats.total)
        }
        area.tooltip(summary, summary)
        val visible = stats.total > 0 && (changed || isVisible)
        if (!visible && popup != null) closePopup()
        if (isVisible != visible) {
            isVisible = visible
            onVisibilityChange?.invoke()
        }
        syncPopup(stats)
        revalidate()
        repaint()
    }

    @RequiresEdt
    fun setBusy(value: Boolean) {
        if (busy == value) return
        busy = value
        syncCurrent(stats())
        revalidate()
        repaint()
    }

    private fun syncCurrent(stats: Stats) {
        current.text = stats.active?.content.orEmpty()
        current.isVisible = busy && stats.active != null && !stats.all
    }

    @RequiresEdt
    fun dismissCompleted() {
        if (!isVisible || !stats().all) return
        if (popup != null) closePopup()
        isVisible = false
        onVisibilityChange?.invoke()
        revalidate()
        repaint()
    }

    override fun applyStyle(style: SessionEditorStyle) {
        this.style = style
        count.font = style.regularFont
        current.font = style.regularFont
        current.foreground = style.editorForeground
        live?.title?.applyStyle(style)
        live?.count?.applyStyle(style)
        val stats = stats()
        count.foreground = if (stats.all) SessionUiStyle.Timeline.SUCCESS else style.editorForeground
    }

    @RequiresEdt
    fun closePopup() {
        val open = popup ?: return
        popup = null
        open.cancel()
        live = null
    }

    @RequiresEdt
    private fun togglePopup() {
        if (popup != null) {
            closePopup()
            return
        }
        if (!isVisible) return
        val built = content()
        val focus = built.list.preferredFocus()
        val next = JBPopupFactory.getInstance()
            .createComponentPopupBuilder(built.component, focus)
            .setRequestFocus(true)
            .setFocusable(true)
            .setCancelOnClickOutside(true)
            .setCancelKeyEnabled(true)
            .setCancelOnWindowDeactivation(true)
            .setLocateWithinScreenBounds(true)
            .setResizable(false)
            .setMovable(false)
            .createPopup()
        next.addListener(object : JBPopupListener {
            override fun onClosed(event: LightweightWindowEvent) {
                if (popup !== next) return
                popup = null
                live = null
            }
        })
        PopupUtil.setPopupToggleComponent(next, area)
        popup = next
        live = built
        next.show(PopupShowOptions.aboveComponent(area).withMinimumHeight(JBUI.scale(48)))
        SwingUtilities.invokeLater {
            if (popup === next) focus.requestFocusInWindow()
        }
    }

    @RequiresEdt
    internal fun popupContent(): JComponent = content().component

    internal fun ringComponent(): JComponent = ring

    internal fun ringIcon(): Icon? = ring.icon

    internal fun countText(): String = count.text

    internal fun countForeground() = count.foreground

    internal fun currentText(): String = current.text

    internal fun currentVisible(): Boolean = current.isVisible

    @RequiresEdt
    private fun content(): PopupContent {
        val rows = rows()
        val list = ActiveList(
            emptyText = "",
            cfg = ActiveConfig(title = ActiveWeight.PLAIN),
            showSearch = false,
            openOnClick = true,
            onCell = { _, _ -> },
            onOpen = open@{ item, _ ->
                val assignment = (item as? Row)?.assignment ?: return@open
                if (popup == null) return@open
                closePopup()
                onOpenAgent(assignment.session, assignment.title)
            },
        ).apply {
            update(rows)
            selectCurrent(this, rows)
            (preferredFocus() as? JBList<*>)?.let(ListUtil::installAutoSelectOnMouseMove)
        }
        PopupChrome.style(list)
        val title = PopupChrome.Label(KiloBundle.message("session.part.todo.title"), style)
        val progress = PopupChrome.Label(count.text, style, right = true).apply {
            icon = ring.icon.takeIf { stats().all }
        }
        val head = PopupChrome.header(title, progress)
        sizeList(list, head)
        val component = JPanel(BorderLayout()).apply {
            background = popupBackground
            add(head, BorderLayout.NORTH)
            add(list, BorderLayout.CENTER)
        }
        return PopupContent(component, list, head, title, progress)
    }

    @RequiresEdt
    private fun sizeList(list: ActiveList, head: JComponent) {
        val minimum = JBUI.scale(MIN_POPUP_WIDTH)
        PopupChrome.fit(list, minimum, head, area)
    }

    @RequiresEdt
    private fun syncPopup(stats: Stats) {
        val live = live ?: return
        val open = popup ?: return
        val before = live.component.preferredSize
        val rows = rows()
        live.list.update(rows)
        live.count.text = count.text
        live.count.icon = ring.icon.takeIf { stats.all }
        sizeList(live.list, live.head)
        val size = live.component.preferredSize
        if (size != before) {
            val location = if (area.isShowing && open.isVisible) open.locationOnScreen else null
            if (location != null) {
                location.y = PopupChrome.popupY(location.y, area.locationOnScreen.y, live.component.height, size.height)
            }
            open.setSize(location, size)
            open.moveToFitScreen()
        }
        selectCurrent(live.list, rows)
        live.component.revalidate()
        live.component.repaint()
    }

    @RequiresEdt
    private fun selectCurrent(list: ActiveList, rows: List<Row>) {
        val key = rows.firstOrNull { it.status == IN_PROGRESS }?.key
        if (key != null) {
            list.select(key)
            return
        }
        (list.preferredFocus() as? JBList<*>)?.clearSelection()
    }

    private fun stats(): Stats {
        val live = todos.filter { it.status != CANCELLED }
        val done = live.count { it.status == COMPLETED }
        val active = live.firstOrNull { it.status == IN_PROGRESS }
            ?: live.firstOrNull { it.status == PENDING }
        return Stats(live, done, live.size, live.isNotEmpty() && done == live.size, active)
    }

    private fun rows(): List<Row> = todos.mapIndexed { index, todo ->
        val key = key(index, todo)
        Row(
            key = key,
            title = todo.content,
            status = todo.status,
            icon = statusIcon(todo.status),
            muted = todo.status == COMPLETED || todo.status == CANCELLED,
            assignment = assignments[key],
            tooltip = assignments[key]?.let { KiloBundle.message("session.header.agents.open", it.title) },
        )
    }

    private fun syncAssignments() {
        val keys = todos.mapIndexed(::key).toSet()
        assignments.keys.retainAll(keys)
        val used = assignments.values.mapTo(linkedSetOf()) { it.session }
        todos.forEachIndexed { index, todo ->
            val key = key(index, todo)
            if (key in assignments) return@forEachIndexed
            val terms = terms(todo.content)
            val agent = agents.asSequence()
                .filter { it.session !in used }
                .mapNotNull { agent ->
                    val title = agent.title?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                    val score = terms.intersect(terms(title)).size
                    if (score == 0) return@mapNotNull null
                    Triple(agent, title, score)
                }
                .maxByOrNull { it.third }
                ?: return@forEachIndexed
            assignments[key] = Assignment(agent.first.session, agent.second)
            used.add(agent.first.session)
        }
    }

    private fun key(index: Int, todo: TodoDto) = "$index:${todo.content}"

    private fun terms(value: String): Set<String> = WORD.findAll(value.lowercase())
        .map { it.value }
        .filter { it.length > 1 && it !in STOP_WORDS }
        .toSet()

    private fun statusIcon(status: String): Icon = when (status) {
        CANCELLED -> AllIcons.Actions.Cancel
        IN_PROGRESS -> SpinnerIcon.icon
        else -> TodoCheckIcon(status == COMPLETED)
    }

    private data class Stats(
        val live: List<TodoDto>,
        val done: Int,
        val total: Int,
        val all: Boolean,
        val active: TodoDto?,
    )

    private data class Row(
        override val key: String,
        override val title: String,
        val status: String,
        override val icon: Icon,
        override val muted: Boolean,
        val assignment: Assignment?,
        override val tooltip: String?,
    ) : ActiveItem

    private data class Assignment(val session: String, val title: String)

    private data class PopupContent(
        val component: JComponent,
        val list: ActiveList,
        val head: JComponent,
        val title: PopupChrome.Label,
        val count: PopupChrome.Label,
    )

    private class TodoProgressIcon(private val items: List<TodoDto>) : Icon {
        override fun getIconWidth() = JBUI.scale(16)
        override fun getIconHeight() = JBUI.scale(16)

        override fun paintIcon(c: Component?, g: Graphics, x: Int, y: Int) {
            if (items.isEmpty()) return
            val g2 = g.create() as Graphics2D
            try {
                g2.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON)
                g2.translate(x, y)
                g2.stroke = BasicStroke(JBUI.scale(2).toFloat(), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND)
                val inset = JBUI.scale(2).toDouble()
                val size = (iconWidth - JBUI.scale(4)).toDouble()
                val completed = items.count { it.status == COMPLETED }
                if (completed == items.size) {
                    paintDone(g2, inset, size)
                    return
                }
                if (items.size > SEGMENT_LIMIT) {
                    g2.color = track()
                    g2.draw(Arc2D.Double(inset, inset, size, size, 0.0, 360.0, Arc2D.OPEN))
                    if (completed > 0) {
                        g2.color = success()
                        g2.draw(Arc2D.Double(inset, inset, size, size, 90.0, -360.0 * completed / items.size, Arc2D.OPEN))
                    }
                    return
                }
                val turn = 360.0 / items.size
                val gap = minOf(10.0, 54.0 / items.size)
                items.forEachIndexed { index, item ->
                    g2.color = when (item.status) {
                        COMPLETED -> success()
                        IN_PROGRESS -> active()
                        else -> track()
                    }
                    g2.draw(Arc2D.Double(inset, inset, size, size, 90.0 - index * turn, -(turn - gap), Arc2D.OPEN))
                }
            } finally {
                g2.dispose()
            }
        }

        private fun paintDone(g: Graphics2D, inset: Double, size: Double) {
            g.color = success()
            g.draw(Arc2D.Double(inset, inset, size, size, 0.0, 360.0, Arc2D.OPEN))
            g.stroke = BasicStroke(JBUI.scale(1.5f), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND)
            g.drawLine(JBUI.scale(5), JBUI.scale(8), JBUI.scale(7), JBUI.scale(10))
            g.drawLine(JBUI.scale(7), JBUI.scale(10), JBUI.scale(11), JBUI.scale(6))
        }

        private fun track() = NamedColorUtil.getInactiveTextColor()
        private fun success() = SessionUiStyle.Timeline.SUCCESS
        private fun active() = JBUI.CurrentTheme.Link.Foreground.ENABLED
    }

    private companion object {
        const val COMPLETED = "completed"
        const val CANCELLED = "cancelled"
        const val IN_PROGRESS = "in_progress"
        const val PENDING = "pending"
        const val SEGMENT_LIMIT = 12
        const val MIN_POPUP_WIDTH = 300
        const val MIN_WIDTH = 20
        val WORD = Regex("[\\p{L}\\p{N}]+")
        val STOP_WORDS = setOf(
            "a", "all", "an", "and", "agent", "agents", "build", "company", "for", "implement",
            "of", "overview", "parallel", "research", "summarize", "task", "tasks", "the", "to", "verify",
        )
    }
}
