package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.actions.SpeechInputAction
import ai.kilocode.client.agentManager.AgentManagerLayout
import ai.kilocode.client.app.HostedScope
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.session.model.PromptAttachment
import ai.kilocode.client.session.ui.ConnectionPanel
import ai.kilocode.client.session.ui.account.AccountChoice
import ai.kilocode.client.session.ui.account.SessionAccountOverlay
import ai.kilocode.client.session.ui.prompt.PromptPanel
import ai.kilocode.client.testing.FakeAppRpcApi
import ai.kilocode.client.testing.FakeWorkspaceRpcApi
import ai.kilocode.client.testing.TestCoroutines
import ai.kilocode.client.ui.HoverIcon
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.client.util.edtWait
import ai.kilocode.rpc.dto.AgentDto
import ai.kilocode.rpc.dto.AgentsDto
import ai.kilocode.rpc.dto.ConfigDto
import ai.kilocode.rpc.dto.HostedAgentDto
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentSelectionDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.KiloCliExit
import ai.kilocode.rpc.dto.LoadErrorDto
import ai.kilocode.rpc.dto.ModelDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.ModelStateDto
import ai.kilocode.rpc.dto.ModelsWorkspaceDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.ProfileOrganizationDto
import ai.kilocode.rpc.dto.ProfileSyncDto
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
import com.intellij.ui.EditorNotificationPanel
import com.intellij.ui.HyperlinkLabel
import com.intellij.ui.SearchTextField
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
import java.awt.Dimension
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger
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
    private val remote = "https://github.com/kilo-org/kilocode.git"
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
            assertFalse(controls().contains(prompt().buttonForTest()))
        }
    }

    fun `test the fixed project repository and additional picker have separate form labels`() {
        val extra = repo(1, "extra")
        signIn()
        open(list = { HostedWorkspaceRepositoryPageDto(listOf(extra), "installation") })
        ready()
        waitFor("The additional repository did not load") { options() == listOf(extra) }

        edt {
            val controls = controls()
            val labels = controls.filterIsInstance<JLabel>()
            val keys = listOf(
                "hosted.workspace.dialog.repository",
                "hosted.workspace.repositories.title",
                "hosted.workspace.dialog.branch",
                "hosted.workspace.dialog.profile",
                "hosted.workspace.dialog.environment",
                "agentManager.section.label",
            )
            for (key in keys) {
                val text = KiloBundle.message(key).trimEnd(':') + ":"
                assertTrue("Missing form label $text", labels.any { it.labelFor != null && it.text == text })
            }
            assertEmpty(controls.filterIsInstance<SearchTextField>())
            assertEquals("kilocode", repository().text)
            assertFalse(repository().isEditable)
            assertTrue(labels.indexOf(label("hosted.workspace.repositories.title")) == labels.indexOf(label("hosted.workspace.dialog.branch")) + 1)
            assertTrue(visible(badges()))
            assertTrue(badges().isEnabled)
            assertSame(badges(), labels.single { it.text == KiloBundle.message("hosted.workspace.repositories.title") }.labelFor)
            assertTrue(visible(search()))
            assertAligned(listOf(
                repository(), branch(), badges(), profile().parent,
                label("hosted.workspace.dialog.environment").labelFor, section(),
            ))
            val form = repository().parent
            val input = prompt().parent
            val content = input.parent
            content.size = content.preferredSize
            content.doLayout()
            input.doLayout()
            form.parent.doLayout()
            form.doLayout()
            val top = javax.swing.SwingUtilities.convertPoint(repository(), 0, 0, content).y
            val gap = branch().y - (repository().y + repository().height)
            assertEquals(UiStyle.Gap.lg(), gap)
            val bottom = javax.swing.SwingUtilities.convertPoint(prompt(), 0, prompt().height, content).y
            assertEquals(UiStyle.Gap.pad(), top - bottom)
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

    fun `test failed profile loading shows a retryable banner without exceptions`() {
        val gate = CompletableDeferred<HostedWorkspaceProfileListDto>()
        open(load = { gate.await() })
        edt { prompt().setText("Create cloud workspace") }
        assertTrue(coroutines.pumpUntil { edt { prompt().model.text.contains("GPT-5") } })

        val detail = "Remote call has failed: Failure[java.lang.IllegalStateException: Kilo backend is not ready at ai.kilocode.backend]"
        edt {
            modal {
                gate.complete(HostedWorkspaceProfileListDto(error = HostedFailureDto("unavailable", detail, retryable = true)))
                assertTrue("Profile load failures must be visible while modal", coroutines.pumpUntil(pump = ::pump) {
                    visible(failureBanner())
                })
                assertFalse(profile().isEnabled)
                assertEquals(
                    KiloBundle.message("hosted.workspace.profiles.failed"),
                    cell(requireNotNull(profile().selectedItem), -1),
                )
                prompt().setText("Another prompt")
                assertEquals("", requireNotNull(dialog).validationForTest()?.message)
                assertEquals(KiloBundle.message("hosted.workspace.profiles.failed"), failureBanner().text)
                assertTrue(visible(retry()))
                assertTrue(controls().none { component ->
                    val text = (component as? JLabel)?.text ?: return@none false
                    text.contains("Remote call") || text.contains("IllegalStateException")
                })
                assertFalse(okButton().isEnabled)
                prompt().send()
                rejected()
            }
        }
    }

    fun `test profile load failure retries and recovers the profile picker`() {
        val calls = AtomicInteger()
        open(
            load = {
                if (calls.incrementAndGet() == 1) {
                    throw IllegalStateException("Remote call has failed: Failure[Kilo backend is not ready]")
                }
                profiles
            },
            list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") },
        )
        waitFor("The profile failure banner did not appear") { visible(failureBanner()) }
        edt {
            assertEquals(KiloBundle.message("hosted.workspace.profiles.failed"), failureBanner().text)
            assertEquals("", requireNotNull(dialog).validationForTest()?.message)
            assertFalse(profile().isEnabled)
            prompt().setText("Create cloud workspace")
            retry().doClick()
        }
        waitFor("Profiles did not load after retry") { edt { profile().isEnabled && prompt().isSendEnabled } }
        edt {
            assertFalse(failureBanner().isVisible)
            assertNull(requireNotNull(dialog).validationForTest())
            assertTrue(okButton().isEnabled)
        }
        assertEquals(2, calls.get())
    }

    fun `test connection banner shows the account selection when Kilo becomes ready`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        app._state.value = app.state.value.copy(status = KiloAppStatusDto.LOADING)
        val calls = AtomicInteger()
        open(
            load = {
                calls.incrementAndGet()
                profiles
            },
            list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") },
        )
        waitFor("The connection loading banner did not appear") { edt {
            visible(progressBanner()) && progressBanner().text == KiloBundle.message("session.connection.connecting")
        } }
        edt {
            assertFalse(failureBanner().isVisible)
            assertEquals(UiStyle.Gap.pad(), bannerRow().insets.bottom)
            assertFalse(okButton().isEnabled)
        }
        app._state.value = app.state.value.copy(status = KiloAppStatusDto.READY)
        waitFor("The connection banner did not show the account selection") { edt {
            profile().isEnabled && calls.get() == 2 && visible(account()) &&
                progressBanner().isVisible &&
                progressBanner().text == KiloBundle.message("hosted.workspace.connection.connected")
        } }
        edt {
            assertTrue(account().parent.parent.isVisible)
            assertTrue(profile().isVisible && profile().isEnabled)
            assertNull(requireNotNull(dialog).validationForTest())
            assertBannerLayout(progressBanner())
        }
    }

    fun `test connection banner and account switcher use the same height`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        open(
            load = { profiles },
            list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") },
        )
        waitFor("The connection banner and account switcher did not appear") { edt {
            visible(progressBanner()) && visible(account())
        } }
        edt {
            val row = bannerRow()
            row.size = Dimension(maxOf(720, row.preferredSize.width), row.preferredSize.height)
            layout(row)
            assertEquals(
                "The account switcher must match the connection banner height",
                progressBanner().height,
                account().height,
            )
            assertEquals(
                "The account switcher must align with the connection banner",
                javax.swing.SwingUtilities.convertPoint(progressBanner(), 0, 0, row).y,
                javax.swing.SwingUtilities.convertPoint(account(), 0, 0, row).y,
            )
        }
    }

    fun `test policy organization selection uses the banner picker before loading personal profiles`() {
        val organization = ProfileOrganizationDto(scope.organizationID, "Acme", "MEMBER")
        app._state.value = app.state.value.copy(
            profile = ProfileDto(
                scope.account,
                organizations = listOf(organization),
                hasPersonalAccount = false,
            ),
        )
        var loadedFor: String? = null
        open(
            load = {
                loadedFor = app.state.value.profile?.currentOrgId
                profiles
            },
            list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") },
        )
        waitFor("The policy organization selection banner was not shown") { edt {
            visible(progressBanner()) &&
                progressBanner().text == KiloBundle.message("policy.select") &&
                visible(account()) &&
                account().pickerEnabled()
        } }
        edt {
            assertNull(loadedFor)
            assertFalse(profile().isEnabled)
            assertFalse(okButton().isEnabled)
            assertEquals(
                KiloBundle.message("policy.select"),
                requireNotNull(dialog).validationForTest()?.message,
            )
        }
        val selected = ProfileDto(
            scope.account,
            organizations = listOf(organization),
            hasPersonalAccount = false,
            currentOrgId = scope.organizationID,
        )
        appRpc.orgProfiles[scope.organizationID] = selected
        edt { account().activate(AccountChoice(scope.organizationID, "Acme")) }
        waitFor("The organization selection was not submitted") { appRpc.orgSelections == listOf(scope.organizationID) }
        edt { app._state.value = app.state.value.copy(profile = selected) }
        waitFor("Profiles did not load for the selected organization") { edt {
            loadedFor == scope.organizationID && profile().isEnabled
        } }
        ready()
        edt { assertTrue(prompt().isSendEnabled) }
    }

    fun `test unavailable policy profile blocks creation and shows the organization policy message`() {
        app._state.value = app.state.value.copy(
            profile = ProfileDto(
                scope.account,
                organizations = emptyList(),
                hasPersonalAccount = false,
            ),
        )
        var loaded = false
        open(
            load = {
                loaded = true
                profiles
            },
            list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") },
        )
        waitFor("The organization policy message was not shown") { edt {
            visible(progressBanner()) &&
                progressBanner().text == KiloBundle.message("policy.organization") &&
                visible(account())
        } }
        edt {
            assertFalse(loaded)
            assertFalse(profile().isEnabled)
            assertFalse(okButton().isEnabled)
            assertFalse(account().pickerEnabled())
            assertEquals(
                KiloBundle.message("policy.organization"),
                requireNotNull(dialog).validationForTest()?.message,
            )
        }
    }

    fun `test moved to v2 connection offers restore steps instead of retry`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        val urls = mutableListOf<String>()
        open(
            list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") },
            browse = { urls += it },
        )
        app._state.value = app.state.value.copy(
            status = KiloAppStatusDto.ERROR,
            errors = listOf(LoadErrorDto(resource = "connection", status = KiloCliExit.MOVED_TO_V2)),
        )
        waitFor("The moved-to-v2 banner was not shown") { edt {
            visible(failureBanner()) &&
                failureBanner().text == KiloBundle.message("session.connection.movedToV2")
        } }
        edt {
            assertTrue(visible(restore()))
            assertFalse(visible(retry()))
            assertTrue(visible(account()))
            assertBannerLayout(failureBanner(), restore())
            restore().doClick()
        }
        assertEquals(listOf(ConnectionPanel.RESTORE_URL), urls)
    }

    fun `test account switch with null profile clears switching state`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        appRpc.organizationResult = ProfileSyncDto(profile = null)
        open(list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") })
        ready()
        edt { account().activate(AccountChoice(null, "Personal Account")) }
        waitFor("The account switch did not clear its switching state") { edt {
            appRpc.organizationAttempts.get() == 1 && account().pickerEnabled()
        } }
    }

    fun `test stale account switch refusal does not overwrite a newer identity`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        val gate = CompletableDeferred<Unit>()
        appRpc.organizationGate = gate
        appRpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(
            resource = "organization",
            status = 400,
            detail = "Old organization refusal",
        ))
        val calls = AtomicInteger()
        open(
            load = {
                calls.incrementAndGet()
                profiles
            },
            list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") },
        )
        ready()
        edt { account().activate(AccountChoice("org-2", "Other")) }
        waitFor("The account switch did not start") { appRpc.organizationAttempts.get() == 1 }
        app._state.value = app.state.value.copy(profile = ProfileDto("next@example.com", currentOrgId = "org-2"))
        waitFor("The new identity profiles did not load") { calls.get() == 2 && edt { profile().isEnabled } }
        gate.complete(Unit)
        waitFor("The stale account switch did not finish") { appRpc.orgSelections.size == 1 }
        coroutines.drain()
        edt {
            assertFalse(banner().isVisible)
            assertTrue(account().pickerEnabled())
            assertNull(requireNotNull(dialog).validationForTest())
        }
    }

    fun `test refused switch from Personal keeps creation enabled and authorizes the refused organization`() {
        signIn(org = null)
        val personal = ProfileDto(
            scope.account,
            organizations = listOf(ProfileOrganizationDto(scope.organizationID, "Acme", "MEMBER")),
        )
        app._state.value = app.state.value.copy(profile = personal)
        appRpc.fakeProfile = personal
        appRpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(
            resource = "organization",
            status = 400,
            detail = "Authorize Acme",
        ))
        open()
        ready()
        edt {
            assertTrue(okButton().isEnabled)
            account().activate(AccountChoice(scope.organizationID, "Acme"))
        }
        waitFor("The switch refusal notice was not shown") { edt {
            visible(banner()) && banner().text == "Authorize Acme" && authorize().isEnabled
        } }
        edt {
            assertTrue(okButton().isEnabled)
            assertTrue(account().pickerEnabled())
            assertNull(requireNotNull(dialog).validationForTest())
        }
        appRpc.organizationResult = null
        appRpc.orgProfiles[scope.organizationID] = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        appRpc.publishAccountState = true
        edt { authorize().doClick() }
        waitFor("The refused organization was not authorized") {
            appRpc.orgSelections == listOf(scope.organizationID, scope.organizationID) &&
                edt { !banner().isVisible }
        }
    }

    fun `test switch refusal clears when another identity becomes active`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        appRpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(
            resource = "organization",
            status = 400,
            detail = "Authorize Beta",
        ))
        val calls = AtomicInteger()
        open(
            load = {
                calls.incrementAndGet()
                profiles
            },
            list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") },
        )
        ready()
        edt { account().activate(AccountChoice("org-2", "Beta")) }
        waitFor("The switch refusal notice was not shown") { edt {
            visible(banner()) && banner().text == "Authorize Beta"
        } }
        app._state.value = app.state.value.copy(profile = ProfileDto("next@example.com", currentOrgId = scope.organizationID))
        waitFor("Profiles did not reload for the new identity") { calls.get() == 2 && edt { profile().isEnabled } }
        edt {
            assertFalse(banner().isVisible)
            assertNull(requireNotNull(dialog).validationForTest())
        }
    }

    fun `test refused organization switch authorizes the refused target organization`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        appRpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(
            resource = "organization",
            status = 400,
            detail = "Authorize Beta",
        ))
        open(list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") })
        ready()
        edt { account().activate(AccountChoice("org-2", "Beta")) }
        waitFor("The switch refusal notice was not shown") { edt {
            visible(banner()) && banner().text == "Authorize Beta" && authorize().isEnabled
        } }
        edt {
            assertTrue(okButton().isEnabled)
            assertTrue(account().pickerEnabled())
        }
        appRpc.organizationResult = null
        appRpc.orgProfiles["org-2"] = ProfileDto(scope.account, currentOrgId = "org-2")
        appRpc.publishAccountState = true
        edt { authorize().doClick() }
        waitFor("The refused target organization was not authorized") {
            appRpc.orgSelections == listOf("org-2", "org-2") &&
                edt { !banner().isVisible }
        }
    }

    fun `test saved additional repositories keep the dialog loading until applied`() {
        val gate = CompletableDeferred<Unit>()
        val extra = repo(1, "extra")
        selection.additional = HostedRepositorySelection(scope, "installation", listOf(extra))
        selection.additionalGate = gate
        signIn()
        open(
            load = { profiles },
            list = { HostedWorkspaceRepositoryPageDto(listOf(extra), "installation") },
        )
        edt { prompt().setText("Create cloud workspace") }
        waitFor("The banner and creation should stay loading while saved preferences load") { edt {
            selection.additionalReads.isNotEmpty() &&
                visible(progressBanner()) &&
                progressBanner().text == KiloBundle.message("session.connection.connecting") &&
                !profile().isEnabled && !okButton().isEnabled
        } }
        gate.complete(Unit)
        waitFor("Saved additional repositories should apply before creation") { edt {
            profile().isEnabled && checked() == listOf(extra) && okButton().isEnabled && visible(account())
        } }
        edt {
            assertTrue(visible(account()))
            assertEquals(KiloBundle.message("hosted.workspace.connection.connected"), progressBanner().text)
            assertTrue(progressBanner().isVisible)
        }
    }

    fun `test saved additional repositories are not restored again after the user clears them`() {
        val extra = repo(1, "extra")
        selection.additional = HostedRepositorySelection(scope, "installation", listOf(extra))
        signIn()
        val calls = AtomicInteger()
        open(
            load = {
                calls.incrementAndGet()
                profiles
            },
            list = { HostedWorkspaceRepositoryPageDto(listOf(extra), "installation") },
        )
        ready()
        waitFor("Saved additional repositories were not restored") { edt { checked() == listOf(extra) } }
        edt {
            toggle(extra)
            assertEmpty(checked())
        }
        app._state.value = app.state.value.copy(status = KiloAppStatusDto.LOADING)
        waitFor("The loading banner did not appear") { edt {
            visible(progressBanner()) &&
                progressBanner().text == KiloBundle.message("session.connection.connecting")
        } }
        app._state.value = app.state.value.copy(status = KiloAppStatusDto.READY)
        waitFor("Profiles did not reload after reconnecting") { calls.get() == 2 && edt {
            profile().isEnabled && prompt().isSendEnabled
        } }
        edt { assertEmpty(checked()) }
    }

    fun `test saved additional repositories keep loading while the catalog verifies`() {
        val gate = CompletableDeferred<HostedWorkspaceRepositoryPageDto>()
        val extra = repo(1, "extra")
        selection.additional = HostedRepositorySelection(scope, "installation", listOf(extra))
        signIn()
        open(
            load = { profiles },
            list = { gate.await() },
        )
        edt { prompt().setText("Create cloud workspace") }
        waitFor("The dialog should stay loading while the saved catalog verifies") { edt {
            profile().isEnabled && selection.additionalReads.isNotEmpty() &&
                visible(progressBanner()) &&
                progressBanner().text == KiloBundle.message("session.connection.connecting") &&
                !okButton().isEnabled
        } }
        gate.complete(HostedWorkspaceRepositoryPageDto(listOf(extra), "installation"))
        waitFor("The saved additional repositories should apply after verification") { edt {
            checked() == listOf(extra) && okButton().isEnabled && visible(account())
        } }
    }

    fun `test connection banner retries and reloads Cloud data once connected`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        app._state.value = app.state.value.copy(status = KiloAppStatusDto.ERROR)
        rpc.modelsError = IllegalStateException("Kilo backend is not ready")
        val calls = AtomicInteger()
        val requests = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
        val fresh = repo(7, "fresh")
        open(
            load = {
                calls.incrementAndGet()
                if (app.state.value.status == KiloAppStatusDto.READY) profiles
                else HostedWorkspaceProfileListDto(error = HostedFailureDto("unavailable", "Kilo backend is not ready", retryable = true))
            },
            list = { request ->
                requests.add(request)
                if (app.state.value.status == KiloAppStatusDto.READY) {
                    HostedWorkspaceRepositoryPageDto(listOf(fresh), "installation")
                } else {
                    HostedWorkspaceRepositoryPageDto(failure = HostedFailureDto("unavailable", "Kilo backend is not ready", retryable = true))
                }
            },
        )
        waitFor("The connection failure banner did not appear") { edt {
            visible(failureBanner()) &&
                failureBanner().text == KiloBundle.message("session.connection.error.app") &&
                rpc.modelsCalls.get() == 1
        } }
        edt {
            assertEquals("", requireNotNull(dialog).validationForTest()?.message)
            assertTrue(visible(retry()))
            assertTrue(visible(account()))
            assertBannerLayout(failureBanner(), retry())
            assertFalse(okButton().isEnabled)
            prompt().setText("Create cloud workspace")
            retry().doClick()
        }
        assertTrue("Retry must ask the app to reconnect", coroutines.pumpUntil { appRpc.retries > 0 })
        rpc.modelsError = null
        rpc.models = catalog()
        app._state.value = app.state.value.copy(status = KiloAppStatusDto.READY)
        waitFor("Cloud data did not reload after the connection settled") { edt {
            profile().isEnabled && prompt().isSendEnabled && options() == listOf(fresh) && rpc.modelsCalls.get() == 2
        } }
        assertEquals(2, calls.get())
        assertEquals(1, requests.size)
        edt {
            assertFalse(failureBanner().isVisible)
            assertNull(requireNotNull(dialog).validationForTest())
            assertTrue(okButton().isEnabled)
        }
    }

    fun `test organization authorization failure retries consent and reloads Cloud data`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        val calls = AtomicInteger()
        val repos = AtomicInteger()
        val stale = CompletableDeferred<Unit>()
        val pending = AtomicReference<Job>()
        val authorize = CompletableDeferred<Unit>()
        appRpc.organizationGate = authorize
        val fresh = repo(7, "fresh")
        val failure = HostedWorkspaceProfileListDto(error = HostedFailureDto(
            "organization_sign_in_required",
            "Authorize the selected organization again to use hosted sessions",
        ))
        open(
            load = { if (calls.incrementAndGet() == 1) failure else profiles },
            list = {
                if (repos.incrementAndGet() == 1) {
                    pending.set(currentCoroutineContext()[Job])
                    withContext(NonCancellable) { stale.await() }
                    HostedWorkspaceRepositoryPageDto(failure = HostedFailureDto(
                        "organization_sign_in_required",
                        "Stale organization authorization",
                    ))
                } else {
                    HostedWorkspaceRepositoryPageDto(listOf(fresh), "installation")
                }
            },
        )

        waitFor("The organization authorization warning was not shown") { visible(banner()) }
        assertEquals(0, appRpc.organizationAttempts.get())
        waitFor("The initial repository request did not start") { repos.get() == 1 && pending.get() != null }
        try {
            edt { authorize().doClick() }
            waitFor("Organization authorization did not start") { appRpc.organizationAttempts.get() == 1 }
            authorize.complete(Unit)
            waitFor("Profiles did not reload after organization authorization") { profile().isEnabled }
            waitFor("Repositories did not reload after organization authorization") { repos.get() == 2 }
            waitFor("The refreshed repository catalog was not shown") { options() == listOf(fresh) }

            assertEquals(listOf(scope.organizationID), appRpc.orgSelections)
            assertEquals(2, calls.get())
            assertTrue(requireNotNull(pending.get()).isCancelled)
            edt {
                assertFalse(banner().isVisible)
                assertNull(requireNotNull(dialog).validationForTest())
            }
        } finally {
            stale.complete(Unit)
        }
        waitFor("The stale repository request did not complete") { requireNotNull(pending.get()).isCompleted }
        edt {
            assertEquals(listOf(fresh), options())
            assertFalse(status("failed"))
            assertNull(requireNotNull(dialog).validationForTest())
        }
    }

    fun `test stale organization refusal does not overwrite a newer identity`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        appRpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(
            resource = "organization",
            status = 400,
            detail = "Old organization authorization was refused",
        ))
        val gate = CompletableDeferred<Unit>()
        appRpc.organizationGate = gate
        val calls = AtomicInteger()
        val failure = HostedWorkspaceProfileListDto(error = HostedFailureDto(
            "organization_sign_in_required",
            "Authorize the selected organization again to use hosted sessions",
        ))
        open(
            load = { if (calls.incrementAndGet() == 1) failure else profiles },
            list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") },
        )

        waitFor("The organization authorization warning was not shown") { visible(banner()) }
        assertEquals(0, appRpc.organizationAttempts.get())
        edt { authorize().doClick() }
        waitFor("Organization authorization did not start") { appRpc.organizationAttempts.get() == 1 }
        app._state.value = app.state.value.copy(profile = ProfileDto("next@example.com", currentOrgId = "org-2"))
        waitFor("The new identity profiles did not load") { calls.get() == 2 && edt { profile().isEnabled } }
        gate.complete(Unit)
        waitFor("The stale organization authorization did not finish") {
            appRpc.orgSelections.size == 1 && edt { authorize().isEnabled }
        }

        edt {
            assertFalse(banner().isVisible)
            assertNull(requireNotNull(dialog).validationForTest())
            assertTrue(profile().isEnabled)
        }
    }

    fun `test organization authorization refusal stays visible without reloading Cloud data`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        appRpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(
            resource = "organization",
            status = 400,
            detail = "Organization authorization was refused",
        ))
        val calls = AtomicInteger()
        val repos = AtomicInteger()
        val failure = HostedWorkspaceProfileListDto(error = HostedFailureDto(
            "organization_sign_in_required",
            "Authorize the selected organization again to use hosted sessions",
        ))
        open(
            load = {
                calls.incrementAndGet()
                failure
            },
            list = {
                repos.incrementAndGet()
                HostedWorkspaceRepositoryPageDto()
            },
        )

        waitFor("The organization authorization warning was not shown") { visible(banner()) }
        assertEquals(0, appRpc.organizationAttempts.get())
        edt { authorize().doClick() }
        waitFor("The organization refusal detail was not shown") {
            edt { banner().text == "Organization authorization was refused" && authorize().isEnabled }
        }

        assertEquals(listOf(scope.organizationID), appRpc.orgSelections)
        assertEquals(1, calls.get())
        assertEquals(1, repos.get())
        edt {
            assertTrue(banner().isVisible)
            assertTrue(visible(account()))
            assertBannerLayout(banner(), authorize())
            assertEquals("", requireNotNull(dialog).validationForTest()?.message)
            assertFalse(okButton().isEnabled)
        }
    }

    fun `test blank organization refusal keeps the actionable authorization message`() {
        signIn()
        appRpc.fakeProfile = ProfileDto(scope.account, currentOrgId = scope.organizationID)
        appRpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(
            resource = "organization",
            status = 400,
            detail = "   ",
        ))
        val message = "Authorize the selected organization again to use hosted sessions"
        open(
            load = { HostedWorkspaceProfileListDto(error = HostedFailureDto("organization_sign_in_required", message)) },
            list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") },
        )

        waitFor("The organization authorization warning was not shown") { visible(banner()) }
        assertEquals(0, appRpc.organizationAttempts.get())
        edt { authorize().doClick() }
        waitFor("The organization refusal did not finish") {
            appRpc.orgSelections.size == 1 && edt { authorize().isEnabled }
        }

        edt {
            assertEquals(message, banner().text)
            assertTrue(banner().isVisible)
            assertEquals("", requireNotNull(dialog).validationForTest()?.message)
            assertFalse(okButton().isEnabled)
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

    fun `test profile dropdown and gear use the standard gap`() {
        open(profiles = profiles.copy(items = profileItems.mapIndexed { index, item ->
            item.copy(isPersonalDefault = index == 0)
        }))
        ready()

        edt {
            profile().selectedIndex = 2
            val links = useDefault().parent as Stack
            assertEquals(UiStyle.Gap.pad(), links.space)
            assertEquals(listOf(useDefault(), manage()), links.components.toList())
            assertSame(banner(), banner().parent.components.first())
            val row = profile().parent
            row.size = row.preferredSize
            row.doLayout()
            assertEquals(UiStyle.Gap.xs(), links.x - (profile().x + profile().width))
        }
    }

    fun `test environment gear uses the same gap as the profile gear`() {
        signIn()
        open(environments = { HostedWorkspaceEnvironmentPageDto(listOf(environment(14, "Build", 4))) })
        ready()

        edt {
            val form = repository().parent as JComponent
            form.size = form.preferredSize
            layout(form)
            fun left(component: Component) =
                javax.swing.SwingUtilities.convertPoint(component, 0, 0, form).x
            fun right(component: Component) =
                javax.swing.SwingUtilities.convertPoint(component, component.width, 0, form).x
            val profileGap = left(manage()) - right(profile())
            val environmentGap = left(manageEnvironment()) - right(environment())
            assertEquals("The profile gear must use the standard gap", UiStyle.Gap.xs(), profileGap)
            assertEquals("The environment gear must use the same gap", profileGap, environmentGap)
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

    fun `test manage profiles opens organization Cloud settings for the active organization`() {
        val urls = mutableListOf<String>()
        signIn()
        open(browse = { urls.add(it) })
        ready()

        edt { manage().doClick() }

        assertEquals(listOf("https://app.kilo.ai/organizations/org-1/cloud?settings=profiles"), urls)
    }

    fun `test environment settings gear opens personal Cloud environments without submitting`() {
        val urls = mutableListOf<String>()
        signIn(org = null)
        open(browse = { urls.add(it) })
        ready()

        edt {
            assertTrue(visible(manageEnvironment()))
            manageEnvironment().doClick()
            assertEquals(listOf("https://app.kilo.ai/cloud?settings=environments"), urls)
            assertEquals("Build cloud feature", prompt().text())
            assertTrue(okButton().isEnabled)
            rejected()
        }
        assertEmpty(selection.saves)
    }

    fun `test environment settings gear opens organization Cloud environments for the active organization`() {
        val urls = mutableListOf<String>()
        signIn()
        open(browse = { urls.add(it) })
        ready()

        edt { manageEnvironment().doClick() }

        assertEquals(listOf("https://app.kilo.ai/organizations/org-1/cloud?settings=environments"), urls)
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
                assertEquals("kilocode", repository().text)
                assertFalse(repository().isEditable)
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

    fun `test personal draft restores prompt and ref against the fixed project repository`() {
        signIn(org = null)
        val draft = HostedCreatePlan(
            "Personal draft", "feature/draft", "profile-dev", "build", "kilo/gpt-5", "high", scope = personal,
        )
        open(draft = draft)
        waitFor("The personal draft did not become ready") { prompt().isSendEnabled }

        edt {
            assertEquals("kilocode", repository().text)
            assertEquals(draft.prompt, prompt().text())
            assertEquals(draft.branch, branch().text)
            submit()
        }
        val plan = created()
        assertEquals(draft, plan)
        assertEquals(HostedRepositoryDto("github", repo = scope.primaryRepo, branch = draft.branch),
            plan.request(remote, "operation", "message")?.repository)
    }

    fun `test changing Personal account keeps the fixed repository and refreshes the request scope`() {
        signIn(org = null)
        open(branch = "project-default")
        ready()
        edt { branch().text = "previous-account-ref" }

        val next = personal.copy(account = "other@example.test")
        signIn(org = next.organizationID, email = next.account)
        coroutines.drain()
        waitFor("Profiles did not reload for the new account") { prompt().isSendEnabled }
        edt {
            assertEquals("kilocode", repository().text)
            assertEquals("project-default", branch().text)
            submit()
        }
        val plan = created()
        assertEquals(next, plan.scope)
        assertEquals("project-default", plan.branch)
        assertNull(plan.additional)
    }

    fun `test the project remote is required in Personal and organization scopes`() {
        for (active in listOf(personal, organization)) {
            signIn(org = active.organizationID)
            open(remote = null)
            waitFor("The cloud prompt model did not load") { prompt().model.text.contains("GPT-5") }
            edt {
                prompt().setText("Ship the Cloud changes")
                val validation = requireNotNull(requireNotNull(dialog).validationForTest())
                assertEquals(
                    KiloBundle.message("hosted.workspace.repository.required"), validation.message,
                )
                assertSame(repository(), validation.component)
                assertFalse(okButton().isEnabled)
                assertFalse(prompt().isSendEnabled)
                assertFalse(visible(badges()))
                prompt().send()
                rejected()
                requireNotNull(dialog).doCancelAction()
            }
        }
    }

    fun `test the project repository creates an exact Personal or organization request`() {
        for (active in listOf(personal, organization)) {
            val pages = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
            signIn(org = active.organizationID)
            open(list = {
                pages.add(it)
                HostedWorkspaceRepositoryPageDto(integrationID = "installation")
            })
            ready("  Ship the Cloud changes  ")
            if (active.organizationID != null) {
                waitFor("The project repository did not load an additional repository page") { status("empty") }
            }
            edt {
                assertEquals("kilocode", repository().text)
                assertEquals(active.organizationID != null, visible(badges()))
                assertAligned(listOf(repository(), branch(), profile().parent, section()))
                branch().text = "feature/ref"
                profile().selectedIndex = 2
                prompt().send()
            }

            val plan = created()
            assertEquals(active, plan.scope)
            assertEquals(
                HostedCreateWorkspaceDto(
                    repository = HostedRepositoryDto("github", repo = scope.primaryRepo, branch = "feature/ref"),
                    profileID = "profile-prod",
                    prompt = "Ship the Cloud changes",
                    agent = HostedAgentDto("build", "kilo/gpt-5", "low"),
                    operationKey = "operation",
                    messageID = "message",
                    organizationID = active.organizationID,
                    account = active.account,
                    personal = active.organizationID == null,
                ),
                plan.request(remote, "operation", "message"),
            )
            assertEquals(if (active.organizationID == null) emptyList() else listOf(scope), pages.toList())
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

    fun `test toggling repositories updates additional badges in selection order without reopening the popup`() {
        val one = repo(1, "zebra")
        val two = repo(2, "alpha")
        signIn()
        open(list = { HostedWorkspaceRepositoryPageDto(listOf(one, two), "installation") })
        ready()
        waitFor("The additional repositories did not load") { options() == listOf(one, two) }

        edt {
            val pending = popup()
            assertEquals(badge(), summary())
            toggle(one)
            assertEquals(badge(one.fullName), summary())
            toggle(two)
            assertEquals(badge(one.fullName, two.fullName), summary())
            assertEquals(listOf(one, two), checked())

            toggle(one)
            assertEquals(badge(two.fullName), summary())
            assertEquals(listOf(two), checked())
            assertSame(pending, popup())

            badges().close()
            assertNotSame(pending, popup())
            assertEquals(listOf(two), checked())
            toggle(two)
            assertEquals(badge(), summary())
            assertEquals("kilocode", repository().text)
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
                    listOf(HostedWorkspaceRepositoryDto(10, "KILO-ORG/KILOCODE", false), one, two, three),
                    "installation", nextPage = 2,
                )
                second -> gate.await()
                else -> error("Unexpected repository request: $request")
            }
        })
        ready()
        waitFor("The first catalog page did not load") { options() == listOf(one, two, three) }

        edt {
            toggle(one)
            search().text = "  FOUR "
            assertEmpty(options())
            assertEquals(KiloBundle.message("hosted.workspace.repositories.noMatch"), picker().emptyText())
            assertEquals(listOf(scope), requests.toList())
            val more = button("hosted.workspace.repositories.more")
            assertTrue(visible(more))
            assertTrue(more is HoverIcon)
            assertFalse(more.isContentAreaFilled)
            assertFalse(more.isBorderPainted)
            assertEquals(JBUI.CurrentTheme.Toolbar.toolbarButtonInsets(), more.insets)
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
            toggle(four)
            search().text = ""
            assertEquals(listOf(one, two, three, four, five, six), options())
            toggle(two)
            toggle(three)
            toggle(five)
            toggle(six)
            assertEquals(listOf(one, two, three, four, five), checked())
            assertEquals(badge(one.fullName, four.fullName, two.fullName, three.fullName, five.fullName), summary())
            assertTrue(status("limit"))

            toggle(five)
            toggle(six)
            prompt().setText(" \n ")
            submit()
        }

        assertEquals(listOf(scope, second), requests.toList())
        val plan = created()
        assertEquals(HostedRepositorySelection(scope, "installation", listOf(one, four, two, three, six)), plan.additional)
        val request = requireNotNull(plan.request(remote, "operation", "message"))
        assertEquals(HostedRepositoryDto("github", repo = scope.primaryRepo), request.repository)
        assertEquals(listOf(one.id, four.id, two.id, three.id, six.id), request.additionalRepositoryIDs)
        assertEquals("installation", request.integrationID)
        assertEquals("", request.prompt)
    }

    fun `test Reset clears all additional repositories with toolbar text button styling`() {
        val one = repo(1, "one")
        val two = repo(2, "two")
        signIn()
        open(list = { HostedWorkspaceRepositoryPageDto(listOf(one, two), "installation") })
        ready()
        waitFor("The additional repositories did not load") { options() == listOf(one, two) }

        edt {
            assertFalse(hasButton("hosted.workspace.repositories.reset"))
            toggle(one)
            toggle(two)
            assertEquals(listOf(one, two), checked())
            assertTrue(hasButton("hosted.workspace.repositories.reset"))
            val buttons = descendants(popup().content).filterIsInstance<JButton>()
            val resetIndex = buttons.indexOfFirst { it.text == KiloBundle.message("hosted.workspace.repositories.reset") }
            val moreIndex = buttons.indexOfFirst { it.text == KiloBundle.message("hosted.workspace.repositories.more") }
            assertTrue(resetIndex >= 0 && moreIndex > resetIndex)
            val reset = button("hosted.workspace.repositories.reset")
            assertTrue(reset is HoverIcon)
            assertFalse(reset.isContentAreaFilled)
            assertFalse(reset.isBorderPainted)
            assertEquals(JBUI.CurrentTheme.Toolbar.toolbarButtonInsets(), reset.insets)
            reset.doClick(0)
            assertEmpty(checked())
            assertEquals(badge(), summary())
            assertFalse(hasButton("hosted.workspace.repositories.reset"))
        }
    }

    fun `test creating a workspace saves the profile and additional repositories for next time`() {
        val one = repo(1, "one")
        val two = repo(2, "two")
        signIn()
        val list: suspend (HostedWorkspaceRepositoryRequestDto) -> HostedWorkspaceRepositoryPageDto = {
            HostedWorkspaceRepositoryPageDto(listOf(one, two), "installation")
        }
        open(list = list)
        ready()
        waitFor("The additional repositories did not load") { options() == listOf(one, two) }

        edt {
            profile().selectedIndex = 1
            toggle(one)
            toggle(two)
            assertTrue("Toggling repositories must not save preferences", selection.saves.isEmpty())
            submit()
        }
        val plan = created()
        assertEquals("profile-dev", plan.profileID)
        assertEquals(HostedRepositorySelection(scope, "installation", listOf(one, two)), plan.additional)
        assertEquals(
            listOf(FakeHostedProfileSelectionStore.Save(
                remote,
                "profile-dev",
                null,
                HostedRepositorySelection(scope, "installation", listOf(one, two)),
                HostedEnvironmentSave(scope.account, scope.organizationID, HostedEnvironmentPreference(null)),
            )),
            selection.saves,
        )

        edt { Disposer.dispose(requireNotNull(dialog).disposable) }
        dialog = null
        open(list = list)
        ready()
        edt { assertEquals("profile-dev", (profile().selectedItem as HostedWorkspaceProfileDto).id) }
        waitFor("The saved additional repositories were not prefilled") {
            badge(one.fullName, two.fullName) == summary() && checked() == listOf(one, two)
        }
    }

    fun `test saved additional repositories are not restored for another organization`() {
        val one = repo(1, "one")
        selection.additional = HostedRepositorySelection(scope, "installation", listOf(one))
        signIn(org = "org-2")
        open(list = { HostedWorkspaceRepositoryPageDto(listOf(one), "installation") })
        ready()
        waitFor("The additional repository page did not load") { options() == listOf(one) }

        edt {
            assertEquals(badge(), summary())
            assertEmpty(checked())
        }
    }

    fun `test changing profile and additional repositories does not save until creation`() {
        val one = repo(1, "one")
        signIn()
        open(list = { HostedWorkspaceRepositoryPageDto(listOf(one), "installation") })
        ready()
        waitFor("The additional repository did not load") { options() == listOf(one) }

        edt {
            profile().selectedIndex = 1
            toggle(one)
            assertTrue(selection.saves.isEmpty())
            requireNotNull(dialog).doCancelAction()
        }
        assertTrue(selection.saves.isEmpty())
    }

    fun `test changing to Personal clears additional selections before returning to the same organization`() {
        val extra = repo(1, "extra")
        val requests = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
        signIn()
        open(list = {
            requests.add(it)
            HostedWorkspaceRepositoryPageDto(listOf(extra), "installation")
        })
        ready()
        waitFor("The organization repository page did not load") { options() == listOf(extra) }
        val pending = edt {
            search().text = "extra"
            toggle(extra)
            assertEquals(badge(extra.fullName), summary())
            popup()
        }

        signIn(org = null)
        waitFor("The additional repository picker did not hide for Personal") {
            !visible(badges()) && prompt().isSendEnabled
        }
        edt {
            assertEquals("kilocode", repository().text)
            assertFalse(visible(label("hosted.workspace.repositories.title")))
        }
        assertEquals(listOf(scope), requests.toList())

        signIn()
        waitFor("Returning to the organization did not load a fresh catalog") {
            visible(badges()) &&
                options() == listOf(extra) && prompt().isSendEnabled
        }
        edt {
            assertEquals("kilocode", repository().text)
            assertTrue(visible(label("hosted.workspace.repositories.title")))
            assertNotSame(pending, popup())
            assertEquals("", search().text)
            assertEquals(badge(), summary())
            assertEmpty(checked())
            submit()
        }

        assertEquals(listOf(scope, scope), requests.toList())
        val plan = created()
        assertEquals(organization, plan.scope)
        assertNull(plan.additional)
    }

    fun `test switching organization drops selected repositories and ignores a stale page`() {
        assertScopeSwitch(scope.copy(organizationID = "org-2"))
    }

    fun `test switching account in the same organization drops selected repositories and ignores a stale page`() {
        assertScopeSwitch(scope.copy(account = "other@example.com"))
    }

    fun `test denied or unsupported additional repositories do not prevent single repository creation`() {
        for ((code, key) in listOf(
            "hosted_workspace_repository_unsupported" to "unsupported",
            "hosted_workspace_repository_access_denied" to "noAccess",
        )) {
            val requests = ConcurrentLinkedQueue<HostedWorkspaceRepositoryRequestDto>()
            signIn()
            open(list = {
                requests.add(it)
                HostedWorkspaceRepositoryPageDto(failure = HostedFailureDto(code, "Unavailable"))
            })
            ready()
            waitFor("The $key repository status did not appear") { status(key) }

            edt {
                assertEquals("kilocode", repository().text)
                assertEmpty(options())
                assertFalse(hasButton("common.retry"))
                assertTrue(okButton().isEnabled)
                submit()
            }
            assertNull(created().additional)
            assertEquals(listOf(scope), requests.toList())
        }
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
            assertEmpty(options())
            assertTrue(okButton().isEnabled)
            val retry = button("common.retry")
            assertTrue(visible(retry))
            retry.doClick(0)
        }
        waitFor("The empty repository status did not appear after retry") { status("empty") }

        edt {
            assertTrue(search().isEnabled)
            assertEmpty(options())
            assertFalse(hasButton("hosted.workspace.repositories.more"))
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
            assertFalse(visible(badges()))
            assertFalse(visible(label("hosted.workspace.repositories.title")))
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
            assertEquals(badge(*saved.repositories.map { it.fullName }.toTypedArray()), summary())
            assertTrue(status("loading"))
            assertFalse(okButton().isEnabled)
            assertFalse(prompt().isSendEnabled)
        }
        first.complete(HostedWorkspaceRepositoryPageDto(saved.repositories, "wrong-installation"))
        waitFor("The mismatched pin was not rejected") { status("failed") }

        edt {
            assertEquals(badge(*saved.repositories.map { it.fullName }.toTypedArray()), summary())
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
            assertEquals(saved.repositories, checked())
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
            assertEmpty(checked())
            assertEquals(badge(), summary())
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
                toggle(previous)
                assertEquals(listOf(previous), checked())
                assertEquals(badge(previous.fullName), summary())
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
                assertEmpty(checked())
                assertEquals(badge(), summary())
                assertFalse(hasButton("hosted.workspace.repositories.more"))
                assertEquals("kilocode", repository().text)
                assertEquals("Build cloud feature", prompt().text())
                toggle(current)
                submit()
            }
            assertEquals(listOf(scope, pending, next), requests.toList())
            assertEquals(HostedRepositorySelection(next, "new-installation", listOf(current)), created().additional)
        } finally {
            gate.complete(late)
        }
    }

    fun `test environment catalog requests the active Personal or organization scope and keeps profiles independent`() {
        val staging = environment(11, "Staging", 4)
        for (active in listOf(personal, organization)) {
            val requests = ConcurrentLinkedQueue<HostedWorkspaceEnvironmentRequestDto>()
            selection.environment = null
            selection.environments.clear()
            selection.saves.clear()
            signIn(org = active.organizationID)
            open(environments = {
                requests.add(it)
                HostedWorkspaceEnvironmentPageDto(listOf(staging))
            })
            ready()
            waitFor("The environment catalog did not load") {
                edt { environment().isEnabled && environmentItems() == listOf(staging) }
            }
            edt {
                assertTrue(visible(label("hosted.workspace.dialog.environment")))
                assertEquals(
                    listOf(HostedWorkspaceEnvironmentRequestDto(scope.account, active.organizationID, scope.primaryRepo)),
                    requests.toList(),
                )
                assertEquals(
                    KiloBundle.message("hosted.workspace.dialog.environment.none"),
                    cell(environment(), requireNotNull(environment().selectedItem)),
                )
                assertEquals("Staging", cell(environment(), staging))
                profile().selectedIndex = 1
                environment().selectedItem = staging
            }
            edt { submit() }
            val plan = created()
            assertEquals("profile-dev", plan.profileID)
            assertEquals(HostedWorkspaceEnvironmentSelectionDto(staging.id, 4), plan.environment)
            val request = requireNotNull(plan.request(remote, "operation", "message"))
            assertEquals(
                HostedCreateWorkspaceDto(
                    repository = HostedRepositoryDto("github", repo = scope.primaryRepo),
                    profileID = "profile-dev",
                    prompt = "Build cloud feature",
                    agent = HostedAgentDto("build", "kilo/gpt-5", "low"),
                    operationKey = "operation",
                    messageID = "message",
                    environment = HostedWorkspaceEnvironmentSelectionDto(staging.id, 4),
                    organizationID = active.organizationID,
                    account = scope.account,
                    personal = active.organizationID == null,
                ),
                request,
            )
            edt { Disposer.dispose(requireNotNull(dialog).disposable) }
            dialog = null
        }
    }

    fun `test switching between environments updates the submitted selection`() {
        val build = environment(14, "Build", 4)
        val preview = environment(15, "Preview", 7)
        signIn()
        open(environments = { HostedWorkspaceEnvironmentPageDto(listOf(build, preview)) })
        ready()
        waitFor("The environment catalog did not load") {
            edt { environment().isEnabled && environmentItems() == listOf(build, preview) }
        }
        edt {
            environment().selectedItem = build
            assertEquals(build.id, (environment().selectedItem as HostedWorkspaceEnvironmentDto).id)
            assertFalse(visible(badges()))
            environment().selectedItem = preview
            assertEquals(preview.id, (environment().selectedItem as HostedWorkspaceEnvironmentDto).id)
            assertFalse(visible(badges()))
            submit()
        }
        val plan = created()
        assertEquals(HostedWorkspaceEnvironmentSelectionDto(preview.id, 7), plan.environment)
        assertEquals(
            HostedWorkspaceEnvironmentSelectionDto(preview.id, 7),
            plan.request(remote, "operation", "message")?.environment,
        )
        assertEquals(
            HostedEnvironmentSave(
                scope.account,
                scope.organizationID,
                HostedEnvironmentPreference(HostedWorkspaceEnvironmentSelectionDto(preview.id, 7)),
            ),
            selection.saves.single().environment,
        )
    }

    fun `test window focus refreshes an empty environment catalog and restores the saved environment`() {
        val staging = environment(16, "Staging", 4)
        val calls = AtomicInteger()
        signIn()
        selection.environments[scope.account to scope.organizationID] = HostedEnvironmentPreference(
            HostedWorkspaceEnvironmentSelectionDto(staging.id, staging.configurationRevision),
        )
        open(environments = {
            if (calls.incrementAndGet() == 1) HostedWorkspaceEnvironmentPageDto()
            else HostedWorkspaceEnvironmentPageDto(listOf(staging))
        })
        waitFor("The empty environment catalog did not settle") {
            edt { environment().isEnabled && environmentItems().isEmpty() }
        }
        edt { requireNotNull(dialog).focusGainedForTest() }
        waitFor("The refreshed environment catalog did not restore the saved environment") {
            edt {
                environment().isEnabled &&
                    environmentItems() == listOf(staging) &&
                    (environment().selectedItem as? HostedWorkspaceEnvironmentDto)?.id == staging.id
            }
        }
        assertEquals(2, calls.get())
    }

    fun `test window focus refreshes a populated environment catalog and updates the selected revision`() {
        val build = environment(14, "Build", 4)
        val updated = environment(14, "Build", 8)
        val preview = environment(15, "Preview", 7)
        val calls = AtomicInteger()
        signIn()
        open(environments = {
            if (calls.incrementAndGet() == 1) HostedWorkspaceEnvironmentPageDto(listOf(build))
            else HostedWorkspaceEnvironmentPageDto(listOf(updated, preview))
        })
        ready()
        waitFor("The initial environment catalog did not load") {
            edt { environment().isEnabled && environmentItems() == listOf(build) }
        }
        edt {
            environment().selectedItem = build
            requireNotNull(dialog).focusGainedForTest()
        }
        waitFor("The populated environment catalog did not refresh") {
            edt {
                environment().isEnabled &&
                    environmentItems() == listOf(updated, preview) &&
                    (environment().selectedItem as? HostedWorkspaceEnvironmentDto)?.configurationRevision == 8L
            }
        }
        edt { submit() }
        assertEquals(2, calls.get())
        assertEquals(HostedWorkspaceEnvironmentSelectionDto(build.id, 8), created().environment)
    }

    fun `test window focus retries a retryable environment catalog failure`() {
        val staging = environment(17, "Staging", 4)
        val calls = AtomicInteger()
        signIn()
        open(environments = {
            if (calls.incrementAndGet() == 1) {
                HostedWorkspaceEnvironmentPageDto(
                    failure = HostedFailureDto("hosted_workspace_environment_catalog_unavailable", "Try again", retryable = true),
                )
            } else HostedWorkspaceEnvironmentPageDto(listOf(staging))
        })
        waitFor("The retryable environment failure did not appear") {
            edt { visible(label("hosted.workspace.environments.failed")) && !environment().isEnabled }
        }
        edt { requireNotNull(dialog).focusGainedForTest() }
        waitFor("The retryable environment failure did not refresh") {
            edt { environment().isEnabled && environmentItems() == listOf(staging) }
        }
        assertEquals(2, calls.get())
    }

    fun `test window focus does not retry a non-retryable environment failure`() {
        val calls = AtomicInteger()
        signIn()
        open(environments = {
            calls.incrementAndGet()
            HostedWorkspaceEnvironmentPageDto(
                failure = HostedFailureDto("hosted_workspace_environment_unsupported", "Unsupported", retryable = false),
            )
        })
        waitFor("The unsupported environment failure did not appear") {
            edt { visible(label("hosted.workspace.environments.unsupported")) && !environment().isEnabled }
        }
        edt { requireNotNull(dialog).focusGainedForTest() }
        coroutines.drain()
        assertEquals(1, calls.get())
        edt {
            assertTrue(visible(label("hosted.workspace.environments.unsupported")))
            assertFalse(environment().isEnabled)
        }
    }

    fun `test window focus does not start another environment load while one is in flight`() {
        val gate = CompletableDeferred<HostedWorkspaceEnvironmentPageDto>()
        val staging = environment(18, "Staging", 4)
        val calls = AtomicInteger()
        signIn()
        open(environments = {
            calls.incrementAndGet()
            gate.await()
        })
        edt { prompt().setText("Create") }
        waitFor("The environment loading state did not appear") {
            edt {
                visible(label("hosted.workspace.dialog.environment")) &&
                    cell(environment(), requireNotNull(environment().selectedItem)) ==
                    KiloBundle.message("hosted.workspace.dialog.environment.loading")
            }
        }
        edt { requireNotNull(dialog).focusGainedForTest() }
        coroutines.drain()
        assertEquals(1, calls.get())
        gate.complete(HostedWorkspaceEnvironmentPageDto(listOf(staging)))
        waitFor("The initial environment catalog did not resolve") {
            edt { environment().isEnabled && environmentItems() == listOf(staging) }
        }
        assertEquals(1, calls.get())
    }

    fun `test explicit None and an empty catalog create without an environment selection`() {
        val requests = ConcurrentLinkedQueue<HostedWorkspaceEnvironmentRequestDto>()
        signIn()
        open(environments = {
            requests.add(it)
            HostedWorkspaceEnvironmentPageDto()
        })
        ready()
        waitFor("The empty environment catalog did not settle") {
            edt { environment().isEnabled && environmentItems().isEmpty() }
        }
        edt {
            assertEquals(
                KiloBundle.message("hosted.workspace.dialog.environment.none"),
                cell(environment(), requireNotNull(environment().selectedItem)),
            )
            submit()
        }
        val plan = created()
        assertNull(plan.environment)
        val request = requireNotNull(plan.request(remote, "operation", "message"))
        assertNull(request.environment)
        assertTrue(request.additionalRepositoryIDs.isEmpty())
        assertNull(request.integrationID)
        assertEquals(scope.organizationID, request.organizationID)
        assertEquals(scope.account, request.account)
        assertFalse(request.personal)
        assertEquals(
            listOf(HostedWorkspaceEnvironmentRequestDto(scope.account, scope.organizationID, scope.primaryRepo)),
            requests.toList(),
        )
    }

    fun `test environment loading keeps create disabled until the catalog resolves`() {
        val gate = CompletableDeferred<HostedWorkspaceEnvironmentPageDto>()
        val staging = environment(12, "Staging", 4)
        signIn()
        open(environments = { gate.await() })
        edt { prompt().setText("Create") }
        waitFor("The environment loading state did not appear") {
            edt {
                visible(label("hosted.workspace.dialog.environment")) &&
                    cell(environment(), requireNotNull(environment().selectedItem)) ==
                    KiloBundle.message("hosted.workspace.dialog.environment.loading")
            }
        }
        edt {
            assertFalse(environment().isEnabled)
            assertFalse(okButton().isEnabled)
            assertFalse(prompt().isSendEnabled)
            submit()
            rejected()
        }
        gate.complete(HostedWorkspaceEnvironmentPageDto(listOf(staging)))
        waitFor("The environment catalog did not resolve") {
            edt { environment().isEnabled && prompt().isSendEnabled }
        }
        edt {
            assertEquals(listOf(staging), environmentItems())
            assertTrue(okButton().isEnabled)
            submit()
        }
        val plan = created()
        assertNull(plan.environment)
    }

    fun `test environment catalog failure disables create and retry recovers while unsupported stays blocked`() {
        val staging = environment(13, "Staging", 4)
        val calls = AtomicInteger()
        signIn()
        open(environments = {
            if (calls.incrementAndGet() == 1) {
                HostedWorkspaceEnvironmentPageDto(
                    failure = HostedFailureDto("hosted_workspace_environment_catalog_unavailable", "Try again", retryable = true),
                )
            } else HostedWorkspaceEnvironmentPageDto(listOf(staging))
        })
        edt { prompt().setText("Create") }
        waitFor("The environment failure did not appear") {
            edt { visible(label("hosted.workspace.environments.failed")) && !environment().isEnabled }
        }
        edt {
            assertEquals(
                KiloBundle.message("hosted.workspace.environments.failed"),
                cell(environment(), requireNotNull(environment().selectedItem)),
            )
            assertEquals(
                KiloBundle.message("hosted.workspace.environments.failed"),
                requireNotNull(dialog).validationForTest()?.message,
            )
            assertFalse(okButton().isEnabled)
            assertFalse(prompt().isSendEnabled)
            assertTrue(visible(environmentRetry()))
            environmentRetry().doClick(0)
        }
        waitFor("Environment retry did not recover") {
            edt { environment().isEnabled && environmentItems() == listOf(staging) && prompt().isSendEnabled }
        }
        edt {
            assertNull(requireNotNull(dialog).validationForTest())
            assertFalse(visible(environmentRetry()))
            assertTrue(okButton().isEnabled)
        }
        assertEquals(2, calls.get())
        edt { Disposer.dispose(requireNotNull(dialog).disposable) }
        dialog = null

        signIn()
        open(environments = {
            HostedWorkspaceEnvironmentPageDto(
                failure = HostedFailureDto("hosted_workspace_environment_unsupported", "Unsupported", retryable = false),
            )
        })
        waitFor("The unsupported environment state did not appear") {
            edt { visible(label("hosted.workspace.environments.unsupported")) && !environment().isEnabled }
        }
        edt {
            assertEquals(
                KiloBundle.message("hosted.workspace.environments.unsupported"),
                cell(environment(), requireNotNull(environment().selectedItem)),
            )
            assertEquals(
                KiloBundle.message("hosted.workspace.environments.unsupported"),
                requireNotNull(dialog).validationForTest()?.message,
            )
            assertFalse(visible(environmentRetry()))
            assertFalse(okButton().isEnabled)
            submit()
            rejected()
        }
    }

    fun `test environment label and gear align vertically with the picker`() {
        signIn()
        open(environments = {
            HostedWorkspaceEnvironmentPageDto(
                failure = HostedFailureDto("hosted_workspace_environment_catalog_unavailable", "Try again", retryable = true),
            )
        })
        edt { prompt().setText("Create") }
        waitFor("The environment failure did not appear") {
            edt { visible(label("hosted.workspace.environments.failed")) }
        }
        edt {
            val form = repository().parent as javax.swing.JComponent
            form.size = form.preferredSize
            layout(form)
            val combo = environment()
            val label = label("hosted.workspace.dialog.environment")
            val gear = manageEnvironment()
            val message = label("hosted.workspace.environments.failed")
            fun centerY(component: Component) =
                javax.swing.SwingUtilities.convertPoint(component, 0, 0, form).y + component.height / 2.0
            fun left(component: Component) =
                javax.swing.SwingUtilities.convertPoint(component, 0, 0, form).x
            assertEquals("Environment label must center on the picker", centerY(combo), centerY(label), 1.0)
            assertEquals("Environment gear must center on the picker", centerY(combo), centerY(gear), 1.0)
            assertTrue(
                "Environment message must sit below the picker",
                javax.swing.SwingUtilities.convertPoint(message, 0, 0, form).y >=
                    javax.swing.SwingUtilities.convertPoint(combo, 0, combo.height, form).y,
            )
            assertEquals("Environment message must align with the picker", left(combo), left(message))
        }
    }

    fun `test switching organization or account cancels stale environment catalog results`() {
        assertEnvironmentScopeSwitch(scope.copy(organizationID = "org-2"))
        assertEnvironmentScopeSwitch(scope.copy(account = "other@example.com"))
    }

    fun `test remembered environments restore per scope remember explicit None and fall back when inaccessible`() {
        val staging = environment(31, "Staging", 4)
        val preview = environment(32, "Preview", 7)
        signIn()
        selection.environments[scope.account to scope.organizationID] = HostedEnvironmentPreference(
            HostedWorkspaceEnvironmentSelectionDto(staging.id, staging.configurationRevision),
        )
        selection.environments[scope.account to null] = HostedEnvironmentPreference(null)
        open(environments = { HostedWorkspaceEnvironmentPageDto(listOf(staging, preview)) })
        ready()
        waitFor("The remembered environment did not restore") {
            edt {
                environmentItems() == listOf(staging, preview) &&
                    (environment().selectedItem as? HostedWorkspaceEnvironmentDto)?.id == staging.id
            }
        }
        edt {
            assertEquals(Triple(remote, scope.account, scope.organizationID), selection.environmentReads.single())
            submit()
        }
        assertEquals(HostedWorkspaceEnvironmentSelectionDto(staging.id, 4), created().environment)
        assertEquals(
            HostedEnvironmentSave(scope.account, scope.organizationID, HostedEnvironmentPreference(
                HostedWorkspaceEnvironmentSelectionDto(staging.id, 4),
            )),
            selection.saves.single().environment,
        )
        edt { Disposer.dispose(requireNotNull(dialog).disposable) }
        dialog = null

        signIn(org = null)
        open(environments = { HostedWorkspaceEnvironmentPageDto(listOf(staging)) })
        ready()
        waitFor("The Personal catalog did not load") {
            edt { environment().isEnabled && environmentItems() == listOf(staging) }
        }
        edt {
            assertEquals(
                KiloBundle.message("hosted.workspace.dialog.environment.none"),
                cell(environment(), requireNotNull(environment().selectedItem)),
            )
            assertTrue(environment().isEnabled)
            assertEquals(
                Triple(remote, scope.account, null),
                selection.environmentReads.last(),
            )
            submit()
        }
        val personalPlan = created()
        assertNull(personalPlan.environment)
        assertEquals(
            HostedEnvironmentSave(scope.account, null, HostedEnvironmentPreference(null)),
            selection.saves.last().environment,
        )
        edt { Disposer.dispose(requireNotNull(dialog).disposable) }
        dialog = null

        signIn()
        selection.environments[scope.account to scope.organizationID] = HostedEnvironmentPreference(
            HostedWorkspaceEnvironmentSelectionDto("00000000-0000-4000-8000-000000000099", 3),
        )
        open(environments = { HostedWorkspaceEnvironmentPageDto(listOf(staging)) })
        ready()
        waitFor("The inaccessible environment fallback did not load") {
            edt { environment().isEnabled && environmentItems() == listOf(staging) }
        }
        edt {
            assertEquals(
                KiloBundle.message("hosted.workspace.dialog.environment.none"),
                cell(environment(), requireNotNull(environment().selectedItem)),
            )
            submit()
        }
        val fallback = created()
        assertNull(fallback.environment)
        assertEquals(
            HostedEnvironmentSave(scope.account, scope.organizationID, HostedEnvironmentPreference(null)),
            selection.saves.last().environment,
        )
        edt { Disposer.dispose(requireNotNull(dialog).disposable) }
        dialog = null

        selection.environmentError = IllegalStateException("Preference backend unavailable")
        open(environments = { HostedWorkspaceEnvironmentPageDto(listOf(staging)) })
        ready()
        waitFor("The preference failure fallback did not load") {
            edt { environment().isEnabled && environmentItems() == listOf(staging) }
        }
        edt {
            assertEquals(
                KiloBundle.message("hosted.workspace.dialog.environment.none"),
                cell(environment(), requireNotNull(environment().selectedItem)),
            )
            submit()
        }
        assertNull(created().environment)
    }

    fun `test canceling the dialog does not save or change the remembered environment`() {
        val staging = environment(41, "Staging", 4)
        signIn()
        open(environments = { HostedWorkspaceEnvironmentPageDto(listOf(staging)) })
        ready()
        waitFor("The environment catalog did not load") {
            edt { environment().isEnabled && environmentItems() == listOf(staging) }
        }
        edt {
            environment().selectedItem = staging
            requireNotNull(dialog).doCancelAction()
        }
        assertTrue(selection.saves.isEmpty())
        assertNull(selection.environment)
    }

    fun `test environments and additional repositories are mutually exclusive in the dialog and request`() {
        val staging = environment(51, "Staging", 4)
        val extra = repo(1, "extra")
        signIn()
        open(
            list = { HostedWorkspaceRepositoryPageDto(listOf(extra), "installation") },
            environments = { HostedWorkspaceEnvironmentPageDto(listOf(staging)) },
        )
        ready()
        waitFor("The environment and repository catalogs did not load") {
            edt { environment().isEnabled && environmentItems() == listOf(staging) && options() == listOf(extra) }
        }
        edt {
            assertTrue(visible(badges()))
            environment().selectedItem = staging
        }
        waitFor("Selecting an environment did not hide additional repositories") {
            edt { !visible(badges()) && !visible(label("hosted.workspace.repositories.title")) }
        }
        edt {
            assertTrue(environment().isEnabled)
            assertTrue(okButton().isEnabled)
            submit()
        }
        val first = created()
        assertEquals(HostedWorkspaceEnvironmentSelectionDto(staging.id, 4), first.environment)
        assertNull(first.additional)
        val firstRequest = requireNotNull(first.request(remote, "operation", "message"))
        assertEquals(HostedWorkspaceEnvironmentSelectionDto(staging.id, 4), firstRequest.environment)
        assertTrue(firstRequest.additionalRepositoryIDs.isEmpty())
        assertNull(firstRequest.integrationID)
        edt { Disposer.dispose(requireNotNull(dialog).disposable) }
        dialog = null
        selection.environment = null
        selection.environments.clear()
        selection.saves.clear()

        signIn()
        open(
            list = { HostedWorkspaceRepositoryPageDto(listOf(extra), "installation") },
            environments = { HostedWorkspaceEnvironmentPageDto(listOf(staging)) },
        )
        ready()
        waitFor("The catalogs did not reload") {
            edt { environment().isEnabled && environmentItems() == listOf(staging) && options() == listOf(extra) }
        }
        edt {
            toggle(extra)
            assertEquals(listOf(extra), checked())
        }
        waitFor("Selecting additional repositories did not disable environments") {
            edt { !environment().isEnabled && environment().selectedItem !is HostedWorkspaceEnvironmentDto }
        }
        edt {
            assertTrue(visible(badges()))
            assertEquals(
                KiloBundle.message("hosted.workspace.dialog.environment.none"),
                cell(environment(), requireNotNull(environment().selectedItem)),
            )
            submit()
        }
        val second = created()
        assertNull(second.environment)
        assertEquals(HostedRepositorySelection(scope, "installation", listOf(extra)), second.additional)
        val secondRequest = requireNotNull(second.request(remote, "operation", "message"))
        assertNull(secondRequest.environment)
        assertEquals(listOf(extra.id), secondRequest.additionalRepositoryIDs)
        assertEquals("installation", secondRequest.integrationID)

        val both = HostedCreatePlan(
            "Prompt", null, null, "build", "kilo/gpt-5", "low",
            additional = HostedRepositorySelection(scope, "installation", listOf(extra)),
            environment = HostedWorkspaceEnvironmentSelectionDto(staging.id, 4),
            scope = organization,
        ).request(remote, "operation", "message")!!
        assertEquals(HostedWorkspaceEnvironmentSelectionDto(staging.id, 4), both.environment)
        assertTrue(both.additionalRepositoryIDs.isEmpty())
        assertNull(both.integrationID)
    }

    fun `test revealing a remembered environment after clearing additional repositories locks the picker`() {
        val staging = environment(71, "Staging", 4)
        val extra = repo(1, "extra")
        val gate = CompletableDeferred<HostedWorkspaceEnvironmentPageDto>()
        signIn()
        selection.environment = HostedEnvironmentPreference(
            HostedWorkspaceEnvironmentSelectionDto(staging.id, staging.configurationRevision),
        )
        open(
            list = { HostedWorkspaceRepositoryPageDto(listOf(extra), "installation") },
            environments = { gate.await() },
        )
        waitFor("The additional repositories did not load while environments were pending") {
            edt {
                options() == listOf(extra) &&
                    cell(environment(), requireNotNull(environment().selectedItem)) ==
                    KiloBundle.message("hosted.workspace.dialog.environment.loading")
            }
        }
        edt {
            toggle(extra)
            assertEquals(listOf(extra), checked())
            assertTrue(visible(badges()))
            assertFalse(environment().isEnabled)
        }
        gate.complete(HostedWorkspaceEnvironmentPageDto(listOf(staging)))
        waitFor("The remembered environment did not load while additional repositories were selected") {
            edt {
                environmentItems() == listOf(staging) && !environment().isEnabled &&
                    cell(environment(), requireNotNull(environment().selectedItem)) ==
                    KiloBundle.message("hosted.workspace.dialog.environment.none")
            }
        }
        edt {
            assertEquals(listOf(extra), checked())
            assertTrue(visible(badges()))
            assertTrue(hasButton("hosted.workspace.repositories.reset"))
            button("hosted.workspace.repositories.reset").doClick(0)
        }
        waitFor("Clearing additional repositories did not lock the picker after restoring the environment") {
            edt {
                !visible(badges()) && !visible(label("hosted.workspace.repositories.title")) &&
                    environment().isEnabled &&
                    (environment().selectedItem as? HostedWorkspaceEnvironmentDto)?.id == staging.id
            }
        }
        ready()
        edt {
            assertEmpty(checked())
            assertEquals(badge(), summary())
            submit()
        }
        val plan = created()
        assertEquals(HostedWorkspaceEnvironmentSelectionDto(staging.id, 4), plan.environment)
        assertNull(plan.additional)
        val request = requireNotNull(plan.request(remote, "operation", "message"))
        assertEquals(HostedWorkspaceEnvironmentSelectionDto(staging.id, 4), request.environment)
        assertTrue(request.additionalRepositoryIDs.isEmpty())
        assertNull(request.integrationID)
    }

    fun `test draft restores an accessible environment and falls back to None when it is gone`() {
        val staging = environment(61, "Staging", 4)
        val draft = HostedCreatePlan(
            "Retry cloud work", "retry/branch", "profile-prod", "plan", "kilo/opus", "max",
            environment = HostedWorkspaceEnvironmentSelectionDto(staging.id, 4),
            scope = organization,
        )
        signIn()
        open(draft = draft, environments = { HostedWorkspaceEnvironmentPageDto(listOf(staging)) })
        waitFor("The draft environment did not restore") {
            edt {
                prompt().isSendEnabled && environmentItems() == listOf(staging) &&
                    (environment().selectedItem as? HostedWorkspaceEnvironmentDto)?.id == staging.id
            }
        }
        edt {
            assertEquals(draft.prompt, prompt().text())
            assertTrue(selection.environmentReads.isEmpty())
            submit()
        }
        val plan = created()
        assertEquals(HostedWorkspaceEnvironmentSelectionDto(staging.id, 4), plan.environment)
        assertEquals(HostedWorkspaceEnvironmentSelectionDto(staging.id, 4), plan.request(remote, "operation", "message")?.environment)
        edt { Disposer.dispose(requireNotNull(dialog).disposable) }
        dialog = null

        signIn()
        selection.environment = HostedEnvironmentPreference(HostedWorkspaceEnvironmentSelectionDto(staging.id, 4))
        val missing = draft.copy(environment = HostedWorkspaceEnvironmentSelectionDto("00000000-0000-4000-8000-000000000099", 3))
        open(draft = missing, environments = { HostedWorkspaceEnvironmentPageDto(listOf(staging)) })
        waitFor("The missing draft environment did not fall back") {
            edt {
                prompt().isSendEnabled && environment().isEnabled && environmentItems() == listOf(staging)
            }
        }
        edt {
            assertEquals(
                KiloBundle.message("hosted.workspace.dialog.environment.none"),
                cell(environment(), requireNotNull(environment().selectedItem)),
            )
            assertTrue(selection.environmentReads.isEmpty())
            submit()
        }
        val fallback = created()
        assertNull(fallback.environment)
        assertNull(fallback.request(remote, "operation", "message")?.environment)
    }

    fun `test non GitHub remotes keep the existing flow without an environment request`() {
        val requests = ConcurrentLinkedQueue<HostedWorkspaceEnvironmentRequestDto>()
        val gitlab = "https://gitlab.com/kilo-org/kilocode.git"
        signIn()
        open(remote = gitlab, environments = {
            requests.add(it)
            error("Unexpected environment request: $it")
        })
        ready()
        edt {
            assertFalse(visible(label("hosted.workspace.dialog.environment")))
            assertEquals("kilocode", repository().text)
            submit()
        }
        val plan = created()
        assertNull(plan.environment)
        assertTrue(requests.isEmpty())
        val request = requireNotNull(plan.request(gitlab, "operation", "message"))
        assertNull(request.environment)
        assertEquals("gitlab", request.repository.type)
    }

    private fun draft() = HostedCreatePlan(
        "Retry cloud work", "retry/branch", "profile-prod", "plan", "kilo/opus", "max",
        additional = HostedRepositorySelection(scope, "saved-installation", listOf(repo(1, "saved"))),
        scope = organization,
    )

    private fun repo(id: Long, name: String) = HostedWorkspaceRepositoryDto(id, "kilo-org/$name", isPrivate = true)

    private fun environment(id: Int, name: String, revision: Long) = HostedWorkspaceEnvironmentDto(
        id = "00000000-0000-4000-8000-${id.toString().padStart(12, '0')}",
        name = name,
        description = "Setup for $name",
        configurationRevision = revision,
        repositories = listOf(HostedWorkspaceEnvironmentRepositoryDto("github", scope.primaryRepo)),
    )

    private fun assertEnvironmentScopeSwitch(next: HostedWorkspaceRepositoryRequestDto) {
        val stale = environment(21, "Stale", 1)
        val current = environment(22, "Current", 2)
        val old = HostedWorkspaceEnvironmentRequestDto(scope.account, scope.organizationID, scope.primaryRepo)
        val target = HostedWorkspaceEnvironmentRequestDto(next.account, next.organizationID, next.primaryRepo)
        val gate = CompletableDeferred<HostedWorkspaceEnvironmentPageDto>()
        val returned = CompletableDeferred<Unit>()
        val job = AtomicReference<Job>()
        val requests = ConcurrentLinkedQueue<HostedWorkspaceEnvironmentRequestDto>()
        signIn()
        open(
            list = { HostedWorkspaceRepositoryPageDto(integrationID = "installation") },
            environments = { request ->
                requests.add(request)
                when (request) {
                    target -> HostedWorkspaceEnvironmentPageDto(listOf(current))
                    old -> {
                        withContext(NonCancellable) {
                            job.set(currentCoroutineContext()[Job])
                            gate.await()
                        }.also { returned.complete(Unit) }
                        HostedWorkspaceEnvironmentPageDto(listOf(stale))
                    }
                    else -> error("Unexpected environment request: $request")
                }
            },
        )
        edt { prompt().setText("Build cloud feature") }
        waitFor("The old environment catalog did not start loading") {
            edt {
                cell(environment(), requireNotNull(environment().selectedItem)) ==
                    KiloBundle.message("hosted.workspace.dialog.environment.loading")
            }
        }
        assertTrue("The old environment load did not start", coroutines.pumpUntil { job.get() != null })
        signIn(org = next.organizationID, email = next.account)
        waitFor("The new environment catalog did not load") {
            edt { environment().isEnabled && environmentItems() == listOf(current) && prompt().isSendEnabled }
        }
        gate.complete(HostedWorkspaceEnvironmentPageDto(listOf(stale)))
        assertTrue("The stale environment request did not finish", coroutines.pumpUntil { job.get().isCompleted })
        assertTrue("The cancelled environment load did not return its stale response", returned.isCompleted)
        coroutines.drain()
        edt {
            assertEquals(listOf(current), environmentItems())
            assertEquals(
                KiloBundle.message("hosted.workspace.dialog.environment.none"),
                cell(environment(), requireNotNull(environment().selectedItem)),
            )
            assertEquals("kilocode", repository().text)
            assertTrue(okButton().isEnabled)
            submit()
        }
        val plan = created()
        assertEquals(next.account, plan.scope?.account)
        assertEquals(next.organizationID, plan.scope?.organizationID)
        assertNull(plan.environment)
        assertEquals(listOf(old, target), requests.toList())
        edt { Disposer.dispose(requireNotNull(dialog).disposable) }
        dialog = null
    }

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
        environments: suspend (HostedWorkspaceEnvironmentRequestDto) -> HostedWorkspaceEnvironmentPageDto = {
            HostedWorkspaceEnvironmentPageDto()
        },
        remote: String? = this.remote,
    ) {
        dialog = edt {
            HostedWorkspaceDialog(
                JBPanel<Nothing>(), project, "/test", remote,
                branch, app, workspaces, load ?: { profiles }, selection,
                sections, section, draft, list, browse, environments,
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

    private fun account(): SessionAccountOverlay = controls().filterIsInstance<SessionAccountOverlay>().single()

    private fun branch(): JBTextField = controls().filterIsInstance<JBTextField>()
        .single { it.emptyText.text == KiloBundle.message("hosted.workspace.dialog.branch.placeholder") }

    @RequiresEdt
    private fun repository() = label("hosted.workspace.dialog.repository").labelFor as JBTextField

    @RequiresEdt
    private fun label(key: String) = controls().filterIsInstance<JLabel>().single { it.text == KiloBundle.message(key) }

    @RequiresEdt
    private fun badges() = controls().filterIsInstance<HostedRepositoryBadges>().single()

    @RequiresEdt
    private fun summary() = badges().accessibleContext.accessibleName

    private fun badge(vararg names: String): String {
        val label = KiloBundle.message("hosted.workspace.repositories.title")
        return if (names.isEmpty()) label else "$label ${names.joinToString()}"
    }

    @RequiresEdt
    private fun popup() = badges().createPopup()

    @RequiresEdt
    private fun picker() = AdditionalRepositoryPopup(popup())

    private fun profile(): ComboBox<*> =
        descendants(label("hosted.workspace.dialog.profile").labelFor).filterIsInstance<ComboBox<*>>().single()

    private fun environment(): ComboBox<*> =
        descendants(label("hosted.workspace.dialog.environment").labelFor).filterIsInstance<ComboBox<*>>().single()

    @RequiresEdt
    private fun environmentItems(): List<HostedWorkspaceEnvironmentDto> =
        (0 until environment().itemCount).mapNotNull { environment().getItemAt(it) as? HostedWorkspaceEnvironmentDto }

    @RequiresEdt
    private fun environmentRetry(): JButton =
        descendants(label("hosted.workspace.dialog.environment").labelFor).filterIsInstance<JButton>()
            .single { it.text == KiloBundle.message("common.retry") }

    private fun section(): ComboBox<*> = controls().filterIsInstance<JLabel>()
        .single { it.text == KiloBundle.message("agentManager.section.label") }.labelFor as ComboBox<*>

    private fun useDefault(): HyperlinkLabel = controls().filterIsInstance<HyperlinkLabel>()
        .single { it.text == KiloBundle.message("hosted.workspace.dialog.profile.useDefault") }

    @RequiresEdt
    private fun banners() = controls().filterIsInstance<EditorNotificationPanel>()

    @RequiresEdt
    private fun banner(): EditorNotificationPanel = banners()
        .single { it.findLabelByName(KiloBundle.message("hosted.workspace.dialog.profile.authorize")) != null }

    @RequiresEdt
    private fun failureBanner(): EditorNotificationPanel = banners()
        .single {
            it.findLabelByName(KiloBundle.message("session.connection.retry")) != null ||
                it.findLabelByName(KiloBundle.message("session.connection.movedToV2.restore")) != null
        }

    @RequiresEdt
    private fun progressBanner(): EditorNotificationPanel = banners()
        .single {
            it.findLabelByName(KiloBundle.message("hosted.workspace.dialog.profile.authorize")) == null &&
                it.findLabelByName(KiloBundle.message("session.connection.retry")) == null &&
                it.findLabelByName(KiloBundle.message("session.connection.movedToV2.restore")) == null
        }

    @RequiresEdt
    private fun authorize(): HyperlinkLabel = requireNotNull(
        banner().findLabelByName(KiloBundle.message("hosted.workspace.dialog.profile.authorize")),
    )

    @RequiresEdt
    private fun retry(): HyperlinkLabel = requireNotNull(
        failureBanner().findLabelByName(KiloBundle.message("session.connection.retry")),
    )

    @RequiresEdt
    private fun restore(): HyperlinkLabel = requireNotNull(
        failureBanner().findLabelByName(KiloBundle.message("session.connection.movedToV2.restore")),
    )

    @RequiresEdt
    private fun manage(): HoverIcon = controls().filterIsInstance<HoverIcon>()
        .single { it.toolTipText == KiloBundle.message("hosted.workspace.dialog.profile.manage") }

    @RequiresEdt
    private fun manageEnvironment(): HoverIcon = controls().filterIsInstance<HoverIcon>()
        .single { it.toolTipText == KiloBundle.message("hosted.workspace.dialog.environment.manage") }

    @RequiresEdt
    private fun search() = picker().search

    @RequiresEdt
    private fun options() = picker().options()

    @RequiresEdt
    private fun checked() = picker().checked()

    @RequiresEdt
    private fun bannerRow() = progressBanner().parent.parent as JComponent

    @RequiresEdt
    private fun assertBannerLayout(panel: EditorNotificationPanel, action: HyperlinkLabel? = null) {
        val row = panel.parent.parent as JComponent
        row.size = Dimension(maxOf(720, row.preferredSize.width), row.preferredSize.height)
        layout(row)
        val message = descendants(panel).filterIsInstance<JLabel>().single { it.text == panel.text }
        val messageX = javax.swing.SwingUtilities.convertPoint(message, 0, 0, row).x
        val panelLeft = javax.swing.SwingUtilities.convertPoint(panel, 0, 0, row).x
        val panelRight = javax.swing.SwingUtilities.convertPoint(panel, panel.width, 0, row).x
        assertTrue("The banner message must sit at the left", messageX >= panelLeft && messageX < row.width / 2)
        action?.let {
            val actionRight = javax.swing.SwingUtilities.convertPoint(it, it.width, 0, row).x
            assertTrue("The banner action must sit right of the message", messageX < actionRight)
            assertTrue("The banner action must stay inside its banner", actionRight <= panelRight)
        }
        val switcher = account()
        val left = javax.swing.SwingUtilities.convertPoint(switcher, 0, 0, row).x
        val right = javax.swing.SwingUtilities.convertPoint(switcher, switcher.width, 0, row).x
        assertEquals("The account switcher must be right aligned", row.width - row.insets.right, right)
        assertEquals("The account switcher must use the standard gap", UiStyle.Gap.md(), left - panelRight)
        assertTrue("The account switcher must sit right of the message", left > messageX)
    }

    @RequiresEdt
    private fun layout(root: Container) {
        root.doLayout()
        root.components.filterIsInstance<Container>().forEach(::layout)
    }

    @RequiresEdt
    private fun visible(component: Component) = generateSequence(component) { it.parent }.all { it.isVisible }

    @RequiresEdt
    private fun assertAligned(fields: List<Component>) {
        val form = fields.first().parent
        form.size = form.preferredSize
        form.doLayout()
        assertTrue(fields.all { it.parent === form && it.x == fields.first().x })
    }

    @RequiresEdt
    private fun status(key: String) = descendants(popup().content).filterIsInstance<JLabel>()
        .any { it.text == KiloBundle.message("hosted.workspace.repositories.$key") && visible(it) }

    @RequiresEdt
    private fun hasButton(key: String) = descendants(popup().content).filterIsInstance<JButton>()
        .any { it.text == KiloBundle.message(key) && visible(it) }

    @RequiresEdt
    private fun button(key: String): JButton = descendants(popup().content).filterIsInstance<JButton>()
        .single { it.text == KiloBundle.message(key) && visible(it) }

    @RequiresEdt
    private fun toggle(repo: HostedWorkspaceRepositoryDto) {
        val picker = picker()
        picker.select(repo)
        picker.enter()
    }

    private fun cell(item: Any, index: Int): String = cell(profile(), item, index)

    @Suppress("UNCHECKED_CAST")
    private fun cell(combo: ComboBox<*>, item: Any, index: Int = -1): String {
        val renderer = combo.renderer as javax.swing.ListCellRenderer<Any>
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
