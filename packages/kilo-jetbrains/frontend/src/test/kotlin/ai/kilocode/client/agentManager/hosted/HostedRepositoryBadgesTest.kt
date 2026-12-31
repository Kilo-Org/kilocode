package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.testing.TestCoroutines
import ai.kilocode.client.ui.picker.PickerListRenderer
import ai.kilocode.client.util.edtWait
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.SearchTextField
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBList
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.UIUtil
import java.awt.event.KeyEvent
import javax.swing.KeyStroke
import javax.swing.SwingUtilities

class HostedRepositoryBadgesTest : BasePlatformTestCase() {
    fun `test long repository badges fit the picker and wrap without losing full names`() = edtWait {
        val long = "another-owner/" + "long-repository-name-".repeat(5)
        val picker = HostedRepositoryBadges { error("Unexpected popup") }.apply {
            setSize(JBUI.size(260, 50))
            update(listOf(long, "owner/companion"))
        }

        assertTrue(picker.icon.iconHeight > JBUI.scale(16))
        assertTrue(picker.icon.iconWidth <= picker.width - picker.insets.left - picker.insets.right)
        assertEquals("$long, owner/companion", picker.toolTipText)
    }

    fun `test additional badges have a placeholder only when nothing is selected`() = edtWait {
        val picker = HostedRepositoryBadges { error("Unexpected popup") }
        val label = KiloBundle.message("hosted.workspace.repositories.title")
        val choose = KiloBundle.message("hosted.workspace.repositories.choose")

        assertEquals(choose, picker.text)
        assertEquals(label, picker.accessibleContext.accessibleName)
        val placeholder = picker.icon

        picker.update(listOf("owner/companion", "another-owner/secondary"))
        assertTrue(picker.text.isNullOrEmpty())
        assertNotNull(picker.icon)
        assertNotSame(placeholder, picker.icon)
        assertEquals("$label owner/companion, another-owner/secondary", picker.accessibleContext.accessibleName)
        assertEquals("owner/companion, another-owner/secondary", picker.toolTipText)

        picker.update(emptyList())
        assertEquals(choose, picker.text)
        assertEquals(label, picker.accessibleContext.accessibleName)
        assertNull(picker.toolTipText)
    }

    fun `test search moves the active row but only Enter changes repository checkmarks`() {
        val first = HostedWorkspaceRepositoryDto(1, "owner/first", false)
        val other = HostedWorkspaceRepositoryDto(2, "owner/other", true)
        val scope = HostedWorkspaceRepositoryRequestDto("owner@example.com", "org", "owner/project")
        val coroutines = TestCoroutines()
        try {
            val view = edtWait {
                val picker = HostedRepositoryPicker(
                    current = { scope },
                    load = { HostedWorkspaceRepositoryPageDto(listOf(first, other), "installation") },
                    jobs = coroutines.scope,
                    ui = { block -> SwingUtilities.invokeLater { block() } },
                    changed = {},
                    draft = null,
                )
                picker.checkScope()
                val popup = picker.component.createPopup()
                Disposer.register(testRootDisposable, popup)
                AdditionalRepositoryPopup(popup)
            }
            assertTrue(coroutines.pumpUntil { edtWait { view.options() == listOf(first, other) } })
            edtWait {
                assertEquals(listOf(first), view.active())
                assertEmpty(view.checked())
                view.enter()
                view.search.text = " OTHER "
                assertEquals(listOf(other), view.active())
                assertEmpty(view.checked())
                view.enter()
                view.search.text = ""
                assertEquals(listOf(first, other), view.checked())
                assertEquals(listOf(other), view.active())
                view.enter()
                assertEquals(listOf(first), view.checked())
            }
        } finally {
            coroutines.close()
        }
    }

    fun `test repository rows have no icons and mark public repositories on the right`() {
        val private = HostedWorkspaceRepositoryDto(1, "owner/private", true)
        val public = HostedWorkspaceRepositoryDto(2, "owner/public", false)
        val scope = HostedWorkspaceRepositoryRequestDto("owner@example.com", "org", "owner/project")
        val coroutines = TestCoroutines()
        try {
            val view = edtWait {
                val picker = HostedRepositoryPicker(
                    current = { scope },
                    load = { HostedWorkspaceRepositoryPageDto(listOf(private, public), "installation") },
                    jobs = coroutines.scope,
                    ui = { block -> SwingUtilities.invokeLater { block() } },
                    changed = {},
                    draft = null,
                )
                picker.checkScope()
                val popup = picker.component.createPopup()
                Disposer.register(testRootDisposable, popup)
                AdditionalRepositoryPopup(popup)
            }
            assertTrue(coroutines.pumpUntil { edtWait { view.options() == listOf(private, public) } })
            edtWait {
                assertEquals(emptyList<String>(), view.icons(private))
                assertEquals(emptyList<String>(), view.icons(public))
                assertEquals(listOf("public"), view.hints(public))
                assertEquals(emptyList<String>(), view.hints(private))
            }
        } finally {
            coroutines.close()
        }
    }
}

internal class AdditionalRepositoryPopup @RequiresEdt constructor(popup: JBPopup) {
    private val content = UIUtil.uiTraverser(popup.content)
    val search = requireNotNull(content.filter(SearchTextField::class.java).single())

    @Suppress("UNCHECKED_CAST")
    private val list = content.filter(JBList::class.java).single() as JBList<HostedWorkspaceRepositoryDto>

    @RequiresEdt
    fun options() = (0 until list.model.size).map(list.model::getElementAt)

    @RequiresEdt
    fun checked() = options().filterIndexed { index, repo ->
        val cell = list.cellRenderer.getListCellRendererComponent(list, repo, index, list.isSelectedIndex(index), false)
        UIUtil.uiTraverser(cell).filter(JBLabel::class.java).any { it.icon === PickerListRenderer.checkedIcon }
    }

    @RequiresEdt
    fun icons(repo: HostedWorkspaceRepositoryDto): List<Int> {
        val index = options().indexOf(repo)
        val cell = list.cellRenderer.getListCellRendererComponent(list, repo, index, false, false)
        return UIUtil.uiTraverser(cell).filter(JBLabel::class.java)
            .filter { it.icon !== PickerListRenderer.emptyIcon }
            .mapNotNull { it.icon?.iconWidth }
    }

    @RequiresEdt
    fun hints(repo: HostedWorkspaceRepositoryDto): List<String> {
        val index = options().indexOf(repo)
        val cell = list.cellRenderer.getListCellRendererComponent(list, repo, index, false, false)
        return UIUtil.uiTraverser(cell).filter(JBLabel::class.java)
            .mapNotNull { it.text?.takeIf { text -> text.isNotBlank() && text != repo.fullName } }
    }

    @RequiresEdt
    fun active(): List<HostedWorkspaceRepositoryDto> = list.selectedValuesList

    @RequiresEdt
    fun select(repo: HostedWorkspaceRepositoryDto) {
        list.setSelectedValue(repo, false)
        check(list.selectedValue == repo) { "Could not focus ${repo.fullName}" }
    }

    @RequiresEdt
    fun emptyText(): String = list.emptyText.text

    @RequiresEdt
    fun enter() {
        requireNotNull(search.textEditor.getActionForKeyStroke(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, 0)))
            .actionPerformed(null)
    }
}
