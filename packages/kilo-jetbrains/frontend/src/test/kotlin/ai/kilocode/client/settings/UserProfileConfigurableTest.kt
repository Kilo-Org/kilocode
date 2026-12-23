package ai.kilocode.client.settings

import ai.kilocode.client.util.edtWait
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.settings.base.SettingsBannerKind
import ai.kilocode.client.settings.base.SettingsPanel
import ai.kilocode.client.settings.base.SettingsTop
import ai.kilocode.client.settings.profile.ProfileUi
import ai.kilocode.client.settings.profile.edt as profileEdt
import ai.kilocode.client.settings.profile.formatResetDate
import ai.kilocode.client.settings.profile.formatShortBalance
import ai.kilocode.client.testing.FakeAppRpcApi
import ai.kilocode.client.testing.TEST_WAIT_MS
import ai.kilocode.client.testing.TestCoroutines
import ai.kilocode.client.testing.pumpEdt
import ai.kilocode.client.telemetry.KiloTelemetryService
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.rpc.KiloAppRpcApi
import ai.kilocode.rpc.dto.DeviceAuthDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.LoadErrorDto
import ai.kilocode.rpc.dto.LoadProgressDto
import ai.kilocode.rpc.dto.ManagedAccountStateDto
import ai.kilocode.rpc.dto.ManagedAccountWire
import ai.kilocode.rpc.dto.ProfileBalanceDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.ProfileKiloPassDto
import ai.kilocode.rpc.dto.ProfileOrganizationDto
import ai.kilocode.rpc.dto.ProfileStatusDto
import ai.kilocode.rpc.dto.ProfileSyncDto
import ai.kilocode.rpc.dto.PolicyDto
import com.intellij.notification.Notification
import com.intellij.notification.NotificationType
import com.intellij.notification.Notifications
import com.intellij.openapi.actionSystem.impl.SimpleDataContext
import com.intellij.openapi.application.ApplicationManager
import com.intellij.testFramework.TestActionEvent
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.testFramework.replaceService
import com.intellij.ui.SimpleColoredComponent
import com.intellij.ui.components.JBLabel
import com.intellij.util.concurrency.annotations.RequiresEdt
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import java.awt.Component
import java.awt.Container
import java.awt.image.BufferedImage
import java.util.TimeZone
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.swing.AbstractButton
import javax.swing.JComboBox
import javax.swing.JComponent
import javax.swing.JEditorPane
import javax.swing.JLabel
import javax.swing.JPanel
import javax.swing.RepaintManager
import javax.swing.JTextField
import javax.swing.SwingConstants
import javax.swing.SwingUtilities
import javax.swing.event.ListDataEvent
import javax.swing.event.ListDataListener
import javax.swing.JScrollPane

@Suppress("UnstableApiUsage")
class UserProfileConfigurableTest : BasePlatformTestCase() {

    private lateinit var coroutines: TestCoroutines
    private lateinit var rpc: FakeAppRpcApi
    private lateinit var app: KiloAppService
    private lateinit var panel: ProfileUi
    private val urls = mutableListOf<String>()
    private val notice = "Signed in, but your account details could not be loaded. Use Refresh to try again."

