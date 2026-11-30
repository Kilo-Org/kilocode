package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.ui.picker.PickerListRenderer
import ai.kilocode.client.util.edtWait
import ai.kilocode.rpc.dto.HostedPersonalRepositoryListDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.SearchTextField
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBList
import com.intellij.util.ui.UIUtil
import java.awt.event.KeyEvent
import javax.swing.KeyStroke

class HostedPrimaryRepositoryPickerTest : BasePlatformTestCase() {
    fun `test repository search checks only the active row and Enter selects another repository`() = edtWait {
        val local = HostedWorkspaceRepositoryDto(1, "owner/current", false)
        val other = HostedWorkspaceRepositoryDto(2, "owner/other", true)
        val catalog = HostedPersonalRepositoryListDto(listOf(local, other), hasIntegration = true)
        val picks = mutableListOf<HostedWorkspaceRepositoryDto>()
        val picker = HostedPrimaryRepositoryPicker(local.fullName, { picks += it }, {})
        picker.update(true, null, catalog)
        val popup = picker.createPopup()
        Disposer.register(testRootDisposable, popup)
        val content = UIUtil.uiTraverser(popup.content)
        val search = requireNotNull(content.filter(SearchTextField::class.java).single())
        @Suppress("UNCHECKED_CAST")
        val list = content.filter(JBList::class.java).single() as JBList<HostedWorkspaceRepositoryDto>
        fun checked(row: HostedWorkspaceRepositoryDto, index: Int): Boolean {
            val cell = list.cellRenderer.getListCellRendererComponent(list, row, index, false, false)
            return UIUtil.uiTraverser(cell).filter(JBLabel::class.java).any { it.icon === PickerListRenderer.checkedIcon }
        }

        assertTrue(checked(local, 0))
        assertFalse(checked(other, 1))
        search.text = " OTHER "
        assertEquals(1, list.model.size)
        assertEquals(other, list.selectedValue)
        assertTrue(picks.isEmpty())
        requireNotNull(search.textEditor.getActionForKeyStroke(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, 0)))
            .actionPerformed(null)
        assertEquals(listOf(other), picks)
    }
}
