package ai.kilocode.client.session.controller

import ai.kilocode.client.session.model.SessionModel
import ai.kilocode.client.session.model.SessionModelEvent
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.ProfileDto

/**
 * Lifecycle events fired by [SessionController] on the EDT.
 *
 * These cover app/workspace state changes and view switching — things
 * outside the [SessionModel] domain. For model mutations (messages,
 * parts, state), listen to [SessionModelEvent] on [SessionModel] directly.
 */
sealed class SessionControllerEvent {

    // App + workspace lifecycle (every state transition)
    data object AppChanged : SessionControllerEvent()
    data object WorkspaceChanged : SessionControllerEvent()

    // Workspace ready (pickers populated)
    data object WorkspaceReady : SessionControllerEvent()

    // Recent sessions for the empty view were (re)loaded, including a load that failed and left an
    // empty snapshot. Lets the already-visible empty panel refresh in place after a CLI reconnect.
    data object RecentsChanged : SessionControllerEvent()

    sealed class ViewChanged : SessionControllerEvent() {
        data object ShowProgress : ViewChanged() {
            override fun toString() = "ViewChanged progress"
        }

        data object ShowEmpty : ViewChanged() {
            override fun toString() = "ViewChanged empty"
        }

        data object ShowSession : ViewChanged() {
            override fun toString() = "ViewChanged session"
        }
    }

    data class AccountOverlaySnapshot(
        val status: KiloAppStatusDto,
        val profile: ProfileDto?,
        val transient: Boolean = false,
        val switching: Boolean = false,
        val targetOrgId: String? = null,
    )

    sealed class AccountOverlayChanged : SessionControllerEvent() {
        data class Show(val account: AccountOverlaySnapshot) : AccountOverlayChanged() {
            override fun toString() = "AccountOverlayChanged show loggedIn=${account.profile != null}"
        }

        data object Hide : AccountOverlayChanged() {
            override fun toString() = "AccountOverlayChanged hide"
        }
    }

    sealed class ConnectionChanged : SessionControllerEvent() {
        data object Hide : ConnectionChanged() {
            override fun toString() = "ConnectionChanged hide"
        }

        data object ShowConnecting : ConnectionChanged() {
            override fun toString() = "ConnectionChanged connecting"
        }

        data class ShowDownloading(val percent: Int, val version: String? = null, val platform: String? = null) : ConnectionChanged() {
            override fun toString() = "ConnectionChanged downloading $percent"
        }

        /** [restore] offers the steps for going back to Kilo v1 (the machine moved to Kilo v2). */
        data class ShowError(
            val summary: String,
            val detail: String?,
            val source: String = "app",
            val restore: Boolean = false,
        ) : ConnectionChanged() {
            override fun toString() = "ConnectionChanged error $source"
        }

        data class ShowWarning(val summary: String, val detail: String?) : ConnectionChanged() {
            override fun toString() = "ConnectionChanged warning"
        }
    }
}

/**
 * Listener for [SessionControllerEvent]s fired by [SessionController].
 * All callbacks are guaranteed to run on the EDT.
 */
fun interface SessionControllerListener {
    fun onEvent(event: SessionControllerEvent)
}
