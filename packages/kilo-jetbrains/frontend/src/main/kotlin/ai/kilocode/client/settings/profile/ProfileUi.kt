package ai.kilocode.client.settings.profile

import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.settings.base.SettingsBannerKind
import ai.kilocode.client.settings.base.SettingsTop
import ai.kilocode.client.telemetry.Telemetry
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.util.UiTimerSource
import ai.kilocode.client.util.UiTimers
import ai.kilocode.log.KiloLog
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.ManagedAccountStateDto
import ai.kilocode.rpc.dto.ManagedAccountWire
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.ProfileStatusDto
import com.intellij.ide.BrowserUtil
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.application.asContextElement
import com.intellij.openapi.components.service
import com.intellij.openapi.ui.Messages
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.JBUI
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.awt.BorderLayout
import java.awt.CardLayout
import javax.swing.JComponent
import javax.swing.JPanel

internal const val DASHBOARD_URL = "https://app.kilo.ai/profile"
internal const val TOP_UP_URL = "https://app.kilo.ai/credits"
internal const val PASS_URL = "https://kilo.ai/pricing/kilo-pass"

internal val edt = Dispatchers.EDT + ModalityState.any().asContextElement()

private enum class Card { LOGGED_OUT, LOGGED_IN }

/**
 * Retained top-level profile UI component.
 *
 * Builds [LoggedOutProfileUi] and [LoggedInProfileUi] once and switches between them
 * using a [CardLayout] — no [removeAll] or panel rebuilds on state changes.
 */
