package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.SpinnerIcon
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.active.ActiveBadge
import ai.kilocode.rpc.dto.HostedWorkspaceStatusDto

/** Cloud compute status labels for tooltips, and badges for the editor and tree startup. */
internal enum class HostedWorkspaceStatus(private val value: String, private val style: UiStyle.Badge.Style) {
    LOADING("loading", UiStyle.Badge.Secondary),
    // The Marketplace Agents chip is the canonical Kilo green; Cloud Active reuses it verbatim.
    ACTIVE("active", UiStyle.Badge.typeAgent(true)),
    SETTING_UP("settingUp", UiStyle.Badge.Secondary),
    SLEEPING("sleeping", UiStyle.Badge.Secondary),
    STARTING("starting", UiStyle.Badge.Secondary),
    FAILED("failed", UiStyle.Badge.ActivityError),
    STOPPING("stopping", UiStyle.Badge.Secondary),
    STOPPED("stopped", UiStyle.Badge.Secondary),
    DELETING("deleting", UiStyle.Badge.Secondary),
    UNAVAILABLE("unavailable", UiStyle.Badge.ActivityError),
    UNKNOWN("unknown", UiStyle.Badge.Secondary),
    ;

    fun label(): String = KiloBundle.message("hosted.workspace.status.$value")

    fun badge(): ActiveBadge = ActiveBadge(
        text = label(),
        style = style,
        id = "cloud-compute",
        icon = SpinnerIcon.icon.takeIf { busy },
    )

    val starting: Boolean get() = this == STARTING || this == SETTING_UP

    val busy: Boolean get() = starting || this == STOPPING || this == DELETING

    companion object {
        fun of(status: HostedWorkspaceStatusDto?): HostedWorkspaceStatus {
            if (status?.deletionState == "deleting" ||
                (status?.deletion?.started == true && status?.deletion?.completed != true)
            ) {
                return DELETING
            }
            if (status?.deletionState == "deleted") return UNAVAILABLE
            return when (status?.computeStatus) {
                null -> LOADING
                "active", "running" -> ACTIVE
                "setting_up" -> SETTING_UP
                "sleeping" -> SLEEPING
                "starting" -> STARTING
                "failed" -> FAILED
                "stopping" -> STOPPING
                "stopped" -> STOPPED
                "error", "unreachable", "unavailable" -> UNAVAILABLE
                else -> UNKNOWN
            }
        }
    }
}
