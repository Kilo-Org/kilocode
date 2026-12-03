package ai.kilocode.client.session.ui.prompt

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.ui.style.SessionUiStyle
import ai.kilocode.client.ui.HoverIcon
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.layout.HAlign
import ai.kilocode.client.ui.layout.VAlign
import ai.kilocode.client.ui.layout.align
import com.intellij.icons.AllIcons
import com.intellij.ui.components.JBLabel
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.components.BorderLayoutPanel
import java.awt.CardLayout
import java.awt.Graphics
import java.awt.Graphics2D
import java.awt.RenderingHints
import java.awt.event.HierarchyEvent
import javax.swing.JComponent
import javax.swing.SwingConstants
import javax.swing.Timer
import kotlin.math.sqrt

internal class RecordingPanel @RequiresEdt constructor(peak: () -> Float, stop: () -> Unit) : BorderLayoutPanel() {
    private val cards = CardLayout()
    private val status = JBLabel("", SwingConstants.CENTER)
    private val wave = Wave(peak)
    private val button = HoverIcon().apply {
        icon = AllIcons.Actions.Suspend
        accessibleContext.accessibleName = KiloBundle.message("prompt.speech.stop")
        isFocusable = true
        addActionListener { stop() }
    }
    private val controls = BorderLayoutPanel(UiStyle.Gap.MD, 0).andTransparent()
        .addToCenter(wave)
        .addToRight(button)
        .align(HAlign.CENTER, VAlign.CENTER)

    init {
        isOpaque = false
        layout = cards
        add(status, "status")
        add(controls, "controls")
    }

    @RequiresEdt
    override fun updateUI() {
        super.updateUI()
        border = JBUI.Borders.empty(UiStyle.Gap.XS, SessionUiStyle.View.Layout.HORIZONTAL_PADDING)
    }

    @RequiresEdt
    fun update(recording: Boolean, label: String) {
        if (recording) {
            button.toolTipText = label
            cards.show(this, "controls")
            return
        }
        if (controls.isVisible) wave.reset()
        status.text = label
        cards.show(this, "status")
    }

    private class Wave(peak: () -> Float) : JComponent() {
        private val samples = FloatArray(BARS)
        private var next = 0
        private val timer = Timer(FRAME_MS) {
            samples[next] = peak()
            next = (next + 1) % samples.size
            repaint()
        }

        init {
            addHierarchyListener { event ->
                if (event.changeFlags and HierarchyEvent.SHOWING_CHANGED.toLong() == 0L) return@addHierarchyListener
                if (isShowing) timer.start() else timer.stop()
            }
        }

        @RequiresEdt
        fun reset() {
            samples.fill(0f)
            next = 0
        }

        override fun getPreferredSize() = JBUI.size(BARS * STEP, HEIGHT)

        @RequiresEdt
        override fun paintComponent(g: Graphics) {
            val count = minOf(samples.size, width / JBUI.scale(STEP))
            if (count == 0 || height == 0) return
            val g2 = g.create() as Graphics2D
            try {
                g2.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON)
                g2.color = JBUI.CurrentTheme.Link.Foreground.ENABLED
                val tall = JBUI.scale(HEIGHT).coerceAtMost(height)
                val bar = JBUI.scale(BAR).coerceAtMost(tall)
                for (i in 0 until count) {
                    val level = sqrt(samples[(next + samples.size - count + i) % samples.size].coerceIn(0f, 1f))
                    val size = (bar + level * (tall - bar)).toInt()
                    val x = ((2 * i + 1) * width / count - bar) / 2
                    g2.fillRoundRect(x, (height - size) / 2, bar, size, bar, bar)
                }
            } finally {
                g2.dispose()
            }
        }

        private companion object {
            const val BARS = 72
            const val STEP = 3
            const val BAR = 2
            const val HEIGHT = 16
            const val FRAME_MS = 40
        }
    }
}
