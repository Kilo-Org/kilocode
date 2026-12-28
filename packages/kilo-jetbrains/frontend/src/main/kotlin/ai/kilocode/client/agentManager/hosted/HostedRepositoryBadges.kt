package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.ui.FilledBadgeIcon
import ai.kilocode.client.ui.PickerButton
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.picker.PickerPopup
import com.intellij.icons.AllIcons
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBFont
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.SwingTextTrimmer
import java.awt.Component
import java.awt.Cursor
import java.awt.FontMetrics
import java.awt.Graphics
import java.awt.event.ComponentAdapter
import java.awt.event.ComponentEvent
import java.awt.event.KeyEvent
import java.awt.event.MouseAdapter
import java.awt.event.MouseEvent
import javax.swing.Icon
import javax.swing.KeyStroke
import javax.swing.SwingConstants

internal class HostedRepositoryBadges @RequiresEdt constructor(
    private val dropdown: () -> PickerPopup<*>,
) : PickerButton() {
    private var picker: PickerPopup<*>? = null
    private var popup: JBPopup? = null
    private var names: List<String> = emptyList()
    private var available = 0

    init {
        horizontalAlignment = SwingConstants.LEADING
        horizontalTextPosition = SwingConstants.LEADING
        idleFill = null
        isFocusable = true
        cursor = Cursor.getPredefinedCursor(Cursor.HAND_CURSOR)
        addMouseListener(object : MouseAdapter() {
            @RequiresEdt
            override fun mouseClicked(e: MouseEvent) {
                if (e.button == MouseEvent.BUTTON1) open()
            }
        })
        addComponentListener(object : ComponentAdapter() {
            @RequiresEdt
            override fun componentResized(e: ComponentEvent) = syncIcon()
        })
        for (key in listOf(KeyEvent.VK_ENTER, KeyEvent.VK_SPACE, KeyEvent.VK_DOWN)) {
            registerKeyboardAction({ open() }, KeyStroke.getKeyStroke(key, 0), WHEN_FOCUSED)
        }
        update(emptyList())
    }

    @RequiresEdt
    fun update(values: List<String>) {
        names = values
        val summary = names.joinToString(", ")
        val label = KiloBundle.message("hosted.workspace.repositories.title")
        getAccessibleContext().accessibleName = if (summary.isEmpty()) label else "$label $summary"
        toolTipText = summary.ifEmpty { null }
        text = if (names.isEmpty()) KiloBundle.message("hosted.workspace.repositories.choose") else ""
        available = 0
        syncIcon()
    }

    @RequiresEdt
    private fun syncIcon() {
        val limit = JBUI.scale(PICKER_WIDTH)
        val width = (width - insets.left - insets.right).takeIf { it > 0 }?.coerceAtMost(limit) ?: limit
        if (width == available) return
        available = width
        val arrow = AllIcons.General.ChevronDown
        icon = if (names.isEmpty()) arrow else RepositoryBadges(names, arrow, width, getFontMetrics(JBFont.small()))
    }

    @RequiresEdt
    private fun open() {
        if (!isVisible || !isEnabled || popup?.isVisible == true) return
        restoreFocusOnPick(createPopup())
        picker?.show()
    }

    @RequiresEdt
    fun createPopup(): JBPopup {
        popup?.takeUnless { it.isDisposed }?.let { return it }
        val picker = dropdown()
        this.picker = picker
        return picker.create().also { popup = it }
    }

    @RequiresEdt
    fun refresh(message: String) {
        if (popup?.isDisposed == false) picker?.refresh(message = message)
    }

    @RequiresEdt
    fun close() {
        popup?.cancel()
        popup = null
        picker = null
    }

    internal companion object {
        const val PICKER_WIDTH = 420
    }
}

private class RepositoryBadges(names: List<String>, arrow: Icon, limit: Int, metrics: FontMetrics) : Icon {
    private data class Item(val icon: Icon, val x: Int, val y: Int)

    private val gap = UiStyle.Gap.xs()
    private val room = limit - arrow.iconWidth - gap
    private val badges = names.map { name ->
        val badge = FilledBadgeIcon(name, UiStyle.Badge.Secondary, metrics.font)
        if (badge.iconWidth <= room) badge else FilledBadgeIcon(
            SwingTextTrimmer.ELLIPSIS_IN_CENTER.trim(name, metrics, room - UiStyle.Gap.lg() * 2),
            UiStyle.Badge.Secondary,
            metrics.font,
        )
    }
    private val height = badges.first().iconHeight
    private val items = buildList {
        var x = 0
        var y = 0
        for (badge in badges) {
            if (x > 0 && x + badge.iconWidth > room) {
                x = 0
                y += height + gap
            }
            add(Item(badge, x, y))
            x += badge.iconWidth + gap
        }
        add(Item(arrow, x, y + (height - arrow.iconHeight) / 2))
    }

    override fun getIconWidth(): Int = items.maxOf { it.x + it.icon.iconWidth }
    override fun getIconHeight(): Int = items.maxOf { it.y + it.icon.iconHeight }

    override fun paintIcon(c: Component?, g: Graphics, x: Int, y: Int) {
        items.forEach { it.icon.paintIcon(c, g, x + it.x, y + it.y) }
    }
}
