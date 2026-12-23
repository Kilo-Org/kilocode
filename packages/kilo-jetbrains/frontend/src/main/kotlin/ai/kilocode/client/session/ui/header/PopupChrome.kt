package ai.kilocode.client.session.ui.header

import ai.kilocode.client.session.ui.style.SessionEditorStyle
import ai.kilocode.client.ui.PlainLabel
import ai.kilocode.client.ui.list.ActiveList
import ai.kilocode.client.ui.picker.popupBackground
import com.intellij.openapi.actionSystem.ActionToolbar
import com.intellij.ui.components.JBList
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import java.awt.Dimension
import javax.swing.JComponent
import javax.swing.JPanel
import javax.swing.SwingUtilities

/** Shared native-popup surface, list padding, and header insets for session toolbar controls. */
internal object PopupChrome {
    @RequiresEdt
    fun style(list: ActiveList) {
        list.background = popupBackground
        list.viewport().background = popupBackground
        list.viewport().view.background = popupBackground
        (list.preferredFocus() as? JBList<*>)?.background = popupBackground
        val edge = JBUI.CurrentTheme.Popup.Selection.LEFT_RIGHT_INSET.get()
        list.border = JBUI.Borders.empty(0, edge, 0, edge)
    }

    @RequiresEdt
    fun header(left: JComponent, right: JComponent): JPanel = object : JPanel(BorderLayout()) {
        init {
            background = popupBackground
            border = JBUI.Borders.empty()
            add(left, BorderLayout.WEST)
            add(right, BorderLayout.EAST)
        }

        // Label-only headers need the same vertical room as a standard action toolbar.
        @RequiresEdt
        override fun getPreferredSize() = super.getPreferredSize().apply {
            val bar = JBUI.CurrentTheme.Toolbar.horizontalToolbarInsets() ?: JBUI.emptyInsets()
            val button = JBUI.CurrentTheme.Toolbar.toolbarButtonInsets()
            val minimum = ActionToolbar.DEFAULT_MINIMUM_BUTTON_SIZE.height + button.top + button.bottom
            height = maxOf(height, minimum + bar.top + bar.bottom)
        }
    }

    /** Fit every row when possible, but never let the popup exceed two-thirds of the IDE frame. */
    @RequiresEdt
    fun fit(list: ActiveList, minimum: Int, head: JComponent, anchor: JComponent) {
        val frame = SwingUtilities.getWindowAncestor(anchor)?.size?.takeIf { it.width > 0 && it.height > 0 }
            ?: SwingUtilities.getRootPane(anchor)?.size?.takeIf { it.width > 0 && it.height > 0 }
        val limit = frame?.width?.let { it * 2 / 3 } ?: Int.MAX_VALUE
        val available = frame?.height?.let { it * 2 / 3 - head.preferredSize.height } ?: Int.MAX_VALUE
        fun measure(bar: Boolean) = maxOf(minimum, list.preferredWidth(bar), head.preferredSize.width)
            .coerceAtMost(limit)
        val initial = measure(false)
        val width = measure(list.preferredHeight(initial) > available)
        val preferred = list.preferredHeight(width)
        list.preferredSize = Dimension(width, preferred.coerceAtMost(available.coerceAtLeast(0)))
    }

    class Label @RequiresEdt constructor(text: String, style: SessionEditorStyle, right: Boolean = false) : PlainLabel(text) {
        init {
            val inner = JBUI.CurrentTheme.Popup.Selection.innerInsets()
            val edge = JBUI.CurrentTheme.Popup.Selection.LEFT_RIGHT_INSET.get()
            border = if (right) JBUI.Borders.emptyRight(edge + inner.right) else JBUI.Borders.emptyLeft(edge + inner.left)
            applyStyle(style)
        }

        @RequiresEdt
        fun applyStyle(style: SessionEditorStyle) {
            font = style.regularFont
            foreground = style.editorForeground
        }
    }

    /** Keep the edge nearest the trigger fixed, including when IntelliJ places the popup below it. */
    fun popupY(top: Int, trigger: Int, height: Int, next: Int): Int =
        if (top < trigger) top + height - next else top
}
