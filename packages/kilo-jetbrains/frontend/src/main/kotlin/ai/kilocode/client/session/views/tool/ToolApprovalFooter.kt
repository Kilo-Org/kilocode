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

interface ApprovalReasonTarget {
    @RequiresEdt
    fun syncApprovalReason(visible: Boolean): Boolean
}

open class ApprovalFooterNote : Stack(StackAxis.HORIZONTAL, UiStyle.Gap.sm()) {
    private val glyph = JBLabel(SessionViewIcons.shield)
    private val label = PlainLabel()

    init {
        next(glyph)
        next(label)
        isVisible = false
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
