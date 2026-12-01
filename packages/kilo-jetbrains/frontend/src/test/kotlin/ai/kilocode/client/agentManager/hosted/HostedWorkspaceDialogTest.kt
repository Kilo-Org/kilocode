package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.actions.SpeechInputAction
import ai.kilocode.client.agentManager.AgentManagerLayout
import ai.kilocode.client.app.HostedScope
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.session.model.PromptAttachment
import ai.kilocode.client.session.ui.prompt.PromptPanel
import ai.kilocode.client.testing.FakeAppRpcApi
import ai.kilocode.client.testing.FakeWorkspaceRpcApi
import ai.kilocode.client.testing.TestCoroutines
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.client.util.edtWait
import ai.kilocode.rpc.dto.AgentDto
import ai.kilocode.rpc.dto.AgentsDto
import ai.kilocode.rpc.dto.ConfigDto
import ai.kilocode.rpc.dto.HostedAgentDto
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedRepositoryCatalogDto
import ai.kilocode.rpc.dto.HostedRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.ModelDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.ModelStateDto
import ai.kilocode.rpc.dto.ModelsWorkspaceDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.ProviderDto
import ai.kilocode.rpc.dto.ProvidersDto
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.keymap.KeymapUtil
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.ui.DialogWrapper
import com.intellij.openapi.util.Disposer
import com.intellij.platform.ide.progress.runWithModalProgressBlocking
import com.intellij.testFramework.PlatformTestUtil
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.HyperlinkLabel
import com.intellij.ui.SimpleColoredComponent
import com.intellij.ui.components.JBCheckBox
import com.intellij.ui.components.JBPanel
import com.intellij.ui.components.JBTextField
import com.intellij.ui.tabs.JBTabs
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext
import java.awt.Component
import java.awt.Container
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicReference
import javax.swing.JButton
import javax.swing.JComponent
import javax.swing.JLabel
import javax.swing.JList
import javax.swing.ListCellRenderer

class HostedWorkspaceDialogTest : BasePlatformTestCase() {
    private lateinit var coroutines: TestCoroutines
    private lateinit var app: KiloAppService
    private lateinit var appRpc: FakeAppRpcApi
    private lateinit var rpc: FakeWorkspaceRpcApi
    private lateinit var workspaces: KiloWorkspaceService
    private lateinit var selection: FakeHostedProfileSelectionStore
    private var dialog: HostedWorkspaceDialog? = null
    private val sections = listOf(
        AgentManagerLayout.Section("planning", "Planning", "blue"),
        AgentManagerLayout.Section("shipping", "Shipping", "green"),
    )
    private val profileItems = listOf(
        HostedWorkspaceProfileDto("profile-dev", "Standard", ownerType = "user"),
        HostedWorkspaceProfileDto("profile-prod", "Standard", ownerType = "organization"),
    )
    private val profiles = HostedWorkspaceProfileListDto(items = profileItems)
    private val scope = HostedWorkspaceRepositoryRequestDto("dev@example.com", "org-1", "kilo-org/kilocode")
    private val organization = HostedScope(scope.account, scope.organizationID)
    private val personal = organization.copy(organizationID = null)

