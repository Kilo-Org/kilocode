package ai.kilocode.e2e

import org.junit.platform.engine.discovery.DiscoverySelectors.selectClass
import org.junit.platform.launcher.core.LauncherDiscoveryRequestBuilder
import org.junit.platform.launcher.core.LauncherFactory
import org.junit.platform.launcher.listeners.SummaryGeneratingListener
import java.io.PrintWriter
import kotlin.system.exitProcess

/**
 * Strict prebuilt-entry launcher for the split-mode JetBrains driver.
 *
 * It runs the exported driver classpath with plain `java` (no Gradle product build tasks)
 * and executes the same JetBrainsDriverTest through the JUnit Platform launcher.
 */
object DriverMain {
    @JvmStatic
    fun main(args: Array<String>) {
        val request = LauncherDiscoveryRequestBuilder.request()
            .selectors(selectClass(JetBrainsDriverTest::class.java))
            .build()
        val launcher = LauncherFactory.create()
        val listener = SummaryGeneratingListener()
        launcher.registerTestExecutionListeners(listener)
        launcher.execute(request)
        val summary = listener.summary
        val writer = PrintWriter(System.err, true)
        if (summary.failures.isNotEmpty()) summary.printFailuresTo(writer, 20)
        writer.flush()
        exitProcess(if (summary.failures.isEmpty() && summary.testsFoundCount > 0) 0 else 1)
    }
}
