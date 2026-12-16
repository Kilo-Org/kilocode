package ai.kilocode.client.session.ui.header

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.AgentAvatar
import ai.kilocode.client.session.background.BackgroundAgent
import ai.kilocode.client.session.background.BackgroundAgentStatus
import ai.kilocode.client.session.ui.style.SessionEditorStyle
import ai.kilocode.client.session.ui.style.SessionEditorStyleTarget
import ai.kilocode.client.session.ui.style.SessionUiStyle
import ai.kilocode.client.session.views.SessionViewIcons
import ai.kilocode.client.ui.HoverArea
import ai.kilocode.client.ui.PlainLabel
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.active.ActiveCell
import ai.kilocode.client.ui.active.ActiveConfig
import ai.kilocode.client.ui.active.ActiveItem
import ai.kilocode.client.ui.active.ActiveRowHeight
import ai.kilocode.client.ui.list.ActiveList
import ai.kilocode.client.ui.picker.popupBackground
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionPlaces
import com.intellij.openapi.actionSystem.ActionToolbar
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.actionSystem.ex.ActionUtil
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.openapi.ui.popup.JBPopupListener
import com.intellij.openapi.ui.popup.LightweightWindowEvent
import com.intellij.openapi.ui.popup.PopupShowOptions
import com.intellij.openapi.ui.popup.util.PopupUtil
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.util.IconLoader
import com.intellij.ui.ListUtil
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBList
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import java.awt.Component
import java.awt.Container
import java.awt.Cursor
import java.awt.Dimension
import java.awt.LayoutManager2
import java.awt.event.MouseAdapter
import java.awt.event.MouseEvent
import javax.swing.Icon
import javax.swing.JComponent
import javax.swing.JPanel
import javax.swing.SwingUtilities

/**
 * Compact background-agent control for the chat action row above the composer.
 *
 * Collapsed, it shows up to three generated [AgentAvatar]s and an overflow count. Clicking anywhere
 * on it opens a native [JBPopup] above the control: the rows use the shared [ActiveList] surface (the
 * same insets, row height, and click behavior as the model/history/worktree pickers), and the header
 * and footer actions are standard text [ActionToolbar]s rather than hand-built buttons.
 *
 * Pure UI over [BackgroundAgent]: no RPC and no services. The owning session feeds [update] from
 * [ai.kilocode.client.session.model.SessionModel.backgroundAgents].
 */
