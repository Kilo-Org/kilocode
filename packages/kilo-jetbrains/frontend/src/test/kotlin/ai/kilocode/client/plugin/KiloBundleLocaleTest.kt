package ai.kilocode.client.plugin

import com.intellij.testFramework.fixtures.BasePlatformTestCase
import java.io.InputStreamReader
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.text.MessageFormat
import java.util.Locale
import java.util.Properties
import kotlin.io.path.extension
import kotlin.io.path.readText

/**
 * Guards the localized empty-session tip and toolbar labels.
 *
 * The tip keys carry `{0}`/`{1}`, so they go through [MessageFormat], where a lone apostrophe
 * silently swallows the surrounding text and `''` collapses to one. Translations are easy to get
 * wrong here, so every locale is formatted for real rather than compared as a raw string.
 */
class KiloBundleLocaleTest : BasePlatformTestCase() {
    fun `test parameterized tips format cleanly in every locale`() {
        for (locale in LOCALES) {
            val props = load(locale)

            val branch = props.getProperty("session.empty.branch")
            assertNotNull("$locale: missing session.empty.branch", branch)
            assertEscaped(locale, "session.empty.branch", branch!!)
            val rendered = format(branch, "main", "LINK_PHRASE")
            assertTrue("$locale: branch tip dropped the branch name -> $rendered", rendered.contains("main"))
            assertTrue("$locale: branch tip dropped the link -> $rendered", rendered.contains("LINK_PHRASE"))
            assertClean(locale, "session.empty.branch", rendered)

            val worktree = props.getProperty("session.empty.worktree")
            assertNotNull("$locale: missing session.empty.worktree", worktree)
            assertEscaped(locale, "session.empty.worktree", worktree!!)
            val tree = format(worktree, "feature/x")
            assertTrue("$locale: worktree tip dropped the branch name -> $tree", tree.contains("feature/x"))
            assertClean(locale, "session.empty.worktree", tree)
        }
    }

    fun `test plain keys are present and carry no placeholders`() {
        for (locale in LOCALES) {
            val props = load(locale)
            for (key in PLAIN) {
                val value = props.getProperty(key)
                assertNotNull("$locale: missing $key", value)
                assertTrue("$locale: $key is blank", value!!.isNotBlank())
                assertFalse("$locale: $key should not contain a placeholder -> $value", value.contains("{0}"))
                assertFalse(
                    "$locale: $key has no placeholders so apostrophes must not be doubled -> $value",
                    value.contains("''"),
                )
            }
        }
    }

    fun `test background agent controls are translated and format in every locale`() {
        for (locale in LOCALES) {
            val props = load(locale)
            for ((key, marker) in AGENT) {
                val pattern = props.getProperty(key)
                assertNotNull("$locale: missing $key", pattern)
                assertEscaped(locale, key, pattern!!)
                val rendered = format(pattern, marker)
                assertTrue("$locale: $key dropped its argument -> $rendered", rendered.contains(marker))
                assertClean(locale, key, rendered)
            }
            for (key in AGENT_PLAIN) {
                val value = props.getProperty(key)
                assertNotNull("$locale: missing $key", value)
                assertTrue("$locale: $key is blank", value!!.isNotBlank())
                assertFalse("$locale: $key should not contain a placeholder -> $value", value.contains("{0}"))
            }

            val summary = props.getProperty("session.header.agents.summary")
            assertNotNull("$locale: missing session.header.agents.summary", summary)
            assertEscaped(locale, "session.header.agents.summary", summary!!)
            val renderedSummary = format(summary, "RUNNING_COUNT", "TOTAL_COUNT")
            assertTrue(
                "$locale: session.header.agents.summary dropped the running count -> $renderedSummary",
                renderedSummary.contains("RUNNING_COUNT"),
            )
            assertTrue(
                "$locale: session.header.agents.summary dropped the total count -> $renderedSummary",
                renderedSummary.contains("TOTAL_COUNT"),
            )
            assertClean(locale, "session.header.agents.summary", renderedSummary)
        }
    }

