package ai.kilocode.client.session.ui.selection

import com.intellij.openapi.actionSystem.DataKey
import com.intellij.util.concurrency.annotations.RequiresEdt
import java.awt.Point

/** The Markdown link destination under a right-click inside a session transcript. */
internal val LINK_ADDRESS: DataKey<String> = DataKey.create("kilo.session.link.address")

/**
 * Implemented by components that can resolve a rendered hyperlink under a local point. The session
 * context menu publishes the result as [LINK_ADDRESS] so the popup's copy action can reach it.
 */
internal interface SessionLinkTarget {
    @RequiresEdt
    fun linkAt(point: Point): String?

    /** Suppress link activation for the mouse gesture that opened the popup. */
    @RequiresEdt
    fun popupTriggered()
}
