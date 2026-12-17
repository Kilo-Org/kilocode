package ai.kilocode.client.session.ui

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.controller.SessionController
import ai.kilocode.client.session.controller.SessionControllerEvent
import ai.kilocode.client.session.controller.SessionControllerTestBase
import ai.kilocode.client.ui.UiStyle
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBScrollPane
import java.awt.Dimension
import javax.swing.border.CompoundBorder

@Suppress("UnstableApiUsage")
class ConnectionPanelTest : SessionControllerTestBase() {

    private lateinit var panel: ConnectionPanel
    private lateinit var banner: SessionBanner
    private lateinit var controller: SessionController

    override fun setUp() {
        super.setUp()
        controller = controller("ses_test")
        banner = SessionBanner()
        panel = ConnectionPanel(parent, controller, banner)
        flush()
    }

    fun `test plain errors hide the restore steps`() {
        edt { panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowError("CLI startup failed", "stderr")) }
        assertFalse(panel.restoreVisible())
    }

    fun `test loading hides retry and details`() {
        edt {
            panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowConnecting)
        }

        assertSame(banner, panel.parent)
        assertEquals("Loading...", panel.summaryText())
        assertEquals("", panel.detailsText())
        assertFalse(panel.toggleVisible())
        assertFalse(panel.detailsVisible())
        assertFalse(panel.retryVisible())
    }

    fun `test downloading hides retry and details`() {
        edt {
            panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowDownloading(42, "1.2.3", "darwin-arm64"))
        }

        assertSame(banner, panel.parent)
        assertEquals(KiloBundle.message("session.connection.downloading.version", "1.2.3", "darwin-arm64", 42), panel.summaryText())
        assertEquals("", panel.detailsText())
        assertFalse(panel.toggleVisible())
        assertFalse(panel.detailsVisible())
        assertFalse(panel.retryVisible())
    }

    fun `test app error starts collapsed and expands details`() {
        edt {
            panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowError(
                "CLI startup failed",
                "stderr line\nconfig: HTTP 500: broken",
            ))
        }

        assertSame(banner, panel.parent)
        assertEquals("CLI startup failed", panel.summaryText())
        assertEquals(UiStyle.Colors.errorLabelForeground(), panel.summaryColor())
        assertTrue(panel.toggleVisible())
        assertFalse(panel.toggleExpanded())
        assertFalse(panel.detailsVisible())
        assertEquals("stderr line\nconfig: HTTP 500: broken", panel.detailsText())
        assertEquals(UiStyle.Colors.fg(), panel.detailsColor())
        assertTrue(panel.retryVisible())
        assertFalse(panel.retryFocusable())

        edt { panel.clickSummary() }

        assertTrue(panel.toggleExpanded())
        assertTrue(panel.detailsVisible())
        assertTrue(panel.components.filterIsInstance<JBScrollPane>().single().border is CompoundBorder)

        edt { panel.clickToggle() }

        assertFalse(panel.toggleExpanded())
        assertFalse(panel.detailsVisible())
    }

    fun `test moved to v2 error offers the restore steps beside retry`() {
        edt {
            panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowError(
                KiloBundle.message("session.connection.movedToV2"),
                "You've moved to v2, please update",
                restore = true,
            ))
        }

        assertEquals("You've moved to v2, please update", panel.summaryText())
        assertTrue(panel.restoreVisible())
        assertEquals("Open restore steps", panel.restoreText())
        assertTrue(panel.retryVisible())
        assertEquals("https://kilo.ai/docs/getting-started/restore-v1", ConnectionPanel.RESTORE_URL)

        edt { panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowError("CLI startup failed", null)) }
        assertFalse(panel.restoreVisible())

        edt { panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowError("moved", null, restore = true)) }
        edt { panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowConnecting) }
        assertFalse(panel.restoreVisible())
    }

    fun `test workspace error shows retry without details`() {
        edt {
            panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowError("Workspace failed", null))
        }

        assertSame(banner, panel.parent)
        assertEquals("Workspace failed", panel.summaryText())
        assertFalse(panel.toggleVisible())
        assertFalse(panel.detailsVisible())
        assertEquals("", panel.detailsText())
        assertTrue(panel.retryVisible())
        assertEquals("Try again", panel.retryText())
    }

    fun `test retry popup group uses core recovery actions`() {
        edt {
            panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowError("CLI startup failed", null))
        }
        val xml = requireNotNull(javaClass.classLoader.getResourceAsStream("kilo.jetbrains.frontend.xml"))
            .bufferedReader()
            .use { it.readText() }

        assertTrue(panel.retryVisible())
        assertEquals("Kilo.CliGroup", ConnectionPanel.CLI_GROUP_ID)
        assertTrue(xml.contains("<group id=\"Kilo.CliGroup\" text=\"Core\" popup=\"true\">"))
        assertTrue(xml.contains("<reference ref=\"Kilo.Restart\"/>"))
        assertTrue(xml.contains("<reference ref=\"Kilo.Reinstall\"/>"))
        assertTrue(xml.contains("<reference ref=\"Kilo.CoreInfo\"/>"))
    }

    fun `test ready warnings show collapsed banner with retry`() {
        edt {
            panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowWarning(
                "Configuration warnings",
                ".kilo/kilo.json: Invalid JSON\nCloseBraceExpected at line 11, column 1",
            ))
        }

        assertSame(banner, panel.parent)
        assertEquals("Configuration warnings", panel.summaryText())
        assertEquals(UiStyle.Colors.warningLabelForeground(), panel.summaryColor())
        assertTrue(panel.toggleVisible())
        assertFalse(panel.toggleExpanded())
        assertFalse(panel.detailsVisible())
        assertTrue(panel.retryVisible())
        assertFalse(panel.retryFocusable())
        assertEquals(
            ".kilo/kilo.json: Invalid JSON\nCloseBraceExpected at line 11, column 1",
            panel.detailsText(),
        )

        edt { panel.clickSummary() }

        assertTrue(panel.toggleExpanded())
        assertTrue(panel.detailsVisible())
    }

    fun `test expanded details preferred height fits full text`() {
        edt {
            panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowError("CLI startup failed", lines(10)))
            panel.size = Dimension(480, 1000)
        }

        edt { panel.clickSummary() }
        val ten = panel.preferredSize.height

        edt {
            panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowError("CLI startup failed", lines(30)))
            panel.clickSummary()
        }

        assertTrue(panel.detailsVisible())
        assertTrue(panel.preferredSize.height > ten)
    }

    fun `test expanded details grow for a wrapped single line`() {
        val sentence = (1..40).joinToString(" ") { "word$it" }
        edt {
            panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowError("CLI startup failed", sentence))
            panel.size = Dimension(240, 1000)
            panel.clickSummary()
        }

        val fontHeight = fontHeight()
        assertTrue(panel.detailsVisible())
        // A single logical line that wraps must contribute more than one visual row of height.
        assertTrue(panel.preferredSize.height > fontHeight * 2)
    }

    private fun fontHeight(): Int {
        val details = panel.components.filterIsInstance<JBScrollPane>().single().viewport.view
        return details.getFontMetrics(details.font).height
    }

    fun `test raw app and workspace events do not render panel`() {
        edt {
            panel.onEvent(SessionControllerEvent.AppChanged)
            panel.onEvent(SessionControllerEvent.WorkspaceChanged)
        }

        assertNull(panel.parent)
    }

    fun `test connection events push and pull without discarding other banner content`() {
        val content = JBLabel("Another banner")
        banner.push(content)

        panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowError("CLI startup failed", null))
        assertSame(panel, banner.components.single())

        panel.onEvent(SessionControllerEvent.ConnectionChanged.ShowConnecting)
        assertSame(panel, banner.components.single())

        panel.onEvent(SessionControllerEvent.ConnectionChanged.Hide)
        assertSame(content, banner.components.single())
    }

    fun `test panel leaves background chrome to banner`() {
        assertFalse(panel.isOpaque)
        assertFalse(panel.hasSeparator())
    }

    private fun lines(count: Int) = (1..count).joinToString("\n") { "line $it" }
}