    fun `test 7 1 7 release keys are present and format in every locale`() {
        for (locale in LOCALES) {
            val props = load(locale)
            for ((key, args) in RELEASE_7_1_7) {
                val pattern = props.getProperty(key)
                assertNotNull("$locale: missing $key", pattern)
                assertTrue("$locale: $key is blank", pattern!!.isNotBlank())
                assertEscaped(locale, key, pattern)
                val rendered = format(pattern, *args.toTypedArray())
                for (arg in args) {
                    assertTrue("$locale: $key dropped $arg -> $rendered", rendered.contains(arg))
                }
                assertClean(locale, key, rendered)
            }
        }
    }

    fun `test mcp auth keys are present and format in every locale`() {
        for (locale in LOCALES) {
            val props = load(locale)
            for ((key, args) in MCP_AUTH) {
                val pattern = props.getProperty(key)
                assertNotNull("$locale: missing $key", pattern)
                assertTrue("$locale: $key is blank", pattern!!.isNotBlank())
                assertEscaped(locale, key, pattern)
                val rendered = format(pattern, *args.toTypedArray())
                for (arg in args) {
                    assertTrue("$locale: $key dropped $arg -> $rendered", rendered.contains(arg))
                }
                assertClean(locale, key, rendered)
            }
        }
    }

    fun `test localized bundles do not carry stale keys`() {
        val base = load("en").stringPropertyNames()
        for (locale in LOCALES.filterNot { it == "en" }) {
            val props = load(locale)
            for (key in props.stringPropertyNames()) {
                assertTrue("$locale: stale localized key $key", key in base)
            }
        }
    }

    fun `test Cloud workspace creation strings are translated in every locale`() {
        val base = load("en")
        val keys = base.stringPropertyNames().filter { key ->
            key.startsWith("hosted.workspace.dialog.") || key.startsWith("hosted.workspace.repositories.") ||
                key.startsWith("hosted.workspace.environments.") || key.startsWith("hosted.workspace.create.")
        } + listOf(
            "hosted.workspace.profiles.failed", "hosted.workspace.repository.required",
            "agentManager.section.label", "agentManager.section.none", "common.retry",
        )
        for (locale in LOCALES) {
            val props = load(locale)
            for (key in keys.sorted()) {
                val value = props.getProperty(key)
                assertNotNull("$locale: missing $key", value)
                assertTrue("$locale: $key is blank", value!!.isNotBlank())
                val original = base.getProperty(key)
                if (original.endsWith(':')) {
                    assertTrue("$locale: $key should end in a colon", value.endsWith(':') || value.endsWith('：'))
                }
                if ("{0}" in original) {
                    assertEscaped(locale, key, value)
                    val rendered = format(value, "CLOUD_PROFILE")
                    assertTrue("$locale: $key dropped the profile name", "CLOUD_PROFILE" in rendered)
                    assertClean(locale, key, rendered)
                }
            }
        }
    }

    fun `test checkpoint settings keys are mirrored in every locale`() {
        for (locale in LOCALES) {
            val props = load(locale)
            for (key in CHECKPOINTS) {
                val value = props.getProperty(key)
                assertNotNull("$locale: missing $key", value)
                assertTrue("$locale: $key is blank", value!!.isNotBlank())
            }
        }
    }

    fun `test commands settings and settings info banner keys are mirrored in every locale`() {
        for (locale in LOCALES) {
            val props = load(locale)
            for (key in COMMANDS_AND_INFO) {
                val value = props.getProperty(key)
                assertNotNull("$locale: missing $key", value)
                assertTrue("$locale: $key is blank", value!!.isNotBlank())
            }
            val message = props.getProperty("settings.agentBehavior.commands.delete.message")
            assertNotNull("$locale: missing settings.agentBehavior.commands.delete.message", message)
            assertEscaped(locale, "settings.agentBehavior.commands.delete.message", message!!)
            val rendered = format(message, "COMMAND_NAME")
            assertTrue(
                "$locale: settings.agentBehavior.commands.delete.message dropped the command name -> $rendered",
                rendered.contains("COMMAND_NAME"),
            )
            assertClean(locale, "settings.agentBehavior.commands.delete.message", rendered)
        }
    }

