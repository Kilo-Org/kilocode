package ai.kilocode.client.settings.models

import ai.kilocode.client.util.edtWait
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.session.ui.ReasoningPicker
import ai.kilocode.client.session.ui.model.ModelPicker
import ai.kilocode.client.testing.FakeAppRpcApi
import ai.kilocode.client.testing.FakeWorkspaceRpcApi
import ai.kilocode.client.testing.TestCoroutines
import ai.kilocode.rpc.dto.AgentDto
import ai.kilocode.rpc.dto.AgentsDto
import ai.kilocode.rpc.dto.ConfigDto
import ai.kilocode.rpc.dto.ConfigPatchDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.ModelDto
import ai.kilocode.rpc.dto.ModelsWorkspaceDto
import ai.kilocode.rpc.dto.PolicyDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.ProviderDto
import ai.kilocode.rpc.dto.ProvidersDto
import com.intellij.notification.Notification
import com.intellij.notification.NotificationType
import com.intellij.notification.Notifications
import com.intellij.openapi.application.ApplicationManager
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.InlineBanner
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import java.awt.Container
import javax.swing.AbstractButton
import javax.swing.JLabel
import javax.swing.JTextField
import javax.swing.text.JTextComponent

class ModelsSettingsUiTest : BasePlatformTestCase() {
    private lateinit var coroutines: TestCoroutines
    private lateinit var uiScope: CoroutineScope
    private lateinit var rpc: FakeAppRpcApi
    private lateinit var workspaceRpc: FakeWorkspaceRpcApi
    private lateinit var app: KiloAppService
    private lateinit var workspaces: KiloWorkspaceService
    private var ui: ModelsSettingsUi? = null

    override fun setUp() {
        super.setUp()
        coroutines = TestCoroutines()
        uiScope = CoroutineScope(SupervisorJob() + coroutines.dispatcher)
        rpc = FakeAppRpcApi()
        workspaceRpc = FakeWorkspaceRpcApi()
        app = KiloAppService(coroutines.scope, rpc)
        workspaces = KiloWorkspaceService(coroutines.scope, workspaceRpc)
        val state = KiloAppStateDto(
            KiloAppStatusDto.READY,
            config = ConfigDto(model = "kilo/old"),
            profile = ProfileDto(email = "alice@test.com"),
        )
        rpc.state.value = state
        app._state.value = state
        workspaceRpc.models = ModelsWorkspaceDto(providers = providers())
        edt { ui = ModelsSettingsUi(uiScope, app, workspaces, directory = "/test") }
        flushUntil { text(requireUi()).contains("Old") }
    }

    override fun tearDown() {
        try {
            val panel = ui
            if (panel != null) edt { panel.dispose() }
            ui = null
            uiScope.cancel()
            coroutines.close()
        } finally {
            super.tearDown()
        }
    }

    fun `test failed apply stays visible while panel open`() {
        val panel = requireUi()
        rpc.configUpdateError = RuntimeException("save failed")

        edt {
            select(panel, "new")
            panel.applyDraft()
        }

        flushUntil { text(panel).contains("Failed to save model settings") }
        edt {
            assertTrue(text(panel.progress).contains("Failed to save model settings"))
            assertTrue(panel.modified())
        }
    }

    fun `test edit clears save error`() {
        val panel = requireUi()
        rpc.configUpdateError = RuntimeException("save failed")
        edt {
            select(panel, "new")
            panel.applyDraft()
        }
        flushUntil { text(panel).contains("Failed to save model settings") }

        edt { select(panel, "old") }

        flushUntil { !text(panel).contains("Failed to save model settings") }
    }

    fun `test reset during pending save keeps applied selection visible`() {
        val panel = requireUi()
        rpc.configUpdateGate = CompletableDeferred()

        edt {
            select(panel, "new")
            panel.applyDraft()
            panel.resetDraft()
            assertTrue(text(panel.progress).contains("Saving model settings"))
            assertFalse(panel.modified())
            assertSelected(panel, "kilo/new")
        }

        rpc.configUpdateGate?.complete(Unit)
        flushUntil { rpc.configPatches.isNotEmpty() }
        edt { assertSelected(panel, "kilo/new") }
    }

    fun `test stale config update result keeps applied selection visible`() {
        val panel = requireUi()
        rpc.configUpdateReturnStale = true

        edt {
            select(panel, "new")
            panel.applyDraft()
        }

        flushUntil { rpc.configPatches.isNotEmpty() && !edt { panel.modified() } }
        edt { assertSelected(panel, "kilo/new") }
    }

