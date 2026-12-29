package ai.kilocode.client.session.views.tool

import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.session.model.Tool
import ai.kilocode.client.session.ui.style.SessionEditorStyle
import ai.kilocode.client.session.ui.style.SessionUiStyle
import ai.kilocode.client.session.views.SessionViewIcons
import ai.kilocode.client.ui.PlainLabel
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.client.ui.layout.StackAxis
import com.intellij.ui.components.JBLabel
import com.intellij.util.concurrency.annotations.RequiresEdt
import java.awt.Container
import java.awt.Dimension
import java.awt.FontMetrics
import java.awt.Graphics

interface ApprovalReasonTarget {
    @RequiresEdt
    fun syncApprovalReason(visible: Boolean): Boolean
}

open class ApprovalFooterNote : Stack(StackAxis.HORIZONTAL, UiStyle.Gap.sm()) {
    private val glyph = JBLabel(SessionViewIcons.shield)
    private val label = WrapLabel()

    init {
        next(glyph)
        next(label)
        isVisible = false
    }

    override fun getPreferredSize(): Dimension {
        label.wrapWidth = wrapWidth()
        return super.getPreferredSize()
    }

    private fun wrapWidth(): Int {
        val available = availableWidth()
        if (available <= 0) return 0
        val ins = insets
        return (available - ins.left - ins.right - glyph.preferredSize.width - UiStyle.Gap.sm()).coerceAtLeast(0)
    }

    private fun availableWidth(): Int {
        var node: Container? = parent
        while (node != null) {
            if (node.width > 0) {
                val ins = node.insets
                return (node.width - ins.left - ins.right).coerceAtLeast(0)
            }
            node = node.parent
        }
        return 0
    }

    @RequiresEdt
    fun updateNote(note: String?): Boolean {
        var changed = false
        changed = setVisible(this, note != null) || changed
        changed = setVisible(glyph, note != null) || changed
        changed = setVisible(label, note != null) || changed
        changed = setText(label, note.orEmpty()) || changed
        return changed
    }

    @RequiresEdt
    fun applyStyle(style: SessionEditorStyle): Boolean {
        var changed = false
        changed = setFont(label, style.smallEditorFont) || changed
        changed = setFont(glyph, style.smallEditorFont) || changed
        changed = setForeground(label, SessionUiStyle.Text.Secondary.foreground()) || changed
        changed = setForeground(glyph, SessionUiStyle.Text.Secondary.foreground()) || changed
        return changed
    }
}

class ToolApprovalFooter : ApprovalFooterNote() {
    @RequiresEdt
    fun update(tool: Tool, visible: Boolean): Boolean {
        val note = if (visible) describeToolApproval(tool.approval) else null
        return updateNote(note?.text)
    }
}

internal fun approvalReasonsVisible() = KiloPluginSettings.getShowApprovalReason()

private class WrapLabel : PlainLabel() {
    var wrapWidth: Int = 0

    override fun getPreferredSize(): Dimension {
        val metrics = getFontMetrics(font)
        val ins = insets
        val natural = metrics.stringWidth(text)
        val limit = if (wrapWidth > 0) wrapWidth else natural
        val lines = wrap(text, limit, metrics)
        val width = if (wrapWidth > 0) minOf(natural, wrapWidth) else natural
        return Dimension(width + ins.left + ins.right, lines.size * metrics.height + ins.top + ins.bottom)
    }

    override fun getMinimumSize(): Dimension = preferredSize

    override fun getMaximumSize(): Dimension = preferredSize

    override fun paint(g: Graphics) {
        if (!isVisible) return
        val metrics = getFontMetrics(font)
        val ins = insets
        val lines = wrap(text, if (wrapWidth > 0) wrapWidth else metrics.stringWidth(text), metrics)
        val block = lines.size * metrics.height
        var baseline = ins.top + maxOf(0, (height - ins.top - ins.bottom - block) / 2) + metrics.ascent
        val copy = g.create()
        try {
            copy.color = foreground
            copy.font = font
            for (line in lines) {
                copy.drawString(line, ins.left, baseline)
                baseline += metrics.height
            }
        } finally {
            copy.dispose()
        }
    }

    private fun wrap(value: String, limit: Int, metrics: FontMetrics): List<String> {
        if (value.isEmpty()) return listOf("")
        if (limit <= 0 || metrics.stringWidth(value) <= limit) return value.split('\n')
        val out = mutableListOf<String>()
        for (raw in value.split('\n')) {
            if (raw.isEmpty()) {
                out.add("")
                continue
            }
            var line = ""
            for (word in raw.split(' ')) {
                val next = if (line.isEmpty()) word else "$line $word"
                if (metrics.stringWidth(next) <= limit) {
                    line = next
                    continue
                }
                if (line.isNotEmpty()) out.add(line)
                if (metrics.stringWidth(word) > limit) {
                    val part = StringBuilder()
                    for (ch in word) {
                        if (part.isNotEmpty() && metrics.stringWidth(part.toString() + ch) > limit) {
                            out.add(part.toString())
                            part.setLength(0)
                        }
                        part.append(ch)
                    }
                    line = part.toString()
                } else {
                    line = word
                }
            }
            out.add(line)
        }
        return out.ifEmpty { listOf("") }
    }
}