    fun `test core reload keys are translated in every locale`() {
        for (locale in LOCALES) {
            val props = load(locale)
            for (key in CORE_RELOAD) {
                val value = props.getProperty(key)
                assertNotNull("$locale: missing $key", value)
                assertTrue("$locale: $key is blank", value!!.isNotBlank())
            }
        }
    }

    fun `test source bundle literals exist in base bundle`() {
        val base = load("en").stringPropertyNames()
        val missing = bundleKeys().filter { "$" !in it }.filter { it !in base }.sorted()

        assertTrue("Missing base bundle keys: $missing", missing.isEmpty())
    }

    fun `test marketplace skill destinations match the scope in every locale`() {
        for (locale in LOCALES) {
            val props = load(locale)
            assertEquals(
                "$locale: project skill destination",
                ".kilo/skills/review/",
                format(props.getProperty("settings.marketplace.install.destination.skill.project"), "review"),
            )
            assertEquals(
                "$locale: global skill destination",
                "~/.kilo/skills/review/",
                format(props.getProperty("settings.marketplace.install.destination.skill.global"), "review"),
            )
        }
    }

    fun `test source scan keeps every when branch after comma separated conditions`() {
        val source = """
            KiloBundle.message(
                when (value) {
                    Mode.FIRST, Mode.SECOND -> "bundle.choice"
                    else -> "bundle.fallback"
                },
                "FORMAT_ARG",
            )
        """.trimIndent()

        assertEquals(setOf("bundle.choice", "bundle.fallback"), extractKeys(source))
    }

    private fun format(pattern: String, vararg args: String) =
        MessageFormat(pattern, Locale.ROOT).format(args)

    /**
     * Every apostrophe in a MessageFormat pattern must be doubled. A lone one opens a quoted run
     * that silently eats itself (and any placeholder it spans), which formatting alone will not
     * always reveal — so the raw pattern is checked directly.
     */
    private fun assertEscaped(locale: String, key: String, pattern: String) {
        for (run in Regex("'+").findAll(pattern)) {
            assertTrue(
                "$locale: $key has an unescaped apostrophe, double it -> $pattern",
                run.value.length % 2 == 0,
            )
        }
    }

    /** After formatting, MessageFormat has consumed its quoting — leftovers mean a bad pattern. */
    private fun assertClean(locale: String, key: String, rendered: String) {
        assertFalse("$locale: $key still has a doubled apostrophe -> $rendered", rendered.contains("''"))
        assertFalse("$locale: $key left an unformatted placeholder -> $rendered", rendered.contains("{"))
    }

    private fun load(locale: String): Properties {
        val name = if (locale == "en") "/messages/KiloBundle.properties" else "/messages/KiloBundle_$locale.properties"
        val stream = javaClass.getResourceAsStream(name)
        assertNotNull("$locale: $name not on the classpath", stream)
        return Properties().apply {
            InputStreamReader(stream!!, StandardCharsets.UTF_8).use { load(it) }
        }
    }

    private fun bundleKeys(): Set<String> {
        val keys = mutableSetOf<String>()
        Files.walk(sourceRoot()).use { stream ->
            stream
                .filter { it.extension == "kt" }
                .forEach { path -> keys += extractKeys(path.readText()) }
        }
        return keys
    }

    /**
     * Every string literal that could be the key argument of a `KiloBundle.message(...)` or
     * `KiloBundle.optional(...)` call in [text].
     *
     * Call sites are not always `KiloBundle.message("literal")` on one line: the key argument can
     * span multiple lines, and can itself be an `if`/`when` expression choosing between two or more
     * literal keys (see `BackgroundAgentToolbar overflow text`, `SkillsConfigurable.sourceDialogTitle`). A
     * plain single-line regex misses both, so this walks each call's balanced parentheses instead:
     * it finds the call's first top-level argument (the key expression, delimited by the call's own
     * parens and its first top-level comma) and pulls every quoted literal out of just that
     * argument — never a later format-args literal, like the elvis fallback in
     * `KiloBundle.message(key, target?.displayPath ?: "...")`, which is a value, not a key.
     */
    private fun extractKeys(text: String): Set<String> {
        val keys = mutableSetOf<String>()
        for (match in CALL.findAll(text)) {
            val open = match.range.last
            val close = matchingParen(text, open) ?: continue
            val keyExpr = firstArgument(text, open, close)
            LITERAL.findAll(keyExpr).forEach { keys.add(it.groupValues[1]) }
        }
        return keys
    }

