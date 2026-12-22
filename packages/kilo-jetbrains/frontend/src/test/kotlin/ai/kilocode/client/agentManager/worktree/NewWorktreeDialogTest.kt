package ai.kilocode.client.agentManager.worktree

import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.actions.SpeechInputAction
import ai.kilocode.client.agentManager.AgentManagerLayout
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.session.ui.ReasoningPicker
import ai.kilocode.client.session.ui.mode.ModePicker
import ai.kilocode.client.session.ui.model.ModelPicker
import ai.kilocode.client.session.ui.prompt.PromptPanel
import ai.kilocode.client.testing.FakeAppRpcApi
import ai.kilocode.client.testing.FakeSessionRpcApi
import ai.kilocode.client.testing.FakeWorkspaceRpcApi
import ai.kilocode.client.ui.tree.ActiveTreeColors
import ai.kilocode.client.util.edtWait
import ai.kilocode.rpc.dto.AgentConfigDto
import ai.kilocode.rpc.dto.AgentDto
import ai.kilocode.rpc.dto.AgentsDto
import ai.kilocode.rpc.dto.ConfigDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.ModelDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.ModelStateDto
import ai.kilocode.rpc.dto.ModelsWorkspaceDto
import ai.kilocode.rpc.dto.ProviderDto
import ai.kilocode.rpc.dto.ProvidersDto
import com.intellij.openapi.components.service
import com.intellij.openapi.keymap.KeymapUtil
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.SimpleColoredComponent
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBPanel
import com.intellij.ui.components.JBCheckBox
import com.intellij.ui.components.JBTextField
import com.intellij.ui.tabs.JBTabs
import com.intellij.ui.tabs.TabInfo
import com.intellij.util.ui.UIUtil
import com.intellij.util.xmlb.XmlSerializer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import java.awt.BorderLayout
import java.awt.Component
import java.awt.Container
import java.awt.DefaultKeyboardFocusManager
import java.awt.KeyboardFocusManager
import java.awt.event.FocusEvent
import java.awt.image.BufferedImage
import javax.swing.ComboBoxEditor
import javax.swing.JButton
import javax.swing.JComboBox
import javax.swing.JList
import javax.swing.JTextField
import javax.swing.ListCellRenderer
import javax.swing.event.CaretListener
import javax.swing.plaf.basic.BasicComboBoxUI
import javax.swing.plaf.basic.BasicComboPopup

class NewWorktreeDialogTest : BasePlatformTestCase() {
    private lateinit var scope: CoroutineScope
    private lateinit var app: KiloAppService
    private lateinit var appRpc: FakeAppRpcApi
    private lateinit var workspaces: KiloWorkspaceService
    private lateinit var sessionRpc: FakeSessionRpcApi
    private var dialog: NewWorktreeDialog? = null
    private val sections = listOf(
        AgentManagerLayout.Section("planning", "Planning", "blue"),
        AgentManagerLayout.Section("shipping", "Shipping", "green"),
    )

    override fun setUp() {
        super.setUp()
        scope = CoroutineScope(SupervisorJob())
        appRpc = FakeAppRpcApi()
        app = KiloAppService(scope, appRpc)
        val ws = FakeWorkspaceRpcApi().apply { models = workspace() }
        workspaces = KiloWorkspaceService(scope, ws)
        sessionRpc = FakeSessionRpcApi()
        KiloPluginSettings.unsetAgent()
        KiloPluginSettings.unsetFetchWorktreeBase()
        edt { service<PendingWorktreePrompt>().loadState(PendingWorktreePrompt.State()) }
    }

    override fun tearDown() {
        try {
            KiloPluginSettings.unsetGithub()
            KiloPluginSettings.unsetFetchWorktreeBase()
            dialog?.let { d -> edt { Disposer.dispose(d.disposable) } }
            dialog = null
            scope.cancel()
            KiloPluginSettings.unsetAgent()
            edt { service<PendingWorktreePrompt>().loadState(PendingWorktreePrompt.State()) }
        } finally {
            super.tearDown()
        }
    }