    fun `test pickers are disabled during pending save`() {
        val panel = requireUi()
        rpc.configUpdateGate = CompletableDeferred()

        edt {
            select(panel, "new")
            panel.applyDraft()
            assertTrue(pickers(panel).isNotEmpty())
            assertTrue(pickers(panel).all { !it.isEnabled })
        }

        rpc.configUpdateGate?.complete(Unit)
        flushUntil { rpc.configPatches.isNotEmpty() }
    }

    fun `test matching app state before save callback keeps pending target`() {
        val panel = requireUi()
        rpc.configUpdateGate = CompletableDeferred()

        edt {
            select(panel, "new")
            panel.applyDraft()
        }
        rpc.state.value = state("kilo/new")
        flushUntil { edt { !panel.modified() && pickers(panel).all { !it.isEnabled } } }
        edt {
            panel.resetDraft()
            assertSelected(panel, "kilo/new")
            assertTrue(text(panel.progress).contains("Saving model settings"))
        }

        rpc.configUpdateGate?.complete(Unit)
        flushUntil { rpc.configPatches.isNotEmpty() }
        edt { assertSelected(panel, "kilo/new") }
    }

    fun `test matching app state after save callback preserves dirty draft`() {
        val panel = requireUi()
        rpc.configUpdateGate = CompletableDeferred()

        edt {
            select(panel, "new")
            panel.applyDraft()
            select(panel, "old")
        }
        rpc.configUpdateGate?.complete(Unit)
        flushUntil { rpc.configPatches.isNotEmpty() }
        rpc.state.value = state("kilo/new")
        flushUntil { edt { panel.modified() } }

        edt {
            assertSelected(panel, "kilo/old")
            assertTrue(panel.modified())
        }
    }

    fun `test stale app state during pending save is ignored`() {
        val panel = requireUi()
        rpc.configUpdateGate = CompletableDeferred()

        edt {
            select(panel, "new")
            panel.applyDraft()
        }
        rpc.state.value = state("kilo/old")
        flushUntil { edt { text(panel.progress).contains("Saving model settings") } }

        edt {
            assertSelected(panel, "kilo/new")
            assertFalse(panel.modified())
        }

        rpc.configUpdateGate?.complete(Unit)
        flushUntil { rpc.configPatches.isNotEmpty() }
    }

    fun `test pickers stay enabled while models load`() {
        edt {
            requireUi().dispose()
            ui = null
        }
        uiScope = CoroutineScope(SupervisorJob() + coroutines.dispatcher)
        workspaceRpc.modelsGate = CompletableDeferred()
        workspaceRpc.models = ModelsWorkspaceDto(providers = providers())

        edt { ui = ModelsSettingsUi(uiScope, app, workspaces, directory = "/test") }
        val panel = requireUi()

        flushUntil { text(panel.progress).contains("Loading models") }
        edt {
            assertTrue(pickers(panel).isNotEmpty())
            assertTrue(pickers(panel).all { it.isEnabled })
        }

        workspaceRpc.modelsGate?.complete(Unit)
        flushUntil { text(panel).contains("Old") }
    }

    fun `test restricted reload blocks apply and late picks from the previous catalog`() {
        val panel = requireUi()
        val form = byok(panel)
        val item = edt { requireNotNull(form.subagent.picker.selectedForTest()) }
        edt {
            form.defaults.picker.onSelect(item)
            assertTrue(panel.modified())
        }

        val gate = CompletableDeferred<Unit>()
        workspaceRpc.modelsGate = gate
        restrict()
        flushUntil { panel.progress.isVisible }
        edt {
            assertTrue(pickers(panel).none { it.isEnabled })
            assertFalse(form.variant.isEnabled)
            panel.applyDraft()
            assertTrue(panel.modified())
            form.small.picker.onSelect(item)
            form.subagent.picker.onClear()
            form.variant.cycle()
            form.pickers.getValue("code").picker.onSelect(item)
            assertEquals("openai/o3", form.subagent.picker.selectionKeyForTest())
            assertEquals("high", form.variant.selectedForTest()?.id)
            assertNull(form.small.picker.selectedForTest())
            assertNull(form.pickers.getValue("code").picker.selectedForTest())
        }
        coroutines.drain()
        assertEquals(0, rpc.configUpdateAttempts)

        gate.complete(Unit)
        flushUntil { !panel.progress.isVisible }
        edt {
            assertTrue(pickers(panel).all { it.isEnabled })
            assertNull(form.subagent.picker.selectedForTest())
            panel.applyDraft()
            assertTrue(panel.modified())
            panel.resetDraft()
            form.defaults.picker.onSelect(item)
            form.variant.onSelect(ReasoningPicker.Item("low", "Low"))
            assertFalse(panel.modified())
        }
        coroutines.drain()
        assertEquals(0, rpc.configUpdateAttempts)
    }

