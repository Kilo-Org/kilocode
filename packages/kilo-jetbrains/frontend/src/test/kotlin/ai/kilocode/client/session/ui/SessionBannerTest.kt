package ai.kilocode.client.session.ui

import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.components.JBLabel

@Suppress("UnstableApiUsage")
class SessionBannerTest : BasePlatformTestCase() {
    fun `test banner retains one child and restores the last remaining entry`() {
        val banner = SessionBanner()
        val first = JBLabel("First")
        val second = JBLabel("Second")
        val third = JBLabel("Third")

        assertFalse(banner.isVisible)
        banner.push(first)
        repeat(200) {
            banner.push(second)
            banner.push(second)
            banner.push(third)
            assertSame(third, banner.components.single())
            assertNull(second.parent)
            banner.pull(second)
            assertSame(third, banner.components.single())
            banner.pull(third)
            assertSame(first, banner.components.single())
        }

        banner.pull(first)
        assertFalse(banner.isVisible)
        assertEquals(0, banner.componentCount)
    }
}
