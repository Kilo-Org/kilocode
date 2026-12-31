package ai.kilocode.client.settings.integrations

import ai.kilocode.client.agentManager.worktree.GithubIntegrationListener
import ai.kilocode.client.agentManager.worktree.setGithubIntegration
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.testing.FakeAppRpcApi
import ai.kilocode.client.testing.TestCoroutines
import ai.kilocode.client.util.edtWait
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.options.Configurable
import com.intellij.openapi.options.SearchableConfigurable
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.testFramework.replaceService
import com.intellij.ui.components.ActionLink
import com.intellij.ui.components.OnOffButton
import kotlinx.coroutines.CompletableDeferred
import java.awt.Container
import javax.swing.JComponent
import javax.swing.JLabel

@Suppress("UnstableApiUsage")
class IntegrationsConfigurableTest : BasePlatformTestCase() {
    private lateinit var ui: TestCoroutines
    private lateinit var appRpc: FakeAppRpcApi

    override fun setUp() {
        super.setUp()
        ui = TestCoroutines()
        appRpc = FakeAppRpcApi()
        val app = KiloAppService(ui.scope, appRpc)
        ApplicationManager.getApplication()
            .replaceService(KiloAppService::class.java, app, testRootDisposable)
        KiloPluginSettings.unsetGithub()
    }

    override fun tearDown() {
        try {
            ui.close()
            KiloPluginSettings.unsetGithub()
        } finally {
            super.tearDown()
        }
    }

    fun `test id matches xml registration`() {
        assertEquals("ai.kilocode.jetbrains.settings.integrations", IntegrationsConfigurable().id)
    }

    fun `test page is searchable and opts out of platform margin and scrollpane`() {
        val cfg: Configurable = IntegrationsConfigurable()
        assertTrue(cfg is SearchableConfigurable)
        assertTrue(cfg is Configurable.NoMargin)
        assertTrue(cfg is Configurable.NoScroll)
    }

    fun `test github toggle renders on by default`() {
        val cfg = IntegrationsConfigurable()
        edt {
            val panel = cfg.createComponent()
            val all = text(panel as Container)
            assertTrue("expected the GitHub section", all.contains("GitHub"))
            assertTrue("expected the toggle row", all.contains("Enable GitHub Integration"))
            assertTrue("default must be on", githubToggle(panel).isSelected)
            cfg.disposeUIResources()
        }
    }

    fun `test toggling off persists the setting and publishes the change`() {
        val events = mutableListOf<Boolean>()
        ApplicationManager.getApplication().messageBus.connect(testRootDisposable)
            .subscribe(GithubIntegrationListener.TOPIC, GithubIntegrationListener { events += it })
        val cfg = IntegrationsConfigurable()
        edt {
            val panel = cfg.createComponent()
            githubToggle(panel as Container).doClick()
            assertFalse(KiloPluginSettings.getGithub())
            assertEquals(listOf(false), events)
            githubToggle(panel).doClick()
            assertTrue(KiloPluginSettings.getGithub())
            assertEquals(listOf(false, true), events)
            cfg.disposeUIResources()
        }
    }

    fun `test page is inert because the toggle writes immediately`() {
        val cfg = IntegrationsConfigurable()
        edt {
            val panel = cfg.createComponent()
            githubToggle(panel as Container).doClick()
            assertFalse("an immediate write leaves nothing to apply", cfg.isModified)
            cfg.apply()
            assertFalse(KiloPluginSettings.getGithub())
            cfg.disposeUIResources()
        }
    }

    fun `test open page follows a change made elsewhere`() {
        val cfg = IntegrationsConfigurable()
        edt {
            val panel = cfg.createComponent()
            assertTrue(githubToggle(panel as Container).isSelected)
            // The gh banner turning the integration off while the page is open.
            setGithubIntegration(false, "worktree_gh_banner")
            assertFalse(githubToggle(panel).isSelected)
            cfg.disposeUIResources()
        }
    }