internal class BackgroundAgentToolbar(
    private val readonly: Boolean,
    private val onOpen: (String, String) -> Unit,
    private val onCancel: (String) -> Unit,
    private val onCancelAll: (List<String>) -> Unit,
    private val onClear: (Set<String>) -> Unit,
    /** Sibling color slot for a job's generated avatar. See [AgentAvatar]. */
    private val avatarColor: (String) -> Int? = { null },
) : JPanel(BorderLayout()), SessionEditorStyleTarget {

    private val trigger = Trigger()
    private val area = HoverArea(trigger)
    private val icons = LinkedHashMap<String, CachedIcon>()
    private var agents: List<BackgroundAgent> = emptyList()
    private var style = SessionEditorStyle.current()
    private var popup: JBPopup? = null
    private var live: PopupContent? = null

    /** Called when the toolbar hides or shows, so a dock can refresh its own row visibility. */
    var onVisibilityChange: (() -> Unit)? = null

    init {
        isOpaque = false
        add(area, BorderLayout.WEST)
        isVisible = false
        area.action = ::togglePopup
        // The trigger is centered at its standard button height. The rest of the host panel is
        // still clickable, so users do not have to hit the avatars themselves.
        cursor = Cursor.getPredefinedCursor(Cursor.HAND_CURSOR)
        addMouseListener(object : MouseAdapter() {
            override fun mouseClicked(event: MouseEvent) {
                if (event.isConsumed || event.isPopupTrigger || !SwingUtilities.isLeftMouseButton(event)) return
                if (event.clickCount != 1 || area.bounds.contains(event.point)) return
                togglePopup()
            }
        })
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

    override fun getMinimumSize(): Dimension =
        Dimension(JBUI.scale(MIN_TRIGGER_WIDTH), super.getPreferredSize().height)

    @RequiresEdt
    fun update(agents: List<BackgroundAgent>) {
        if (agents == this.agents) return
        this.agents = agents
        val ids = agents.map { it.job }.toSet()
        icons.keys.retainAll(ids)
        trigger.update(agents)
        val visible = agents.isNotEmpty()
        if (!visible && popup != null) closePopup()
        if (isVisible != visible) {
            isVisible = visible
            onVisibilityChange?.invoke()
        }
        val summary = summary(agents)
        area.tooltip(summary, summary)
        if (popup != null) syncPopup()
        revalidate()
        repaint()
    }

    override fun applyStyle(style: SessionEditorStyle) {
        this.style = style
        trigger.applyStyle(style)
        live?.status?.font = style.regularFont
        live?.status?.foreground = style.editorForeground
    }

    @RequiresEdt
    fun closePopup() {
        val open = popup ?: return
        popup = null
        open.cancel()
        clearPopupState()
    }

    @RequiresEdt
    private fun togglePopup() {
        if (popup != null) {
            closePopup()
            return
        }
        if (agents.isEmpty()) return
        showPopup()
    }

    @RequiresEdt
    private fun showPopup() {
        val built = buildContent()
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
                clearPopupState()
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
    private fun clearPopupState() { live = null }

    /** Builds the popup content used by [showPopup]. Internal so tests can inspect it without a window. */
    @RequiresEdt
    internal fun popupContent(): JComponent = buildContent().component

    @RequiresEdt
    private fun buildContent(): PopupContent {
        val list = ActiveList(
            emptyText = "",
            cfg = ActiveConfig(height = ActiveRowHeight.EQUAL, description = false),
            showSearch = false,
            onCell = ::cell,
            onOpen = { item, _ -> open(item.key) },
        ).apply {
            setListCursor(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR))
            background = popupBackground
            viewport().background = popupBackground
            viewport().view.background = popupBackground
            (preferredFocus() as? JBList<*>)?.background = popupBackground
            update(items())
            (preferredFocus() as? JBList<*>)?.let(ListUtil::installAutoSelectOnMouseMove)
        }

        val open = IconAction(
            KiloBundle.message("session.header.agents.openAll"),
            SessionViewIcons.openDiff,
            { agents.isNotEmpty() },
            ::openAll,
        )
        val stop = TextAction(
            { KiloBundle.message("session.header.agents.stopAll", running()) },
            ::canStopAll,
        ) { stopAll() }
        val clear = TextAction(
            { KiloBundle.message("session.header.agents.clear") },
            ::canClear,
        ) { clearAll() }
        val stopBar = toolbar(listOf(stop))
        val clearBar = toolbar(listOf(clear))
        val openBar = toolbar(listOf(open))

        val inner = JBUI.CurrentTheme.Popup.Selection.innerInsets()
        val horizontal = JBUI.CurrentTheme.Popup.Selection.LEFT_RIGHT_INSET.get()
        val vertical = inner.top
        list.border = JBUI.Borders.empty(0, horizontal, 0, horizontal)
        val status = PlainLabel(headerStatus()).apply {
            border = JBUI.Borders.emptyLeft(horizontal)
            font = style.regularFont
            foreground = style.editorForeground
            isVisible = !canStopAll()
        }
        stopBar.component.isVisible = canStopAll()
        clearBar.component.isVisible = canClear()
        val info = JPanel(BorderLayout()).apply {
            isOpaque = false
            add(status, BorderLayout.WEST)
            add(clearBar.component, BorderLayout.EAST)
            isVisible = !canStopAll()
        }
        val left = JPanel(BorderLayout()).apply {
            isOpaque = false
            add(info, BorderLayout.WEST)
            add(stopBar.component, BorderLayout.CENTER)
        }
        val head = JPanel(BorderLayout()).apply {
            background = popupBackground
            border = JBUI.Borders.empty(vertical, 0, vertical, 0)
            add(left, BorderLayout.WEST)
            add(openBar.component, BorderLayout.EAST)
        }

        val width = JBUI.scale(POPUP_WIDTH)
        val height = list.preferredHeight(width).coerceAtMost(JBUI.scale(MAX_POPUP_HEIGHT))
        list.preferredSize = Dimension(width, height)
        val component = JPanel(BorderLayout()).apply {
            background = popupBackground
            add(head, BorderLayout.NORTH)
            add(list, BorderLayout.CENTER)
            preferredSize = Dimension(width, head.preferredSize.height + height)
        }
        return PopupContent(component, list, status, info, stopBar, clearBar, openBar)
    }

    @RequiresEdt
    private fun syncPopup() {
        val live = live ?: return
        live.list.update(items())
        live.stopBar.updateActionsImmediately()
        live.clearBar.updateActionsImmediately()
        live.openBar.updateActionsImmediately()
        live.status.text = headerStatus()
        live.status.isVisible = !canStopAll()
        live.info.isVisible = !canStopAll()
        live.stopBar.component.isVisible = canStopAll()
        live.clearBar.component.isVisible = canClear()
        live.component.revalidate()
        live.component.repaint()
    }

    private fun items(): List<ActiveItem> = order(agents).map { agent ->
        val value = title(agent)
        Row(
            key = agent.job,
            title = value,
            trailing = statusText(agent),
            icon = icon(agent),
            cells = cells(agent),
            tooltip = value,
        )
    }

    private fun cells(agent: BackgroundAgent): List<ActiveCell> {
        if (readonly || agent.status != BackgroundAgentStatus.RUNNING) return emptyList()
        return listOf(
            ActiveCell(
                id = STOP_CELL,
                label = KiloBundle.message("session.header.agents.stop"),
                alwaysVisible = false,
            ),
        )
    }

    @RequiresEdt
    private fun cell(job: String, id: String) {
        val agent = agents.firstOrNull { it.job == job } ?: return
        when (id) {
            STOP_CELL -> if (agent.status == BackgroundAgentStatus.RUNNING) onCancel(job)
        }
    }

    @RequiresEdt
    private fun open(job: String) {
        val agent = agents.firstOrNull { it.job == job } ?: return
        closePopup()
        onOpen(agent.session, title(agent))
    }

    @RequiresEdt
    private fun openAll() {
        val snapshot = agents
        closePopup()
        for (agent in snapshot) onOpen(agent.session, title(agent))
    }

    @RequiresEdt
    private fun stopAll() {
        onCancelAll(agents.filter { it.status == BackgroundAgentStatus.RUNNING }.map { it.job })
    }

    @RequiresEdt
    private fun clearAll() {
        onClear(agents.map { it.job }.toSet())
    }

    private fun running() = agents.count { it.status == BackgroundAgentStatus.RUNNING }

    private fun canStopAll() = !readonly && running() >= 2

    private fun canClear() = !readonly && agents.isNotEmpty() &&
        agents.all { it.status != BackgroundAgentStatus.RUNNING && !it.waiting }

    private fun headerStatus(): String {
        val running = running()
        if (agents.any { it.waiting }) return KiloBundle.message("session.header.agents.waiting")
        if (running == 1) return KiloBundle.message("session.header.agents.runningCount.one")
        if (running > 1) return KiloBundle.message("session.header.agents.runningCount.many", running)
        if (agents.size == 1) return KiloBundle.message("session.header.agents.done.one")
        return KiloBundle.message("session.header.agents.done.many", agents.size)
    }

    private fun title(agent: BackgroundAgent): String =
        agent.title?.takeIf { it.isNotBlank() } ?: KiloBundle.message("session.header.agents.untitled")

    private fun order(agents: List<BackgroundAgent>): List<BackgroundAgent> {
        val active = agents.filter { it.status == BackgroundAgentStatus.RUNNING || it.waiting }
        return active + agents.filter { it !in active }
    }

    /** Only reorder the collapsed trigger on overflow; with three or fewer slots, avatars stay put. */
    private fun triggerOrder(agents: List<BackgroundAgent>): List<BackgroundAgent> =
        if (agents.size <= MAX_TRIGGER_AVATARS) agents else order(agents)

    private fun summary(agents: List<BackgroundAgent>): String {
        val running = agents.count { it.status == BackgroundAgentStatus.RUNNING }
        val total = agents.size
        return when {
            agents.any { it.waiting } -> KiloBundle.message("session.header.agents.waiting")
            total == 1 -> KiloBundle.message("session.header.agents.running.one")
            running == 0 || running == total -> KiloBundle.message("session.header.agents.running.many", total)
            else -> KiloBundle.message("session.header.agents.summary", running, total)
        }
    }

    private fun statusText(agent: BackgroundAgent): String = if (agent.waiting) {
        KiloBundle.message("session.header.agents.needsInput")
    } else {
        when (agent.status) {
            BackgroundAgentStatus.RUNNING -> KiloBundle.message("session.header.agents.status.running")
            BackgroundAgentStatus.COMPLETED -> KiloBundle.message("session.header.agents.status.completed")
            BackgroundAgentStatus.CANCELLED -> KiloBundle.message("session.header.agents.status.cancelled")
            BackgroundAgentStatus.ERROR -> KiloBundle.message("session.header.agents.status.error")
        }
    }

    private fun icon(agent: BackgroundAgent): Icon {
        val slot = avatarColor(agent.session)
        var cached = icons[agent.job]
        if (cached == null || cached.session != agent.session || cached.slot != slot) {
            cached = CachedIcon(agent.session, slot)
            icons[agent.job] = cached
        }
        return when {
            agent.status == BackgroundAgentStatus.RUNNING -> cached.running
            agent.waiting -> cached.static
            else -> cached.dim
        }
    }

    private inner class TextAction(
        private val label: () -> String,
        private val visible: () -> Boolean = { true },
        private val run: () -> Unit,
    ) : DumbAwareAction(label()) {
        init {
            templatePresentation.putClientProperty(ActionUtil.SHOW_TEXT_IN_TOOLBAR, true)
        }

        override fun getActionUpdateThread() = ActionUpdateThread.EDT

        override fun update(e: AnActionEvent) {
            e.presentation.text = label()
            e.presentation.isEnabledAndVisible = visible()
        }

        override fun actionPerformed(e: AnActionEvent) = run()
    }

    private inner class IconAction(
        text: String,
        icon: Icon,
        private val visible: () -> Boolean = { true },
        private val run: () -> Unit,
    ) : DumbAwareAction(text, null, icon) {
        override fun getActionUpdateThread() = ActionUpdateThread.EDT

        override fun update(e: AnActionEvent) {
            e.presentation.isEnabledAndVisible = visible()
        }

        override fun actionPerformed(e: AnActionEvent) = run()
    }

    @Suppress("DEPRECATION")
    private fun toolbar(actions: List<AnAction>): ActionToolbar =
        ActionManager.getInstance()
            .createActionToolbar(ActionPlaces.TOOLBAR, DefaultActionGroup(actions), true)
            .apply {
                targetComponent = this@BackgroundAgentToolbar
                component.isOpaque = false
                updateActionsImmediately()
            }

    private data class Row(
        override val key: String,
        override val title: String,
        override val trailing: String?,
        override val icon: Icon?,
        override val cells: List<ActiveCell>,
        override val tooltip: String?,
    ) : ActiveItem

    private data class PopupContent(
        val component: JComponent,
        val list: ActiveList,
        val status: PlainLabel,
        val info: JComponent,
        val stopBar: ActionToolbar,
        val clearBar: ActionToolbar,
        val openBar: ActionToolbar,
    )

    private class CachedIcon(val session: String, val slot: Int?) {
        val static: Icon = AgentAvatar.static(session, slot)
        val running: Icon = AgentAvatar.running(session, slot)
        val dim: Icon = IconLoader.getTransparentIcon(static, TERMINAL_ALPHA)
    }

    private inner class Trigger : JPanel() {
        private val views = LinkedHashMap<String, AvatarView>()
        private var order = emptyList<AvatarView>()
        private val count = JBLabel()
        private val sample = JBLabel()
        private var style = SessionEditorStyle.current()

        init {
            layout = Layout()
            isOpaque = false
            count.isVisible = false
            add(count)
        }

        @RequiresEdt
        fun update(agents: List<BackgroundAgent>) {
            val ids = agents.map { it.job }.toSet()
            for (stale in views.keys.filter { it !in ids }) {
                val view = views.remove(stale) ?: continue
                remove(view.label)
            }
            for (agent in agents) {
                val view = views[agent.job] ?: AvatarView().also {
                    views[agent.job] = it
                    add(it.label)
                }
                view.job = agent.job
                view.label.icon = icon(agent)
            }
            val next = triggerOrder(agents).mapNotNull { views[it.job] }
            if (next != order) order = next
            applyStyle(style)
        }

        @RequiresEdt
        fun applyStyle(style: SessionEditorStyle) {
            this.style = style
            count.font = style.smallFont
            count.foreground = SessionUiStyle.Text.Secondary.foreground()
            sample.font = style.smallFont
            sample.foreground = SessionUiStyle.Text.Secondary.foreground()
        }

        @RequiresEdt
        fun avatar(job: String): JComponent? = views[job]?.label

        @RequiresEdt
        fun countText(): String = count.text

        @RequiresEdt
        fun visibleJobs(): List<String> = order.filter { it.label.isVisible }.map { it.job }

        private fun measure(text: String): Int {
            sample.text = text
            return sample.preferredSize.width
        }

        private fun countText(shown: Int, total: Int): String? = when {
            shown >= total -> null
            shown <= 1 -> total.toString()
            else -> "+${total - shown}"
        }

        private inner class AvatarView {
            val label = JBLabel()
            var job = ""
        }

        private inner class Layout : LayoutManager2 {
            private var busy = false

            override fun addLayoutComponent(comp: Component, constraints: Any?) = Unit
            override fun addLayoutComponent(name: String?, comp: Component) = Unit
            override fun removeLayoutComponent(comp: Component) = Unit

            override fun layoutContainer(parent: Container) {
                if (busy) return
                busy = true
                try {
                    val ins = parent.insets
                    val avail = maxOf(0, parent.width - ins.left - ins.right)
                    val height = maxOf(0, parent.height - ins.top - ins.bottom)
                    val total = order.size
                    if (total == 0) {
                        hideAll()
                        return
                    }
                    val widths = order.map { it.label.preferredSize.width }
                    val gap = UiStyle.Gap.xs()
                    var shown = 0
                    var hiddenText: String? = null
                    for (n in minOf(MAX_TRIGGER_AVATARS, total) downTo 1) {
                        val text = countText(n, total)
                        val countWidth = text?.let { gap + measure(it) } ?: 0
                        val sum = widths.take(n).sum() + gap * (n - 1) + countWidth
                        if (sum <= avail) {
                            shown = n
                            hiddenText = text
                            break
                        }
                    }
                    if (shown == 0) {
                        val text = total.toString()
                        if (measure(text) <= avail) {
                            showCountOnly(text, ins.left, ins.top, avail, height)
                            return
                        }
                        shown = 1
                        hiddenText = null
                    }
                    show(shown, hiddenText, widths, ins.left, ins.top, avail, height, gap)
                } finally {
                    busy = false
                }
            }

            private fun hideAll() {
                for (view in order) visible(view.label, false)
                visible(count, false)
            }

            private fun showCountOnly(text: String, x: Int, y: Int, width: Int, height: Int) {
                for (view in order) visible(view.label, false)
                setCount(text)
                place(count, x, y, width, height)
            }

            private fun show(
                shown: Int,
                text: String?,
                widths: List<Int>,
                x: Int,
                y: Int,
                width: Int,
                height: Int,
                gap: Int,
            ) {
                var offset = x
                for ((index, view) in order.withIndex()) {
                    val display = index < shown
                    visible(view.label, display)
                    if (!display) continue
                    val w = widths[index]
                    place(view.label, offset, y, minOf(w, x + width - offset), height)
                    offset += w + gap
                }
                if (text == null) {
                    visible(count, false)
                    return
                }
                setCount(text)
                place(count, offset, y, maxOf(0, x + width - offset), height)
            }

            private fun setCount(text: String) {
                if (count.text != text) count.text = text
                visible(count, true)
            }

            private fun place(component: Component, x: Int, y: Int, width: Int, height: Int) {
                val pref = component.preferredSize
                val h = minOf(height, pref.height)
                component.setBounds(x, y + (height - h) / 2, maxOf(0, width), h)
            }

            private fun visible(component: Component, value: Boolean) {
                if (component.isVisible != value) component.isVisible = value
                if (!value && (component.width != 0 || component.height != 0)) {
                    component.setBounds(0, 0, 0, 0)
                }
            }

            override fun minimumLayoutSize(parent: Container) = Dimension(JBUI.scale(MIN_TRIGGER_WIDTH), natural().height)

            override fun preferredLayoutSize(parent: Container): Dimension {
                val ins = parent.insets
                val total = order.size
                val shown = minOf(MAX_TRIGGER_AVATARS, total)
                val widths = order.take(shown).map { it.label.preferredSize.width }
                val text = countText(shown, total)
                val width = widths.sum() + UiStyle.Gap.xs() * (shown - 1).coerceAtLeast(0) +
                    (text?.let { UiStyle.Gap.xs() + measure(it) } ?: 0)
                return Dimension(width + ins.left + ins.right, natural().height)
            }

            override fun maximumLayoutSize(target: Container) = Dimension(Int.MAX_VALUE, natural().height)

            override fun getLayoutAlignmentX(target: Container) = 0.5f
            override fun getLayoutAlignmentY(target: Container) = 0.5f
            override fun invalidateLayout(target: Container) = Unit

            private fun natural(): Dimension {
                val height = (order.map { it.label.preferredSize.height } + count.preferredSize.height).maxOrNull() ?: 0
                val ins = insets
                return Dimension(JBUI.scale(MIN_TRIGGER_WIDTH), height + ins.top + ins.bottom)
            }
        }
    }

    // ------ test accessors ------

    internal fun triggerAvatar(job: String): JComponent? = trigger.avatar(job)

    internal fun triggerCountText(): String = trigger.countText()

    internal fun visibleTriggerJobs(): List<String> = trigger.visibleJobs()

    internal fun cachedIconCount(): Int = icons.size

    private companion object {
        const val MAX_TRIGGER_AVATARS = 3
        const val MAX_POPUP_HEIGHT = 300
        const val POPUP_WIDTH = 380
        const val MIN_TRIGGER_WIDTH = 20
        const val TERMINAL_ALPHA = 0.4f
        const val STOP_CELL = "stop"
    }
}