    fun `test loads the default mode, model, and reasoning options`() {
        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }

        edt {
            assertEquals("build", mode().selectedForTest()?.id)
            assertEquals("kilo/gpt-5", model().selectionKeyForTest())
            assertTrue(reasoning().isVisible)
            assertEquals("low", reasoning().selectedForTest()?.id)
        }
    }

    fun `test local dialog prompt exposes the microphone without a submit button`() {
        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }

        edt {
            val buttons = descendants(prompt()).filterIsInstance<JButton>()
            val name = KeymapUtil.createTooltipText(KiloBundle.message("prompt.speech.start"), SpeechInputAction.ID)
            val speech = buttons.single { it.accessibleContext.accessibleName == name }
            assertTrue(speech.isVisible)
            assertTrue(speech.isEnabled)
            assertTrue(prompt().isSpeechEnabled)
            assertFalse(prompt().isSpeechActive)
            assertFalse(buttons.contains(prompt().buttonForTest()))
        }
    }

    fun `test loads the remembered normal session mode and its saved model`() {
        KiloPluginSettings.setAgent("plan")
        app.selectModel("plan", "kilo", "opus")

        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }

        edt {
            assertEquals("plan", mode().selectedForTest()?.id)
            assertEquals("kilo/opus", model().selectionKeyForTest())
        }
    }

    fun `test resolves configured models when the selected mode changes`() {
        app._state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            config = ConfigDto(agent = mapOf(
                "build" to AgentConfigDto(model = "kilo/opus"),
                "plan" to AgentConfigDto(model = "kilo/gpt-5"),
            )),
        )

        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }
        edt {
            assertEquals("kilo/opus", model().selectionKeyForTest())
            mode().onSelect(ModePicker.Item("plan", "Plan"))
            assertEquals("kilo/gpt-5", model().selectionKeyForTest())
        }
    }

    fun `test follows normal session model state that arrives after the catalog`() {
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto())
        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }
        edt { assertEquals("kilo/gpt-5", model().selectionKeyForTest()) }

        appRpc.models = ModelStateDto(recent = listOf(ModelSelectionDto("kilo", "opus")))
        app.refreshModelFavoritesAsync()

        flushUntil { edt { model().selectionKeyForTest() == "kilo/opus" } }
    }

    fun `test selecting a mode forwards it with the created prompt only`() {
        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }

        edt {
            mode().onSelect(ModePicker.Item("plan", "Plan"))
            prompt().setText("do it")
        }
        flushUntil { edt { prompt().isSendEnabled } }
        edt { prompt().send() }

        // The prompt is the only place the pick travels: writing it to the CLI's global default_agent
        // disposed every instance the CLI held and cancelled every running turn in every worktree.
        assertEquals("plan", submitted().prompt?.agent)
        assertNull(KiloPluginSettings.getAgent())
    }

    fun `test selecting a model persists it for the default agent`() {
        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }

        edt { model().onSelect(ModelPicker.Item("gpt-5", "GPT-5", "kilo", "Kilo", variants = listOf("low", "high"))) }

        assertEquals(ModelSelectionDto("kilo", "gpt-5"), app.models.value.model["build"])
    }

    fun `test selecting reasoning persists the variant for the current model`() {
        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }

        edt { reasoning().onSelect(ReasoningPicker.Item("high", "High")) }

        assertEquals("high", app.models.value.variant["kilo/gpt-5"])
    }

    fun `test creating forwards the prompt, resolved branch, and default selection`() {
        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }
        edt {
            prompt().setText("build the thing")
        }
        flushUntil { edt { prompt().isSendEnabled } }
        edt { prompt().send() }

        val entry = submitted()
        assertEquals("agent/foo", entry.branch)
        assertEquals("main", entry.base)
        val payload = requireNotNull(entry.prompt)
        assertEquals("build the thing", payload.text)
        assertEquals("build", payload.agent)
        assertEquals("kilo", payload.provider)
        assertEquals("gpt-5", payload.model)
        assertEquals("low", payload.variant)
        assertTrue(entry.fetchBase)
    }

    fun `test fetch base choice persists across dialogs`() {
        open()
        edt { fetch().isSelected = false }
        edt { submit() }
        assertFalse((taken() as NewWorktreePlan.Create).fetchBase)

        open()
        edt { assertFalse(fetch().isSelected) }
    }

    fun `test submission journals prompt and selection before returning to the caller`() {
        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }
        edt {
            mode().onSelect(ModePicker.Item("plan", "Plan"))
            reasoning().onSelect(ReasoningPicker.Item("high", "High"))
            prompt().setText("keep this creation draft")
            submit()
        }

        val plan = taken() as NewWorktreePlan.Create
        val draft = edt { requireNotNull(service<PendingWorktreePrompt>().draft("/test")) }
        assertEquals(plan.prompt, draft.prompt)
        assertEquals(plan.branch, draft.branch)
        assertEquals(plan.base, draft.base)
        assertNull(draft.path)
    }

    fun `test failed creation draft restores exact choices after IDE state round trip`() {
        val payload = PendingPrompt("retry after restart", "plan", "kilo", "gpt-5", "high")
        val id = edt {
            val store = service<PendingWorktreePrompt>()
            val id = store.remember("/test", "feature/retry", "release", payload, false)
            val xml = XmlSerializer.serialize(store.getState())
            store.loadState(XmlSerializer.deserialize(xml, PendingWorktreePrompt.State::class.java))
            id
        }
        KiloPluginSettings.setAgent("build")
        app.selectModel("build", "kilo", "opus")
        app.selectModel("plan", "kilo", "opus")
        app.selectVariant("kilo/gpt-5", "low")

        open(branches = listOf("main", "release"))
        flushUntil { edt { model().selectionKeyForTest() != null } }
        edt {
            assertEquals(payload.text, prompt().text())
            assertEquals("plan", mode().selectedForTest()?.id)
            assertEquals("kilo/gpt-5", model().selectionKeyForTest())
            assertEquals("high", reasoning().selectedForTest()?.id)
            assertEquals("release", (combo() as BranchPicker).resolve())
            assertFalse(fetch().isSelected)
            submit()
        }

        val plan = taken() as NewWorktreePlan.Create
        assertEquals("feature/retry", plan.branch)
        assertEquals(payload, plan.prompt)
        assertEquals(id, edt { service<PendingWorktreePrompt>().draft("/test")?.id })
    }

    fun `test creating sends the visible reasoning fallback instead of an invalid saved value`() {
        app.selectVariant("kilo/gpt-5", "stale")
        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }
        edt {
            assertEquals("low", reasoning().selectedForTest()?.id)
            prompt().setText("build the thing")
        }
        flushUntil { edt { prompt().isSendEnabled } }
        edt { prompt().send() }

        assertEquals("low", submitted().prompt?.variant)
    }

    fun `test base branch fuzzy search selects matching popup item`() {
        open(branches = listOf("main", "release/candidate", "feature/refactor-ui"))

        edt { field().text = "relcan" }

        edt { assertEquals("release/candidate", popup().list.selectedValue) }
    }

    fun `test editing a showing branch picker does not mutate its document notification`() {
        open(branches = listOf("main", "release/candidate", "feature/refactor-ui"))

        edt {
            val picker = combo()
            showing(picker) { field, popup, _ ->
                field.document.remove(field.document.length - 1, 1)
                assertEquals("mai", field.text)
                assertFalse(picker.isPopupVisible)
                UIUtil.dispatchAllInvocationEvents()
                assertTrue(picker.isPopupVisible)
                assertEquals("mai", field.text)
                assertEquals("main", popup.list.selectedValue)
            }
        }
    }

    fun `test opening branch suggestions preserves raw text and reversed selection`() {
        open(branches = listOf("main", "release/candidate", "feature/refactor-ui"))

        edt {
            val picker = combo()
            showing(picker) { field, popup, _ ->
                field.text = " relcan "
                field.caret.setDot(7)
                field.caret.moveDot(2)
                UIUtil.dispatchAllInvocationEvents()

                assertTrue(picker.isPopupVisible)
                assertEquals(" relcan ", field.text)
                assertEquals(7, field.caret.mark)
                assertEquals(2, field.caret.dot)
                assertEquals("release/candidate", popup.list.selectedValue)
            }
        }
    }

    fun `test branch suggestions ignore stale edits and stay closed after selection`() {
        open(branches = listOf("main", "release/candidate", "feature/refactor-ui"))

        edt {
            val picker = combo()
            showing(picker) { field, popup, _ ->
                val count = picker.componentCount
                repeat(200) { index -> field.text = if (index % 2 == 0) "relcan" else "refui" }
                field.text = ""
                UIUtil.dispatchAllInvocationEvents()
                assertFalse(picker.isPopupVisible)
                assertEquals(0, (picker.ui as Popup).opens)

                field.text = "refui"
                UIUtil.dispatchAllInvocationEvents()
                assertTrue(picker.isPopupVisible)
                assertEquals("refui", field.text)
                assertEquals("feature/refactor-ui", popup.list.selectedValue)
                assertEquals(1, (picker.ui as Popup).opens)
                assertSame(field, picker.editor.editorComponent)
                assertEquals(count, picker.componentCount)
                assertEquals(3, picker.itemCount)

                picker.selectedItem = "feature/refactor-ui"
                picker.isPopupVisible = false
                UIUtil.dispatchAllInvocationEvents()
                assertFalse(picker.isPopupVisible)
                assertEquals("feature/refactor-ui", field.text)
                assertEquals(1, (picker.ui as Popup).opens)
            }
        }
    }

    fun `test queued branch suggestions cancel on focus loss removal and disabling`() {
        open(branches = listOf("main", "release/candidate", "feature/refactor-ui"))

        edt {
            val picker = combo()
            showing(picker) { field, _, focus ->
                field.text = "relcan"
                field.focusListeners.forEach { it.focusLost(FocusEvent(field, FocusEvent.FOCUS_LOST)) }
                focus.focus(null)
                focus.focus(field)
                UIUtil.dispatchAllInvocationEvents()
                assertFalse(picker.isPopupVisible)

                field.text = "refui"
                picker.removeNotify()
                picker.addNotify()
                focus.focus(field)
                UIUtil.dispatchAllInvocationEvents()
                assertFalse(picker.isPopupVisible)

                field.text = "relcan"
                picker.isEnabled = false
                UIUtil.dispatchAllInvocationEvents()
                assertFalse(picker.isPopupVisible)
            }
        }
    }

    fun `test empty base branch restores default on focus lost`() {
        open()

        edt {
            val field = field()
            field.text = ""
            field.focusListeners.forEach { it.focusLost(FocusEvent(field, FocusEvent.FOCUS_LOST)) }

            assertEquals("main", field.text)
        }
    }

    fun `test base picker survives a dropped editor during layout`() {
        open()

        edt {
            val picker = combo() as BranchPicker
            val ui = picker.ui as BasicComboBoxUI
            ui.removeEditor()

            picker.preferredSize

            val comp = picker.editor.editorComponent
            assertTrue(picker.components.any { it === comp })
        }
    }

    fun `test creating with empty base branch falls back to default`() {
        open()
        flushUntil { edt { model().selectionKeyForTest() != null } }
        edt {
            field().text = ""
            prompt().setText("build the thing")
        }
        flushUntil { edt { prompt().isSendEnabled } }
        edt { prompt().send() }

        assertEquals("main", submitted().base)
    }

    fun `test creating with fuzzy base branch uses matching branch`() {
        open(branches = listOf("main", "release/candidate", "feature/refactor-ui"))
        flushUntil { edt { model().selectionKeyForTest() != null } }
        edt {
            field().text = "relcan"
            prompt().setText("build the thing")
        }
        flushUntil { edt { prompt().isSendEnabled } }
        edt { prompt().send() }

        assertEquals("release/candidate", submitted().base)
    }

    fun `test creating with unknown base branch does not create`() {
        open(branches = listOf("main", "release/candidate"))
        flushUntil { edt { model().selectionKeyForTest() != null } }
        edt {
            field().text = "zzzzzz"
            prompt().setText("build the thing")
        }
        flushUntil { edt { prompt().isSendEnabled } }
        edt { prompt().send() }
        flush()

        assertNull(plan())
    }

    fun `test importing a pr url produces a pr plan`() {
        open()
        selectPr()
        edt {
            url().text = "https://github.com/o/r/pull/7"
            submit()
        }

        assertEquals(NewWorktreePlan.Pr("https://github.com/o/r/pull/7"), taken())
    }

    fun `test blank pr url does not import`() {
        open()
        selectPr()
        edt { submit() }

        assertNull(plan())
    }

    fun `test non-pr url does not import`() {
        open()
        selectPr()
        edt {
            url().text = "https://github.com/o/r/issues/7"
            submit()
        }

        assertNull(plan())
    }

    fun `test a pr url from a different repo does not import`() {
        open(origin = "kilo-org/kilocode")
        selectPr()
        edt {
            url().text = "https://github.com/other/repo/pull/7"
            submit()
        }

        assertNull(plan())
    }

    fun `test a pr url from the origin repo imports despite case differences`() {
        open(origin = "Kilo-Org/kilocode")
        selectPr()
        edt {
            url().text = "https://github.com/kilo-org/KiloCode/pull/7"
            submit()
        }

        assertEquals(NewWorktreePlan.Pr("https://github.com/kilo-org/KiloCode/pull/7"), taken())
    }

    fun `test picking a branch produces a branch plan`() {
        open(branches = listOf("main", "feature/x"))
        selectBranch()
        edt {
            pickField().text = "feature/x"
            submit()
        }

        assertEquals(NewWorktreePlan.Branch("feature/x"), taken())
    }

    fun `test importing a fuzzy branch resolves to the real branch`() {
        open(branches = listOf("main", "feature/refactor-ui"))
        selectBranch()
        edt {
            pickField().text = "refui"
            submit()
        }

        assertEquals(NewWorktreePlan.Branch("feature/refactor-ui"), taken())
    }

    fun `test importing an unknown branch does not import`() {
        open(branches = listOf("main", "feature/x"))
        selectBranch()
        edt {
            pickField().text = "zzzzzz"
            submit()
        }

        assertNull(plan())
    }

    fun `test the new tab creates while the pr tab imports`() {
        open()

        edt { assertEquals(3, tabs().tabs.size) }
        selectPr()
        edt {
            url().text = "https://github.com/o/r/pull/7"
            submit()
        }

        assertEquals(NewWorktreePlan.Pr("https://github.com/o/r/pull/7"), taken())
    }

    fun `test the deselected tab stops painting`() {
        open()
        val fresh = newTab()

        selectPr()

        assertFalse(edt { fresh.isVisible })
        assertTrue(edt { prTab().isVisible })
    }

    fun `test reselecting a tab shows it again`() {
        open()
        selectPr()

        select(0)

        assertTrue(edt { newTab().isVisible })
        assertFalse(edt { prTab().isVisible })
    }

    fun `test the pr tab is dropped while the github integration is off`() {
        // Importing a PR needs gh, so the tab must not be offered as a guaranteed failure.
        KiloPluginSettings.setGithub(false)
        open()

        edt {
            val titles = tabs().tabs.map { it.text }
            assertEquals(listOf("New", "From Branch"), titles)
        }
    }

    fun `test an empty branch list disables the branch picker`() {
        open(branches = emptyList())
        selectBranch()

        edt {
            assertFalse(pick().isEnabled)
            submit()
        }

        assertNull(plan())
    }

    fun `test no sections defaults to the localized root option`() {
        open()

        edt {
            assertEquals(1, section().itemCount)
            assertEquals(0, section().selectedIndex)
            assertEquals(KiloBundle.message("agentManager.section.none"), sectionCell(0).toString())
            submit()
        }

        assertNull(taken().section)
    }

    fun `test supplied section can be changed and forwarded by prompt send`() {
        open(sections = sections, section = "shipping")
        flushUntil { edt { model().selectionKeyForTest() != null } }

        edt {
            assertSame(sections[1], section().selectedItem)
            section().selectedItem = sections[0]
            prompt().setText("grouped work")
        }
        flushUntil { edt { prompt().isSendEnabled } }
        edt { prompt().send() }

        assertEquals("planning", submitted().section)
    }

    fun `test one section picker retains selection across all local tabs`() {
        open(sections = sections, section = "planning")
        val picker = edt { section() }

        listOf(1, 2, 0).forEach { index ->
            select(index)
            edt {
                assertSame(picker, section())
                assertSame(sections[0], picker.selectedItem)
                assertTrue(generateSequence<Component>(picker) { it.parent }
                    .takeWhile { it !== requireNotNull(dialog).centerComponent().parent }
                    .all { it.isVisible })
                assertEquals(index == 0, picker in descendants(newTab()))
            }
        }

        edt {
            picker.selectedItem = sections[1]
            submit()
        }
        assertEquals("shipping", taken().section)
    }

    fun `test the New tab aligns fields and leaves extra space below the prompt`() {
        open(sections = sections)

        edt {
            val base = combo()
            val form = base.parent
            val input = prompt().parent
            val content = input.parent
            content.size = content.preferredSize
            content.doLayout()
            input.doLayout()
            form.parent.doLayout()
            form.doLayout()
            assertSame(form, section().parent.parent)
            section().parent.doLayout()
            val branch = form.components.filterIsInstance<JBTextField>().single()
            assertEquals(branch.x, base.x)
            assertEquals(base.x, section().parent.x + section().x)
            val top = javax.swing.SwingUtilities.convertPoint(branch, 0, 0, content).y
            val gap = base.y - (branch.y + branch.height)
            assertEquals(UiStyle.Gap.lg(), gap)
            val bottom = javax.swing.SwingUtilities.convertPoint(prompt(), 0, prompt().height, content).y
            assertEquals(UiStyle.Gap.pad(), top - bottom)
        }
    }

    fun `test pr import forwards the changed section`() {
        open(sections = sections, section = "planning")
        selectPr()

        edt {
            section().selectedItem = sections[1]
            url().text = "https://github.com/o/r/pull/7"
            submit()
        }

        assertEquals(NewWorktreePlan.Pr("https://github.com/o/r/pull/7", "shipping"), taken())
    }

    fun `test branch import forwards the supplied section`() {
        open(sections = sections, section = "planning")
        selectBranch()

        edt {
            pickField().text = "main"
            submit()
        }

        assertEquals(NewWorktreePlan.Branch("main", "planning"), taken())
    }

    fun `test root can replace the supplied section`() {
        open(sections = sections, section = "planning")
        selectBranch()

        edt {
            section().selectedIndex = 0
            pickField().text = "main"
            submit()
        }

        assertNull(taken().section)
    }

    fun `test missing initial section falls back to root`() {
        open(sections = sections, section = "removed")

        edt {
            assertEquals(0, section().selectedIndex)
            submit()
        }

        assertNull(taken().section)
    }

    fun `test section renderer uses titles and palette colors and reserves the root icon width`() {
        open(sections = sections)

        edt {
            assertEquals(0, section().selectedIndex)
            val widths = sections.mapIndexed { index, item ->
                val cell = sectionCell(index + 1)
                assertEquals(item.title, cell.toString())
                val icon = requireNotNull(cell.icon)
                val image = BufferedImage(icon.iconWidth, icon.iconHeight, BufferedImage.TYPE_INT_ARGB)
                val graphics = image.createGraphics()
                try {
                    icon.paintIcon(cell, graphics, 0, 0)
                } finally {
                    graphics.dispose()
                }
                assertEquals(ActiveTreeColors.color(item.color)?.rgb, image.getRGB(image.width / 2, image.height / 2))
                icon.iconWidth
            }
            val root = sectionCell(0)
            val rootIcon = requireNotNull(root.icon)
            assertEquals(KiloBundle.message("agentManager.section.none"), root.toString())
            assertEquals("The root option reserves the section icon width", widths.first(), rootIcon.iconWidth)
        }
    }

    private fun open(
        branches: List<String> = listOf("main"),
        origin: String? = null,
        sections: List<AgentManagerLayout.Section> = emptyList(),
        section: String? = null,
    ) {
        dialog = edt {
            NewWorktreeDialog(
                JBPanel<Nothing>(),
                project,
                "/test",
                "agent/foo",
                "main",
                branches,
                origin,
                app,
                workspaces,
                sections = sections,
                section = section,
            )
        }
    }

    private fun plan(): NewWorktreePlan? = edt { requireNotNull(dialog).result() }

    /** Reads the plan after a confirming submit, then forgets the dialog: closing already disposed it. */
    private fun taken(): NewWorktreePlan = requireNotNull(plan()).also { dialog = null }

    /** Waits for the dialog to accept a create, then forgets it: closing already disposed it. */
    private fun submitted(): NewWorktreePlan.Create {
        flushUntil { plan() != null }
        return (requireNotNull(plan()) as NewWorktreePlan.Create).also { dialog = null }
    }

    private fun workspace(): ModelsWorkspaceDto {
        val providers = ProvidersDto(
            providers = listOf(
                ProviderDto(
                    "kilo", "Kilo",
                    models = mapOf(
                        "gpt-5" to ModelDto("gpt-5", "GPT-5", variants = listOf("low", "high")),
                        "opus" to ModelDto("opus", "Opus"),
                    ),
                ),
            ),
            connected = emptyList(),
            defaults = emptyMap(),
        )
        val agents = listOf(AgentDto("build", mode = "primary"), AgentDto("plan", mode = "primary"))
        return ModelsWorkspaceDto(providers, AgentsDto(agents, agents, "build"))
    }

    private fun mode(): ModePicker = prompt().mode

    private fun model(): ModelPicker = prompt().model

    private fun reasoning(): ReasoningPicker = prompt().reasoning

    private fun prompt(): PromptPanel = descendants(newTab()).filterIsInstance<PromptPanel>().single()

    private fun combo(): ComboBox<*> = descendants(newTab()).filterIsInstance<ComboBox<*>>().single { it.isEditable }

    private fun field(): JTextField = combo().editor.editorComponent as JTextField

    private fun fetch(): JBCheckBox = descendants(newTab()).filterIsInstance<JBCheckBox>().single()

    private fun popup(): BasicComboPopup = combo().accessibleContext.getAccessibleChild(0) as BasicComboPopup

    private fun tabs(): JBTabs = descendants(requireNotNull(dialog).centerComponent()).filterIsInstance<JBTabs>().single()

    private fun section(): ComboBox<*> = descendants(requireNotNull(dialog).centerComponent())
        .filterIsInstance<JBLabel>().first { it.text == KiloBundle.message("agentManager.section.label") }.labelFor as ComboBox<*>

    @Suppress("UNCHECKED_CAST")
    private fun sectionCell(index: Int): SimpleColoredComponent {
        val picker = section()
        val renderer = picker.renderer as ListCellRenderer<Any>
        return renderer.getListCellRendererComponent(JList<Any>(), picker.getItemAt(index), index, false, false) as SimpleColoredComponent
    }

    private fun newTab(): Component = tabs().tabs[0].component

    private fun prTab(): Component = tabs().tabs[1].component

    private fun branchTab(): Component = tabs().tabs[2].component

    private fun selectPr() = select(1)

    private fun selectBranch() = select(2)

    private fun select(index: Int) = edt {
        val info: TabInfo = tabs().tabs[index]
        tabs().select(info, false)
        UIUtil.dispatchAllInvocationEvents()
    }

    private fun url(): JBTextField = descendants(prTab()).filterIsInstance<JBTextField>().single()

    private fun pick(): ComboBox<*> = descendants(branchTab()).filterIsInstance<ComboBox<*>>().single()

    private fun pickField(): JTextField = pick().editor.editorComponent as JTextField

    private fun submit() = requireNotNull(dialog).submit()

    private fun descendants(root: Component): List<Component> {
        val out = mutableListOf<Component>()
        fun visit(c: Component) {
            out += c
            if (c is Container) c.components.forEach(::visit)
        }
        visit(root)
        return out
    }

    private fun <T> edt(block: () -> T): T = edtWait(block)

    private fun showing(picker: ComboBox<*>, block: (JTextField, BasicComboPopup, Focus) -> Unit) {
        val field = picker.editor.editorComponent as JTextField
        picker.setUI(Popup(picker.editor))
        assertSame(field, picker.editor.editorComponent)
        // Accessibility screen coordinates require a native host window, which headless tests lack.
        (field.accessibleContext as? CaretListener)?.let(field::removeCaretListener)
        field.text = picker.selectedItem?.toString().orEmpty()
        val popup = picker.accessibleContext.getAccessibleChild(0) as BasicComboPopup
        val root = JBPanel<Nothing>(BorderLayout()).apply {
            add(picker)
            setSize(400, 100)
            addNotify()
            doLayout()
        }
        val original = KeyboardFocusManager.getCurrentKeyboardFocusManager()
        val owner = original.focusOwner
        val focus = Focus()
        KeyboardFocusManager.setCurrentKeyboardFocusManager(focus)
        focus.focus(field)
        try {
            assertTrue(picker.isShowing)
            assertTrue(field.isFocusOwner)
            block(field, popup, focus)
        } finally {
            picker.isPopupVisible = false
            root.removeNotify()
            focus.focus(owner)
            KeyboardFocusManager.setCurrentKeyboardFocusManager(original)
            UIUtil.dispatchAllInvocationEvents()
        }
    }

    private class Focus : DefaultKeyboardFocusManager() {
        fun focus(component: Component?) = setGlobalFocusOwner(component)
    }

    // Keep ComboBox's real editor configuration while avoiding native popup windows in headless tests.
    private class Popup(private val delegate: ComboBoxEditor) : BasicComboBoxUI() {
        private var showing = false
        var opens = 0
            private set

        override fun createEditor(): ComboBoxEditor = delegate

        override fun setPopupVisible(c: JComboBox<*>, visible: Boolean) {
            if (showing == visible) return
            showing = visible
            if (visible) {
                opens++
                c.firePopupMenuWillBecomeVisible()
            }
            if (!visible) c.firePopupMenuWillBecomeInvisible()
        }

        override fun isPopupVisible(c: JComboBox<*>): Boolean = showing
    }

    private fun flush() = runBlocking {
        repeat(20) {
            delay(10)
            edt { UIUtil.dispatchAllInvocationEvents() }
        }
    }

    private fun flushUntil(done: () -> Boolean) = runBlocking {
        repeat(200) {
            delay(10)
            edt { UIUtil.dispatchAllInvocationEvents() }
            if (done()) return@runBlocking
        }
        edt { UIUtil.dispatchAllInvocationEvents() }
        assertTrue(done())
    }
}
