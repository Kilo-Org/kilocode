package ai.kilocode.rpc.dto

/**
 * Capability and typed results shared by the host and a managed (`KILO_CLI_TOKEN_ISSUER=uts`) CLI.
 *
 * The host advertises [CAPABILITY_ENV] in the launcher environment; an older CLI ignores it. The
 * rate-limited result travels as an exception message because the account step fails the RPC call:
 * the frontend turns it into the localised retry message instead of showing a raw status.
 */
object ManagedAccountWire {
    const val CAPABILITY_ENV = "KILO_CLI_MANAGED_ACCOUNT_WIRE"

    private const val RATE_LIMITED = "kilo_rate_limited:"
    private val RATE_LIMITED_SECONDS = Regex("^kilo_rate_limited:(\\d{1,4})$")

    private const val TERMINAL = "kilo_account_reason:"
    private val TERMINAL_REASON = Regex("^kilo_account_reason:([a-z_]{1,40})(?::(\\d{1,4}))?$")

    /** One wire-level account terminal state, carried in an exception message across the RPC. */
    data class Terminal(val reason: String, val retryAfterSeconds: Int? = null)

    fun rateLimited(seconds: Int): IllegalStateException = IllegalStateException(RATE_LIMITED + seconds)

    fun rateLimitedSeconds(message: String?): Int? =
        RATE_LIMITED_SECONDS.find(message?.trim().orEmpty())?.groupValues?.get(1)?.toIntOrNull()

    fun terminal(reason: String, retryAfterSeconds: Int? = null): IllegalStateException =
        IllegalStateException(TERMINAL + reason + (retryAfterSeconds?.let { ":$it" } ?: ""))

    fun terminalOf(message: String?): Terminal? {
        val match = TERMINAL_REASON.find(message?.trim().orEmpty()) ?: return null
        return Terminal(match.groupValues[1], match.groupValues[2].toIntOrNull())
    }
}
