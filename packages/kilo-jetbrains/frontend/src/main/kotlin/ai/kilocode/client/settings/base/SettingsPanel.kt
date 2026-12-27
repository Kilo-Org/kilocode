package ai.kilocode.client.settings.base

import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.client.ui.layout.StackAxis
import com.intellij.ui.components.JBScrollPane
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import java.awt.Dimension
import java.awt.Rectangle
import javax.swing.JComponent
import javax.swing.JPanel
import javax.swing.ScrollPaneConstants
import javax.swing.Scrollable

// The platform no longer wraps our configurables in its default margin (they are Configurable.NoMargin),
// so the page owns its own insets here. The scroll pane stays flush to the panel edges — its scrollbar
// touches the right edge — while the content border and body inset keep text and controls padded.
internal open class SettingsPanel(scroll: Boolean = true, pad: Boolean = true) : SettingsOverlayPanel() {
    val top = SettingsTop()
    val settings = Stack.vertical()
    private val headerSlot = JPanel(BorderLayout()).apply {
        isOpaque = false
        isVisible = false
    }
    private val head = Stack.vertical()
    private val bannerHeaderGap = Stack.verticalFiller(UiStyle.Gap.lg())
    private val bannerBodyGap = Stack.verticalFiller(UiStyle.Gap.lg())

    init {
        val body = SettingsBody().next(settings)
        if (pad && scroll) body.border = JBUI.Borders.emptyRight(UiStyle.Gap.xl())
        if (scroll) {
            content.add(JBScrollPane(body).apply {
                border = null
                horizontalScrollBarPolicy = ScrollPaneConstants.HORIZONTAL_SCROLLBAR_NEVER
            }, BorderLayout.CENTER)
        } else {
            content.add(body, BorderLayout.CENTER)
        }
        if (pad) {
            content.border = JBUI.Borders.empty(
                UiStyle.Gap.pad(),
                UiStyle.Gap.xl(),
                UiStyle.Gap.xl(),
                if (scroll) 0 else UiStyle.Gap.xl(),
            )
        }
        head.next(top).next(bannerHeaderGap).next(headerSlot).next(bannerBodyGap)
        if (pad && scroll) head.border = JBUI.Borders.emptyRight(UiStyle.Gap.xl())
        content.add(head, BorderLayout.NORTH)
        top.onVisibilityChanged = { syncHead() }
        syncHead()
    }

    private fun syncHead() {
        val banner = top.isVisible
        val header = headerSlot.isVisible
        bannerHeaderGap.isVisible = banner && header
        bannerBodyGap.isVisible = banner && !header
        head.revalidate()
        head.repaint()
    }

    fun setContent(component: JComponent) {
        settings.removeAll()
        settings.next(component)
        revalidate()
        repaint()
    }

    fun setHeader(component: JComponent) {
        headerSlot.removeAll()
        headerSlot.add(component, BorderLayout.CENTER)
        headerSlot.isVisible = true
        syncHead()
        head.revalidate()
        head.repaint()
    }

    protected fun setCenter(component: JComponent) {
        val layout = content.layout as? BorderLayout
        layout?.getLayoutComponent(BorderLayout.CENTER)?.let { content.remove(it) }
        content.add(component, BorderLayout.CENTER)
        revalidate()
        repaint()
    }

}

private class SettingsBody : Stack(StackAxis.VERTICAL), Scrollable {
    override fun getScrollableTracksViewportWidth() = true
    override fun getScrollableTracksViewportHeight() = false
    override fun getPreferredScrollableViewportSize(): Dimension = preferredSize
    override fun getScrollableUnitIncrement(
        visibleRect: Rectangle,
        orientation: Int,
        direction: Int,
    ) = UiStyle.Gap.pad()
    override fun getScrollableBlockIncrement(
        visibleRect: Rectangle,
        orientation: Int,
        direction: Int,
    ) = visibleRect.height
}
