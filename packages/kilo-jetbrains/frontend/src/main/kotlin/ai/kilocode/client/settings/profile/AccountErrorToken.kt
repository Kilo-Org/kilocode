package ai.kilocode.client.settings.profile

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.rpc.dto.LoadErrorDto

/**
 * Telemetry token for an account step that reported a load error instead of throwing: the
 * resource it failed on, plus the HTTP status when the backend reports one.
 */
internal fun accountErrorToken(error: LoadErrorDto): String =
    error.status?.let { "${error.resource}Http$it" } ?: error.resource

private val CODE = Regex("[A-Za-z0-9_.:-]+")
private val reasons = mapOf(
    "already_signed_in" to "profile.switch.signedIn",
    "account_busy" to "profile.switch.busy",
    "pending" to "profile.switch.busy",
    "account_mismatch" to "profile.reconnect.mismatch",
    "browser_unavailable" to "profile.switch.browserUnavailable",
    "cancelled" to "profile.switch.cancelled",
    "denied" to "profile.switch.denied",
    "expired" to "profile.switch.expired",
    "inactive" to "profile.switch.inactive",
    "invalid_request" to "profile.switch.invalid",
    "revocation_pending" to "profile.switch.revocationPending",
    "store_inconsistent" to "profile.switch.storeInconsistent",
    "store_prerequisite_absent" to "profile.switch.storeMissing",
    "store_unavailable" to "profile.switch.storeUnavailable",
    "unavailable" to "profile.switch.unavailable",
    "sign_in_in_progress" to "profile.switch.signingIn",
    "not_available_in_this_mode" to "profile.switch.unsupported",
    "organization_access_blocked" to "policy.unauthorized",
    "rate_limited" to "profile.switch.rateLimited",
    "reconnect_required" to "profile.switch.reconnect",
)

/** Core supplies either an account reason or a user-facing organization refusal. */
internal fun organizationRefusal(reason: String): String {
    reasons[reason]?.let { return KiloBundle.message(it) }
    val unsafe = reason.any { it == '<' || it == '>' || it.isISOControl() }
    return reason.takeUnless { it.isBlank() || CODE.matches(it) || unsafe }
        ?: KiloBundle.message("profile.switch.failed")
}
