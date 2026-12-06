package ai.kilocode.client.actions

import ai.kilocode.client.session.ui.selection.LINK_ADDRESS
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.project.DumbAware
import java.awt.datatransfer.StringSelection

/**
 * Copies the href of the Markdown link the session context menu was opened on, whether it is a web
 * URL or a local file reference. Visible only when [LINK_ADDRESS] is published for the popup.
 */
class CopyLinkAddressAction : AnAction(), DumbAware {
    override fun getActionUpdateThread(): ActionUpdateThread = ActionUpdateThread.EDT

    override fun update(e: AnActionEvent) {
        e.presentation.isEnabledAndVisible = !e.getData(LINK_ADDRESS).isNullOrBlank()
    }

    override fun actionPerformed(e: AnActionEvent) {
        val href = e.getData(LINK_ADDRESS)?.takeIf { it.isNotBlank() } ?: return
        CopyPasteManager.getInstance().setContents(StringSelection(href))
    }
}
