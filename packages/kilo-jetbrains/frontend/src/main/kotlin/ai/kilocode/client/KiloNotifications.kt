package ai.kilocode.client

import ai.kilocode.client.plugin.KiloBundle
import com.intellij.notification.Notification
import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.project.Project
import com.intellij.openapi.project.ProjectManager

object KiloNotifications {
    private const val GROUP = "Kilo Code"

    fun error(title: String, content: String? = null) {
        val project = ProjectManager.getInstance().openProjects.firstOrNull { !it.isDefault }
        error(project, title, content)
    }

    fun error(project: Project?, title: String, content: String? = null) {
        build(title, content, NotificationType.ERROR).notify(project)
    }

    /** Error notification with a single expiring action (e.g. a retry). */
    fun error(project: Project?, title: String, content: String?, actionLabel: String, action: () -> Unit) {
        error(project, title, content, listOf(actionLabel to action))
    }

    /** Error notification with one or more expiring actions (e.g. retry, copy path, reveal). */
    fun error(project: Project?, title: String, content: String?, actions: List<Pair<String, () -> Unit>>) {
        val notification = build(title, content, NotificationType.ERROR)
        actions.forEach { (label, action) -> notification.addAction(NotificationAction.createSimpleExpiring(label) { action() }) }
        notification.notify(project)
    }

    fun warning(project: Project?, title: String, content: String? = null): Notification =
        build(title, content, NotificationType.WARNING).also { it.notify(project) }

    /** Warning notification with a single expiring action (e.g. open the page that can retry). */
    fun warning(title: String, content: String?, actionLabel: String, action: () -> Unit) {
        val project = ProjectManager.getInstance().openProjects.firstOrNull { !it.isDefault }
        warning(project, title, content, actionLabel, action)
    }

    fun warning(project: Project?, title: String, content: String?, actionLabel: String, action: () -> Unit) {
        val notification = build(title, content, NotificationType.WARNING)
        notification.addAction(NotificationAction.createSimpleExpiring(actionLabel) { action() })
        notification.notify(project)
    }

    fun info(title: String, content: String? = null) {
        val project = ProjectManager.getInstance().openProjects.firstOrNull { !it.isDefault }
        info(project, title, content)
    }

    fun info(project: Project?, title: String, content: String? = null) {
        build(title, content, NotificationType.INFORMATION).notify(project)
    }

    /** Info notification with a single expiring action (e.g. opening a link that was just copied). */
    fun info(project: Project?, title: String, content: String?, actionLabel: String, action: () -> Unit): Notification {
        val notification = build(title, content, NotificationType.INFORMATION)
        notification.addAction(NotificationAction.createSimpleExpiring(actionLabel) { action() })
        notification.notify(project)
        return notification
    }

    /** Keep the action available until the operation that owns this notification expires it. */
    internal fun pending(
        project: Project?, title: String, content: String, actionLabel: String, action: (Notification) -> Unit,
    ): Notification {
        val notification = build(title, content, NotificationType.INFORMATION).setRemoveWhenExpired(true)
        notification.addAction(NotificationAction.create(actionLabel) { _, current ->
            if (!current.isExpired) action(current)
        })
        notification.notify(project)
        return notification
    }

    fun suggestion(project: Project?, title: String, content: String?, actionLabel: String, action: () -> Unit) {
        val notification = build(title, content, NotificationType.INFORMATION)
        notification.setSuggestionType(true)
        notification.addAction(NotificationAction.createSimpleExpiring(actionLabel) { action() })
        notification.addAction(NotificationAction.createSimpleExpiring(KiloBundle.message("common.dont.show.again")) {})
        notification.notify(project)
    }

    private fun build(title: String, content: String?, type: NotificationType): Notification =
        NotificationGroupManager.getInstance().getNotificationGroup(GROUP)?.createNotification(title, content ?: "", type)
            ?: Notification(GROUP, title, content ?: "", type)
}
