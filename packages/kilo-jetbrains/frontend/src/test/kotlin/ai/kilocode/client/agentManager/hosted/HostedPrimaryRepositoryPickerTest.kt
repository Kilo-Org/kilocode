package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.ui.picker.PickerListRenderer
import ai.kilocode.client.util.edtWait
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedRepositoryCatalogDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.SearchTextField
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBList
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.UIUtil
import java.awt.event.KeyEvent
import javax.swing.KeyStroke

class HostedPrimaryRepositoryPickerTest : BasePlatformTestCase() {
    fun `test repository search checks only the active row and Enter selects another repository`() = edtWait {
        val local = HostedWorkspaceRepositoryDto(1, "owner/current", false)
        val other = HostedWorkspaceRepositoryDto(2, "owner/other", true)
        val catalog = HostedRepositoryCatalogDto(listOf(other, local), hasIntegration = true)
        val picks = mutableListOf<HostedWorkspaceRepositoryDto?>()
        val picker = HostedPrimaryRepositoryPicker(local.fullName, { picks += it }, {})
        picker.update(true, null, catalog)
        val popup = picker.createPopup()
        Disposer.register(testRootDisposable, popup)
        val view = PrimaryRepositoryPopup(popup)

        assertEquals(listOf(other.fullName, local.fullName), view.names())
        assertFalse(view.checked(0))
        assertTrue(view.checked(1))
        view.search.text = " OTHER "
        assertEquals(listOf(other.fullName), view.names())
        assertTrue(picks.isEmpty())
        view.enter()
        assertEquals(listOf(other), picks)
    }

    fun `test catalog statuses remain visible with a local repository option`() = edtWait {
        val local = "owner/current"
        val picker = HostedPrimaryRepositoryPicker(local, {}, {})
        val missing = HostedRepositoryCatalogDto()
        val partial = HostedRepositoryCatalogDto(hasIntegration = true, partial = true)
        val denied = HostedRepositoryCatalogDto(failure = HostedFailureDto("hosted_workspace_repository_access_denied", "Denied"))
        for ((catalog, key) in listOf(missing to "noIntegration", partial to "partialLabel", denied to "accessDenied")) {
            picker.update(true, null, catalog)
            val popup = picker.createPopup()
            Disposer.register(testRootDisposable, popup)
            assertEquals(listOf(local), PrimaryRepositoryPopup(popup).names())
            assertTrue(UIUtil.uiTraverser(popup.content).filter(JBLabel::class.java).any {
                it.isVisible && it.text == KiloBundle.message("hosted.workspace.repository.$key")
            })
            picker.close()
        }
    }
}

internal class PrimaryRepositoryPopup @RequiresEdt constructor(popup: JBPopup) {
    private val content = UIUtil.uiTraverser(popup.content)
    val search = requireNotNull(content.filter(SearchTextField::class.java).single())

    @Suppress("UNCHECKED_CAST")
    private val list = content.filter(JBList::class.java).single() as JBList<Any>

    @RequiresEdt
    fun names() = (0 until list.model.size).map { index ->
        labels(index).mapNotNull { it.text?.takeIf(String::isNotEmpty) }.single()
    }

    @RequiresEdt
    fun checked(index: Int) = labels(index).any { it.icon === PickerListRenderer.checkedIcon }

    @RequiresEdt
    fun enter() {
        requireNotNull(search.textEditor.getActionForKeyStroke(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, 0)))
            .actionPerformed(null)
    }

    @RequiresEdt
    private fun labels(index: Int): List<JBLabel> {
        val cell = list.cellRenderer.getListCellRendererComponent(list, list.model.getElementAt(index), index, false, false)
        return UIUtil.uiTraverser(cell).filter(JBLabel::class.java).toList()
    }
}