    override fun setUp() {
        super.setUp()
        coroutines = TestCoroutines()
        rpc = FakeAppRpcApi()
        app = KiloAppService(coroutines.scope, rpc)
        rpc.publishAccountState = true
        rpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY)
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY)
        edt {
            panel = ProfileUi(
                profile = null,
                status = KiloAppStatusDto.READY,
                cs = coroutines.scope,
                app = app,
                browse = { urls.add(it) },
            )
        }
        app.connect()
        coroutines.scope.launch {
            app.state.collect { state -> withContext(profileEdt) { panel.update(state) } }
        }
        flush()
    }

    override fun tearDown() {
        try {
            coroutines.close()
        } finally {
            super.tearDown()
        }
    }

    fun `test login updates profile UI`() {
        rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice")

        edt {
            assertTrue(text(panel).contains("Not logged in"))
            buttons(panel).first { it.text == "Login with Kilo Code" }.doClick()
        }
        flush()

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Alice"))
            assertTrue(t, t.contains("alice@test.com"))
            assertTrue(buttons(panel).any { it.text == "Log Out" })
        }
        assertEquals(listOf("https://auth.kilo.ai/device"), urls)
    }

    fun `test profile page has standard horizontal content padding`() {
        edt {
            assertEquals(UiStyle.Gap.xl(), panel.content.insets.left)
            val scroll = components(panel.content).filterIsInstance<JScrollPane>().single()
            assertEquals(UiStyle.Gap.xl(), (scroll.viewport.view as JComponent).insets.right)
        }
    }

    fun `test logout updates profile UI`() {
        val profile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.fakeProfile = profile
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        edt {
            assertTrue(buttons(panel).any { it.text == "Log Out" })
            buttons(panel).first { it.text == "Log Out" }.doClick()
        }
        flush()

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Not logged in"))
            assertTrue(buttons(panel).any { it.text == "Login with Kilo Code" })
        }
    }

    fun `test logout with the notice up clears the account and the notice`() {
        val profile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.completeResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 500))
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }
        edt {
            app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
            panel.update(app._state.value)
        }
        edt { rpc.completeGate!!.complete(Unit) }
        flushUntil { text(panel).contains(notice) }

        // Logging out is definitive: it must drop the account and the notice, not lean on a later
        // account-less emission (which keeps the held account while the notice is up).
        rpc.fakeProfile = profile
        edt { buttons(panel).first { it.text == "Log Out" }.doClick() }
        flushUntil { buttons(panel).any { it.text == "Login with Kilo Code" } }

        edt {
            val t = text(panel)
            assertFalse("the dead account must leave the card", t.contains("Alice"))
            assertFalse("the notice must go with it", t.contains(notice))
            assertTrue("the sign-in must be offered", buttons(panel).any { it.text == "Login with Kilo Code" })
        }
    }

    fun `test organization refusals show localized reasons or safe server text instead of raw codes and markup`() {
        val message = "This account is restricted to its required organization."
        val cases = listOf(
            "account_busy" to KiloBundle.message("profile.switch.busy"),
            "rate_limited" to KiloBundle.message("profile.switch.rateLimited"),
            "revocation_pending" to KiloBundle.message("profile.switch.revocationPending"),
            "store_unavailable" to KiloBundle.message("profile.switch.storeUnavailable"),
            "browser_unavailable" to KiloBundle.message("profile.switch.browserUnavailable"),
            "account_mismatch" to KiloBundle.message("profile.reconnect.mismatch"),
            "organization_access_blocked" to KiloBundle.message("policy.unauthorized"),
            null to KiloBundle.message("profile.switch.failed"),
            "future_account_reason" to KiloBundle.message("profile.switch.failed"),
            message to message,
            "<html>Unsafe refusal</html>" to KiloBundle.message("profile.switch.failed"),
        )
        member()
        for ((detail, expected) in cases) {
            val status = if (detail == "rate_limited") 429 else 409
            rpc.organizationResult = ProfileSyncDto(error = LoadErrorDto("organization", status, detail))
            edt { combos(panel).single().selectedIndex = 1 }
            flush()
            edt {
                val label = labelsByName(panel, "kilo.profile.notice").single()
                assertTrue("Refusal not shown: $detail", visible(label))
                assertEquals("Refusal: $detail", expected, label.text)
                assertEquals(0, combos(panel).single().selectedIndex)
            }
        }
    }

    fun `test rejected device link cancels only its attempt and fails without waiting for approval`() {
        rpc.cancelGate = CompletableDeferred(false)
        val device = DeviceAuthDto("PRIVATE-CODE", "file:///private-link", attemptID = "opaque/1")
        val notes = challenge(device)
        val failure = KiloBundle.message("profile.switch.invalidUrl")
        flushUntil { text(panel).contains(failure) }

        assertEquals(listOf("opaque/1"), rpc.cancelled)
        rpc.organizationGate!!.complete(Unit)
        flush()
        assertTrue("the rejected flow must not resume completion", rpc.orgSelections.isEmpty())
        edt {
            assertTrue(notes.isEmpty())
            assertEquals(failure, labelsByName(panel, "kilo.profile.notice").single().text)
            assertEquals(0, combos(panel).single().selectedIndex)
        }
    }

    fun `test organization challenge uses a cancellable Kilo notification without selecting the target`() {
        val notifications = challenge()
        flushUntil { notifications.isNotEmpty() }
        edt {
            val prompt = notifications.single()
            assertEquals(0, combos(panel).single().selectedIndex)
            assertEquals(KiloBundle.message("profile.switch.browser"), prompt.content)
            cancel(prompt)
        }
        flushUntil { notifications.single().isExpired }
        assertEquals(listOf("consent"), rpc.cancelled)
        rpc.organizationGate!!.complete(Unit)
        flushUntil { text(panel).contains("Organization switch cancelled") }
        edt {
            assertTrue(notifications.single().isExpired)
            assertEquals(0, combos(panel).single().selectedIndex)
        }
    }

    fun `test false and thrown cancels leave one retryable consent action with no duplicate requests`() {
        val reply = CompletableDeferred<Boolean>()
        rpc.cancelGate = reply
        val notes = challenge()
        flushUntil { notes.isNotEmpty() }
        val prompt = edt { notes.single() }
        edt {
            cancel(prompt)
            cancel(prompt)
        }
        flushUntil { rpc.cancelled.isNotEmpty() }
        assertEquals(listOf("consent"), rpc.cancelled)
        reply.complete(false)
        flushUntil { notes.size >= 2 }
        val failure = KiloBundle.message("profile.switch.cancelFailed")
        edt {
            assertFalse(prompt.isExpired)
            assertEquals(NotificationType.WARNING, notes.last().type)
            assertEquals(failure, notes.last().title)
        }

        rpc.cancelGate = CompletableDeferred<Boolean>().apply { completeExceptionally(IllegalStateException("offline")) }
        edt { cancel(prompt) }
        flushUntil { notes.size >= 3 }
        edt {
            assertFalse(prompt.isExpired)
            assertEquals(failure, notes.last().title)
            assertEquals(listOf(prompt, notes.last()), notes.filterNot { it.isExpired })
        }

        rpc.cancelGate = null
        edt { cancel(prompt) }
        flushUntil { notes.all { it.isExpired } }
        assertEquals(listOf("consent", "consent", "consent"), rpc.cancelled)
        rpc.organizationGate!!.complete(Unit)
        flushUntil { text(panel).contains(KiloBundle.message("profile.switch.cancelled")) }
        edt { assertEquals(0, combos(panel).single().selectedIndex) }
    }

    fun `test finishing a switch retires its prompt even if cancellation has not returned`() {
        val reply = CompletableDeferred<Boolean>()
        rpc.cancelGate = reply
        val notes = challenge()
        flushUntil { notes.isNotEmpty() }
        edt { cancel(notes.single()) }
        flushUntil { rpc.cancelled.isNotEmpty() }
        rpc.organizationGate!!.complete(Unit)
        flushUntil { notes.single().isExpired }
        reply.complete(false)
        flush()
        edt { assertEquals("a late failure must not leave a warning", 1, notes.size) }
    }

    fun `test completing consent clears an outstanding cancellation warning without a retry`() {
        rpc.cancelGate = CompletableDeferred(false)
        val notes = challenge()
        flushUntil { notes.isNotEmpty() }
        edt { cancel(notes.single()) }
        flushUntil { notes.size == 2 }
        edt { assertTrue(notes.none { it.isExpired }) }

        rpc.organizationGate!!.complete(Unit)
        flushUntil { notes.all { it.isExpired } }
        assertEquals(listOf("consent"), rpc.cancelled)
    }

    fun `test organization only profile distinguishes missing selection from a confirmed single option`() {
        val prof = ProfileDto(
            email = "member@example.test", hasPersonalAccount = false,
            organizations = listOf(ProfileOrganizationDto("org", "Work", "member")),
        )
        val state = KiloAppStateDto(KiloAppStatusDto.READY, profile = prof, policy = PolicyDto("unavailable"))
        edt {
            panel.update(state)
            val picker = combos(panel).single()
            assertEquals(-1, picker.selectedIndex)
            assertTrue(picker.isEnabled)
            assertTrue(text(panel).contains("Select an organization"))
            assertEquals(SettingsBannerKind.INFO, settingsTop(panel).bannerKindForTest())
            panel.update(state.copy(profile = prof.copy(currentOrgId = "org"), policy = PolicyDto("active", "org", 0)))
            assertEquals(SettingsBannerKind.INFO, settingsTop(panel).bannerKindForTest())
            assertSame(picker, combos(panel).single())
            assertEquals(0, picker.selectedIndex)
            assertEquals(1, picker.itemCount)
            assertFalse(picker.isEnabled)
            assertTrue(text(panel).contains("Organization policy"))
            assertFalse(text(panel).contains("Personal Account"))
        }
        assertTrue(rpc.orgSelections.isEmpty())
    }

    fun `test organization switch updates balance UI`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val personal = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            balance = ProfileBalanceDto(10.0),
        )
        val org = personal.copy(balance = ProfileBalanceDto(25.0), currentOrgId = "org_1")
        rpc.fakeProfile = personal
        rpc.orgProfiles["org_1"] = org
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = personal)
        edt { panel.update(personal, KiloAppStatusDto.READY) }

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("\$10.00"))
            val combo = combos(panel).single()
            assertEquals("Acme", combo.getItemAt(1))
            assertFalse(combo.getItemAt(1).toString().contains("admin", ignoreCase = true))
            combo.selectedIndex = 1
        }
        flush()

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("\$25.00"))
        }
        assertEquals(listOf("org_1"), rpc.orgSelections)
    }

    fun `test logged in profile uses compact stack and copyable email`() {
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "MEMBER")),
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Alice"))
            assertTrue(t, t.contains("alice@test.com"))
            assertTrue(t, t.contains("BALANCE"))
            assertTrue(t, t.contains("Refresh"))
            assertFalse(t, t.contains("Active account"))
            assertFalse(t, t.contains("Organization"))

            val mail = labels(panel).filterIsInstance<JBLabel>().first { it.text == "alice@test.com" }
            assertTrue(editorPanes(mail).isNotEmpty())

            panel.setSize(800, 600)
            layout(panel)
            val logo = labelsByName(panel, "kilo.profile.logo.loggedIn").single()
            val name = labels(panel).first { it.text == "Alice" }
            val logoLoc = SwingUtilities.convertPoint(logo.parent, logo.location, panel)
            val nameLoc = SwingUtilities.convertPoint(name.parent, name.location, panel)
            assertNotNull(logo.icon)
            assertTrue(logo.icon.iconWidth > 0)
            assertTrue(logoLoc.x > nameLoc.x)

            val refresh = buttons(panel).first { it.text == "Refresh" }
            assertFalse(refresh.isContentAreaFilled)
            val card = refresh.parent
            val dash = buttons(panel).first { it.text == "Dashboard" }
            val cardLoc = SwingUtilities.convertPoint(card.parent, card.location, panel)
            val dashLoc = SwingUtilities.convertPoint(dash.parent, dash.location, panel)
            assertTrue(dashLoc.y >= cardLoc.y + card.height)
        }
    }

    fun `test personal profile shows kilo pass usage`() {
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            balance = ProfileBalanceDto(267.59),
            kiloPass = ProfileKiloPassDto(
                currentPeriodBaseCreditsUsd = 199.0,
                currentPeriodUsageUsd = 73.27,
                currentPeriodBonusCreditsUsd = 99.5,
                nextBillingAt = "2026-07-01T00:00:00.000Z",
            ),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Kilo Pass"))
            assertTrue(t, t.contains("$73 / $199"))
            assertTrue(t, t.contains("Bonus"))
            assertTrue(t, t.contains("+$99.50"))
            assertTrue(t, t.contains("Renews"))
            assertTrue(t, t.contains("Jul 1"))
            assertTrue("pass meter should be visible", panelsByName(panel, "kilo.profile.passPanel").single().isVisible)
            assertFalse(t, t.contains("Get Kilo Pass"))
        }
    }

    fun `test kilo pass short amounts use half up rounding`() {
        assertEquals("$3", formatShortBalance(2.5))
        assertEquals("$2", formatShortBalance(2.49))
    }

    fun `test kilo pass hides empty bonus and invalid renewal rows`() {
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            balance = ProfileBalanceDto(267.59),
            kiloPass = ProfileKiloPassDto(
                currentPeriodBaseCreditsUsd = 199.0,
                currentPeriodUsageUsd = 73.27,
                currentPeriodBonusCreditsUsd = 99.5,
                nextBillingAt = "2026-07-01T00:00:00.000Z",
            ),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Bonus"))
            assertTrue(t, t.contains("Renews"))
        }

        val invalid = profile.copy(
            kiloPass = profile.kiloPass?.copy(
                currentPeriodBonusCreditsUsd = 0.0,
                nextBillingAt = "not-a-date",
            ),
        )
        edt { panel.update(invalid, KiloAppStatusDto.READY) }

        edt {
            val t = text(panel)
            assertFalse(t, t.contains("Bonus"))
            assertFalse(t, t.contains("Renews"))
            assertFalse(t, t.contains("+$99.50"))
            assertFalse(t, t.contains("Jul 1"))
        }

        val none = invalid.copy(kiloPass = invalid.kiloPass?.copy(nextBillingAt = null))
        edt { panel.update(none, KiloAppStatusDto.READY) }

        edt {
            assertFalse(text(panel).contains("Renews"))
        }
    }

    fun `test kilo pass meter clamps base zero and avoids noop repaint`() {
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            balance = ProfileBalanceDto(267.59),
            kiloPass = ProfileKiloPassDto(
                currentPeriodBaseCreditsUsd = 0.0,
                currentPeriodUsageUsd = 0.0,
                currentPeriodBonusCreditsUsd = 0.0,
            ),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        val meter = edt { componentsByName(panel, "kilo.profile.passMeter").single() }
        val empty = edt { paint(meter) }
        val bg = color(empty, empty.width - 4)
        assertEquals("empty meter should not paint fill", bg, color(empty, empty.width / 2))

        val full = profile.copy(
            kiloPass = profile.kiloPass?.copy(
                currentPeriodBaseCreditsUsd = 100.0,
                currentPeriodUsageUsd = 250.0,
            ),
        )
        edt { panel.update(full, KiloAppStatusDto.READY) }

        val filled = edt { paint(meter) }
        assertFalse("clamped meter should fill the middle", bg == color(filled, filled.width / 2))
        assertFalse("clamped meter should fill the right edge", bg == color(filled, filled.width - 4))

        val repaint = TrackingRepaintManager(meter)
        val old = RepaintManager.currentManager(meter)
        try {
            RepaintManager.setCurrentManager(repaint)
            edt { panel.update(full, KiloAppStatusDto.READY) }
            assertEquals(0, repaint.dirty)
            assertEquals(0, repaint.invalid)
        } finally {
            RepaintManager.setCurrentManager(old)
        }
    }

    fun `test personal profile shows kilo pass without balance`() {
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            kiloPass = ProfileKiloPassDto(
                currentPeriodBaseCreditsUsd = 199.0,
                currentPeriodUsageUsd = 73.27,
                currentPeriodBonusCreditsUsd = 99.5,
                nextBillingAt = "2026-07-01T00:00:00.000Z",
            ),
        )
        val updated = profile.copy(
            kiloPass = profile.kiloPass?.copy(currentPeriodUsageUsd = 88.0),
        )
        rpc.fakeProfile = updated
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Kilo Pass"))
            assertTrue(t, t.contains("$73 / $199"))
            assertTrue(t, t.contains("Jul 1"))
            assertFalse(t, t.contains("BALANCE"))
            assertTrue("pass panel should be visible", panelsByName(panel, "kilo.profile.passPanel").single().isVisible)
            buttons(panel).first { it.text == "Refresh" }.doClick()
            assertTrue(text(panel).contains("Refreshing...."))
        }
        flush()

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("$88 / $199"))
            assertTrue(t, t.contains("Refresh"))
        }
    }

    fun `test personal profile without kilo pass shows subscribe link`() {
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Get Kilo Pass to add credits and earn bonuses"))
            buttons(panel).first { it.text == "Dashboard" }.doClick()
            buttons(panel).first { it.text == "Top up" }.doClick()
            buttons(panel).first { it.text == "Get Kilo Pass to add credits and earn bonuses" }.doClick()
        }

        assertEquals(listOf("https://app.kilo.ai/profile", "https://app.kilo.ai/credits", "https://kilo.ai/pricing/kilo-pass"), urls)
    }

    fun `test kilo pass renewal date uses utc`() {
        val zone = TimeZone.getDefault()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("America/Los_Angeles"))
            assertEquals("Jul 1", formatResetDate("2026-07-01T00:00:00.000Z"))
        } finally {
            TimeZone.setDefault(zone)
        }
    }

    fun `test org profile hides kilo pass`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            currentOrgId = "org_1",
            balance = ProfileBalanceDto(25.0),
            kiloPass = ProfileKiloPassDto(
                currentPeriodBaseCreditsUsd = 199.0,
                currentPeriodUsageUsd = 73.27,
                currentPeriodBonusCreditsUsd = 99.5,
            ),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        edt {
            val t = text(panel)
            assertFalse(t, t.contains("Kilo Pass"))
            assertFalse(t, t.contains("Get Kilo Pass"))
        }
    }

    fun `test refresh updates balance UI`() {
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            balance = ProfileBalanceDto(10.0),
        )
        val updated = profile.copy(balance = ProfileBalanceDto(25.0))
        rpc.fakeProfile = profile
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        edt {
            assertTrue(text(panel).contains("\$10.00"))
            rpc.fakeProfile = updated
            buttons(panel).first { it.text == "Refresh" }.doClick()
            assertTrue(text(panel).contains("Refreshing...."))
        }
        flush()

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("\$25.00"))
            assertTrue(t, t.contains("Refresh"))
            assertFalse(t, t.contains("Refreshing...."))
            assertTrue(buttons(panel).first { it.text == "Refresh" }.isEnabled)
        }
    }

    fun `test logged out update retains login button`() {
        edt {
            val btn = buttons(panel).first { it.text == "Login with Kilo Code" }
            panel.update(null, KiloAppStatusDto.READY)
            val btn2 = buttons(panel).first { it.text == "Login with Kilo Code" }
            assertSame(btn, btn2)
        }
    }

    fun `test logged out profile shows kilo icon above login content`() {
        edt {
            panel.update(null, KiloAppStatusDto.READY)
            panel.setSize(800, 600)
            layout(panel)

            val logo = labelsByName(panel, "kilo.profile.logo.loggedOut").single()
            val label = labels(panel).first { it.text == "Not logged in" }
            val btn = buttons(panel).first { it.text == "Login with Kilo Code" }
            val logoLoc = SwingUtilities.convertPoint(logo.parent, logo.location, panel)
            val labelLoc = SwingUtilities.convertPoint(label.parent, label.location, panel)
            val btnLoc = SwingUtilities.convertPoint(btn.parent, btn.location, panel)

            assertTrue(visible(logo))
            assertNotNull(logo.icon)
            assertTrue(logo.icon.iconWidth > 0)
            assertTrue(logo.icon.iconHeight > 0)
            assertTrue(logoLoc.y < labelLoc.y)
            assertTrue(labelLoc.y < btnLoc.y)
        }
    }

    fun `test account update retains name label`() {
        val alice = ProfileDto(email = "alice@test.com", name = "Alice")
        val bob = ProfileDto(email = "bob@test.com", name = "Bob")
        edt {
            panel.update(alice, KiloAppStatusDto.READY)
            val lbl = labels(panel).first { it.text == "Alice" }
            panel.update(bob, KiloAppStatusDto.READY)
            val lbl2 = labels(panel).first { it.text == "Bob" }
            assertSame(lbl, lbl2)
        }
    }

    fun `test organization switch retains combo`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val personal = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            balance = ProfileBalanceDto(10.0),
        )
        val org = personal.copy(balance = ProfileBalanceDto(25.0), currentOrgId = "org_1")
        rpc.fakeProfile = personal
        rpc.orgProfiles["org_1"] = org
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = personal)

        edt { panel.update(personal, KiloAppStatusDto.READY) }

        val captured = edt { combos(panel).single() }

        edt { captured.selectedIndex = 1 }
        flush()

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("\$25.00"))
            val same = combos(panel).single()
            assertSame(captured, same)
            assertEquals(1, same.selectedIndex)
        }
    }

    fun `test organization switch keeps account visible during transient null profile`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val personal = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = personal)

        // A transient null profile update with PENDING progress (e.g. mid-switch state from collector)
        // must keep the logged-in card visible and not reset combo selection.
        val transientState = KiloAppStateDto(
            status = KiloAppStatusDto.READY,
            profile = null,
            progress = LoadProgressDto(profile = ProfileStatusDto.PENDING),
        )

        edt {
            panel.update(personal, KiloAppStatusDto.READY)
            // A choice is not a confirmed switch until Core completes the attempt.
            combos(panel).single().selectedIndex = 1
            assertEquals(0, combos(panel).single().selectedIndex)
            // State-collector fires a transient null before RPC completes
            panel.update(transientState)

            val t = text(panel)
            assertTrue(t, t.contains("Alice"))
            assertFalse(t, t.contains("Not logged in"))
            assertEquals(0, combos(panel).single().selectedIndex)
        }
    }

    fun `test login shows device auth card before completion`() {
        rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.fakeDeviceAuth = DeviceAuthDto(
            code = "TEST-1234",
            verificationUrl = "https://auth.kilo.ai/device",
            attemptID = "attempt-login-1",
        )
        rpc.completeGate = CompletableDeferred()

        edt {
            buttons(panel).first { it.text == "Login with Kilo Code" }.doClick()
        }

        flushUntil { text(panel).contains("Sign in to Kilo Code") }

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Sign in to Kilo Code"))
            assertTrue(t, t.contains("Step 1:"))
            assertTrue(t, t.contains("Open this URL"))
            assertTrue(t, t.contains("https://auth.kilo.ai/device"))
            assertTrue(t, t.contains("Open Browser"))
            assertTrue(t, t.contains("Step 2:"))
            assertTrue(t, t.contains("Enter this code"))
            assertTrue(t, t.contains("Waiting for authorization..."))
            assertTrue(t, t.contains("Cancel"))
        }

        // QR label should have an icon
        edt {
            val qr = labelsByName(panel, "kilo.login.qr").firstOrNull()
            assertNotNull(qr)
            assertNotNull(qr!!.icon)
        }

        assertEquals(listOf("https://auth.kilo.ai/device"), urls)

        // Complete login with the exact managed attempt the panel displayed.
        edt { rpc.completeGate!!.complete(Unit) }
        flushUntil { text(panel).contains("Alice") }
        assertEquals(listOf<String?>("attempt-login-1"), rpc.completeAttempts)

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Alice"))
            assertTrue(t, t.contains("alice@test.com"))
            assertTrue(buttons(panel).any { it.text == "Log Out" })
        }
    }

    fun `test cancel login invalidates stale completion`() {
        rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.fakeDeviceAuth = DeviceAuthDto(
            code = "TEST-1234",
            verificationUrl = "https://auth.kilo.ai/device",
            attemptID = "attempt-profile-1",
        )
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }

        // Click Cancel
        edt { buttons(panel).first { it.text == "Cancel" }.doClick() }
        flush()

        // The managed attempt the panel showed is cancelled exactly, by id.
        flushUntil { rpc.cancelAttempts.isNotEmpty() }
        assertEquals(listOf<String?>("attempt-profile-1"), rpc.cancelAttempts)

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Not logged in"))
            assertTrue(buttons(panel).any { it.text == "Login with Kilo Code" })
        }

        // A delayed RPC reply is not a new backend state publication.
        rpc.publishAccountState = false
        rpc.fakeProfile = ProfileDto(email = "stale@test.com", name = "Stale")
        edt { rpc.completeGate!!.complete(Unit) }
        flush()

        edt {
            val t = text(panel)
            assertFalse(t, t.contains("Stale"))
            assertTrue(t, t.contains("Not logged in"))
        }
    }

    fun `test login failure shows retry`() {
        rpc.startError = IllegalStateException("HTTP 500 <!doctype html><body>Internal Server Error</body>")

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Login failed") }

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Login failed"))
            assertTrue(buttons(panel).any { it.text == "Try Again" })
        }
    }

    fun `test managed mode offers the guided Reconnect action beside sign-in`() {
        app._state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("signed_out"),
            managedReconnectEligible = true,
        )
        rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.fakeDeviceAuth = rpc.fakeDeviceAuth.copy(attemptID = "guided-attempt")

        edt { panel.update(app._state.value) }
        edt {
            assertTrue("ordinary sign-in stays available", buttons(panel).any { it.text == "Login with Kilo Code" })
            assertTrue(buttons(panel).any { it.text == "Reconnect Kilo" })
        }
        edt { buttons(panel).first { it.text == "Reconnect Kilo" }.doClick() }
        flushUntil { text(panel).contains("Alice") }

        assertTrue(text(panel).contains("Alice"))
    }

    fun `test the guided action marks its authorize as a reconnect`() {
        app._state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("signed_out"),
            managedReconnectEligible = true,
        )
        edt { panel.update(app._state.value) }

        edt { buttons(panel).first { it.text == "Reconnect Kilo" }.doClick() }
        flushUntil { rpc.starts > 0 }

        assertEquals(listOf(true), rpc.startReconnects)
    }

    fun `test ordinary sign-in stays a plain authorize`() {
        app._state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("signed_out"),
            managedReconnectEligible = true,
        )
        edt { panel.update(app._state.value) }

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { rpc.starts > 0 }

        assertEquals(listOf(false), rpc.startReconnects)
    }

    fun `test without host legacy metadata no guided action is offered`() {
        app._state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("signed_out"),
            managedReconnectEligible = false,
        )

        edt { panel.update(app._state.value) }

        edt {
            assertTrue(buttons(panel).any { it.text == "Login with Kilo Code" })
            assertFalse(
                "the managed projection alone is not existing-account eligibility",
                buttons(panel).any { it.text == "Reconnect Kilo" },
            )
        }
    }

    fun `test legacy mode keeps the sign-in label`() {
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, managedAccount = null)

        edt { panel.update(app._state.value) }
        edt {
            assertTrue(buttons(panel).any { it.text == "Login with Kilo Code" })
            assertFalse(buttons(panel).any { it.text == "Reconnect Kilo" })
        }
    }

    fun `test a healthy signed-in account offers no reconnect action`() {
        val profile = ProfileDto(email = "alice@test.com", name = "Alice")
        app._state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            profile = profile,
            managedAccount = ManagedAccountStateDto("signed_in", displayName = "Alice"),
        )

        edt { panel.update(app._state.value) }

        edt {
            assertTrue(text(panel).contains("Alice"))
            assertFalse(
                "an active managed account must never be replaced",
                buttons(panel).any { it.text == "Reconnect Kilo" },
            )
        }
    }

    fun `test a failed managed account offers the reconnect action`() {
        app._state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("failed", reason = "account_mismatch"),
            managedReconnectEligible = true,
        )

        edt { panel.update(app._state.value) }
        edt { assertTrue(buttons(panel).any { it.text == "Reconnect Kilo" }) }
    }

    fun `test a pending managed attempt offers no second reconnect action`() {
        app._state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("pending"),
        )

        edt { panel.update(app._state.value) }
        edt {
            assertFalse(
                "an in-flight attempt must not start another",
                buttons(panel).any { it.text == "Reconnect Kilo" },
            )
        }
    }

    fun `test an unknown prior account needs explicit confirmation of the same attempt`() {
        val confirms = mutableListOf<String?>()
        val managed = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("signed_out"),
            managedReconnectEligible = true,
        )
        edt {
            panel = ProfileUi(
                profile = null,
                status = KiloAppStatusDto.READY,
                cs = coroutines.scope,
                app = app,
                browse = { urls.add(it) },
                confirm = { account -> confirms.add(account); true },
            )
            panel.update(managed)
        }
        rpc.fakeDeviceAuth = DeviceAuthDto(
            code = "TEST-1234",
            verificationUrl = "https://auth.kilo.ai/device",
            attemptID = "attempt-confirm-1",
        )
        rpc.completeResult = ProfileSyncDto(confirmationRequired = true, accountEmail = "alice@test.com", accountName = "Alice")
        rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice")

        edt { buttons(panel).first { it.text == "Reconnect Kilo" }.doClick() }
        flushUntil { rpc.confirmAttempts.isNotEmpty() }

        assertEquals("the confirmation must name the verified account", listOf<String?>("Alice"), confirms)
        assertEquals("only the shown attempt may be confirmed", listOf<String?>("attempt-confirm-1"), rpc.confirmAttempts)
        flushUntil { text(panel).contains("alice@test.com") }
    }

    fun `test declining the confirmation cancels the exact attempt and keeps the signed-out state`() {
        val managed = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("signed_out"),
            managedReconnectEligible = true,
        )
        edt {
            panel = ProfileUi(
                profile = null,
                status = KiloAppStatusDto.READY,
                cs = coroutines.scope,
                app = app,
                browse = { urls.add(it) },
                confirm = { false },
            )
            panel.update(managed)
        }
        rpc.fakeDeviceAuth = DeviceAuthDto(
            code = "TEST-1234",
            verificationUrl = "https://auth.kilo.ai/device",
            attemptID = "attempt-decline-1",
        )
        rpc.completeResult = ProfileSyncDto(confirmationRequired = true, accountEmail = "alice@test.com")

        edt { buttons(panel).first { it.text == "Reconnect Kilo" }.doClick() }
        flushUntil { rpc.cancelAttempts.isNotEmpty() }
        flush()

        assertEquals(listOf<String?>("attempt-decline-1"), rpc.cancelAttempts)
        assertTrue("a declined confirmation must never be sent", rpc.confirmAttempts.isEmpty())
        edt { assertTrue(text(panel).contains("Not logged in")) }
    }

    fun `test a different account is reported and replaces nothing`() {
        app._state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("failed", reason = "account_mismatch"),
            managedReconnectEligible = true,
        )
        edt { panel.update(app._state.value) }
        rpc.startError = ManagedAccountWire.terminal("account_mismatch")

        edt { buttons(panel).first { it.text == "Reconnect Kilo" }.doClick() }
        flushUntil { text(panel).contains("A different Kilo account was used.") }

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Your existing Kilo account was kept."))
            assertFalse("a mismatch must not publish a new account", buttons(panel).any { it.text == "Log Out" })
        }
    }

    fun `test cancelling while a confirmation is in flight keeps the signed-out state`() {
        val managed = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("signed_out"),
            managedReconnectEligible = true,
        )
        edt {
            panel = ProfileUi(
                profile = null,
                status = KiloAppStatusDto.READY,
                cs = coroutines.scope,
                app = app,
                browse = { urls.add(it) },
                confirm = { true },
            )
            panel.update(managed)
        }
        rpc.fakeDeviceAuth = DeviceAuthDto(
            code = "TEST-1234",
            verificationUrl = "https://auth.kilo.ai/device",
            attemptID = "attempt-race-1",
        )
        rpc.completeResult = ProfileSyncDto(confirmationRequired = true, accountEmail = "alice@test.com")
        rpc.confirmGate = CompletableDeferred()
        rpc.confirmResult = ProfileSyncDto(superseded = true)

        edt { buttons(panel).first { it.text == "Reconnect Kilo" }.doClick() }
        flushUntil { rpc.confirmAttempts.isNotEmpty() }
        // Cancel while the confirm is in flight: the UI must drop the attempt.
        edt { buttons(panel).first { it.text == "Cancel" }.doClick() }
        flushUntil { rpc.cancelAttempts.isNotEmpty() }
        rpc.confirmGate!!.complete(Unit)
        flush()

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Not logged in"))
            assertFalse("a superseded confirm must not publish", t.contains("late@example.com"))
        }
    }

    fun `test guided reconnect without an attempt never opens the browser or completes ordinary sign in`() {
        val managed = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("signed_out"),
            managedReconnectEligible = true,
        )
        edt { panel.update(managed) }
        for (attemptID in listOf(null, "  ")) {
            rpc.fakeDeviceAuth = DeviceAuthDto("TEST-1234", "http://127.0.0.1:9/device", attemptID = attemptID)
            edt { buttons(panel).first { it.text == if (attemptID == null) "Reconnect Kilo" else "Try Again" }.doClick() }
            flush()
            assertTrue(urls.isEmpty())
            assertTrue(rpc.completeAttempts.isEmpty())
        }
        assertEquals(listOf(true, true), rpc.startReconnects)
    }

    fun `test superseded completion settles the card from the newer app state`() {
        val gate = CompletableDeferred<Unit>()
        rpc.completeReplyGate = gate
        rpc.completeResult = ProfileSyncDto(superseded = true)
        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        try {
            flushUntil { text(panel).contains("Sign in to Kilo Code") }
            val newer = ProfileDto(email = "newer@test.com", name = "Newer")
            rpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = newer)
            flushUntil { app.state.value.profile == newer }
        } finally {
            gate.complete(Unit)
        }
        flushUntil { text(panel).contains("newer@test.com") }
        edt { assertTrue(buttons(panel).any { it.text == "Log Out" }) }
    }

    fun `test a failed guided reconnect retries as a reconnect`() {
        app._state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            managedAccount = ManagedAccountStateDto("failed", reason = "account_mismatch"),
            managedReconnectEligible = true,
        )
        rpc.startError = IllegalStateException("boom")

        edt { panel.update(app._state.value) }
        edt { buttons(panel).first { it.text == "Reconnect Kilo" }.doClick() }
        flushUntil { text(panel).contains("boom") }

        rpc.startError = null
        rpc.fakeDeviceAuth = rpc.fakeDeviceAuth.copy(attemptID = "retry-attempt")
        rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice")
        edt { buttons(panel).first { it.text == "Try Again" }.doClick() }
        flushUntil { rpc.starts == 2 }

        assertEquals(listOf(true, true), rpc.startReconnects)
        flushUntil { text(panel).contains("Alice") }
    }

    fun `test a cancelled reconnect leaves the signed-out state untouched`() {
        rpc.startError = ManagedAccountWire.terminal("cancelled")

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { rpc.starts > 0 }
        flush()

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Not logged in"))
            assertFalse(t, t.contains("kilo_account_reason"))
        }
    }

    fun `test rate limited login shows the bounded retry message`() {
        rpc.startError = ManagedAccountWire.rateLimited(42)

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Too many sign-in attempts") }

        edt {
            val t = text(panel)
            assertTrue(t, t.contains("Too many sign-in attempts. Try again in 42 seconds."))
            assertFalse(t, t.contains("kilo_rate_limited"))
        }
    }

    fun `test login give-up cancels the exact managed attempt`() {
        rpc.fakeDeviceAuth = DeviceAuthDto(
            code = "TEST-1234",
            verificationUrl = "https://auth.kilo.ai/device",
            attemptID = "attempt-giveup-1",
        )
        rpc.completeError = IllegalStateException("boom")

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { rpc.cancelAttempts.isNotEmpty() }

        assertEquals(listOf<String?>("attempt-giveup-1"), rpc.cancelAttempts)
        edt { assertTrue(text(panel), text(panel).contains("boom")) }
    }

    fun `test failed profile read after sign-in keeps the account and shows the notice`() {
        // No balance and no Kilo Pass: the account card shows no action of its own, so the notice
        // has to keep its Refresh reachable.
        val profile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.completeResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 500))
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }

        // The account becomes known while the sign-in still waits for its final profile read.
        edt {
            app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
            panel.update(app._state.value)
        }
        edt { rpc.completeGate!!.complete(Unit) }
        flushUntil { text(panel).contains(notice) }

        edt {
            val t = text(panel)
            assertTrue("account must stay visible", t.contains("Alice"))
            assertTrue("notice must be shown", t.contains(notice))
            assertFalse("logged-out card must not appear", t.contains("Not logged in"))
            assertFalse("the notice must not fabricate balance content", t.contains("BALANCE"))
            assertTrue("Refresh must stay reachable", buttons(panel).any { it.text == "Refresh" })
        }
    }

    fun `test failed profile read after an organization switch keeps the account and the previous selection`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val personal = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = personal)
        edt { panel.update(personal, KiloAppStatusDto.READY) }
        rpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 500))

        edt { combos(panel).single().selectedIndex = 1 }
        flush()

        edt {
            val t = text(panel)
            assertTrue("account must stay visible", t.contains("Alice"))
            assertTrue("notice must be shown", t.contains(notice))
            assertEquals("combo must show the previous selection", 0, combos(panel).single().selectedIndex)
            assertTrue("Refresh must stay reachable", buttons(panel).any { it.text == "Refresh" })
        }
        assertEquals(listOf<String?>("org_1"), rpc.orgSelections)
    }

    fun `test refresh re-reads the profile and clears the notice`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val personal = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = personal)
        edt { panel.update(personal, KiloAppStatusDto.READY) }
        rpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 500))

        edt { combos(panel).single().selectedIndex = 1 }
        flushUntil { text(panel).contains(notice) }

        edt {
            rpc.fakeProfile = personal.copy(balance = ProfileBalanceDto(25.0))
            buttons(panel).first { it.text == "Refresh" }.doClick()
        }
        flush()

        edt {
            val t = text(panel)
            assertFalse("notice must clear once the profile is read", t.contains(notice))
            assertTrue("the refreshed balance must be shown", t.contains("\$25.00"))
            assertFalse("Refreshing must finish", t.contains("Refreshing...."))
        }
        assertEquals(listOf<String?>("org_1"), rpc.orgSelections)
    }

    fun `test notice survives unrelated state updates until a profile read succeeds`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val personal = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = personal)
        edt { panel.update(personal, KiloAppStatusDto.READY) }
        rpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 500))

        edt { combos(panel).single().selectedIndex = 1 }
        flushUntil { text(panel).contains(notice) }

        // An unrelated app state emission carries the same account and reads nothing.
        edt { panel.update(app._state.value) }
        flush()

        edt {
            assertTrue("the notice must stay until a read succeeds", text(panel).contains(notice))
            assertTrue("the account must stay visible", text(panel).contains("Alice"))
            assertTrue("Refresh must stay reachable", buttons(panel).any { it.text == "Refresh" })
        }
    }

    fun `test a read that brings a different account clears the notice`() {
        val orgs = listOf(
            ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"),
            ProfileOrganizationDto(id = "org_2", name = "Beta", role = "ADMIN"),
        )
        val personal = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = personal)
        edt { panel.update(personal, KiloAppStatusDto.READY) }
        rpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 500))

        edt { combos(panel).single().selectedIndex = 1 }
        flushUntil { text(panel).contains(notice) }

        // A later read answers with the account the switch moved to, so the notice has served its
        // purpose and the card shows the new details.
        val moved = personal.copy(currentOrgId = "org_1")
        edt {
            app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = moved)
            panel.update(app._state.value)
        }
        flush()

        edt {
            val t = text(panel)
            assertFalse("a read that brings a different account clears the notice", t.contains(notice))
            assertTrue("the account must stay visible", t.contains("Alice"))
        }

        // With the notice gone, the next Refresh takes the tolerant read again.
        rpc.fakeProfile = moved.copy(balance = ProfileBalanceDto(25.0))
        edt { buttons(panel).first { it.text == "Refresh" }.doClick() }
        flush()

        edt { assertTrue("a plain refresh must show what it read", text(panel).contains("\$25.00")) }
        assertEquals(listOf(1, 0), listOf(rpc.profileReads, rpc.accountReads))
    }

    fun `test a retry that answers signed out ends the notice and offers the sign-in`() {
        val profile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.completeResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 500))
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }
        edt {
            app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
            panel.update(app._state.value)
        }
        edt { rpc.completeGate!!.complete(Unit) }
        flushUntil { text(panel).contains(notice) }

        // A background emission that publishes no account cannot tell an outage from a sign-out, so
        // it must keep the held account on its card, with the notice, rather than fall back to the
        // logged-out card (which also renders that same notice text and its own Refresh).
        edt {
            app._state.value = KiloAppStateDto(
                KiloAppStatusDto.READY,
                progress = LoadProgressDto(profile = ProfileStatusDto.NOT_LOGGED_IN),
            )
            panel.update(app._state.value)
        }
        flush()
        edt {
            val t = text(panel)
            assertTrue("the held account must stay on its card", t.contains("Alice"))
            assertFalse("the card must not fall back to the signed-out view", t.contains("Not logged in"))
            assertTrue("the notice must stay", t.contains(notice))
        }

        // The notice's own retry reports its read; when it answers signed out, the notice ends and the
        // sign-in comes back.
        edt {
            rpc.refreshAccountResult = ProfileSyncDto(profile = null)
            buttons(panel).first { it.text == "Refresh" }.doClick()
        }
        flushUntil { buttons(panel).any { it.text == "Login with Kilo Code" } }

        edt {
            val t = text(panel)
            assertFalse("a signed-out answer ends the notice", t.contains(notice))
            assertTrue("the sign-in must be offered", buttons(panel).any { it.text == "Login with Kilo Code" })
        }
    }

    fun `test a reload that republishes the held account keeps the notice`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val personal = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = personal)
        edt { panel.update(personal, KiloAppStatusDto.READY) }
        rpc.organizationResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 500))

        edt { combos(panel).single().selectedIndex = 1 }
        flushUntil { text(panel).contains(notice) }

        // The CLI disposes its instances after the switch, so the plugin reloads. Its own read
        // failed too, and the service republishes the account it already held.
        edt {
            app._state.value = KiloAppStateDto(
                KiloAppStatusDto.LOADING,
                progress = LoadProgressDto(profile = ProfileStatusDto.PENDING),
            )
            panel.update(app._state.value)
        }
        flush()
        edt {
            app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = personal)
            panel.update(app._state.value)
        }
        flush()

        edt {
            val t = text(panel)
            assertTrue("a reload that read nothing must keep the notice", t.contains(notice))
            assertTrue("the account must stay visible", t.contains("Alice"))
            assertTrue("Refresh must stay reachable", buttons(panel).any { it.text == "Refresh" })
        }

        // The retry still takes the reporting read, so a failing read cannot wipe the account.
        rpc.refreshAccountResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 503))
        edt { buttons(panel).first { it.text == "Refresh" }.doClick() }
        flushUntil { !text(panel).contains("Refreshing") }

        edt {
            val t = text(panel)
            assertTrue("the notice must stay when the read cannot complete", t.contains(notice))
            assertTrue("the account must not be wiped by the retry", t.contains("Alice"))
        }
        assertEquals(listOf(0, 1), listOf(rpc.profileReads, rpc.accountReads))
    }

    fun `test failed profile read after sign-in without an earlier account shows the notice with Refresh`() {
        rpc.completeResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 500))
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }
        edt { rpc.completeGate!!.complete(Unit) }
        flushUntil { text(panel).contains(notice) }

        edt {
            val t = text(panel)
            assertTrue("notice must be shown", t.contains(notice))
            assertFalse("signed-out copy must not appear", t.contains("Not logged in"))
            assertTrue("Refresh must be offered", buttons(panel).any { it.text == "Refresh" })
            assertFalse("the sign-in must not be restarted", buttons(panel).any { it.text == "Try Again" })
        }

        edt {
            rpc.completeResult = null
            rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice", balance = ProfileBalanceDto(10.0))
            buttons(panel).first { it.text == "Refresh" }.doClick()
        }
        flush()

        edt {
            val t = text(panel)
            assertTrue("the account must be shown", t.contains("alice@test.com"))
            assertFalse("a read that answers signed-in clears the notice", t.contains(notice))
        }
    }

    fun `test a retry that cannot read the account keeps the notice and the account`() {
        val profile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.completeResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 500))
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }
        edt {
            app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
            panel.update(app._state.value)
        }
        edt { rpc.completeGate!!.complete(Unit) }
        flushUntil { text(panel).contains(notice) }

        edt {
            rpc.refreshAccountResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 503))
            buttons(panel).first { it.text == "Refresh" }.doClick()
            assertTrue("the retry must start", text(panel).contains("Refreshing"))
        }
        flushUntil { !text(panel).contains("Refreshing") }

        edt {
            val t = text(panel)
            assertTrue("account must stay visible", t.contains("Alice"))
            assertTrue("the notice must stay when the read cannot complete", t.contains(notice))
            assertTrue("Refresh must stay reachable", buttons(panel).any { it.text == "Refresh" })
            assertFalse("logged-out card must not appear", t.contains("Not logged in"))
        }
    }

    fun `test a retry that answers signed out clears the notice and offers the sign-in again`() {
        val profile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.completeResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 500))
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }
        edt {
            app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
            panel.update(app._state.value)
        }
        edt { rpc.completeGate!!.complete(Unit) }
        flushUntil { text(panel).contains(notice) }

        edt {
            rpc.refreshAccountResult = ProfileSyncDto(profile = null)
            buttons(panel).first { it.text == "Refresh" }.doClick()
            assertTrue("the retry must start", text(panel).contains("Refreshing"))
        }
        flushUntil { text(panel).contains("Not logged in") }

        edt {
            val t = text(panel)
            assertFalse("a signed-out answer clears the notice", t.contains(notice))
            assertTrue("the sign-in must be offered again", buttons(panel).any { it.text == "Login with Kilo Code" })
        }
    }

    fun `test a sign-in whose account read fails reports the failure event`() {
        ApplicationManager.getApplication()
            .replaceService(KiloTelemetryService::class.java, KiloTelemetryService(coroutines.scope, rpc), testRootDisposable)
        rpc.completeResult = ProfileSyncDto(error = LoadErrorDto(resource = "profile", status = 503))

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flush()
        flushUntil { text(panel).contains(notice) }

        val failure = rpc.telemetry.filter { it.event == "Account Connect Failed" }
        assertFalse("the failed read must not be reported as a success", rpc.telemetry.any { it.event == "Account Connect Success" })
        assertEquals("the failure must be reported once", 1, failure.size)
        assertEquals("profile", failure.single().properties["stage"])
        assertEquals("profileHttp503", failure.single().properties["errorClass"])
    }

    fun `test auth card retains qr label across sync`() {
        rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }

        val qrBefore = edt { labelsByName(panel, "kilo.login.qr").firstOrNull() }
        assertNotNull(qrBefore)

        // Force another sync call while still pending
        edt { panel.update(null, KiloAppStatusDto.READY) }
        flush()

        val qrAfter = edt { labelsByName(panel, "kilo.login.qr").firstOrNull() }
        assertNotNull(qrAfter)
        assertSame(qrBefore, qrAfter)

        edt { rpc.completeGate!!.complete(Unit) }
        flush()
    }

    fun `test auth card step labels are present`() {
        rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }

        edt {
            val t = text(panel)
            // Step labels are now SimpleColoredComponent with bold "Step N:" + grayed suffix
            assertTrue("Step 1 label not found", t.contains("Step 1:"))
            assertTrue("Step 1 url text not found", t.contains("Open this URL"))
            assertTrue("Step 2 label not found", t.contains("Step 2:"))
            assertTrue("Step 2 code text not found", t.contains("Enter this code"))
        }

        edt { rpc.completeGate!!.complete(Unit) }
        flush()
    }

    fun `test url field selects all on click`() {
        rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }

        edt {
            val field = fieldsByName(panel, "kilo.login.url").firstOrNull()
            assertNotNull("URL field not found", field)
            // Verify the field has focus/mouse listeners wired for selectAll
            assertTrue("URL field should have focus listeners", field!!.focusListeners.isNotEmpty())
            assertTrue("URL field should have mouse listeners", field.mouseListeners.isNotEmpty())
        }

        edt { rpc.completeGate!!.complete(Unit) }
        flush()
    }

    fun `test balance card has card background`() {
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        edt {
            val card = panelsByName(panel, "kilo.profile.balanceCard").firstOrNull()
            assertNotNull("Balance card not found", card)
            assertFalse("Balance card should paint its own rounded background", card!!.isOpaque)
            assertNotNull("Balance card background should not be null", card.background)
            val inner = panels(card).filter { it !== card }
            assertTrue("Balance card internals should be transparent", inner.all { !it.isOpaque })
        }
    }

    fun `test code panel has card background`() {
        rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }

        edt {
            val codePanel = panelsByName(panel, "kilo.login.codePanel").firstOrNull()
            assertNotNull("Code panel not found", codePanel)
            assertFalse("Code panel should paint its own rounded background", codePanel!!.isOpaque)
            assertNotNull("Code panel background should not be null", codePanel.background)
        }

        edt { rpc.completeGate!!.complete(Unit) }
        flush()
    }

    fun `test combo model not rebuilt when org list unchanged during switch`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val personal = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            balance = ProfileBalanceDto(10.0),
        )
        val switched = personal.copy(balance = ProfileBalanceDto(25.0), currentOrgId = "org_1")
        rpc.fakeProfile = personal
        rpc.orgProfiles["org_1"] = switched
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = personal)
        edt { panel.update(personal, KiloAppStatusDto.READY) }

        val combo = edt { combos(panel).single() }

        // Track any removals from the model
        var removals = 0
        edt {
            combo.model.addListDataListener(object : ListDataListener {
                override fun intervalAdded(e: ListDataEvent) {}
                override fun intervalRemoved(e: ListDataEvent) { removals++ }
                override fun contentsChanged(e: ListDataEvent) {}
            })
        }

        // Switch org — same org list, only balance and currentOrgId change
        edt { combo.selectedIndex = 1 }
        flush()

        edt {
            // Combo should reflect org selection
            assertEquals(1, combos(panel).single().selectedIndex)
            // Same combo instance retained
            assertSame(combo, combos(panel).single())
            // Model should never have been cleared — org list is identical
            assertEquals("combo model should not be cleared for unchanged org list", 0, removals)
        }
    }

    fun `test combo model not rebuilt on balance change with same org list`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            currentOrgId = "org_1",
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        val combo = edt { combos(panel).single() }

        var removals = 0
        edt {
            combo.model.addListDataListener(object : ListDataListener {
                override fun intervalAdded(e: ListDataEvent) {}
                override fun intervalRemoved(e: ListDataEvent) { removals++ }
                override fun contentsChanged(e: ListDataEvent) {}
            })
        }

        // Update with same orgs but different balance — model should not be rebuilt
        val updated = profile.copy(balance = ProfileBalanceDto(99.0))
        edt { panel.update(updated, KiloAppStatusDto.READY) }

        edt {
            assertEquals("removals should be 0 for unchanged org list", 0, removals)
            assertEquals("selection should remain at org_1 index", 1, combos(panel).single().selectedIndex)
            assertTrue(text(panel).contains("\$99.00"))
        }
    }

    fun `test combo model updated in place when org list changes`() {
        val orgs1 = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val orgs2 = listOf(
            ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"),
            ProfileOrganizationDto(id = "org_2", name = "Beta", role = "MEMBER"),
        )
        val profile1 = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs1,
            currentOrgId = "org_1",
        )
        val profile2 = profile1.copy(organizations = orgs2, currentOrgId = "org_2")
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile1)
        edt { panel.update(profile1, KiloAppStatusDto.READY) }

        val combo = edt { combos(panel).single() }
        // Track that the model was never emptied (no removeAllElements-style full clear)
        var minSizeDuringUpdate = Int.MAX_VALUE
        edt {
            combo.model.addListDataListener(object : ListDataListener {
                override fun intervalAdded(e: ListDataEvent) {
                    minSizeDuringUpdate = minOf(minSizeDuringUpdate, combo.model.size)
                }
                override fun intervalRemoved(e: ListDataEvent) {
                    minSizeDuringUpdate = minOf(minSizeDuringUpdate, combo.model.size)
                }
                override fun contentsChanged(e: ListDataEvent) {}
            })
        }

        edt { panel.update(profile2, KiloAppStatusDto.READY) }

        edt {
            val c = combos(panel).single()
            // Same combo instance retained — never replaced
            assertSame(combo, c)
            // 3 items: personal + org_1 + org_2
            assertEquals(3, c.itemCount)
            assertEquals("Beta", c.getItemAt(2))
            // Selection is at org_2
            assertEquals(2, c.selectedIndex)
            // Model was never fully emptied during the update
            assertTrue(
                "combo model must never become empty during org list change",
                minSizeDuringUpdate > 0,
            )
        }
    }

    fun `test profile with no organizations and no personal account empties the combo without crashing`() {
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN")),
            currentOrgId = "org_1",
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }
        val combo = edt { combos(panel).single() }
        edt { assertEquals(2, combo.itemCount) }

        val unavailable = profile.copy(organizations = emptyList(), hasPersonalAccount = false, currentOrgId = null)
        edt { panel.update(unavailable, KiloAppStatusDto.READY) }

        edt {
            assertEquals(0, combo.itemCount)
            assertEquals(-1, combo.selectedIndex)
            assertFalse(combo.isVisible)
        }
        assertTrue(rpc.orgSelections.isEmpty())
    }

    fun `test profile update does not trigger organization rpc`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            currentOrgId = "org_1",
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }
        edt { panel.update(profile.copy(currentOrgId = "org_1"), KiloAppStatusDto.READY) }
        flush()
        assertTrue(rpc.orgSelections.isEmpty())
    }

    fun `test connecting while logged in keeps logged-in card visible`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        // Simulate reconnect: CONNECTING with null profile (CLI restarting)
        edt { panel.update(null, KiloAppStatusDto.CONNECTING) }

        edt {
            val t = text(panel)
            assertTrue("logged-in card must stay visible during reconnect", t.contains("Alice"))
            assertFalse("logged-out card must not show during reconnect", t.contains("Not logged in"))
            // combo selection must be retained
            assertEquals(0, combos(panel).single().selectedIndex)
        }
    }

    fun `test loading while logged in keeps logged-in card visible`() {
        val profile = ProfileDto(email = "alice@test.com", name = "Alice")
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        // Simulate org switch in progress: LOADING with profile cleared
        edt { panel.update(null, KiloAppStatusDto.LOADING) }

        edt {
            val t = text(panel)
            assertTrue("logged-in card must stay visible during loading", t.contains("Alice"))
            assertFalse("logged-out card must not show during loading", t.contains("Not logged in"))
        }
    }

    fun `test loading with null profile while logged in does not crash`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            currentOrgId = "org_1",
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(profile, KiloAppStatusDto.READY) }

        // Account switch: backend emits LOADING state with no profile yet
        // Must not throw NullPointerException on account.update(prof!!)
        edt { panel.update(KiloAppStateDto(KiloAppStatusDto.LOADING)) }

        edt {
            // Logged-in card stays, stale content still shown until new profile arrives
            val t = text(panel)
            assertTrue("logged-in card must stay visible", t.contains("Alice"))
            assertFalse("must not flip to logged-out", t.contains("Not logged in"))
            assertEquals("combo selection must be retained", 1, combos(panel).single().selectedIndex)
        }

        // Profile arrives — UI updates with new data
        val switched = profile.copy(currentOrgId = null, balance = ProfileBalanceDto(5.0))
        edt { panel.update(switched, KiloAppStatusDto.READY) }

        edt {
            assertTrue(text(panel).contains("\$5.00"))
        }
    }

    fun `test connecting while logged in with org selected keeps combo selection`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
            currentOrgId = "org_1",
            balance = ProfileBalanceDto(10.0),
        )
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt {
            panel.update(profile, KiloAppStatusDto.READY)
            combos(panel).single().selectedIndex = 1
        }

        edt { panel.update(null, KiloAppStatusDto.CONNECTING) }

        edt {
            val t = text(panel)
            assertTrue("logged-in card must stay visible", t.contains("Alice"))
            assertEquals("combo selection must not reset during reconnect", 1, combos(panel).single().selectedIndex)
        }
    }

    fun `test preferred focus for logged-in is combo when visible`() {
        val orgs = listOf(ProfileOrganizationDto(id = "org_1", name = "Acme", role = "ADMIN"))
        val profile = ProfileDto(
            email = "alice@test.com",
            name = "Alice",
            organizations = orgs,
        )
        edt {
            panel.update(profile, KiloAppStatusDto.READY)
            val focus = panel.preferredFocus()
            assertTrue("preferred focus should be combo for logged-in with orgs", focus is javax.swing.JComboBox<*>)
        }
    }

    fun `test preferred focus for logged-out is login button`() {
        edt {
            val focus = panel.preferredFocus()
            val loginBtn = buttons(panel).firstOrNull { it.text == "Login with Kilo Code" }
            assertNotNull("login button not found", loginBtn)
            assertSame("preferred focus should be login button for logged-out", loginBtn, focus)
        }
    }

    fun `test dispose during login invalidates stale completion`() {
        rpc.fakeProfile = ProfileDto(email = "stale@test.com", name = "Stale")
        rpc.completeGate = CompletableDeferred()

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }

        // Dispose while login is in progress
        edt { panel.dispose() }
        flush()

        // Complete the gate — stale result should be ignored
        edt { rpc.completeGate!!.complete(Unit) }
        flush()

        edt {
            val t = text(panel)
            // After dispose, stale login should not update UI to logged-in state.
            // The panel is disposed and attempt counter incremented, so completion is ignored.
            assertFalse("stale login must not show logged-in state after dispose", t.contains("Stale"))
        }
    }

    fun `test closing Settings cancels a blocked managed login before late approval`() {
        val attemptID = "attempt-disposed-settings"
        rpc.fakeDeviceAuth = DeviceAuthDto(code = null, verificationUrl = "https://auth.kilo.ai/device", attemptID = attemptID)
        val polling = CompletableDeferred<String?>()
        val cancelled = CompletableDeferred<String?>()
        val approval = CompletableDeferred<Unit>()
        val settlement = CompletableDeferred<ProfileDto?>()
        val app = KiloAppService(coroutines.scope, object : KiloAppRpcApi by rpc {
            override suspend fun completeLogin(directory: String?, attemptID: String?): ProfileSyncDto =
                // The monolithic backend's blocking HTTP call does not unwind on UI cancellation.
                withContext(NonCancellable) {
                    polling.complete(attemptID)
                    approval.await()
                    val profile = if (cancelled.isCompleted && cancelled.await() == attemptID) null
                    else ProfileDto(email = "late@example.invalid", name = "Late approval")
                    settlement.complete(profile)
                    ProfileSyncDto(profile = profile)
                }

            override suspend fun cancelLogin(attemptID: String?): Boolean = cancelled.complete(attemptID)
        })
        val settings = CoroutineScope(SupervisorJob() + coroutines.dispatcher)
        val panel = edt { ProfileUi(null, KiloAppStatusDto.READY, settings, app, browse = {}) }
        try {
            edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
            assertTrue(coroutines.pumpUntil { polling.isCompleted })
            assertEquals(attemptID, runBlocking { polling.await() })

            // Hold queued work until disposal has also cancelled the Settings scope.
            val held = CountDownLatch(1)
            val resume = CountDownLatch(1)
            coroutines.scope.launch { held.countDown(); resume.await() }
            try {
                assertTrue(held.await(TEST_WAIT_MS, TimeUnit.MILLISECONDS))
                edt { panel.dispose(); settings.cancel() }
            } finally {
                resume.countDown()
            }
            flush()
            assertTrue("the exact cancellation must reach RPC before approval", cancelled.isCompleted)
            assertEquals(attemptID, runBlocking { cancelled.await() })

            approval.complete(Unit)
            flush()
            assertTrue("the pending callback received the late approval", settlement.isCompleted)
            assertNull(runBlocking { settlement.await() })
            assertNull(app.state.value.profile)
        } finally {
            approval.complete(Unit)
            settings.cancel()
        }
    }

    fun `test device auth without code hides code panel and step2 label`() {
        rpc.fakeProfile = ProfileDto(email = "alice@test.com", name = "Alice")
        rpc.completeGate = CompletableDeferred()
        // Set device auth response without a code
        rpc.fakeDeviceAuth = DeviceAuthDto(code = null, verificationUrl = "https://auth.kilo.ai/device")

        edt { buttons(panel).first { it.text == "Login with Kilo Code" }.doClick() }
        flushUntil { text(panel).contains("Sign in to Kilo Code") }

        edt {
            // Code panel should be hidden when no code is provided
            val codePanel = panelsByName(panel, "kilo.login.codePanel").firstOrNull()
            assertNotNull("Code panel should exist", codePanel)
            assertFalse("Code panel should be hidden when no code", codePanel!!.isVisible)
        }

        edt { rpc.completeGate!!.complete(Unit) }
        flush()
    }

    // -- helpers --

    private fun member() {
        val profile = ProfileDto(email = "member@example.test", organizations = listOf(ProfileOrganizationDto("org", "Work", "member")))
        rpc.fakeProfile = profile
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, profile = profile)
        edt { panel.update(app._state.value) }
    }

    private fun challenge(
        device: DeviceAuthDto = DeviceAuthDto(null, "https://example.test/approval", attemptID = "consent"),
    ): List<Notification> {
        val notes = mutableListOf<Notification>()
        ApplicationManager.getApplication().messageBus.connect(testRootDisposable).subscribe(Notifications.TOPIC, object : Notifications {
            override fun notify(notification: Notification) {
                if (notification.groupId != "Kilo Code") return
                assertTrue(SwingUtilities.isEventDispatchThread())
                notes += notification
            }
        })
        rpc.challenge = device
        rpc.organizationGate = CompletableDeferred()
        rpc.organizationResult = ProfileSyncDto(error = LoadErrorDto("organization", 409, "cancelled"))
        member()
        edt { combos(panel).single().selectedIndex = 1 }
        return notes
    }

    @RequiresEdt
    private fun cancel(prompt: Notification) {
        val action = prompt.actions.single()
        assertEquals(KiloBundle.message("session.action.cancel"), action.templateText)
        val context = SimpleDataContext.getSimpleContext(Notification.KEY, prompt)
        action.actionPerformed(TestActionEvent.createTestEvent(action, context))
    }

    private fun flushUntil(timeoutMs: Long = TEST_WAIT_MS, condition: () -> Boolean) {
        assertTrue("flushUntil timed out after ${timeoutMs}ms", coroutines.pumpUntil(timeoutMs) { edt(condition) })
    }

    private fun labelsByName(root: Container, name: String): List<JLabel> = buildList {
        for (comp in root.components) {
            if (comp is JLabel && comp.name == name) add(comp)
            if (comp is Container) addAll(labelsByName(comp, name))
        }
    }

    private fun fieldsByName(root: Container, name: String): List<JTextField> = buildList {
        for (comp in root.components) {
            if (comp is JTextField && comp.name == name) add(comp)
            if (comp is Container) addAll(fieldsByName(comp, name))
        }
    }

    private fun panelsByName(root: Container, name: String): List<JPanel> = buildList {
        for (comp in root.components) {
            if (comp is JPanel && comp.name == name) add(comp)
            if (comp is Container) addAll(panelsByName(comp, name))
        }
    }

    private fun components(root: Container): List<java.awt.Component> = buildList {
        fun visit(component: java.awt.Component) {
            add(component)
            if (component is Container) component.components.forEach(::visit)
        }
        visit(root)
    }

    private fun componentsByName(root: Container, name: String): List<JComponent> = buildList {
        for (comp in root.components) {
            if (comp is JComponent && comp.name == name) add(comp)
            if (comp is Container) addAll(componentsByName(comp, name))
        }
    }

    private fun panels(root: Container): List<JPanel> = buildList {
        if (root is JPanel) add(root)
        for (comp in root.components) {
            if (comp is Container) addAll(panels(comp))
        }
    }

    private fun <T> edt(block: () -> T): T = edtWait(block)

    private fun flush() = coroutines.drain()

    private fun visible(comp: Component): Boolean =
        comp.isVisible && (comp.parent?.let(::visible) ?: true)

    private fun buttons(root: Container): List<AbstractButton> = buildList {
        for (comp in root.components) {
            if (!comp.isVisible) continue
            if (comp is AbstractButton) add(comp)
            if (comp is Container) addAll(buttons(comp))
        }
    }

    private fun combos(root: Container): List<JComboBox<*>> = buildList {
        for (comp in root.components) {
            if (!comp.isVisible) continue
            if (comp is JComboBox<*>) add(comp)
            if (comp is Container) addAll(combos(comp))
        }
    }

    private fun labels(root: Container): List<JLabel> = buildList {
        for (comp in root.components) {
            if (!comp.isVisible) continue
            if (comp is JLabel) add(comp)
            if (comp is Container) addAll(labels(comp))
        }
    }

    private fun layout(root: Container) {
        root.doLayout()
        for (comp in root.components) {
            if (comp is Container) layout(comp)
        }
    }

    private fun paint(component: JComponent): BufferedImage {
        val image = BufferedImage(100, 6, BufferedImage.TYPE_INT_ARGB)
        component.setSize(image.width, image.height)
        val g = image.createGraphics()
        try {
            component.paint(g)
        } finally {
            g.dispose()
        }
        return image
    }

    private fun color(image: BufferedImage, x: Int): Int =
        image.getRGB(x, image.height / 2)

    private fun editorPanes(root: Container): List<JEditorPane> = buildList {
        for (comp in root.components) {
            if (!comp.isVisible) continue
            if (comp is JEditorPane) add(comp)
            if (comp is Container) addAll(editorPanes(comp))
        }
    }

    private fun settingsTop(root: Container): SettingsTop {
        fun visit(container: Container): SettingsTop? {
            for (comp in container.components) {
                if (comp is SettingsTop) return comp
                if (comp is Container) visit(comp)?.let { return it }
            }
            return null
        }
        return requireNotNull(visit(root))
    }

    private fun text(root: Container): String {
        val acc = mutableListOf<String>()
        collectText(root, acc)
        return acc.joinToString("\n")
    }

    private fun collectText(root: Container, acc: MutableList<String>) {
        for (comp in root.components) {
            if (!comp.isVisible) continue
            when (comp) {
                is AbstractButton -> comp.text?.let { acc.add(it) }
                is JEditorPane -> comp.text?.let { acc.add(it) }
                is JLabel -> comp.text?.let { acc.add(it) }
                is javax.swing.text.JTextComponent -> comp.text?.let { acc.add(it) }
                is SimpleColoredComponent -> {
                    val t = comp.toString()
                    if (t.isNotEmpty()) acc.add(t)
                }
            }
            if (comp is Container) collectText(comp, acc)
        }
    }

    private class TrackingRepaintManager(private val watched: JComponent) : RepaintManager() {
        var dirty = 0
        var invalid = 0

        override fun addDirtyRegion(c: JComponent, x: Int, y: Int, w: Int, h: Int) {
            if (c === watched) dirty++
            super.addDirtyRegion(c, x, y, w, h)
        }

        override fun addInvalidComponent(invalidComponent: JComponent) {
            if (invalidComponent === watched) invalid++
            super.addInvalidComponent(invalidComponent)
        }
    }
}