internal class ProfileUi(
    profile: ProfileDto?,
    status: KiloAppStatusDto,
    private val cs: CoroutineScope,
    private val app: KiloAppService = service(),
    private val browse: (String) -> Unit = { BrowserUtil.browse(it) },
    private val confirm: (String?) -> Boolean = ::confirmReconnect,
    private val timers: UiTimerSource = UiTimers,
) : JPanel(BorderLayout()) {

    private companion object {
        private val LOG = KiloLog.create(ProfileUi::class.java)
    }

    private val cards = JPanel(CardLayout())
    private val top = SettingsTop()
    private val cardLayout = cards.layout as CardLayout

    private val out = LoggedOutProfileUi(
        login = { start(reconnect = false) },
        reconnect = { start(reconnect = true) },
        retry = { app.retryAsync() },
        cancel = ::cancel,
        browse = browse,
        refresh = ::refreshProfile,
        timers = timers,
    )
    private val account = LoggedInProfileUi(
        dashboard = {
            telemetry("Dashboard Opened", mapOf("surface" to "settings"))
            browse(DASHBOARD_URL)
        },
        topUp = {
            telemetry("Credits Opened", mapOf("surface" to "settings"))
            browse(TOP_UP_URL)
        },
        pass = {
            telemetry("Kilo Pass Opened", mapOf("surface" to "settings"))
            browse(PASS_URL)
        },
        logout = ::logout,
        organization = ::organization,
        refresh = ::refreshProfile,
    )

    private var prof = profile
    private var status = status
    private var login: LoginState = LoginState.Idle
    private var attempt = 0

    /** Managed-mode account state from the CLI; null when it keeps the legacy credential store. */
    private var managed: ManagedAccountStateDto? = null

    /** The host-derived eligibility for the guided action (never for an active account). */
    private var eligible = false

    /** A failed reconnect's reason, kept on the signed-in card without replacing the account. */
    private var notice: String? = null

    /** Whether an account step reported that its follow-up account read did not complete. */
    private var unavailable = false

    /**
     * The account the notice was raised against. A read that completes and brings a different
     * account clears the notice; a reload that republishes the held account changed nothing.
     */
    private var held: ProfileDto? = null
    private var shown: Card? = null

    init {
        border = JBUI.Borders.empty(UiStyle.Gap.pad(), UiStyle.Gap.xl(), UiStyle.Gap.xl(), UiStyle.Gap.xl())
        cards.add(out, Card.LOGGED_OUT.name)
        cards.add(account, Card.LOGGED_IN.name)
        add(top, BorderLayout.NORTH)
        add(cards, BorderLayout.CENTER)
        sync()
    }

    @RequiresEdt
    fun preferredFocus(): JComponent = when (targetCard()) {
        Card.LOGGED_IN -> account.preferredFocus()
        Card.LOGGED_OUT -> out.preferredFocus()
    }

    /**
     * Update from a full app state snapshot.
     *
     * A null profile is treated as transient (keep the logged-in card without updating account
     * content) when [KiloAppStateDto.progress]`.profile` is [ProfileStatusDto.PENDING], meaning a
     * switch or initial load is still in flight. Otherwise a null clears the profile and shows the
     * logged-out card, except while the account notice is up — see below.
     *
     * An emission that carries a different account than the one the notice was raised against proves
     * a read completed, so it ends the notice. A reload that republishes the held account changed
     * nothing: its own read did not produce a new account, so the notice stays.
     *
     * A routine refresh may publish a null profile without a definitive signed-out answer. While
     * the notice is up, only an authoritative sign-out or a completed retry drops the held account.
     */
    @RequiresEdt
    fun update(state: KiloAppStateDto) {
        checkEdt()
        this.status = state.status
        this.managed = state.managedAccount
        this.eligible = state.managedReconnectEligible
        val fresh = state.profile
        when {
            fresh?.requiresSelection == true ->
                top.showBanner(KiloBundle.message("policy.select"), emptyList(), SettingsBannerKind.INFO)
            fresh != null && !fresh.hasPersonalAccount && state.policy.status == "active" ->
                top.showBanner(KiloBundle.message("policy.organization"), emptyList(), SettingsBannerKind.INFO)
            else -> top.restriction(state.policy, null)
        }
        if (state.profileSignedOut) clearUnavailable()
        if (fresh != null && prof != null && fresh != prof) notice = null
        if (fresh != null && unavailable && fresh != held) clearUnavailable()
        val transient = fresh == null && state.progress?.profile == ProfileStatusDto.PENDING
        val keep = unavailable && fresh == null && !transient
        when {
            fresh != null -> prof = fresh
            transient -> { /* keep existing prof and account UI untouched */ }
            keep -> { /* the notice owns the account until its own retry answers */ }
            else -> prof = null
        }
        sync(skipAccount = transient || keep)
    }

    /**
     * Convenience overload for callers that already hold separate profile/status values
     * (login flow, direct tests). Null profile clears [prof] only when there is no existing
     * profile; otherwise keeps the logged-in card visible without updating account content.
     * Callers that pass null always provide a state fallback (`profile ?: state.profile`),
     * so this branch is not reachable in production — it exists for transient-null tests.
     */
    @RequiresEdt
    fun update(profile: ProfileDto?, status: KiloAppStatusDto) {
        checkEdt()
        this.status = status
        val transient = profile == null && prof != null
        if (profile != null) {
            prof = profile
            login = LoginState.Idle
        } else if (!transient) {
            prof = null
        }
        sync(skipAccount = transient)
    }

    @RequiresEdt
    private fun sync(skipAccount: Boolean = false) {
        checkEdt()
        val target = targetCard()
        // Availability is host-derived: managed mode, no active account, and legacy metadata
        // present. An active or pending managed account is never offered a replacing flow.
        out.setReconnect(eligible)
        if (target == Card.LOGGED_OUT) {
            out.update(status, login)
        } else if (!skipAccount) {
            prof?.let {
                account.update(it)
                account.setNotice(notice ?: if (unavailable) accountUnavailable() else null)
            }
        }
        if (shown != target) {
            cardLayout.show(cards, target.name)
            shown = target
            revalidate()
            repaint()
        }
    }

    private fun targetCard(): Card {
        val s = status
        val p = prof
        // When loading/connecting and already showing the logged-in card, stay on it to
        // avoid focus loss during reconnects, initial loads, and org switches.
        val transientLoad = s == KiloAppStatusDto.DOWNLOADING || s == KiloAppStatusDto.CONNECTING || s == KiloAppStatusDto.LOADING || s == KiloAppStatusDto.MIGRATION_REQUIRED
        if (transientLoad && shown == Card.LOGGED_IN) return Card.LOGGED_IN
        // An account step owns the card even for a signed-in account, so a reconnect's device code
        // and its Cancel action are reachable instead of being hidden behind the account card.
        val stepping = login is LoginState.Initiating || login is LoginState.Pending
        return when {
            s == KiloAppStatusDto.DISCONNECTED || transientLoad -> Card.LOGGED_OUT
            s == KiloAppStatusDto.ERROR -> Card.LOGGED_OUT
            stepping -> Card.LOGGED_OUT
            p == null -> Card.LOGGED_OUT
            else -> Card.LOGGED_IN
        }
    }

    @RequiresEdt
    private fun applyState() {
        checkEdt()
        update(app.state.value)
    }

    /**
     * Invalidate any pending login flows and dispose the logged-out UI timer.
     * Called from [ai.kilocode.client.settings.profile.UserProfileConfigurable.disposeUIResources].
     */
    @RequiresEdt
    fun dispose() {
        val attemptID = when (val current = login) {
            is LoginState.Pending -> current.auth.attemptID
            else -> null
        }
        attempt++
        out.dispose()
        attemptID?.let(app::cancelLoginAsync)
    }

    private fun checkEdt() {
        check(ApplicationManager.getApplication().isDispatchThread) {
            "ProfileUi updates must run on EDT"
        }
    }

    private fun start(reconnect: Boolean) {
        val id = ++attempt
        val reconnecting = reconnect
        login = LoginState.Initiating
        telemetry(if (reconnecting) "Account Reconnect Clicked" else "Account Connect Clicked", mapOf("surface" to "settings"))
        sync()
        cs.launch {
            var attemptID: String? = null
            try {
                val next = app.startLogin(reconnect = reconnect)
                if (reconnect && next.attemptID.isNullOrBlank()) {
                    throw ManagedAccountWire.terminal("not_available_in_this_mode")
                }
                attemptID = next.attemptID
                val current = withContext(edt) {
                    if (id != attempt) return@withContext false
                    login = LoginState.Pending(next, timers.now())
                    sync()
                    browse(next.verificationUrl)
                    true
                }
                if (!current) {
                    // The authorize finished after cancel/supersede: the returned attempt is not
                    // ours to show or complete, so end exactly that attempt.
                    next.attemptID?.let { runCatching { app.cancelLogin(it) } }
                    return@launch
                }
                var result = app.completeLogin(attemptID = next.attemptID)
                if (result.confirmationRequired) {
                    // The CLI verified this account but has not published it: only an explicit
                    // approval of exactly this attempt may activate it. Declining ends the attempt
                    // and leaves whatever account the user already had.
                    val approved = withContext(edt) {
                        if (id != attempt) return@withContext false
                        confirm(result.accountName ?: result.accountEmail)
                    }
                    if (!approved) {
                        cancelAttempt(next.attemptID)
                        withContext(edt) {
                            if (id != attempt) return@withContext
                            login = LoginState.Idle
                            sync()
                        }
                        return@launch
                    }
                    // Cancel/supersede may have landed while the prompt was open: never send a
                    // confirm for an attempt the UI no longer owns.
                    val stillCurrent = withContext(edt) { id == attempt }
                    if (!stillCurrent) {
                        cancelAttempt(next.attemptID)
                        return@launch
                    }
                    result = app.confirmLogin(next.attemptID)
                }
                withContext(edt) {
                    if (id != attempt) return@withContext
                    login = LoginState.Idle
                    val state = app.state.value
                    val error = result.error
                    when {
                        result.superseded -> applyState()
                        error != null -> {
                            telemetry("Account Connect Failed", mapOf("stage" to "profile", "errorClass" to accountErrorToken(error)))
                            LOG.warn("account profile read failed resource=${error.resource} status=${error.status}")
                            showUnavailable(state.profile, state.status)
                        }
                        else -> {
                            telemetry("Account Connect Success", mapOf("surface" to "settings", "hasOrganizations" to ((result.profile?.organizations?.isNotEmpty()) == true).toString()))
                            clearUnavailable()
                            applyState()
                        }
                    }
                }
            } catch (e: CancellationException) {
                cancelAttempt(attemptID)
                throw e
            } catch (e: Exception) {
                // Any give-up after authorize ends the exact server attempt, never leaving it
                // pending. The cleanup is bounded and cannot replace the original failure.
                cancelAttempt(attemptID)
                telemetry("Account Connect Failed", mapOf("stage" to "complete", "errorClass" to e::class.java.name))
                val cancelled = ManagedAccountWire.terminalOf(e.message)?.reason == "cancelled"
                val message = compactLoginError(e)
                withContext(edt) {
                    if (id != attempt) return@withContext
                    when {
                        // A cancelled attempt published nothing: the account state is untouched.
                        cancelled -> login = LoginState.Idle
                        // Never replace a signed-in account from a failed reconnect; report it on
                        // that account's card and keep the account itself.
                        prof != null -> {
                            login = LoginState.Idle
                            notice = message
                        }
                        else -> login = LoginState.Error(message, reconnect = reconnect)
                    }
                    sync()
                }
            }
        }
    }

    /** Best-effort exact cancellation that survives this coroutine's own cancellation. */
    private suspend fun cancelAttempt(attemptID: String?) {
        if (attemptID == null) return
        withContext(NonCancellable) { runCatching { app.cancelLogin(attemptID) } }
    }

    private fun cancel() {
        val attemptID = when (val current = login) {
            is LoginState.Pending -> current.auth.attemptID
            else -> null
        }
        attempt++
        login = LoginState.Idle
        telemetry("Account Connect Failed", mapOf("stage" to "cancel", "errorClass" to "cancelled"))
        sync()
        attemptID?.let(app::cancelLoginAsync)
    }

    private fun logout() {
        telemetry("Account Logout Clicked", mapOf("surface" to "settings"))
        cs.launch {
            try {
                val ok = app.logout()
                if (!ok) return@launch
                telemetry("Account Logout Success", mapOf("surface" to "settings"))
                withContext(edt) {
                    login = LoginState.Idle
                    // Only the backend snapshot decides whether sign-out removed the active account.
                    applyState()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                withContext(edt) {
                    applyState()
                }
            }
        }
    }

    private fun organization(org: String?) {
        cs.launch {
            try {
                val result = app.setOrganization(org)
                if (result.superseded) return@launch
                if (result.error != null) {
                    val state = app.state.value
                    // A refused switch (the CLI names the organization resource) never happened,
                    // so show its exact reason; any other error means the switch finished and
                    // only the follow-up read failed.
                    val refusal = result.error?.takeIf { it.resource == "organization" }?.detail
                    withContext(edt) {
                        if (refusal != null) {
                            notice = refusal
                            applyState()
                        } else {
                            // The switch itself finished, so the previous account stays: re-applying it
                            // reverts the combo, and the notice keeps Refresh within reach.
                            showUnavailable(state.profile, state.status)
                        }
                    }
                    return@launch
                }
                telemetry("Organization Switched", mapOf("target" to if (org == null) "personal" else "organization"))
                withContext(edt) {
                    clearUnavailable()
                    applyState()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                withContext(edt) {
                    applyState()
                }
            }
        }
    }

    /**
     * Report an account step whose follow-up profile read did not complete.
     *
     * A known account keeps its card and gains the notice that offers Refresh; without one the
     * logged-out card shows the same text and offers Refresh itself.
     */
    @RequiresEdt
    private fun showUnavailable(fallback: ProfileDto?, appStatus: KiloAppStatusDto) {
        unavailable = true
        notice = null
        val known = prof ?: fallback
        held = known
        if (known == null) {
            login = LoginState.Error(accountUnavailable(), LoginState.Retry.PROFILE)
            sync()
            return
        }
        update(known, appStatus)
        account.setNotice(accountUnavailable())
    }

    /**
     * Clear the notice an account step left behind, now that a read completed. Only a completed
     * read clears it: an unrelated state emission keeps the notice in place, and so does a reload
     * that republishes the account the notice was raised against.
     */
    @RequiresEdt
    private fun clearUnavailable() {
        unavailable = false
        held = null
        notice = null
        val current = login
        if (current is LoginState.Error && current.retry == LoginState.Retry.PROFILE) login = LoginState.Idle
        account.setNotice(null)
    }

    private fun accountUnavailable(): String = KiloBundle.message("profile.notice.accountUnavailable")

    /**
     * Re-read the profile from the notice's Refresh action.
     *
     * The notice's retry reports its outcome, so a read that cannot complete keeps the account and
     * the notice, while a plain refresh keeps its tolerant behaviour.
     */
    private fun refreshProfile() {
        cs.launch {
            try {
                // `unavailable` is written only on the EDT, while this coroutine runs on
                // Dispatchers.Default. Read it on the EDT so the retry reliably takes the strict read.
                val strict = withContext(edt) { unavailable }
                val successful = if (strict) {
                    val result = app.refreshAccount()
                    result.error == null && !result.superseded
                } else {
                    app.refreshProfile()
                    false
                }
                withContext(edt) {
                    if (successful) clearUnavailable()
                    applyState()
                    account.setRefreshing(false)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                withContext(edt) {
                    applyState()
                    account.setRefreshing(false)
                }
            }
        }
    }

    private fun telemetry(event: String, props: Map<String, String>) {
        Telemetry.send(event, props)
    }
}

private val HTML_MARKERS = listOf("<!doctype html", "<html", "<head", "<body")
private val HTTP_STATUS_RE = Regex("""(?:^|\s)([45]\d{2})(?:\s|$)""")

/** Explicit approval of the account a managed attempt verified; runs on the EDT. */
private fun confirmReconnect(account: String?): Boolean =
    Messages.showYesNoDialog(
        KiloBundle.message("profile.reconnect.confirm", account ?: KiloBundle.message("profile.action.reconnect")),
        KiloBundle.message("profile.action.reconnect"),
        Messages.getQuestionIcon(),
    ) == Messages.YES

internal fun compactLoginError(e: Exception): String {
    ManagedAccountWire.rateLimitedSeconds(e.message)?.let {
        return KiloBundle.message("profile.login.rateLimited", it)
    }
    ManagedAccountWire.terminalOf(e.message)?.let { terminal ->
        return when (terminal.reason) {
            "account_mismatch" -> KiloBundle.message("profile.reconnect.mismatch")
            "cancelled" -> KiloBundle.message("profile.reconnect.cancelled")
            "not_available_in_this_mode" -> KiloBundle.message("profile.reconnect.unavailable")
            "rate_limited" -> KiloBundle.message("profile.login.rateLimited", terminal.retryAfterSeconds ?: 60)
            else -> KiloBundle.message("profile.login.failed")
        }
    }
    val msg = e.message?.trim() ?: return KiloBundle.message("profile.login.failed")
    val lower = msg.lowercase()
    if (HTML_MARKERS.any { lower.contains(it) }) {
        val status = HTTP_STATUS_RE.find(msg)?.groupValues?.getOrNull(1)
        return if (status != null) "${KiloBundle.message("profile.login.failed")} ($status)"
        else KiloBundle.message("profile.login.failed")
    }
    val norm = msg.replace(Regex("\\s+"), " ")
    val summary = norm.take(180)
    return if (summary.isNotBlank()) summary else KiloBundle.message("profile.login.failed")
}