    override fun setUp() {
        super.setUp()
        coroutines = TestCoroutines()
        appRpc = FakeAppRpcApi().apply {
            models = ModelStateDto(favorite = listOf(
                ModelSelectionDto("kilo", "gpt-5"),
                ModelSelectionDto("openai", "local"),
                ModelSelectionDto("kilo", "opus"),
            ))
        }
        app = KiloAppService(coroutines.scope, appRpc)
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto())
        app.refreshModelFavoritesAsync()
        coroutines.drain()
        rpc = FakeWorkspaceRpcApi().apply { models = catalog() }
        workspaces = KiloWorkspaceService(coroutines.scope, rpc)
        selection = FakeHostedProfileSelectionStore()
        KiloPluginSettings.unsetAgent()
        KiloPluginSettings.unsetFetchWorktreeBase()
    }

    override fun tearDown() {
        try {
            edt {
                dialog?.takeUnless { it.isDisposed }?.let { Disposer.dispose(it.disposable) }
            }
            dialog = null
            coroutines.close()
            KiloPluginSettings.unsetAgent()
            KiloPluginSettings.unsetGithub()
            KiloPluginSettings.unsetFetchWorktreeBase()
        } finally {
            super.tearDown()
        }
    }

    fun `test prompt fills the dialog center`() {
        open()
        ready()
        edt { assertPromptCentered() }
    }

    fun `test cloud dialog prompt exposes the microphone without a submit button`() {
        open()
        ready()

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

    fun `test default cloud selections create a plan with an optional blank branch`() {
        open()
        ready()

        edt {
            assertTrue(prompt().mode.text.contains("Build"))
            assertTrue(prompt().model.text.contains("GPT-5"))
            assertTrue(prompt().reasoning.isVisible)
            assertTrue(prompt().reasoning.text.contains("Low"))
            branch().text = "  "
            submit()
        }

        assertEquals(
            HostedCreatePlan("Build cloud feature", null, null, "build", "kilo/gpt-5", "low"),
            created(),
        )
    }

    fun `test cloud section defaults to the supplied section and is forwarded`() {
        open(sections = sections, section = "planning")
        ready()

        edt {
            assertSame(sections[0], section().selectedItem)
            submit()
        }

        assertEquals("planning", created().section)
    }

    fun `test cloud prompt send forwards the changed section`() {
        open(sections = sections)
        ready()

        edt {
            assertEquals(0, section().selectedIndex)
            section().selectedItem = sections[1]
            prompt().send()
        }

        assertEquals("shipping", created().section)
    }

    fun `test cloud root option replaces the supplied section`() {
        open(sections = sections, section = "planning")
        ready()

        edt {
            section().selectedIndex = 0
            submit()
        }

        assertNull(created().section)
    }

    fun `test cloud missing initial section falls back to the localized root option`() {
        open(sections = sections, section = "removed")
        ready()

        edt {
            val picker = section()
            assertEquals(0, picker.selectedIndex)
            @Suppress("UNCHECKED_CAST")
            val renderer = picker.renderer as ListCellRenderer<Any>
            val sectionCell = renderer.getListCellRendererComponent(
                JList<Any>(), picker.getItemAt(1), 1, false, false,
            ) as SimpleColoredComponent
            val width = requireNotNull(sectionCell.icon).iconWidth
            val cell = renderer.getListCellRendererComponent(
                JList<Any>(), picker.getItemAt(0), 0, false, false,
            ) as SimpleColoredComponent
            assertEquals(KiloBundle.message("agentManager.section.none"), cell.toString())
            assertEquals("The root option reserves the section icon width", width, requireNotNull(cell.icon).iconWidth)
            submit()
        }

        assertNull(created().section)
    }

    fun `test no profile default leaves no profile selected`() {
        open()
        ready()

        edt {
            assertEquals(0, profile().selectedIndex)
            assertSame(profile().getItemAt(0), profile().selectedItem)
            assertNull(requireNotNull(dialog).validationForTest())
            assertTrue(okButton().isEnabled)
            profile().selectedIndex = 2
            assertTrue(okButton().isEnabled)
            submit()
        }

        assertEquals("profile-prod", created().profileID)
    }

    fun `test dialog loads profiles in the background without blocking the prompt`() {
        val gate = CompletableDeferred<HostedWorkspaceProfileListDto>()
        open(load = { gate.await() })
        edt { prompt().setText("Type while profiles load") }
        assertTrue(coroutines.pumpUntil { edt { prompt().model.text.contains("GPT-5") } })

        edt {
            modal {
                assertFalse(profile().isEnabled)
                assertEquals(
                    KiloBundle.message("hosted.workspace.dialog.profile.loading"),
                    cell(requireNotNull(profile().selectedItem), -1),
                )
                assertFalse(okButton().isEnabled)
                assertFalse(prompt().isSendEnabled)
                branch().text = "feature/background"
                prompt().send()
                rejected()

                gate.complete(profiles.copy(items = profileItems.mapIndexed { index, item ->
                    item.copy(isPersonalDefault = index == 0)
                }))
                assertTrue("Profiles must finish loading while the dialog is modal", coroutines.pumpUntil(pump = ::pump) {
                    profile().isEnabled
                })
                assertEquals("profile-dev", (profile().selectedItem as HostedWorkspaceProfileDto).id)
                assertEquals("Type while profiles load", prompt().text())
                assertEquals("feature/background", branch().text)
                assertTrue(okButton().isEnabled)
                assertTrue(prompt().isSendEnabled)
                assertEquals(
                    KiloBundle.message("hosted.workspace.dialog.profile.personalDefault", "Standard"),
                    cell(requireNotNull(profile().selectedItem), -1),
                )
            }
        }
    }

    fun `test failed profile loading stays visible and prevents creation`() {
        val gate = CompletableDeferred<HostedWorkspaceProfileListDto>()
        open(load = { gate.await() })
        edt { prompt().setText("Create cloud workspace") }
        assertTrue(coroutines.pumpUntil { edt { prompt().model.text.contains("GPT-5") } })

        edt {
            modal {
                gate.complete(HostedWorkspaceProfileListDto(error = HostedFailureDto("unavailable", "Profiles failed")))
                assertTrue("Profile load failures must be visible while modal", coroutines.pumpUntil(pump = ::pump) {
                    requireNotNull(dialog).validationForTest()?.message == "Profiles failed"
                })
                assertFalse(profile().isEnabled)
                assertEquals(
                    KiloBundle.message("hosted.workspace.profiles.failed"),
                    cell(requireNotNull(profile().selectedItem), -1),
                )
                prompt().setText("Another prompt")
                assertEquals("Profiles failed", requireNotNull(dialog).validationForTest()?.message)
                assertTrue(controls().filterIsInstance<JLabel>().any { it.text?.contains("Profiles failed") == true })
                assertFalse(okButton().isEnabled)
                prompt().send()
                rejected()
            }
        }
    }

    fun `test profiles loading first does not enable creation before the model catalog arrives`() {
        val gate = CompletableDeferred<Unit>()
        rpc.modelsGate = gate
        open(profiles = profiles.copy(items = profileItems.mapIndexed { index, item ->
            item.copy(isPersonalDefault = index == 0)
        }))

        edt {
            modal {
                prompt().setText("Wait for cloud models")
                assertTrue(profile().isEnabled)
                assertEquals("profile-dev", (profile().selectedItem as HostedWorkspaceProfileDto).id)
                assertFalse(okButton().isEnabled)
                assertFalse(prompt().isSendEnabled)

                gate.complete(Unit)
                assertTrue("Model loading must complete while the dialog is modal", coroutines.pumpUntil(pump = ::pump) {
                    prompt().isSendEnabled && okButton().isEnabled
                })
                assertEquals("profile-dev", (profile().selectedItem as HostedWorkspaceProfileDto).id)
                assertEquals("Wait for cloud models", prompt().text())
            }
        }
    }

    fun `test closing the dialog cancels profile loading`() {
        val started = CompletableDeferred<Unit>()
        val stopped = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<HostedWorkspaceProfileListDto>()
        open(load = {
            started.complete(Unit)
            try {
                gate.await()
            } finally {
                stopped.complete(Unit)
            }
        })
        assertTrue("Profile loading did not start", coroutines.pumpUntil { started.isCompleted })
        val closed = requireNotNull(dialog)
        edt { closed.doCancelAction() }
        assertTrue("Profile loading must be cancelled with the dialog", coroutines.pumpUntil { stopped.isCompleted })
        edt {
            assertTrue(closed.isDisposed)
            assertNull(closed.plan())
        }
    }

    fun `test closing the dialog cancels repository preference loading`() {
        val started = CompletableDeferred<Unit>()
        val stopped = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<String?>()
        val selection = object : HostedProfileSelectionStore {
            override suspend fun selected(repositoryUrl: String): String? {
                started.complete(Unit)
                return try {
                    gate.await()
                } finally {
                    stopped.complete(Unit)
                }
            }

            override fun remember(
                repositoryUrl: String,
                selectedProfileID: String?,
                backendDefaultProfileID: String?,
            ) = Unit
        }
        open(load = { profiles }, selection = selection)
        assertTrue("Preference loading did not start", coroutines.pumpUntil { started.isCompleted })
        val closed = requireNotNull(dialog)

        edt { closed.doCancelAction() }

        assertTrue("Preference loading must be cancelled with the dialog", coroutines.pumpUntil { stopped.isCompleted })
        edt { assertTrue(closed.isDisposed) }
    }

    fun `test organization default profile is preselected before personal default`() {
        open(profiles = profiles.copy(items = profileItems.mapIndexed { index, item ->
            item.copy(isPersonalDefault = index == 0, isOrganizationDefault = index == 1)
        }))

        edt {
            assertEquals(2, profile().selectedIndex)
            assertEquals("profile-prod", (profile().selectedItem as HostedWorkspaceProfileDto).id)
            assertEquals(
                KiloBundle.message("hosted.workspace.dialog.profile.personalDefault", "Standard"),
                cell(profileItems[0], 1),
            )
            assertEquals(
                KiloBundle.message("hosted.workspace.dialog.profile.organizationDefault", "Standard"),
                cell(profileItems[1], 2),
            )
            assertFalse(useDefault().isVisible)
        }
    }

    fun `test organization default profile is preselected without a personal default`() {
        open(profiles = profiles.copy(organizationDefaultProfileID = "profile-prod"))

        edt {
            assertEquals(2, profile().selectedIndex)
            assertEquals("profile-prod", (profile().selectedItem as HostedWorkspaceProfileDto).id)
            assertFalse(useDefault().isVisible)
        }
    }

    fun `test personal effective and legacy defaults are used as fallbacks`() {
        val cases = listOf(
            profiles.copy(personalDefaultProfileID = "profile-dev") to "profile-dev",
            profiles.copy(effectiveDefaultProfileID = "profile-prod") to "profile-prod",
            profiles.copy(items = profileItems.mapIndexed { index, item -> item.copy(isDefault = index == 0) }) to
                "profile-dev",
        )

        cases.forEachIndexed { index, (loaded, id) ->
            if (index > 0) {
                edt { Disposer.dispose(requireNotNull(dialog).disposable) }
                dialog = null
            }
            open(profiles = loaded)
            edt { assertEquals(id, (profile().selectedItem as HostedWorkspaceProfileDto).id) }
        }
    }

    fun `test organization and personal profiles can create workspaces`() {
        open()
        ready()

        edt {
            profile().selectedIndex = 2
            submit()
        }

        assertEquals("profile-prod", created().profileID)
    }

    fun `test profile flags preselect and label defaults without list defaults`() {
        val flagged = listOf(
            HostedWorkspaceProfileDto("profile-dev", "Cloud Agent", isPersonalDefault = true),
            HostedWorkspaceProfileDto("profile-prod", "Cloud Team", isOrganizationDefault = true),
        )
        open(profiles = HostedWorkspaceProfileListDto(items = flagged))

        edt {
            assertEquals(2, profile().selectedIndex)
            assertEquals("profile-prod", (profile().selectedItem as HostedWorkspaceProfileDto).id)
            assertEquals(
                KiloBundle.message("hosted.workspace.dialog.profile.personalDefault", "Cloud Agent"),
                cell(flagged[0], 0),
            )
            assertEquals(
                KiloBundle.message("hosted.workspace.dialog.profile.organizationDefault", "Cloud Team"),
                cell(flagged[1], 1),
            )
            assertFalse(useDefault().isVisible)
        }
    }

    fun `test remembered repository profile overrides the backend default after loading`() {
        selection.value = "profile-dev"
        open(profiles = profiles.copy(organizationDefaultProfileID = "profile-prod"))

        edt {
            assertEquals("profile-dev", (profile().selectedItem as HostedWorkspaceProfileDto).id)
            assertTrue(useDefault().isVisible)
        }
        assertEquals(listOf("https://github.com/kilo-org/kilocode.git"), selection.reads)
    }

    fun `test stale repository profile falls back to the backend default`() {
        selection.value = "missing-profile"
        open(profiles = profiles.copy(
            organizationDefaultProfileID = "profile-prod",
            personalDefaultProfileID = "profile-dev",
        ))

        edt {
            assertEquals("profile-prod", (profile().selectedItem as HostedWorkspaceProfileDto).id)
            assertFalse(useDefault().isVisible)
        }
    }

    fun `test repository preference failure falls back to the backend default`() {
        selection.error = IllegalStateException("Preference backend unavailable")
        open(profiles = profiles.copy(organizationDefaultProfileID = "profile-prod"))
        ready()

        edt {
            assertTrue(profile().isEnabled)
            assertEquals("profile-prod", (profile().selectedItem as HostedWorkspaceProfileDto).id)
            assertFalse(useDefault().isVisible)
            assertNull(requireNotNull(dialog).validationForTest())
        }
    }

    fun `test accepted creation remembers the selected profile against the backend default`() {
        open(profiles = profiles.copy(organizationDefaultProfileID = "profile-prod"))
        ready()

        edt {
            profile().selectedIndex = 1
            submit()
        }
        created()

        assertEquals(
            listOf(FakeHostedProfileSelectionStore.Save(
                "https://github.com/kilo-org/kilocode.git",
                "profile-dev",
                "profile-prod",
            )),
            selection.saves,
        )
    }

    fun `test accepting the backend default clears a remembered repository override`() {
        selection.value = "profile-dev"
        open(profiles = profiles.copy(organizationDefaultProfileID = "profile-prod"))
        ready()

        edt {
            useDefault().doClick()
            submit()
        }
        created()

        assertEquals(
            listOf(FakeHostedProfileSelectionStore.Save(
                "https://github.com/kilo-org/kilocode.git",
                "profile-prod",
                "profile-prod",
            )),
            selection.saves,
        )
    }

    fun `test cancelled selection does not update the repository preference`() {
        open(profiles = profiles.copy(organizationDefaultProfileID = "profile-prod"))

        edt {
            profile().selectedIndex = 1
            requireNotNull(dialog).doCancelAction()
        }

        assertTrue(selection.saves.isEmpty())
    }

    fun `test prompt uses a standard dialog border`() {
        open()
        ready()

        edt {
            assertEquals(JBUI.scale(1), prompt().insets.top)
            assertEquals(JBUI.scale(1), prompt().insets.left)
            assertEquals(JBUI.scale(1), prompt().insets.bottom)
            assertEquals(JBUI.scale(1), prompt().insets.right)
        }
    }

    fun `test profile actions use the standard button gap`() {
        open(profiles = profiles.copy(items = profileItems.mapIndexed { index, item ->
            item.copy(isPersonalDefault = index == 0)
        }))
        ready()

        edt {
            profile().selectedIndex = 2
            val links = useDefault().parent as Stack
            assertEquals(UiStyle.Gap.pad(), links.space)
            assertEquals(listOf(useDefault(), manage()), links.components.toList())
        }
    }

    fun `test manage profiles opens personal Cloud settings without submitting`() {
        val urls = mutableListOf<String>()
        open(browse = { urls.add(it) })
        ready()

        edt {
            profile().selectedIndex = 2
            assertTrue(visible(manage()))
            manage().doClick()

            assertEquals(listOf("https://app.kilo.ai/cloud?settings=profiles"), urls)
            assertEquals(2, profile().selectedIndex)
            assertEquals("Build cloud feature", prompt().text())
            assertTrue(okButton().isEnabled)
            rejected()
        }
        assertEmpty(selection.saves)
    }

    fun `test use default returns to the personal default`() {
        open(profiles = profiles.copy(items = profileItems.mapIndexed { index, item ->
            item.copy(isPersonalDefault = index == 0)
        }))

        edt {
            assertFalse(useDefault().isVisible)
            profile().selectedIndex = 2
            assertTrue(useDefault().isVisible)
            useDefault().doClick()
            assertEquals(1, profile().selectedIndex)
            assertEquals("profile-dev", (profile().selectedItem as HostedWorkspaceProfileDto).id)
            assertFalse(useDefault().isVisible)
        }
    }

    fun `test prompt send retains chosen mode model reasoning branch and profile ID`() {
        open(branch = "seed/branch")
        ready("  Implement cloud changes\nwith tests  ")
        edt {
            assertEquals("seed/branch", branch().text)
            branch().text = "  feature/cloud  "
            profile().selectedIndex = 2
            prompt().mode.cycle()
            prompt().model.cycle()
        }
        coroutines.drain()
        edt { prompt().reasoning.cycle() }
        coroutines.drain()

        edt {
            assertTrue(prompt().mode.text.contains("Plan"))
            assertTrue(prompt().model.text.contains("Opus"))
            assertTrue(prompt().reasoning.text.contains("Max"))
            prompt().send()
        }

        assertEquals(
            HostedCreatePlan(
                "Implement cloud changes\nwith tests", "feature/cloud", "profile-prod", "plan", "kilo/opus", "max",
            ),
            created(),
        )
        assertNull(KiloPluginSettings.getAgent())
        assertEmpty(appRpc.configPatches)
    }

    fun `test empty prompt creates a cloud workspace plan`() {
        open()
        ready()
        edt { prompt().setText("") }

        assertTrue("Empty prompt must be allowed for workspace creation", coroutines.pumpUntil {
            edt { requireNotNull(dialog).validationForTest() == null }
        })
        edt { submit() }
        assertEquals("", created().prompt)
    }

    fun `test remembered cloud mode model and valid saved reasoning are used`() {
        KiloPluginSettings.setAgent("plan")
        app.selectModel("plan", "kilo", "opus")
        coroutines.drain()
        app.selectVariant("kilo/opus", "max")
        coroutines.drain()
        open()
        ready()

        edt {
            assertTrue(prompt().mode.text.contains("Plan"))
            assertTrue(prompt().model.text.contains("Opus"))
            assertTrue(prompt().reasoning.text.contains("Max"))
            submit()
        }

        val plan = created()
        assertEquals("plan", plan.agent)
        assertEquals("kilo/opus", plan.model)
        assertEquals("max", plan.variant)
    }

    fun `test invalid saved reasoning submits the visible valid fallback`() {
        app.selectVariant("kilo/gpt-5", "removed")
        coroutines.drain()
        open()
        ready()

        edt {
            assertTrue(prompt().reasoning.text.contains("Low"))
            submit()
        }

        assertEquals("low", created().variant)
    }

    fun `test a cloud model without reasoning does not forward a stale variant`() {
        val providers = requireNotNull(rpc.models.providers)
        rpc.models = rpc.models.copy(providers = providers.copy(providers = providers.providers.map { provider ->
            if (provider.id != "kilo") return@map provider
            provider.copy(models = mapOf("gpt-5" to ModelDto("gpt-5", "GPT-5")))
        }))
        app.selectVariant("kilo/gpt-5", "removed")
        coroutines.drain()
        open()
        ready()

        edt {
            assertFalse(prompt().reasoning.isVisible)
            submit()
        }

        assertNull(created().variant)
    }

    fun `test local BYOK saved models and favorites never enter the cloud model catalog`() {
        app.selectModel("build", "openai", "local")
        coroutines.drain()
        open()
        ready()

        edt { assertTrue(prompt().model.text.contains("GPT-5")) }
        assertEquals(ModelSelectionDto("openai", "local"), app.models.value.model["build"])
        for (id in listOf("opus", "gpt-5", "opus")) {
            edt { prompt().model.cycle() }
            coroutines.drain()
            assertEquals(ModelSelectionDto("kilo", id), app.models.value.model["build"])
        }
        edt { submit() }

        assertEquals("kilo/opus", created().model)
    }

    fun `test cloud creation offers no local fetch or import controls and preserves fetch settings`() {
        KiloPluginSettings.setGithub(true)
        for (fetch in listOf(false, true)) {
            KiloPluginSettings.setFetchWorktreeBase(fetch)
            open()
            ready()

            edt {
                val controls = controls()
                assertEmpty(controls.filterIsInstance<JBCheckBox>())
                assertEmpty(controls.filterIsInstance<JBTabs>())
                assertEquals(2, controls.filterIsInstance<ComboBox<*>>().count(::visible))
                assertEquals("kilo-org/kilocode", repository().text)
                assertEmpty(controls.filterIsInstance<JBTextField>().filter { !it.isEditable })
                submit()
            }

            created()
            assertEquals(fetch, KiloPluginSettings.getFetchWorktreeBase())
        }
    }

    fun `test whitespace prompt creates an empty cloud workspace plan`() {
        open()
        ready()

        edt {
            prompt().setText(" \n\t ")
            assertTrue(okButton().isEnabled)
            submit()
        }
        assertEquals("", created().prompt)
    }

    fun `test personal workspace draft keeps its selected repository without the project checkout`() {
        signIn(org = null)
        val repo = repo(91L, "other")
        val draft = HostedCreatePlan(
            "Personal draft", null, null, "build", "kilo/gpt-5", null, scope = personal, repository = repo,
        )
        open(draft = draft, remote = null, loadCatalog = { HostedRepositoryCatalogDto(listOf(repo), true) })
        ready()

        edt {
            assertTrue(repository().isEnabled)
            assertEquals(repo.fullName, repository().text)
            assertEquals("", branch().text)
            submit()
        }
        val plan = created()
        assertEquals(personal, plan.scope)
        assertEquals(repo, plan.repository)
        assertNull(plan.additional)
    }

    fun `test changing Personal account clears the selected repository and its ref`() {
        signIn(org = null)
        val repo = repo(91L, "other")
        val draft = HostedCreatePlan(
            "Personal draft", "only-on-other", null, "build", "kilo/gpt-5", null, scope = personal, repository = repo,
        )
        open(draft = draft, branch = "project-default")
        ready()
        edt { assertEquals(repo.fullName, repository().text) }

        val next = personal.copy(account = "other@example.test")
        signIn(org = next.organizationID, email = next.account)
        waitFor("Repository selection and branch did not reset") {
            repository().text == "kilo-org/kilocode" && branch().text == "project-default" && prompt().isSendEnabled
        }
        edt { submit() }
        val plan = created()
        assertEquals(next, plan.scope)
        assertNull(plan.repository)
        assertEquals("project-default", plan.branch)
    }

    fun `test selecting a repository without a checkout creates an exact Personal or organization request`() {
        for (active in listOf(personal, organization)) {
            val repo = repo(91L, "cloud-only")
            val loads = ConcurrentLinkedQueue<HostedScope>()
            val pages = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
            signIn(org = active.organizationID)
            open(
                remote = null,
                loadCatalog = {
                    loads.add(it)
                    HostedRepositoryCatalogDto(listOf(repo), hasIntegration = true, organizationID = it.organizationID)
                },
                list = {
                    pages.add(it)
                    HostedWorkspaceRepositoryPageDto(integrationID = "installation")
                },
            )
            waitFor("The $active catalog did not load") { popup { it.names() } == listOf(repo.fullName) }

            edt {
                assertTrue(repository().isEnabled)
                assertEquals(KiloBundle.message("hosted.workspace.repository.choose"), repository().text)
                assertEquals(
                    KiloBundle.message("hosted.workspace.repository.required"),
                    requireNotNull(dialog).validationForTest()?.message,
                )
                assertFalse(okButton().isEnabled)
                assertFalse(prompt().isSendEnabled)
                assertFalse(visible(choices()))
                assertEmpty(pages.toList())
                branch().text = "not-on-selected-repo"
                choose(repo.fullName)
                assertEquals(repo.fullName, repository().text)
                assertEquals("", branch().text)
            }
            ready("  Ship the Cloud changes  ")
            if (active.organizationID != null) {
                waitFor("The selected primary did not load an additional repository page") { status("empty") }
            }
            edt {
                assertEquals(active.organizationID != null, visible(choices()))
                profile().selectedIndex = 2
                prompt().send()
            }

            val plan = created()
            assertEquals(active, plan.scope)
            assertEquals(repo, plan.repository)
            assertEquals(
                HostedCreateWorkspaceDto(
                    repository = HostedRepositoryDto("github", repo = repo.fullName),
                    profileID = "profile-prod",
                    prompt = "Ship the Cloud changes",
                    agent = HostedAgentDto("build", "kilo/gpt-5", "low"),
                    operationKey = "operation",
                    messageID = "message",
                    organizationID = active.organizationID,
                    account = active.account,
                    personal = active.organizationID == null,
                ),
                plan.request(null, "operation", "message"),
            )
            assertEquals(listOf(active), loads.toList())
            assertEquals(
                listOfNotNull(active.organizationID?.let { scope.copy(organizationID = it, primaryRepo = repo.fullName) }),
                pages.toList(),
            )
        }
    }

    fun `test switching organization ignores a late primary catalog response`() {
        val next = organization.copy(organizationID = "org-2")
        val current = repo(92L, "current")
        val late = HostedRepositoryCatalogDto(
            listOf(repo(91L, "stale")), hasIntegration = true, organizationID = organization.organizationID,
        )
        val gate = CompletableDeferred<HostedRepositoryCatalogDto>()
        val returned = CompletableDeferred<Unit>()
        val job = AtomicReference<Job>()
        val loads = ConcurrentLinkedQueue<HostedScope>()
        signIn()
        try {
            open(remote = null, loadCatalog = { active ->
                loads.add(active)
                when (active) {
                    organization -> {
                        val caller = requireNotNull(currentCoroutineContext()[Job])
                        withContext(NonCancellable) {
                            job.set(caller)
                            gate.await()
                        }.also { returned.complete(Unit) }
                    }
                    next -> HostedRepositoryCatalogDto(
                        listOf(current), hasIntegration = true, organizationID = next.organizationID,
                    )
                    else -> error("Unexpected primary catalog scope: $active")
                }
            })
            assertTrue("The old primary catalog request did not start", coroutines.pumpUntil { job.get() != null })
            edt { assertEmpty(popup { it.names() }) }

            signIn(org = next.organizationID)
            waitFor("The new organization primary catalog did not load") {
                popup { it.names() } == listOf(current.fullName)
            }
            gate.complete(late)
            assertTrue("The stale primary catalog request did not finish", coroutines.pumpUntil { job.get().isCompleted })
            assertTrue("The cancelled load did not return its stale catalog", returned.isCompleted)
            coroutines.drain()

            edt { assertEquals(listOf(current.fullName), popup { it.names() }) }
            assertEquals(listOf(organization, next), loads.toList())
        } finally {
            gate.complete(late)
        }
    }

    fun `test an empty profile list allows workspace creation without a profile`() {
        open(profiles = HostedWorkspaceProfileListDto())
        ready()

        edt {
            assertEquals(1, profile().itemCount)
            assertEquals(0, profile().selectedIndex)
            assertSame(profile().getItemAt(0), profile().selectedItem)
            assertNull(requireNotNull(dialog).validationForTest())
            assertTrue(okButton().isEnabled)
            submit()
        }

        assertNull(created().profileID)
    }

    fun `test selecting no profile clears an explicit workspace profile`() {
        open()
        ready()

        edt {
            profile().selectedIndex = 2
            profile().selectedIndex = 0
            assertTrue(okButton().isEnabled)
            submit()
        }

        assertNull(created().profileID)
    }

    fun `test unknown workspace profile selections cannot create a plan`() {
        open()
        ready()

        for (selected in listOf(null, HostedWorkspaceProfileDto("unknown", "Standard"), "unknown")) {
            edt {
                profile().model.selectedItem = selected
                assertFalse(okButton().isEnabled)
                assertEquals(
                    KiloBundle.message("hosted.workspace.dialog.profile.invalid"),
                    requireNotNull(dialog).validationForTest()?.message,
                )
                prompt().send()
            }
            coroutines.drain()
            edt { rejected() }
        }
    }

    fun `test a BYOK only catalog cannot create a cloud plan`() {
        val providers = requireNotNull(rpc.models.providers)
        rpc.models = rpc.models.copy(providers = providers.copy(
            providers = providers.providers.filter { it.id != "kilo" },
        ))
        open()
        ready()

        edt {
            assertFalse(prompt().model.isEnabled)
            submit()
            rejected()
        }
    }

    fun `test missing mode validation does not create a plan`() {
        rpc.models = rpc.models.copy(agents = null)
        open()
        ready()

        edt {
            assertFalse(prompt().mode.isEnabled)
            submit()
            rejected()
        }
    }

    fun `test cloud prompt rejects local attachments and keeps file mentions as text`() {
        open()
        ready()

        edt {
            prompt().setDraft("", listOf(PromptAttachment(
                "local", "local.kt", "text/plain", "file:///test/local.kt", reference = true,
            )))
            assertEmpty(prompt().attachments())
            prompt().setText("Read @src/App.kt")
            prompt().send()
        }

        assertEquals("Read @src/App.kt", created().prompt)
        assertEmpty(rpc.fileCalls)
        assertEmpty(rpc.searchQueries)
        assertEquals(0, rpc.localConfigPathCalls)
    }

    fun `test cancelling a queued prompt send is inert`() {
        open()
        ready()
        val closed = requireNotNull(dialog)

        edt {
            prompt().send()
            closed.doCancelAction()
        }
        coroutines.drain()

        edt {
            assertTrue(closed.isDisposed)
            assertEquals(DialogWrapper.CANCEL_EXIT_CODE, closed.exitCode)
            assertNull(closed.plan())
        }
        assertEmpty(appRpc.configPatches)
    }

    fun `test cancelling before the model catalog loads is inert`() {
        val gate = CompletableDeferred<Unit>()
        rpc.modelsGate = gate
        open()
        val closed = requireNotNull(dialog)

        edt {
            prompt().setText("Do not create")
            submit()
            rejected()
            closed.doCancelAction()
        }
        gate.complete(Unit)
        coroutines.drain()

        edt {
            assertTrue(closed.isDisposed)
            assertEquals(DialogWrapper.CANCEL_EXIT_CODE, closed.exitCode)
            assertNull(closed.plan())
        }
    }

    fun `test additional repositories use a pinned second page and search only loaded choices`() {
        val one = repo(1, "one")
        val two = repo(2, "two")
        val three = repo(3, "three")
        val four = repo(4, "four")
        val five = repo(5, "five")
        val six = repo(6, "six")
        val requests = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
        val gate = CompletableDeferred<HostedWorkspaceRepositoryPageDto>()
        val second = scope.copy(integrationID = "installation", page = 2)
        signIn()
        open(list = { request ->
            requests.add(request)
            when (request) {
                scope -> HostedWorkspaceRepositoryPageDto(
                    listOf(repo(10, "KILOCODE"), one, two, three), "installation", nextPage = 2,
                )
                second -> gate.await()
                else -> error("Unexpected repository request: $request")
            }
        })
        ready()
        waitFor("The first catalog page did not load") { options() == listOf(one, two, three) }

        edt {
            add(one)
            search().text = "  FOUR "
            assertEmpty(options())
            assertTrue(status("noMatch"))
            assertEquals(listOf(scope), requests.toList())
            val more = button("hosted.workspace.repositories.more")
            assertTrue(visible(more))
            more.doClick(0)
            assertTrue(status("loading"))
        }
        gate.complete(HostedWorkspaceRepositoryPageDto(
            listOf(three.copy(fullName = "kilo-org/renamed"), two.copy(id = 20, fullName = "kilo-org/TWO"), four, five, six),
            "installation",
        ))
        waitFor("Loaded-page search did not find the second-page repository") { options() == listOf(four) }

        edt {
            assertEquals("  FOUR ", search().text)
            add(four)
            search().text = ""
            assertEquals(listOf(two, three, five, six), options())
            add(two)
            add(three)
            add(five)
            assertEquals(listOf(six), options())
            assertEquals(listOf(one, four, two, three, five), picked())
            assertFalse(button("hosted.workspace.repositories.add").isEnabled)
            assertTrue(status("limit"))

            selected().setSelectedValue(five, false)
            button("hosted.workspace.repositories.remove").doClick(0)
            add(six)
            submit()
        }

        assertEquals(listOf(scope, second), requests.toList())
        assertEquals(HostedRepositorySelection(scope, "installation", listOf(one, four, two, three, six)), created().additional)
    }

    fun `test changing the primary clears additional selections and pages with the new pin before returning to local`() {
        val primary = repo(91L, "cloud-primary")
        val old = repo(1L, "old-extra")
        val fresh = repo(2L, "new-extra")
        val later = repo(3L, "later-extra")
        val next = scope.copy(primaryRepo = primary.fullName)
        val page = next.copy(integrationID = "new-installation", page = 2)
        val gate = CompletableDeferred<HostedWorkspaceRepositoryPageDto>()
        val requests = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
        signIn()
        open(
            branch = "project-branch",
            loadCatalog = {
                HostedRepositoryCatalogDto(listOf(primary), hasIntegration = true, organizationID = it.organizationID)
            },
            list = { request ->
                requests.add(request)
                when (request) {
                    scope -> HostedWorkspaceRepositoryPageDto(listOf(old), "old-installation", nextPage = 2)
                    next -> gate.await()
                    page -> HostedWorkspaceRepositoryPageDto(listOf(later), "new-installation")
                    else -> error("Unexpected repository request: $request")
                }
            },
        )
        ready()
        waitFor("The local primary and its additional repository page did not load") {
            options() == listOf(old) && popup { it.names() } == listOf(scope.primaryRepo, primary.fullName)
        }

        edt {
            add(old)
            search().text = "old"
            branch().text = "not-on-cloud-primary"
            assertEquals(listOf(old), picked())
            assertTrue(visible(button("hosted.workspace.repositories.more")))

            choose(primary.fullName)

            assertEquals("", branch().text)
            assertEquals("", search().text)
            assertEmpty(picked())
            assertEmpty(options())
            assertFalse(search().isEnabled)
            assertTrue(status("loading"))
            assertFalse(visible(button("hosted.workspace.repositories.more")))
        }
        assertTrue("The new primary did not start an unpinned load", coroutines.pumpUntil { requests.contains(next) })
        assertEquals(listOf(scope, next), requests.toList())

        gate.complete(HostedWorkspaceRepositoryPageDto(listOf(primary, fresh), "new-installation", nextPage = 2))
        waitFor("The new primary's first page did not load") { options() == listOf(fresh) }
        edt {
            add(fresh)
            button("hosted.workspace.repositories.more").doClick(0)
        }
        waitFor("The new primary's pinned second page did not load") { options() == listOf(later) }
        assertEquals(listOf(scope, next, page), requests.toList())

        edt {
            assertEquals(listOf(fresh), picked())
            branch().text = "cloud-branch"
            choose(scope.primaryRepo)
            assertEquals(scope.primaryRepo, repository().text)
            assertEquals("project-branch", branch().text)
            assertEmpty(picked())
        }
        waitFor("Returning to the local primary did not reload its additional repository page") { options() == listOf(old) }
        edt { submit() }

        assertEquals(listOf(scope, next, page, scope), requests.toList())
        val plan = created()
        assertEquals(organization, plan.scope)
        assertEquals("project-branch", plan.branch)
        assertNull(plan.repository)
        assertNull(plan.additional)
    }

    fun `test switching organization drops selected repositories and ignores a stale page`() {
        assertScopeSwitch(scope.copy(organizationID = "org-2"))
    }

    fun `test switching account in the same organization drops selected repositories and ignores a stale page`() {
        assertScopeSwitch(scope.copy(account = "other@example.com"))
    }

    fun `test unsupported additional repositories do not prevent single repository creation`() {
        signIn()
        open(list = {
            HostedWorkspaceRepositoryPageDto(
                failure = HostedFailureDto("hosted_workspace_repository_unsupported", "Unavailable"),
            )
        })
        ready()
        waitFor("The unsupported repository status did not appear") { status("unsupported") }

        edt {
            assertFalse(search().isEnabled)
            assertFalse(choices().isEnabled)
            assertFalse(visible(button("common.retry")))
            assertTrue(okButton().isEnabled)
            submit()
        }
        assertNull(created().additional)
    }

    fun `test retryable repository failure retries the same request and can return an empty catalog`() {
        val requests = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
        val pages = ConcurrentLinkedQueue(listOf(
            HostedWorkspaceRepositoryPageDto(failure = HostedFailureDto("unavailable", "Offline", retryable = true)),
            HostedWorkspaceRepositoryPageDto(integrationID = "installation"),
        ))
        signIn()
        open(list = {
            requests.add(it)
            pages.remove()
        })
        ready()
        waitFor("The repository error did not appear") { status("failed") }

        edt {
            assertFalse(search().isEnabled)
            assertFalse(choices().isEnabled)
            assertTrue(okButton().isEnabled)
            val retry = button("common.retry")
            assertTrue(visible(retry))
            retry.doClick(0)
        }
        waitFor("The empty repository status did not appear after retry") { status("empty") }

        edt {
            assertTrue(search().isEnabled)
            assertFalse(button("hosted.workspace.repositories.add").isEnabled)
            assertFalse(visible(button("hosted.workspace.repositories.more")))
            submit()
        }
        assertEquals(listOf(scope, scope), requests.toList())
        assertNull(created().additional)
    }

    fun `test personal account hides the additional repository picker and never loads additional pages`() {
        val requests = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
        signIn(org = null)
        open(list = {
            requests.add(it)
            HostedWorkspaceRepositoryPageDto(integrationID = "unexpected")
        })
        ready()

        edt {
            assertFalse(visible(search()))
            assertFalse(visible(choices()))
            assertFalse(visible(button("hosted.workspace.repositories.add")))
            submit()
        }
        assertNull(created().additional)
        assertEmpty(requests.toList())
    }

    fun `test matching draft keeps its repositories blocked until their integration pin is verified`() {
        val draft = draft()
        val saved = requireNotNull(draft.additional)
        val pinned = scope.copy(integrationID = saved.integrationID)
        val requests = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
        val first = CompletableDeferred<HostedWorkspaceRepositoryPageDto>()
        val retry = CompletableDeferred<HostedWorkspaceRepositoryPageDto>()
        val gates = ConcurrentLinkedQueue(listOf(first, retry))
        signIn()
        open(draft = draft, list = {
            requests.add(it)
            gates.remove().await()
        })
        waitFor("The restored prompt model did not load") { prompt().model.text.contains("Opus") }

        edt {
            assertEquals(draft.prompt, prompt().text())
            assertEquals(draft.branch, branch().text)
            assertEquals(draft.profileID, (profile().selectedItem as HostedWorkspaceProfileDto).id)
            assertEquals(saved.repositories, picked())
            assertTrue(status("loading"))
            assertFalse(okButton().isEnabled)
            assertFalse(prompt().isSendEnabled)
        }
        first.complete(HostedWorkspaceRepositoryPageDto(saved.repositories, "wrong-installation"))
        waitFor("The mismatched pin was not rejected") { status("failed") }

        edt {
            assertEquals(saved.repositories, picked())
            assertEquals(
                KiloBundle.message("hosted.workspace.repositories.unverified"),
                requireNotNull(dialog).validationForTest()?.message,
            )
            assertFalse(okButton().isEnabled)
            prompt().send()
            rejected()
            button("common.retry").doClick(0)
        }
        retry.complete(HostedWorkspaceRepositoryPageDto(saved.repositories, saved.integrationID))
        waitFor("The restored selection did not become ready after pin verification") { prompt().isSendEnabled }

        edt {
            assertEquals(saved.repositories, picked())
            assertEmpty(options())
            submit()
        }
        assertEquals(listOf(pinned, pinned), requests.toList())
        assertEquals(draft, created())
    }

    fun `test draft from another organization does not restore its repositories or pin`() {
        val draft = draft()
        val requests = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
        val other = scope.copy(organizationID = "org-2")
        signIn(org = other.organizationID)
        open(draft = draft, list = {
            requests.add(it)
            HostedWorkspaceRepositoryPageDto(integrationID = "new-installation")
        })
        waitFor("The new organization catalog and prompt did not load") { status("empty") && prompt().isSendEnabled }

        edt {
            assertEmpty(picked())
            assertEquals(draft.prompt, prompt().text())
            submit()
        }
        assertEquals(listOf(other), requests.toList())
        val plan = created()
        assertNull(plan.additional)
        assertNull(plan.profileID)
    }

    private fun assertScopeSwitch(next: HostedWorkspaceRepositoryRequestDto) {
        val previous = repo(1, "previous")
        val current = repo(2, "current")
        val pending = scope.copy(integrationID = "old-installation", page = 2)
        val late = HostedWorkspaceRepositoryPageDto(listOf(repo(3, "stale")), "old-installation", nextPage = 3)
        val gate = CompletableDeferred<HostedWorkspaceRepositoryPageDto>()
        val returned = CompletableDeferred<Unit>()
        val job = AtomicReference<Job>()
        val requests = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
        signIn()
        try {
            open(list = { request ->
                requests.add(request)
                when (request) {
                    scope -> HostedWorkspaceRepositoryPageDto(listOf(previous), "old-installation", nextPage = 2)
                    pending -> {
                        val caller = requireNotNull(currentCoroutineContext()[Job])
                        // Deliver a response even after the picker cancels the old request.
                        withContext(NonCancellable) {
                            job.set(caller)
                            gate.await()
                        }.also { returned.complete(Unit) }
                    }
                    next -> HostedWorkspaceRepositoryPageDto(listOf(current), "new-installation")
                    else -> error("Unexpected repository request: $request")
                }
            })
            ready()
            waitFor("The original catalog did not load") { options() == listOf(previous) }
            edt {
                search().text = "previous"
                add(previous)
                assertEquals(listOf(previous), picked())
                button("hosted.workspace.repositories.more").doClick(0)
            }
            assertTrue("The old page request did not start", coroutines.pumpUntil { job.get() != null })

            signIn(org = next.organizationID, email = next.account)
            waitFor("The new catalog and profiles did not load") {
                options() == listOf(current) && prompt().isSendEnabled
            }
            gate.complete(late)
            assertTrue("The stale request did not finish", coroutines.pumpUntil { job.get().isCompleted })
            assertTrue("The cancelled load did not return its stale response", returned.isCompleted)
            coroutines.drain()

            edt {
                assertEquals("", search().text)
                assertEquals(listOf(current), options())
                assertEmpty(picked())
                assertFalse(visible(button("hosted.workspace.repositories.more")))
                assertEquals("Build cloud feature", prompt().text())
                add(current)
                submit()
            }
            assertEquals(listOf(scope, pending, next), requests.toList())
            assertEquals(HostedRepositorySelection(next, "new-installation", listOf(current)), created().additional)
        } finally {
            gate.complete(late)
        }
    }

    private fun draft() = HostedCreatePlan(
        "Retry cloud work", "retry/branch", "profile-prod", "plan", "kilo/opus", "max",
        additional = HostedRepositorySelection(scope, "saved-installation", listOf(repo(1, "saved"))),
        scope = organization,
    )

    private fun repo(id: Long, name: String) = HostedWorkspaceRepositoryDto(id, "kilo-org/$name", isPrivate = true)

    private fun signIn(org: String? = scope.organizationID, email: String = scope.account) {
        app._state.value = app.state.value.copy(profile = ProfileDto(email = email, currentOrgId = org))
    }

    private fun waitFor(message: String, condition: () -> Boolean) {
        assertTrue(message, coroutines.pumpUntil { edt(condition) })
    }

    private fun open(
        profiles: HostedWorkspaceProfileListDto = this.profiles,
        branch: String = "",
        load: (suspend () -> HostedWorkspaceProfileListDto)? = null,
        selection: HostedProfileSelectionStore = this.selection,
        sections: List<AgentManagerLayout.Section> = emptyList(),
        section: String? = null,
        draft: HostedCreatePlan? = null,
        list: suspend (HostedWorkspaceRepositoryRequestDto) -> HostedWorkspaceRepositoryPageDto = {
            error("Unexpected repository request: $it")
        },
        browse: (String) -> Unit = { error("Unexpected browser navigation: $it") },
        remote: String? = "https://github.com/kilo-org/kilocode.git",
        loadCatalog: suspend (HostedScope) -> HostedRepositoryCatalogDto = { HostedRepositoryCatalogDto() },
    ) {
        dialog = edt {
            HostedWorkspaceDialog(
                JBPanel<Nothing>(), project, "/test", remote,
                branch, app, workspaces, load ?: { profiles }, selection,
                sections, section, draft, list, browse, loadCatalog,
            )
        }
        if (load == null) {
            assertTrue("Cloud dialog did not load the supplied profiles", coroutines.pumpUntil {
                edt { profile().isEnabled }
            })
        }
    }

    private fun ready(text: String = "Build cloud feature") {
        edt { prompt().setText(text) }
        assertTrue("Cloud dialog did not finish loading its prompt controls", coroutines.pumpUntil {
            edt { prompt().isSendEnabled }
        })
    }

    private fun created(): HostedCreatePlan {
        val current = requireNotNull(dialog)
        assertTrue("Cloud dialog did not create a plan", coroutines.pumpUntil { edt { current.plan() != null } })
        return edt {
            assertEquals(DialogWrapper.OK_EXIT_CODE, current.exitCode)
            requireNotNull(current.plan())
        }
    }

    private fun submit() = okButton().doClick(0)

    private fun okButton(): JButton = controls().filterIsInstance<JButton>()
        .single { it.action?.getValue(DialogWrapper.DEFAULT_ACTION) == true }

    private fun rejected() {
        assertNull(requireNotNull(dialog).plan())
        assertFalse(requireNotNull(dialog).isDisposed)
    }

    private fun prompt(): PromptPanel = controls().filterIsInstance<PromptPanel>().single()

    private fun branch(): JBTextField = controls().filterIsInstance<JBTextField>()
        .single { it.emptyText.text == KiloBundle.message("hosted.workspace.dialog.branch.placeholder") }

    @RequiresEdt
    private fun repository(): HostedPrimaryRepositoryPicker = controls().filterIsInstance<HostedPrimaryRepositoryPicker>().single()

    @RequiresEdt
    private fun <T> popup(block: (PrimaryRepositoryPopup) -> T): T {
        val picker = repository()
        val popup = picker.createPopup()
        return try {
            block(PrimaryRepositoryPopup(popup))
        } finally {
            picker.close()
        }
    }

    @RequiresEdt
    private fun choose(name: String) = popup {
        it.search.text = name
        assertEquals(listOf(name), it.names())
        it.enter()
    }

    private fun profile(): ComboBox<*> =
        controls().filterIsInstance<ComboBox<*>>().single { it !== section() && it !== choices() && it.getItemAt(0) !is String }

    private fun section(): ComboBox<*> = controls().filterIsInstance<JLabel>()
        .single { it.text == KiloBundle.message("agentManager.section.label") }.labelFor as ComboBox<*>

    private fun useDefault(): HyperlinkLabel = controls().filterIsInstance<HyperlinkLabel>()
        .single { it.text == KiloBundle.message("hosted.workspace.dialog.profile.useDefault") }

    @RequiresEdt
    private fun manage(): HyperlinkLabel = controls().filterIsInstance<HyperlinkLabel>()
        .single { it.text == KiloBundle.message("hosted.workspace.dialog.profile.manage") }

    @RequiresEdt
    private inline fun <reified T : JComponent> named(key: String): T = controls().filterIsInstance<T>()
        .single { it.accessibleContext.accessibleName == KiloBundle.message("hosted.workspace.repositories.$key") }

    @RequiresEdt
    private fun choices(): ComboBox<*> = named<ComboBox<*>>("available")

    @RequiresEdt
    private fun selected(): JList<*> = named<JList<*>>("selected")

    @RequiresEdt
    private fun search(): JBTextField = named("search")

    @RequiresEdt
    private fun options() = choices().let { picker -> (0 until picker.itemCount).map(picker::getItemAt) }

    @RequiresEdt
    private fun picked() = selected().model.let { model -> (0 until model.size).map(model::getElementAt) }

    @RequiresEdt
    private fun visible(component: Component) = generateSequence(component) { it.parent }.all { it.isVisible }

    @RequiresEdt
    private fun status(key: String) = controls().filterIsInstance<JLabel>()
        .any { it.text == KiloBundle.message("hosted.workspace.repositories.$key") && visible(it) }

    @RequiresEdt
    private fun button(key: String): JButton = controls().filterIsInstance<JButton>()
        .single { it.text == KiloBundle.message(key) }

    @RequiresEdt
    private fun add(repo: HostedWorkspaceRepositoryDto) {
        choices().selectedItem = repo
        val add = button("hosted.workspace.repositories.add")
        assertTrue("Could not add ${repo.fullName}", add.isEnabled)
        add.doClick(0)
    }

    @Suppress("UNCHECKED_CAST")
    private fun cell(item: Any, index: Int): String {
        val renderer = profile().renderer as javax.swing.ListCellRenderer<Any>
        val component = renderer.getListCellRendererComponent(JList<Any>(), item, index, false, false)
        return (component as JLabel).text
    }

    private fun assertPromptCentered() {
        val layout = requireNotNull(prompt().parent).layout as java.awt.BorderLayout
        assertEquals(java.awt.BorderLayout.CENTER, layout.getConstraints(prompt()))
    }

    private fun controls(): List<Component> {
        // The headless DialogWrapper peer has no content pane; its focused editor still owns the real UI tree.
        val root = generateSequence<Component>(requireNotNull(dialog).preferredFocusedComponent) { it.parent }.last()
        return descendants(root)
    }

    private fun descendants(root: Component): List<Component> = buildList {
        fun visit(component: Component) {
            add(component)
            if (component is Container) component.components.forEach(::visit)
        }
        visit(root)
    }

    private fun <T> edt(block: () -> T): T = edtWait(block)

    @RequiresEdt
    private fun modal(block: () -> Unit) {
        val outer = ModalityState.current()
        try {
            runWithModalProgressBlocking(project, "Cloud profile default") {
                withContext(Dispatchers.EDT) {
                    assertNotSame(ModalityState.nonModal(), ModalityState.current())
                    block()
                }
            }
        } finally {
            assertSame(outer, ModalityState.current())
        }
    }

    @RequiresEdt
    private fun pump() {
        val state = ModalityState.current()
        // Unlike the shared test pump, preserve modality so non-modal callbacks remain blocked.
        PlatformTestUtil.dispatchAllInvocationEventsInIdeEventQueue()
        assertSame(state, ModalityState.current())
    }

    private fun catalog(): ModelsWorkspaceDto {
        val providers = ProvidersDto(
            providers = listOf(
                ProviderDto("openai", "OpenAI", models = mapOf(
                    "local" to ModelDto("local", "Local BYOK", byok = true, attachment = true),
                )),
                ProviderDto("kilo", "Kilo", models = mapOf(
                    "gpt-5" to ModelDto("gpt-5", "GPT-5", variants = listOf("low", "high"), attachment = true),
                    "opus" to ModelDto("opus", "Opus", variants = listOf("medium", "max")),
                )),
            ),
            connected = listOf("openai"),
            defaults = emptyMap(),
        )
        val agents = listOf(AgentDto("build", mode = "primary"), AgentDto("plan", mode = "primary"))
        return ModelsWorkspaceDto(providers, AgentsDto(agents, agents, "build"))
    }
}
