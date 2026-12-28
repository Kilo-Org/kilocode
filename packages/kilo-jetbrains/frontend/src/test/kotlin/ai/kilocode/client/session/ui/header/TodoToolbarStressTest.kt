package ai.kilocode.client.session.ui.header

import ai.kilocode.rpc.dto.TodoDto
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.UiInterceptors
import com.intellij.ui.components.JBList
import java.awt.Component
import java.awt.Container
import java.awt.event.MouseEvent

class TodoToolbarStressTest : BasePlatformTestCase() {

    fun `test todo churn retains trigger and bounds live popup rows`() {
        val toolbar = TodoToolbar()
        toolbar.update(listOf(todo("initial", "in_progress")))
        layout(toolbar)
        val ring = toolbar.ringComponent()
        val popup = checkNotNull(capturePopup { click(ring) })
        val list = findList(popup.content)

        repeat(200) { i ->
            val count = 1 + i % 15
            val todos = (0 until count).map { n ->
                todo("todo_${i}_$n", when {
                    n < i % count -> "completed"
                    n == i % count -> "in_progress"
                    else -> "pending"
                })
            }
            toolbar.update(todos)
            layout(toolbar)
            assertSame(ring, toolbar.ringComponent())
            assertEquals(count, list.model.size)
        }

        toolbar.update(emptyList())
        assertTrue(popup.isDisposed)
        assertFalse(toolbar.isVisible)
    }

    private fun todo(content: String, status: String) = TodoDto(content, status, "medium")

    private fun layout(toolbar: TodoToolbar) {
        toolbar.setSize(400, 40)
        toolbar.doLayout()
        layoutTree(toolbar)
    }

    private fun layoutTree(component: Component) {
        if (component !is javax.swing.JComponent) return
        component.doLayout()
        component.components.forEach(::layoutTree)
    }

    private fun click(component: Component) {
        component.dispatchEvent(
            MouseEvent(
                component,
                MouseEvent.MOUSE_CLICKED,
                0,
                0,
                component.width / 2,
                component.height / 2,
                1,
                false,
                MouseEvent.BUTTON1,
            ),
        )
    }

    private fun capturePopup(action: () -> Unit): JBPopup? {
        var captured: JBPopup? = null
        val disposable = Disposer.newDisposable()
        UiInterceptors.registerPossible(
            disposable,
            object : UiInterceptors.UiInterceptor<JBPopup>(JBPopup::class.java) {
                override fun doIntercept(component: JBPopup) {
                    captured = component
                }
            },
        )
        return try {
            action()
            captured
        } finally {
            Disposer.dispose(disposable)
        }
    }

    private fun findList(component: Component): JBList<*> = findListOrNull(component) ?: error("ActiveList not found")

    private fun findListOrNull(component: Component): JBList<*>? {
        if (component is JBList<*>) return component
        if (component is Container) component.components.forEach { child ->
            findListOrNull(child)?.let { return it }
        }
        return null
    }
}
