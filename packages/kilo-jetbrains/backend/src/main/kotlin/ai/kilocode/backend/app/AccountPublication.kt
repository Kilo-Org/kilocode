package ai.kilocode.backend.app

import kotlinx.coroutines.CompletableDeferred

/** Account publication order, accessed only while holding the app service's load lock. */
internal class AccountPublication {
    enum class Phase { UNKNOWN, SIGNED_IN, SIGNED_OUT, SIGNING_OUT }

    data class Login(val order: Long, val removals: Long)
    class SignOut(val order: Long, val settled: CompletableDeferred<Unit> = CompletableDeferred())

    var revision = 0L
        private set
    private var order = 0L
    private var committed = 0L
    private var removed = 0L
    private var removals = 0L
    var signOutEpoch = 0L
        private set
    private var resetAt = 0L
    private var confirmed = Phase.UNKNOWN
    val phase: Phase get() = if (signOut != null) Phase.SIGNING_OUT else confirmed
    private var version: CliAccountVersion? = null
    var signOut: SignOut? = null
        private set

    fun startLogin() = Login(++order, removals)

    fun accepts(login: Login): Boolean = login.order > resetAt

    fun beginSignOut(): SignOut = SignOut(++order).also {
        signOut = it
        signOutEpoch++
        revision++
    }

    fun finishSignOut(request: SignOut, gone: Boolean, observed: CliAccountVersion?, removalApplied: Boolean = gone) {
        if (signOut !== request) return
        if (removalApplied) {
            removed = request.order
            removals++
        }
        if (gone) {
            confirmed = Phase.SIGNED_OUT
            version = observed
        }
        signOut = null
        signOutEpoch++
        revision++
        request.settled.complete(Unit)
    }

    fun canPublish(captured: Long): Boolean = captured == revision && phase != Phase.SIGNING_OUT

    fun needsReconciliation(login: Login): Boolean = login.order < removed

    fun removalSince(login: Login): Boolean = login.removals != removals

    fun ownsLogin(login: Login): Boolean = accepts(login) && login.order >= committed

    fun mayReportLoginFailure(login: Login): Boolean =
        ownsLogin(login) && !needsReconciliation(login)

    fun mayRecoverClaim(login: Login): Boolean =
        login.order == committed && mayReportLoginFailure(login) && phase == Phase.SIGNED_IN

    fun claim(login: Login, exactOutcome: Boolean = false): Long? {
        if (signOut != null || !ownsLogin(login)) return null
        if (needsReconciliation(login) && !exactOutcome) return null
        committed = login.order
        confirmed = Phase.SIGNED_IN
        return ++revision
    }

    fun observeProfile(signedIn: Boolean, definitivelySignedOut: Boolean) {
        val next = when {
            signedIn -> Phase.SIGNED_IN
            definitivelySignedOut -> Phase.SIGNED_OUT
            else -> return
        }
        if (next != confirmed) {
            confirmed = next
            if ((next == Phase.SIGNED_IN) != (version is CliAccountVersion.Active)) version = null
            revision++
        }
    }

    fun observeVersion(observed: CliAccountVersion?) {
        if (observed == null || observed == version) return
        version = observed
        revision++
    }

    fun matchesProfile(observed: CliAccountVersion.Active?): Boolean = observed == null || observed == version

    fun reset() {
        resetAt = ++order
        confirmed = Phase.UNKNOWN
        version = null
        val pending = signOut
        signOut = null
        revision++
        pending?.settled?.complete(Unit)
    }
}

/** CLI-supplied equality token only. Null in the host means unknown, not a matching version. */
internal sealed interface CliAccountVersion {
    data class Active(val value: String) : CliAccountVersion
    data object SignedOut : CliAccountVersion
}