    fun `test reset resyncs the toggle`() {
        val cfg = IntegrationsConfigurable()
        edt {
            val panel = cfg.createComponent()
            val button = githubToggle(panel as Container)
            // Bypass the publisher so only reset() can bring the toggle back in line.
            KiloPluginSettings.setGithub(false)
            assertTrue(button.isSelected)
            cfg.reset()
            assertFalse(button.isSelected)
            cfg.disposeUIResources()
        }
    }

    fun `test mcp integration renders on by default and enables copy config`() {
        val cfg = IntegrationsConfigurable()
        val panel = edt { cfg.createComponent() }
        assertTrue(edt { mcpToggle(panel as Container).isSelected })
        assertTrue(ui.pumpUntil {
            edt {
                mcpCopyLink(panel).isEnabled &&
                    text(panel as Container).contains("Agent Manager MCP") &&
                    text(panel).contains("On by default")
            }
        })
        edt { cfg.disposeUIResources() }
    }

    fun `test mcp toggle writes immediately and updates the copy link`() {
        val cfg = IntegrationsConfigurable()
        val panel = edt { cfg.createComponent() }
        assertTrue(ui.pumpUntil { edt { mcpCopyLink(panel).isEnabled } })

        edt { mcpToggle(panel as Container).doClick() }
        assertTrue(ui.pumpUntil {
            edt {
                appRpc.mcpSaves == listOf(false) &&
                    !mcpToggle(panel).isSelected &&
                    mcpToggle(panel).isEnabled &&
                    !mcpCopyLink(panel).isEnabled &&
                    !cfg.isModified
            }
        })

        edt { mcpToggle(panel as Container).doClick() }
        assertTrue(ui.pumpUntil {
            edt {
                appRpc.mcpSaves == listOf(false, true) &&
                    mcpToggle(panel).isSelected &&
                    mcpCopyLink(panel).isEnabled &&
                    !cfg.isModified
            }
        })
        edt { cfg.disposeUIResources() }
    }

    fun `test failed mcp write reverts the toggle and preserves running status`() {
        val cfg = IntegrationsConfigurable()
        val panel = edt { cfg.createComponent() }
        assertTrue(ui.pumpUntil { edt { mcpCopyLink(panel).isEnabled } })
        appRpc.mcpSaveError = IllegalStateException("write failed")

        edt { mcpToggle(panel as Container).doClick() }

        assertTrue(ui.pumpUntil {
            edt {
                mcpToggle(panel).isSelected &&
                    mcpToggle(panel).isEnabled &&
                    mcpCopyLink(panel).isEnabled &&
                    !cfg.isModified
            }
        })
        assertTrue(appRpc.mcpSaves.isEmpty())
        edt { cfg.disposeUIResources() }
    }

    fun `test stale mcp status fetch cannot undo an immediate toggle`() {
        val gate = CompletableDeferred<Unit>()
        appRpc.mcpStatusGate = gate
        val cfg = IntegrationsConfigurable()
        val panel = edt { cfg.createComponent() }

        edt { mcpToggle(panel as Container).doClick() }
        assertTrue(ui.pumpUntil {
            edt {
                appRpc.mcpSaves == listOf(false) &&
                    !mcpToggle(panel).isSelected &&
                    mcpToggle(panel).isEnabled &&
                    !mcpCopyLink(panel).isEnabled
            }
        })

        gate.complete(Unit)
        ui.drain()

        assertTrue("stale fetch re-enabled the MCP toggle", edt { !mcpToggle(panel).isSelected })
        assertFalse(edt { mcpCopyLink(panel).isEnabled })
        edt { cfg.disposeUIResources() }
    }

    fun `test failed initial mcp status fetch keeps the default-on toggle`() {
        appRpc.mcpStatusError = IllegalStateException("status rpc failed")
        val cfg = IntegrationsConfigurable()
        val panel = edt { cfg.createComponent() }
        ui.drain()

        assertTrue(edt { mcpToggle(panel as Container).isSelected })
        assertFalse(edt { mcpCopyLink(panel).isEnabled })
        edt { cfg.disposeUIResources() }
    }