    /** Index of the `)` balancing the `(` at [open] in [text], skipping over string literals. */
    private fun matchingParen(text: String, open: Int): Int? {
        var depth = 1
        var i = open + 1
        while (i < text.length) {
            when (text[i]) {
                '"' -> i = skipString(text, i)
                '(' -> depth++
                ')' -> {
                    depth--
                    if (depth == 0) return i
                }
            }
            i++
        }
        return null
    }

    /** Index of the closing quote of the string literal starting at index [start]. */
    private fun skipString(text: String, start: Int): Int {
        var i = start + 1
        while (i < text.length && text[i] != '"') {
            if (text[i] == '\\') i++
            i++
        }
        return i
    }

    /**
     * The call's first top-level argument, between its `(` at [open] and either its first
     * top-level comma or its closing `)` at [close] — i.e. the key expression, excluding any
     * later format-args. Parentheses, braces, and brackets can all contain nested commas.
     */
    private fun firstArgument(text: String, open: Int, close: Int): String {
        var parens = 0
        var braces = 0
        var brackets = 0
        var i = open + 1
        while (i < close) {
            when (text[i]) {
                '"' -> i = skipString(text, i)
                '(' -> parens++
                ')' -> parens--
                '{' -> braces++
                '}' -> braces--
                '[' -> brackets++
                ']' -> brackets--
                ',' -> if (parens == 0 && braces == 0 && brackets == 0) return text.substring(open + 1, i)
            }
            i++
        }
        return text.substring(open + 1, close)
    }

    private fun sourceRoot(): Path {
        val dir = Path.of(System.getProperty("user.dir"))
        val candidates = listOf(
            dir.resolve("src/main/kotlin"),
            dir.resolve("frontend/src/main/kotlin"),
            dir.resolve("packages/kilo-jetbrains/frontend/src/main/kotlin"),
        )
        return candidates.firstOrNull { Files.isDirectory(it) }
            ?: error("could not locate frontend src/main/kotlin from $dir")
    }

