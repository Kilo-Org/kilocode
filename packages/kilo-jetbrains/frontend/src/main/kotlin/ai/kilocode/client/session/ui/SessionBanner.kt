package ai.kilocode.client.session.ui

import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.components.BorderLayoutPanel
import java.awt.Graphics
import javax.swing.JComponent

/** One banner slot for independently owned views. Only the newest entry is attached. */
internal class SessionBanner @RequiresEdt constructor() : BorderLayoutPanel() {
    private val entries = linkedSetOf<JComponent>()

    init {
        isOpaque = false
        isVisible = false
    }

    @RequiresEdt
    fun push(view: JComponent) {
        if (entries.lastOrNull() === view) return
        entries.remove(view)
        entries.add(view)
        sync()
    }

    /** Removes even a covered view so it cannot reappear after its state has ended. */
    @RequiresEdt
    fun pull(view: JComponent) {
        if (entries.remove(view) && view.parent === this) sync()
    }

    @RequiresEdt
    private fun sync() {
        removeAll()
        entries.lastOrNull()?.let(::addToCenter)
        isVisible = componentCount > 0
        revalidate()
        repaint()
    }

    @RequiresEdt
    fun preferredHeight(width: Int): Int {
        val view = entries.lastOrNull() ?: return 0
        // Connection details determine their wrapped height from the offered width.
        if (view.width != width) view.setSize(width, view.height)
        return view.preferredSize.height
    }

    @RequiresEdt
    override fun paintComponent(g: Graphics) {
        SessionSurface.fill(g, width, height)
        super.paintComponent(g)
    }
}