    fun `test late initial status after failed toggle reconciles state`() {
        val gate = CompletableDeferred<Unit>()
        appRpc.mcpStatusGate = gate
        appRpc.mcpSaveError = IllegalStateException("write failed")
        val cfg = IntegrationsConfigurable()
        val panel = edt { cfg.createComponent() }

        edt { mcpToggle(panel as Container).doClick() }
        assertTrue(ui.pumpUntil {
            edt { mcpToggle(panel).isSelected && mcpToggle(panel).isEnabled && !cfg.isModified }
        })
        assertFalse(edt { mcpCopyLink(panel).isEnabled })

        gate.complete(Unit)
        ui.drain()

        assertTrue(ui.pumpUntil {
            edt { mcpToggle(panel).isSelected && mcpCopyLink(panel).isEnabled && !cfg.isModified }
        })
        assertTrue(appRpc.mcpSaves.isEmpty())
        edt { cfg.disposeUIResources() }
    }

    fun `test retried failed toggle preserves initial status reconciliation`() {
        val gate = CompletableDeferred<Unit>()
        appRpc.mcpStatusGate = gate
        appRpc.mcpSaveError = IllegalStateException("write failed")
        val cfg = IntegrationsConfigurable()
        val panel = edt { cfg.createComponent() }

        edt { mcpToggle(panel as Container).doClick() }
        assertTrue(ui.pumpUntil {
            edt { mcpToggle(panel).isSelected && mcpToggle(panel).isEnabled && !cfg.isModified }
        })
        edt { mcpToggle(panel as Container).doClick() }
        assertTrue(ui.pumpUntil {
            edt { mcpToggle(panel).isSelected && mcpToggle(panel).isEnabled && !cfg.isModified }
        })
        assertFalse(edt { mcpCopyLink(panel).isEnabled })

        gate.complete(Unit)
        ui.drain()

        assertTrue(ui.pumpUntil {
            edt { mcpToggle(panel).isSelected && mcpCopyLink(panel).isEnabled && !cfg.isModified }
        })
        assertTrue(appRpc.mcpSaves.isEmpty())
        edt { cfg.disposeUIResources() }
    }

    fun `test failed mcp toggle reconciles status that arrived while pending`() {
        val statusGate = CompletableDeferred<Unit>()
        val saveGate = CompletableDeferred<Unit>()
        appRpc.mcpStatusGate = statusGate
        appRpc.mcpSaveGate = saveGate
        appRpc.mcpSaveError = IllegalStateException("write failed")
        val cfg = IntegrationsConfigurable()
        val panel = edt { cfg.createComponent() }

        edt { mcpToggle(panel as Container).doClick() }
        statusGate.complete(Unit)
        ui.drain()
        saveGate.complete(Unit)

        assertTrue(ui.pumpUntil {
            edt {
                mcpToggle(panel).isSelected &&
                    mcpToggle(panel).isEnabled &&
                    mcpCopyLink(panel).isEnabled &&
                    !cfg.isModified
            }
        })
        assertTrue(appRpc.mcpSaves.isEmpty())
        edt { cfg.disposeUIResources() }
    }

    // -- helpers --

    private fun <T> edt(block: () -> T): T = edtWait(block)

    private fun githubToggle(root: Container): OnOffButton = buttons(root).first()

    private fun mcpToggle(root: Container): OnOffButton = buttons(root)[1]

    private fun mcpCopyLink(root: Container): ActionLink = links(root).first { it.text == "Copy MCP config" }

    private fun links(root: Container): List<ActionLink> = buildList {
        for (comp in root.components) {
            if (comp is ActionLink) add(comp)
            if (comp is Container) addAll(links(comp))
        }
    }

    private fun buttons(root: Container): List<OnOffButton> = buildList {
        for (comp in root.components) {
            if (comp is OnOffButton) add(comp)
            if (comp is Container) addAll(buttons(comp))
        }
    }

    private fun text(root: Container): String {
        val acc = mutableListOf<String>()
        collect(root, acc)
        return acc.joinToString("\n")
    }

    private fun collect(root: Container, acc: MutableList<String>) {
        for (comp in root.components) {
            if (comp is JLabel) comp.text?.let { acc.add(it) }
            if (comp is JComponent) comp.toolTipText?.let { acc.add(it) }
            if (comp is Container) collect(comp, acc)
        }
    }
}