    private companion object {
        val CALL = Regex("""KiloBundle\.(?:message|optional)\(""")
        val LITERAL = Regex(""""([^"\\]*(?:\\.[^"\\]*)*)"""")

        val LOCALES = listOf(
            "en", "ar", "bs", "da", "de", "es", "fr", "ja", "ko", "nl",
            "no", "pl", "pt_BR", "ru", "th", "tr", "uk", "zh_CN", "zh_TW",
        )

        val PLAIN = listOf(
            "session.connection.movedToV2",
            "session.connection.movedToV2.restore",
            "session.empty.branch.link",
            "session.empty.worktree.unknown",
            "action.Kilo.NewSession.toolbar",
            "action.Kilo.AgentManager.Add.toolbar",
            "settings.agentBehavior.mcp.signIn.cancel",
            "settings.agentBehavior.mcp.resetAuth",
            "settings.agentBehavior.mcp.resetAuth.title",
            "settings.agentBehavior.mcp.resetAuth.failed",
            "settings.agentBehavior.mcp.authUrl.title",
            "settings.agentBehavior.mcp.authUrl.open",
            "settings.agentBehavior.mcp.authUrl.copy",
            "settings.agentBehavior.mcp.edit.oauth",
            "settings.agentBehavior.mcp.edit.oauth.help",
            "settings.agentBehavior.mcp.edit.oauth.mode",
            "settings.agentBehavior.mcp.edit.oauth.mode.automatic",
            "settings.agentBehavior.mcp.edit.oauth.mode.disabled",
            "settings.agentBehavior.mcp.edit.oauth.mode.custom",
            "settings.agentBehavior.mcp.edit.oauth.clientId",
            "settings.agentBehavior.mcp.edit.oauth.clientSecret",
            "settings.agentBehavior.mcp.edit.oauth.scope",
            "settings.agentBehavior.mcp.edit.oauth.callbackPort",
            "settings.agentBehavior.mcp.edit.oauth.redirectUri",
            "settings.agentBehavior.mcp.edit.oauth.redirectUri.help",
            "settings.agentBehavior.mcp.edit.oauth.port.invalid",
            "settings.agentBehavior.mcp.edit.oauth.secret.invalid",
            "settings.agentBehavior.mcp.edit.oauth.redirectUri.invalid",
            "settings.marketplace.mcp.signIn.title",
            "settings.marketplace.mcp.signIn.confirm",
            "prompt.mcp.needsAuth.busy",
            "prompt.mcp.openSettings",
            "prompt.issues.title",
        )

        val AGENT = mapOf(
            "session.header.agents.open" to "AGENT_NAME",
            "session.header.agents.more.many" to "7",
            "session.header.agents.more.accessible.many" to "7",
            "session.header.agents.running.many" to "7",
            "session.header.agents.runningCount.many" to "7",
            "session.header.agents.done.many" to "7",
        )

        val AGENT_PLAIN = listOf(
            "session.header.agents.more.one",
            "session.header.agents.more.accessible.one",
            "session.header.agents.running.one",
            "session.header.agents.runningCount.one",
            "session.header.agents.done.one",
        )

        val CHECKPOINTS = listOf(
            "revert.banner.workspace.enableSnapshots",
            "settings.checkpoints.displayName",
            "settings.checkpoints.description",
            "settings.checkpoints.enable.title",
            "settings.checkpoints.enable.description",
            "settings.checkpoints.save.failed",
            "settings.checkpoints.saving",
            "settings.checkpoints.loading",
            "settings.checkpoints.cleanup.section",
            "settings.checkpoints.cleanup.description",
            "settings.checkpoints.cleanup.enable.title",
            "settings.checkpoints.cleanup.enable.description",
            "settings.checkpoints.cleanup.days.title",
            "settings.checkpoints.cleanup.days.description",
            "settings.checkpoints.cleanup.days.invalid",
            "settings.checkpoints.cleanup.last",
            "settings.checkpoints.cleanup.never",
            "settings.checkpoints.cleanup.run",
            "settings.checkpoints.cleanup.running",
            "settings.checkpoints.cleanup.starting",
            "settings.checkpoints.cleanup.progress.scanning",
            "settings.checkpoints.cleanup.progress.deleting",
            "settings.checkpoints.cleanup.status.error",
            "settings.checkpoints.cleanup.last.details",
            "settings.checkpoints.cleanup.confirm.title",
            "settings.checkpoints.cleanup.confirm.message",
            "settings.checkpoints.cleanup.error.title",
            "settings.checkpoints.cleanup.error.message",
            "settings.checkpoints.cleanup.status.unrestored",
            "settings.checkpoints.cleanup.unrestored.title",
            "settings.checkpoints.cleanup.unrestored.message",
            "settings.checkpoints.cleanup.unrestored.notRun.message",
        )

        val COMMANDS_AND_INFO = listOf(
            "settings.info.showMore",
            "settings.info.showLess",
            "settings.info.learnMore",
            "settings.agentBehavior.agents.info",
            "settings.agentBehavior.agents.info.more",
            "settings.agentBehavior.mcp.info",
            "settings.agentBehavior.mcp.info.more",
            "settings.agentBehavior.skills.info",
            "settings.agentBehavior.skills.info.more",
            "settings.agentBehavior.commands.displayName",
            "settings.agentBehavior.commands.info",
            "settings.agentBehavior.commands.info.more",
            "settings.agentBehavior.commands.search",
            "settings.agentBehavior.commands.empty",
            "settings.agentBehavior.commands.content.empty",
            "settings.agentBehavior.commands.load.timeout",
            "settings.agentBehavior.commands.reload.blocked",
            "settings.agentBehavior.commands.saved.notification",
            "settings.agentBehavior.commands.delete.title",
            "settings.agentBehavior.commands.delete.failed",
            "settings.agentBehavior.commands.openInEditor",
            "settings.agentBehavior.commands.openInEditor.pending",
            "settings.agentBehavior.commands.openInEditor.failed",
            "settings.rules.info",
            "settings.rules.info.more",
            "settings.agentBehavior.description",
        )

        val CORE_RELOAD = listOf(
            "prompt.slash.reload",
            "action.Kilo.ReloadCoreSettings.text",
            "action.Kilo.ReloadCoreSettings.description",
            "action.Kilo.ReloadCoreSettings.busy",
            "action.Kilo.ReloadCoreSettings.failed",
            "action.Kilo.CoreLifecycle.confirm.title",
            "action.Kilo.CoreLifecycle.confirm.message",
        )

        val RELEASE_7_1_7 = mapOf(
            "session.part.tool.continueInBackground" to emptyList<String>(),
            "session.header.agents.toggle" to emptyList(),
            "session.header.agents.waiting" to emptyList(),
            "session.header.agents.needsInput" to emptyList(),
            "session.header.agents.untitled" to emptyList(),
            "session.header.agents.openAll" to emptyList(),
            "session.header.agents.stop" to emptyList(),
            "session.header.agents.stopAll" to listOf("STOP_COUNT"),
            "session.header.agents.clear" to emptyList(),
            "session.header.agents.status.running" to emptyList(),
            "session.header.agents.status.completed" to emptyList(),
            "session.header.agents.status.cancelled" to emptyList(),
            "session.header.agents.status.error" to emptyList(),
            "session.header.agents.disabledTitle" to emptyList(),
            "session.header.agents.disabledMessage" to emptyList(),
            "prompt.paste.collapsed" to listOf("PASTE_LINES"),
            "worktree.delete.nested.copyPath" to emptyList(),
            "worktree.delete.nested.reveal.failed.title" to emptyList(),
            "worktree.delete.nested.reveal.failed.detail" to emptyList(),
            "worktree.run.section.unsupported" to listOf("UNSUPPORTED_COUNT"),
            "worktree.run.unsupported.item" to listOf("CONFIG_NAME", "SKIP_REASON"),
            "worktree.import.pr.foreign" to listOf("PR_REPO", "ORIGIN_REPO"),
            "worktree.gh.timeout.title" to emptyList(),
            "worktree.gh.timeout.content" to emptyList(),
            "worktree.stats.unavailable" to emptyList(),
            "worktree.diagnostics.title" to emptyList(),
            "worktree.diagnostics.description" to emptyList(),
            "worktree.diagnostics.copy" to emptyList(),
            "worktree.diagnostics.copied" to emptyList(),
            "worktree.diagnostics.noProject" to emptyList(),
            "settings.agentBehavior.extended.title" to emptyList(),
        )

        val MCP_AUTH = mapOf(
            "settings.agentBehavior.mcp.signIn.progress" to listOf("SERVER_NAME"),
            "settings.agentBehavior.mcp.signIn.success" to listOf("SERVER_NAME"),
            "settings.agentBehavior.mcp.signIn.failed" to listOf("SERVER_NAME"),
            "settings.agentBehavior.mcp.signIn.timeout" to listOf("SERVER_NAME"),
            "settings.agentBehavior.mcp.signIn.unsupported" to listOf("SERVER_NAME"),
            "settings.agentBehavior.mcp.resetAuth.message" to listOf("SERVER_NAME"),
            "settings.agentBehavior.mcp.authUrl.message" to listOf("SERVER_NAME"),
            "settings.agentBehavior.mcp.delete.bundle.message" to listOf("SERVER_NAME"),
            "settings.agentBehavior.skills.delete.bundle.message" to listOf("SKILL_NAME", "SERVER_NAME"),
            "settings.marketplace.mcp.signIn.message" to listOf("SERVER_NAME"),
            "prompt.mcp.needsAuth.one" to listOf("SERVER_NAME"),
            "prompt.mcp.needsAuth.many" to listOf("7"),
            "prompt.mcp.signIn" to listOf("SERVER_NAME"),
            "prompt.mcp.signingIn" to listOf("SERVER_NAME"),
            "prompt.mcp.provider" to listOf("SERVER_NAME"),
        )
    }
}