    fun `test hiding the configured subagent leaves its variant out of unrelated model changes`() {
        val panel = requireUi()
        val form = byok(panel)
        edt { assertEquals("high", form.variant.selectedForTest()?.id) }

        restrict()
        flushUntil { !panel.progress.isVisible && !form.variant.isVisible }
        edt {
            assertFalse(panel.modified())
            select(panel, "new")
            panel.applyDraft()
        }

        flushUntil { rpc.state.value.config?.model == "kilo/new" }
        assertEquals(ConfigPatchDto(values = mapOf("model" to "kilo/new")), rpc.configPatches.single())
        assertEquals("high", rpc.state.value.config?.subagentVariant)
    }

    fun `test unsaved variant remains in the draft until the subagent returns`() {
        val panel = requireUi()
        val form = byok(panel)
        edt { form.variant.cycle() }

        restrict()
        flushUntil { !panel.progress.isVisible && !form.variant.isVisible }
        edt { panel.applyDraft() }
        coroutines.drain()
        assertEquals(0, rpc.configUpdateAttempts)

        byok(panel)
        edt {
            assertEquals("low", form.variant.selectedForTest()?.id)
            assertTrue(panel.modified())
        }
    }

    fun `test a present subagent model with no variants clears an unsupported variant`() {
        val panel = requireUi()
        rpc.state.value = rpc.state.value.copy(
            config = ConfigDto(model = "kilo/old", subagentModel = "kilo/new", subagentVariant = "high"),
        )
        flushUntil { panel.modified() }
        edt { panel.applyDraft() }

        flushUntil { rpc.configPatches.isNotEmpty() }
        assertEquals(ConfigPatchDto(values = mapOf("subagent_variant" to null)), rpc.configPatches.single())
    }

    fun `test edit during pending save is preserved after completion`() {
        val panel = requireUi()
        rpc.configUpdateGate = CompletableDeferred()

        edt {
            select(panel, "new")
            panel.applyDraft()
            select(panel, "old")
            assertSelected(panel, "kilo/old")
        }

        rpc.configUpdateGate?.complete(Unit)
        flushUntil { rpc.configPatches.isNotEmpty() }
        edt {
            assertSelected(panel, "kilo/old")
            assertTrue(panel.modified())
        }
    }

    fun `test failed save after dispose shows notification`() {
        val notes = mutableListOf<Notification>()
        ApplicationManager.getApplication().messageBus.connect(testRootDisposable).subscribe(
            Notifications.TOPIC,
            object : Notifications {
                override fun notify(notification: Notification) {
                    notes.add(notification)
                }
            },
        )
        project.messageBus.connect(testRootDisposable).subscribe(
            Notifications.TOPIC,
            object : Notifications {
                override fun notify(notification: Notification) {
                    notes.add(notification)
                }
            },
        )
        val panel = requireUi()
        rpc.configUpdateGate = CompletableDeferred()
        rpc.configUpdateError = RuntimeException("save failed")

        edt {
            select(panel, "new")
            panel.applyDraft()
            panel.dispose()
            ui = null
        }
        rpc.configUpdateGate?.complete(Unit)

        flushUntil {
            notes.any { it.groupId == "Kilo Code" && it.type == NotificationType.ERROR }
        }
        assertEquals(1, rpc.configUpdateAttempts)
        assertTrue(notes.any { it.title == "Failed to save model settings" })
    }

    fun `test logged out save keeps login banner stable`() {
        edt {
            requireUi().dispose()
            ui = null
        }
        uiScope = CoroutineScope(SupervisorJob() + coroutines.dispatcher)
        val state = KiloAppStateDto(
            KiloAppStatusDto.READY,
            config = ConfigDto(model = "kilo/old"),
            profile = null,
        )
        rpc.state.value = state
        app._state.value = state
        workspaceRpc.models = ModelsWorkspaceDto(providers = providers())
        edt { ui = ModelsSettingsUi(uiScope, app, workspaces, directory = "/test") }
        val panel = requireUi()
        flushUntil { text(panel).contains("Old") && text(panel).contains("Sign in to Kilo Code") }
        val banner = edt { components(panel.top).filterIsInstance<InlineBanner>().single() }
        rpc.configUpdateGate = CompletableDeferred()

        edt {
            select(panel, "new")
            panel.applyDraft()
            assertTrue(text(panel).contains("Sign in to Kilo Code"))
            assertSame(banner, components(panel.top).filterIsInstance<InlineBanner>().single())
        }

        rpc.configUpdateGate?.complete(Unit)
        flushUntil { rpc.configPatches.isNotEmpty() }
        edt {
            assertTrue(text(panel).contains("Sign in to Kilo Code"))
            assertSame(banner, components(panel.top).filterIsInstance<InlineBanner>().single())
        }
    }

    fun `test settings picker keeps model attachment metadata`() {
        val panel = requireUi()

        edt {
            assertTrue(pickers(panel).first().selectedForTest()?.attachment == true)
        }
    }

    private fun byok(panel: ModelsSettingsUi): ModelsSettingsContent {
        val catalog = providers()
        val model = ModelDto("o3", "o3", variants = listOf("low", "high"))
        val provider = ProviderDto("openai", "OpenAI", models = mapOf(model.id to model))
        val agents = listOf(AgentDto("code", mode = "primary"))
        workspaceRpc.models = ModelsWorkspaceDto(
            providers = catalog.copy(providers = catalog.providers + provider, connected = listOf("kilo", provider.id)),
            agents = AgentsDto(agents, agents, "code"),
        )
        rpc.state.value = rpc.state.value.copy(
            policy = PolicyDto("active"),
            config = ConfigDto(model = "kilo/old", subagentModel = "openai/o3", subagentVariant = "high"),
        )
        val form = edt { components(panel).filterIsInstance<ModelsSettingsContent>().single() }
        flushUntil { form.subagent.picker.selectionKeyForTest() == "openai/o3" }
        return form
    }

    private fun restrict() {
        workspaceRpc.models = workspaceRpc.models.copy(providers = providers().copy(connected = listOf("kilo")))
        val state = rpc.state.value
        rpc.state.value = state.copy(policy = state.policy.copy(disableClientByok = true))
    }

    private fun providers(): ProvidersDto = ProvidersDto(
        providers = listOf(
            ProviderDto(
                id = "kilo",
                name = "Kilo",
                models = mapOf(
                    "old" to ModelDto(id = "old", name = "Old", attachment = true),
                    "new" to ModelDto(id = "new", name = "New"),
                ),
            ),
        ),
        connected = emptyList(),
        defaults = emptyMap(),
    )

    private fun state(model: String): KiloAppStateDto = KiloAppStateDto(
        KiloAppStatusDto.READY,
        config = ConfigDto(model = model),
        profile = ProfileDto(email = "alice@test.com"),
    )

    private fun select(panel: ModelsSettingsUi, id: String) {
        val picker = pickers(panel).first()
        picker.onSelect(ModelPicker.Item(id, id.replaceFirstChar { it.titlecase() }, "kilo", "Kilo"))
    }

    private fun assertSelected(panel: ModelsSettingsUi, key: String) {
        assertEquals(key, pickers(panel).first().selectionKeyForTest())
    }

    private fun pickers(panel: ModelsSettingsUi): List<ModelPicker> = components(panel).filterIsInstance<ModelPicker>()

    private fun requireUi(): ModelsSettingsUi = requireNotNull(ui)

    private fun <T> edt(block: () -> T): T = edtWait(block)

    private fun flushUntil(done: () -> Boolean) {
        assertTrue(coroutines.pumpUntil { edt(done) })
    }

    private fun text(root: Container): String {
        val out = mutableListOf<String>()
        for (comp in components(root)) {
            if (!comp.isVisible) continue
            when (comp) {
                is AbstractButton -> comp.text?.let { out.add(it) }
                is JLabel -> comp.text?.let { out.add(it) }
                is JTextComponent -> comp.text?.let { out.add(it) }
                is JTextField -> comp.text?.let { out.add(it) }
            }
        }
        return out.joinToString("\n")
    }

    private fun components(root: Container): List<java.awt.Component> = buildList {
        fun visit(comp: java.awt.Component) {
            add(comp)
            if (comp is Container) comp.components.forEach { visit(it) }
        }
        visit(root)
    }
}
