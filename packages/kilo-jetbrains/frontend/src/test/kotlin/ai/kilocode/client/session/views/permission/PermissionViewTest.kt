package ai.kilocode.client.session.views.permission

import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.session.model.Permission
import ai.kilocode.client.session.model.PermissionFileDiff
import ai.kilocode.client.session.model.PermissionMeta
import ai.kilocode.client.session.model.PermissionRequestState
import ai.kilocode.client.session.model.PermissionRuleCandidate
import ai.kilocode.client.session.model.PermissionRuleDecision
import ai.kilocode.client.session.ui.selection.SessionCopyTarget
import ai.kilocode.client.session.views.base.DialogView
import ai.kilocode.client.session.ui.style.SessionEditorStyle
import ai.kilocode.client.session.ui.style.SessionUiStyle
import ai.kilocode.client.session.views.base.PartView
import ai.kilocode.client.session.views.tool.FileLinkLabel
import ai.kilocode.client.ui.md.MdCommon
import ai.kilocode.rpc.dto.DiffFileDto
import ai.kilocode.rpc.dto.ManagedPermissionDto
import ai.kilocode.rpc.dto.PermissionAlwaysRulesDto
import ai.kilocode.rpc.dto.PermissionApprovalCapabilitiesDto
import ai.kilocode.rpc.dto.PermissionApprovalDto
import ai.kilocode.rpc.dto.PermissionApprovalRevalidationDto
import ai.kilocode.rpc.dto.PermissionReplyDto
import com.intellij.icons.AllIcons
import com.intellij.ide.ui.laf.darcula.ui.DarculaButtonUI
import com.intellij.openapi.editor.DefaultLanguageHighlighterColors
import com.intellij.openapi.editor.EditorFactory
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBTextArea
import com.intellij.util.ui.UIUtil
import java.awt.Container
import javax.swing.AbstractButton
import javax.swing.SwingUtilities

@Suppress("UnstableApiUsage")
class PermissionViewTest : BasePlatformTestCase() {

    private val replies = mutableListOf<Triple<String, PermissionReplyDto, PermissionAlwaysRulesDto?>>()
    private lateinit var view: PermissionView

    override fun setUp() {
        super.setUp()
        KiloPluginSettings.unsetPermissionRulesExpanded()
        view = PermissionView(
            reply = { id, dto, rules -> replies.add(Triple(id, dto, rules)) },
        )
    }

    override fun tearDown() {
        try {
            view.dispose()
            KiloPluginSettings.unsetPermissionRulesExpanded()
        } finally {
            super.tearDown()
        }
    }

    fun `test run button replies once`() {
        view.show(permission())

        view.runButtonForTest().doClick()

        assertEquals(1, replies.size)
        assertEquals("perm1", replies.single().first)
        assertEquals("once", replies.single().second.reply)
        assertNull(replies.single().third)
        assertFalse(view.runButtonForTest().isEnabled)
        assertFalse(view.denyButtonForTest().isEnabled)
    }

    fun `test deny button rejects`() {
        view.show(permission())

        view.denyButtonForTest().doClick()

        assertEquals(1, replies.size)
        assertEquals("perm1", replies.single().first)
        assertEquals("reject", replies.single().second.reply)
        assertNull(replies.single().third)
    }

    fun `test view is visible after show`() {
        view.show(permission())
        assertTrue(view.isVisible)
    }

    fun `test hideView makes invisible`() {
        view.show(permission())
        view.hideView()
        assertFalse(view.isVisible)
    }

    fun `test blank patterns show only action label with no code fragment`() {
        view.show(
            Permission(
                id = "perm2",
                sessionId = "ses",
                name = "edit",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(),
            )
        )

        assertTrue(view.isVisible)
        val text = allText(view)
        assertTrue("Expected tool label in text, got: $text", text.contains("Edit"))
        // No code label should be added when there is no target
        assertTrue("Expected no code labels for empty patterns", view.codeLabelsForTest().isEmpty())
    }

    fun `test star-only patterns show action label with no code fragment`() {
        view.show(
            Permission(
                id = "perm3",
                sessionId = "ses",
                name = "read",
                patterns = listOf("*"),
                always = emptyList(),
                meta = PermissionMeta(),
            )
        )

        assertTrue(view.isVisible)
        val text = allText(view)
        assertTrue("Expected Read label in text, got: $text", text.contains("Read"))
        assertTrue("Expected no code labels for star-only patterns", view.codeLabelsForTest().isEmpty())
    }

    fun `test bash permission shows action and command editor`() {
        view.show(
            Permission(
                id = "perm4",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(command = "git status --short"),
            )
        )

        val text = allText(view)
        assertTrue("Expected Shell action label in text, got: $text", text.contains("Shell"))
        val labels = view.codeLabelsForTest()
        assertEquals("Expected exactly one command editor", 1, labels.size)
        assertTrue("Expected command in editor, got: ${labels[0].text}", labels[0].text.contains("git status --short"))
        val editor = labels[0].getEditor(true)!!
        val spans = editor.markupModel.allHighlighters.map {
            labels[0].text.substring(it.startOffset, it.endOffset) to it.textAttributesKey
        }
        assertTrue(spans.contains("git" to DefaultLanguageHighlighterColors.KEYWORD))
        assertTrue(spans.contains("--short" to DefaultLanguageHighlighterColors.KEYWORD))
    }

    fun `test bash permission shows only header and compact detail`() {
        view.show(
            Permission(
                id = "perm4b",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(command = "git status --short"),
                message = "Run this command?",
            )
        )

        val text = allText(view)
        assertTrue("Expected permission header, got: $text", text.contains("Permission required"))
        assertTrue("Expected command editor text", view.codeLabelsForTest().single().text.contains("git status --short"))
        // State message should not appear for PENDING state
        assertFalse("Should not show state message for PENDING, got: $text", text.contains("Run this command?"))
    }

    fun `test skill-shell bash permission shows skill-named header and verbatim commands`() {
        view.show(
            Permission(
                id = "perm_skill",
                sessionId = "ses",
                name = "bash",
                patterns = listOf("git status"),
                always = emptyList(),
                meta = PermissionMeta(
                    raw = mapOf("skillShell" to "true", "skill" to "git-status"),
                    skillCommands = listOf("git status", "printf hi"),
                ),
            )
        )

        val text = allText(view)
        assertTrue("Expected skill-named header, got: $text", text.contains("Run shell commands from skill \"git-status\"?"))
        assertFalse("Should not show generic header, got: $text", text.contains("Permission required"))
        val label = view.codeLabelsForTest().single()
        assertTrue("Expected first verbatim command, got: ${label.text}", label.text.contains("git status"))
        assertTrue("Expected second verbatim command, got: ${label.text}", label.text.contains("printf hi"))
    }

    fun `test skill-shell permission without a skill name falls back to the generic header`() {
        view.show(
            Permission(
                id = "perm_skill_noname",
                sessionId = "ses",
                name = "bash",
                patterns = listOf("printf hi"),
                always = emptyList(),
                meta = PermissionMeta(
                    raw = mapOf("skillShell" to "true"),
                    skillCommands = listOf("printf hi"),
                ),
            )
        )

        val text = allText(view)
        assertTrue("Expected fallback header, got: $text", text.contains("Permission required"))
    }

    fun `test skill-shell external_directory sibling shows the directory target, not the command list`() {
        view.show(
            Permission(
                id = "perm_skill_dir",
                sessionId = "ses",
                name = "external_directory",
                patterns = listOf("/tmp/*"),
                always = emptyList(),
                meta = PermissionMeta(
                    raw = mapOf("skillShell" to "true", "skill" to "git-status"),
                    skillCommands = listOf("cd /tmp && pwd"),
                ),
            )
        )

        val text = allText(view)
        // The header still names the skill — both asks in the batch carry the same metadata.
        assertTrue("Expected skill-named header, got: $text", text.contains("Run shell commands from skill \"git-status\"?"))
        val label = view.codeLabelsForTest().single()
        assertEquals("/tmp/*", label.text)
        assertFalse("Should not show the verbatim command list, got: ${label.text}", label.text.contains("cd /tmp"))
    }

    fun `test skill-shell commands are escaped for control and bidi characters`() {
        view.show(
            Permission(
                id = "perm_skill_escape",
                sessionId = "ses",
                name = "bash",
                patterns = listOf("printf hi"),
                always = emptyList(),
                meta = PermissionMeta(
                    raw = mapOf("skillShell" to "true", "skill" to "git-status"),
                    // \u202e (RLO) would otherwise reverse the trailing text in the prompt.
                    skillCommands = listOf("rm \u202etxt.exe", "a\nb", "x\u2060y\u2064z"),
                ),
            )
        )

        val label = view.codeLabelsForTest().single()
        assertTrue("Expected escaped RLO, got: ${label.text}", label.text.contains("rm \\u202etxt.exe"))
        assertTrue("Expected escaped newline, got: ${label.text}", label.text.contains("a\\nb"))
        assertFalse("Raw control char must not reach the label", label.text.contains("\u202e"))
        assertTrue(
            "Expected escaped zero-width characters, got: ${label.text}",
            label.text.contains("x\\u2060y\\u2064z"),
        )
        assertFalse("Raw zero-width char must not reach the label", label.text.contains("\u2060"))
    }

    fun `test skill-shell commands escape supplementary-plane and combining format characters`() {
        // A tag character (U+E0041), a variation selector (U+FE0F), a shorthand format control
        // (U+1BCA0) and the combining grapheme joiner (U+034F) render without width.
        val tag = String(Character.toChars(0xE0041))
        val vs = "\uFE0F"
        val shorthand = String(Character.toChars(0x1BCA0))
        val cgj = "\u034F"
        view.show(
            Permission(
                id = "perm_skill_astral",
                sessionId = "ses",
                name = "bash",
                patterns = listOf("printf hi"),
                always = emptyList(),
                meta = PermissionMeta(
                    raw = mapOf("skillShell" to "true", "skill" to "git-status"),
                    skillCommands = listOf(
                        "rm -rf ${tag}txt.exe",
                        "rm -rf ${vs}txt.exe",
                        "rm -rf ${shorthand}txt.exe",
                        "rm -rf ${cgj}txt.exe",
                    ),
                ),
            )
        )

        val label = view.codeLabelsForTest().single()
        assertTrue(
            "Expected escaped supplementary tag character, got: ${label.text}",
            label.text.contains("rm -rf \\u{e0041}txt.exe"),
        )
        assertTrue(
            "Expected escaped variation selector, got: ${label.text}",
            label.text.contains("rm -rf \\ufe0ftxt.exe"),
        )
        assertTrue(
            "Expected escaped shorthand format control, got: ${label.text}",
            label.text.contains("rm -rf \\u{1bca0}txt.exe"),
        )
        assertTrue(
            "Expected escaped combining grapheme joiner, got: ${label.text}",
            label.text.contains("rm -rf \\u034ftxt.exe"),
        )
        assertFalse("Raw supplementary character must not reach the label", label.text.contains(tag))
        assertFalse("Raw variation selector must not reach the label", label.text.contains(vs))
        assertFalse("Raw shorthand format control must not reach the label", label.text.contains(shorthand))
        assertFalse("Raw combining grapheme joiner must not reach the label", label.text.contains(cgj))
    }

    fun `test skill-shell header escapes control and bidi characters in the skill name`() {
        view.show(
            Permission(
                id = "perm_skill_name_escape",
                sessionId = "ses",
                name = "bash",
                patterns = listOf("printf hi"),
                always = emptyList(),
                meta = PermissionMeta(
                    // The skill name is untrusted SKILL.md frontmatter; a bidi override here
                    // must not be able to reorder the header's attribution text.
                    raw = mapOf("skillShell" to "true", "skill" to "git-status\u202e"),
                    skillCommands = listOf("printf hi"),
                ),
            )
        )

        val text = allText(view)
        assertTrue("Expected escaped RLO in header, got: $text", text.contains("git-status\\u202e"))
        assertFalse("Raw control char must not reach the header, got: $text", text.contains("git-status\u202e"))
    }

    fun `test skill-shell permission never shows auto-approve rule toggles`() {
        view.show(
            Permission(
                id = "perm_skill_norules",
                sessionId = "ses",
                name = "bash",
                patterns = listOf("git status"),
                always = listOf("git status"),
                meta = PermissionMeta(
                    raw = mapOf("skillShell" to "true", "skill" to "git-status"),
                    skillCommands = listOf("git status"),
                    // Simulates a future backend sending rule candidates alongside skillShell
                    // metadata; approvals must still never be persisted for a skill batch.
                    ruleDecisions = listOf(PermissionRuleCandidate("git status")),
                ),
            )
        )

        val text = allText(view)
        assertFalse("Should not contain rules title, got: $text", text.contains("Auto-approve Rules"))
        assertFalse(view.rulesForTest().isVisible)
        assertEquals("Allow once", view.runButtonForTest().text)
    }

    fun `test managed promotion clears retained rule decisions and allows only manual once or reject`() {
        val request = permissionWithRules("perm1", listOf("git *"))
        view.show(request)
        val rules = view.rulesForTest()
        rules.toggle()
        rules.approveButtonsForTest().single().doClick()
        assertTrue(rules.anyDecided())

        val managed = request.copy(managed = ManagedPermissionDto(0))
        view.show(managed)
        val note = view.managedNoteForTest()
        assertTrue(note.isVisible)
        assertTrue(allText(note).contains("Your organization requires a one-time approval"))
        assertTrue(allText(view).contains("Your organization requires a one-time approval"))
        assertFalse(textAreas(view).any { it.isVisible && it.text.contains("Your organization requires") })
        assertFalse(rules.isVisible)
        assertFalse(rules.anyDecided())
        assertEquals("Allow once", view.runButtonForTest().text)
        view.runButtonForTest().doClick()
        assertEquals(PermissionReplyDto("once", interactive = true), replies.single().second)
        assertNull(replies.single().third)

        view.show(managed.copy(state = PermissionRequestState.ERROR, message = "Still pending"))
        view.denyButtonForTest().doClick()
        assertEquals(PermissionReplyDto("reject"), replies.last().second)
        assertNull(replies.last().third)
        view.show(request.copy(id = "next"))
        assertFalse(allText(view).contains("Your organization"))
        assertFalse(note.isVisible)
        assertNull(note.parent)
        assertTrue(rules.isVisible)
    }

    fun `test approval provenance separates manual, policy, and local cards`() {
        val manual = Permission(
            id = "perm_manual",
            sessionId = "ses",
            name = "read",
            patterns = listOf("src/allowed.txt"),
            always = listOf("src/allowed.txt"),
            meta = PermissionMeta(ruleDecisions = listOf(PermissionRuleCandidate("src/allowed.txt"))),
            approval = PermissionApprovalDto(
                provenance = "organization_manual",
                capabilities = PermissionApprovalCapabilitiesDto(always = true, automatic = false),
                revalidation = PermissionApprovalRevalidationDto(0),
            ),
        )

        view.show(manual, automatic = false)
        val note = view.managedNoteForTest()
        assertTrue(note.isVisible)
        assertTrue(
            allText(note).contains("Your organization has disabled automatic approval, so this action needs your approval."),
        )
        assertFalse(allText(view).contains("one-time approval"))
        assertFalse(view.rulesForTest().isVisible)
        view.runButtonForTest().doClick()
        assertEquals(PermissionReplyDto("once", interactive = true), replies.single().second)

        val policy = manual.copy(
            id = "perm_policy",
            approval = PermissionApprovalDto(
                provenance = "organization_policy",
                capabilities = PermissionApprovalCapabilitiesDto(always = false, automatic = false),
            ),
        )
        view.show(policy)
        assertTrue(allText(view).contains("Your organization requires a one-time approval"))
        assertFalse(allText(view).contains("disabled automatic approval"))
        assertFalse(view.rulesForTest().isVisible)

        val local = manual.copy(
            id = "perm_local",
            approval = PermissionApprovalDto(
                provenance = "local",
                capabilities = PermissionApprovalCapabilitiesDto(always = true, automatic = true),
                revalidation = PermissionApprovalRevalidationDto(12),
            ),
        )
        view.show(local)
        assertFalse(allText(view).contains("Your organization"))
        assertFalse(note.isVisible)
        assertTrue(view.rulesForTest().isVisible)
        assertEquals("Allow once", view.runButtonForTest().text)
    }

    fun `test refreshed approval updates note and rule choices for the same request`() {
        val local = permissionWithRules("perm_swap", listOf("git *")).copy(
            approval = PermissionApprovalDto(
                provenance = "local",
                capabilities = PermissionApprovalCapabilitiesDto(always = true, automatic = true),
                revalidation = PermissionApprovalRevalidationDto(4),
            ),
        )
        view.show(local)
        val note = view.managedNoteForTest()
        assertFalse(note.isVisible)
        assertTrue(view.rulesForTest().isVisible)

        val manual = local.copy(
            approval = PermissionApprovalDto(
                provenance = "organization_manual",
                capabilities = PermissionApprovalCapabilitiesDto(always = true, automatic = false),
                revalidation = PermissionApprovalRevalidationDto(4),
            ),
        )
        view.show(manual, automatic = false)
        assertTrue(note.isVisible)
        assertTrue(allText(note).contains("disabled automatic approval"))
        assertFalse(view.rulesForTest().isVisible)

        val policy = local.copy(
            approval = PermissionApprovalDto(
                provenance = "organization_policy",
                capabilities = PermissionApprovalCapabilitiesDto(always = false, automatic = false),
            ),
        )
        view.show(policy)
        assertTrue(note.isVisible)
        assertTrue(allText(note).contains("one-time approval"))
        assertFalse(view.rulesForTest().isVisible)

        val unknown = local.copy(
            approval = PermissionApprovalDto(
                provenance = "future",
                capabilities = PermissionApprovalCapabilitiesDto(always = true, automatic = true),
            ),
        )
        view.show(unknown)
        assertTrue(note.isVisible)
        assertTrue(allText(note).contains("one-time approval"))
        assertFalse(view.rulesForTest().isVisible)

        view.hideView()
        assertFalse(note.isVisible)
        assertNull(note.parent)
        view.show(local)
        assertFalse(note.isVisible)
        assertTrue(view.rulesForTest().isVisible)
    }

    fun `test hosted permission card offers no always rules`() {
        view.show(
            Permission(
                id = "perm_hosted",
                sessionId = "ses",
                name = "bash",
                patterns = listOf("git status"),
                always = listOf("git status"),
                meta = PermissionMeta(
                    // Simulates a hosted workspace whose backend sends rule candidates anyway; a
                    // hosted workspace stores no always-rules, so the card still offers none.
                    ruleDecisions = listOf(PermissionRuleCandidate("git status")),
                ),
                hosted = true,
            )
        )

        val text = allText(view)
        assertFalse("Should not contain rules title, got: $text", text.contains("Auto-approve Rules"))
        assertFalse(view.rulesForTest().isVisible)
        assertEquals("Allow once", view.runButtonForTest().text)

        view.runButtonForTest().doClick()

        assertEquals(1, replies.size)
        assertEquals("perm_hosted", replies.single().first)
        assertEquals("once", replies.single().second.reply)
        assertTrue(replies.single().second.interactive)
        assertNull(replies.single().third)
    }

    fun `test hosted permission reject sends its reply without rules`() {
        view.show(
            Permission(
                id = "perm_hosted_reject",
                sessionId = "ses",
                name = "bash",
                patterns = listOf("git status"),
                always = listOf("git status"),
                meta = PermissionMeta(ruleDecisions = listOf(PermissionRuleCandidate("git status"))),
                hosted = true,
            )
        )

        view.denyButtonForTest().doClick()

        assertEquals(1, replies.size)
        assertEquals("perm_hosted_reject", replies.single().first)
        assertEquals("reject", replies.single().second.reply)
        assertNull(replies.single().third)
    }

    fun `test local permission card offers always rules after a hosted card`() {
        view.show(permission().copy(hosted = true))
        view.show(permissionWithRules("perm_local_after", listOf("git status *")))

        assertTrue(view.rulesForTest().isVisible)
        assertEquals("Allow once", view.runButtonForTest().text)
    }

    fun `test non-bash patterns show action and path in editor`() {
        view.show(
            Permission(
                id = "perm5",
                sessionId = "ses",
                name = "read",
                patterns = listOf("src/App.kt"),
                always = emptyList(),
                meta = PermissionMeta(),
            )
        )

        val text = allText(view)
        assertTrue("Expected 'Read' in text, got: $text", text.contains("Read"))

        val labels = view.codeLabelsForTest()
        assertEquals("Expected exactly one target editor for the pattern", 1, labels.size)
        assertTrue("Expected path in editor, got: ${labels[0].text}", labels[0].text.containsPath("src/App.kt"))
    }

    fun `test multiple patterns joined in code label`() {
        view.show(
            Permission(
                id = "perm_multi",
                sessionId = "ses",
                name = "glob",
                patterns = listOf("src/*.kt", "test/*.kt"),
                always = emptyList(),
                meta = PermissionMeta(),
            )
        )

        val labels = view.codeLabelsForTest()
        assertEquals("Expected one combined code label for multiple patterns", 1, labels.size)
        assertTrue("Expected both patterns in label, got: ${labels[0].text}", labels[0].text.contains("src/*.kt"))
        assertTrue("Expected both patterns in label, got: ${labels[0].text}", labels[0].text.contains("test/*.kt"))
    }

    fun `test diff preview renders collapsed then expands inline patch`() {
        val opens = mutableListOf<Triple<List<DiffFileDto>, String, String>>()
        view.setDiffOpener({ files, title, key -> opens.add(Triple(files, title, key)) }, "ses")
        view.show(
            Permission(
                id = "perm6",
                sessionId = "ses",
                name = "edit",
                patterns = listOf("src/A.kt"),
                always = emptyList(),
                meta = PermissionMeta(
                    fileDiffs = listOf(
                        PermissionFileDiff(
                            file = "src/A.kt",
                            patch = "@@ -1 +1 @@\n-old\n+new",
                            additions = 1,
                            deletions = 2,
                        )
                    ),
                ),
            )
        )

        val text = allText(view)
        assertTrue("Should render target file in editor", view.codeLabelsForTest().single().text.containsPath("src/A.kt"))
        assertEquals("Should render target file once in labels, got: $text", 1, pathOccurrences(text, "src/A.kt"))
        // Patch markers should NOT appear — no diff content is shown
        assertFalse("Should not render patch content, got: $text", text.contains("@@"))
        assertFalse("Should not render old line, got: $text", text.contains("-old"))
        assertFalse("Should not render new line, got: $text", text.contains("+new"))

        val diffs = view.diffViewsForTest()
        assertEquals("Expected one diff view", 1, diffs.size)
        val badge = diffs[0].badgeForTest()
        assertEquals("-2", badge.removedLabelForTest().text)
        assertEquals("+1", badge.addedLabelForTest().text)
        assertNotSame("Removed and added labels should use different colors", badge.removedLabelForTest().foreground, badge.addedLabelForTest().foreground)
        assertFalse(diffs.single().bodyCreated())

        diffs.single().expand()

        val expanded = diffs.single().codeEditorsForTest().single().text
        assertTrue("Should render old line after expansion, got: $expanded", expanded.contains("old"))
        assertTrue("Should render new line after expansion, got: $expanded", expanded.contains("new"))
        assertFalse("Should strip hunk marker in editor preview, got: $expanded", expanded.contains("@@"))
        assertFalse("Single-file permission diffs should not render an extra filename", findAll<JBLabel>(diffs.single()).any { it.text == "A.kt" })
        assertTrue("Permission diffs should not render proposed filenames as links", findAll<FileLinkLabel>(diffs.single()).isEmpty())
        assertTrue(diffs.single().bodyCreated())

        diffs.single().openDiffForTest()

        assertEquals(1, opens.size)
        assertEquals("permission:ses:perm6", opens.single().third)
        assertEquals("src/A.kt", opens.single().first.single().file)
        assertEquals("@@ -1 +1 @@\n-old\n+new", opens.single().first.single().patch)
    }

    fun `test diff view exposes open diff toolbar target`() {
        view.show(
            Permission(
                id = "perm_toolbar",
                sessionId = "ses",
                name = "edit",
                patterns = listOf("src/A.kt"),
                always = emptyList(),
                meta = PermissionMeta(
                    fileDiffs = listOf(
                        PermissionFileDiff(
                            file = "src/A.kt",
                            patch = "@@ -1 +1 @@\n-old\n+new",
                            additions = 1,
                            deletions = 1,
                        ),
                    ),
                ),
            ),
        )

        val diff = view.diffViewsForTest().single()
        assertTrue(diff is SessionCopyTarget)
        val target = diff as SessionCopyTarget
        assertTrue(target.copyEligible)
        assertSame(diff.openDiffButtonForTest(), target.copyToolbar)
        assertSame(diff.openDiffAnchorForTest(), target.copyAnchor)
        assertNull(target.copyText())
    }

    fun `test diff view does not expose toolbar without openable content`() {
        view.show(
            Permission(
                id = "perm_toolbar_empty",
                sessionId = "ses",
                name = "edit",
                patterns = listOf("src/A.kt"),
                always = emptyList(),
                meta = PermissionMeta(
                    fileDiffs = listOf(
                        PermissionFileDiff(
                            file = "src/A.kt",
                            patch = null,
                            additions = 1,
                            deletions = 0,
                        ),
                    ),
                ),
            ),
        )

        assertFalse((view.diffViewsForTest().single() as SessionCopyTarget).copyEligible)
    }

    fun `test diff hover sink drives popup`() {
        val events = mutableListOf<Pair<PartView, Boolean>>()
        view.setHoverSink { part, value -> events.add(part to value) }
        view.show(
            Permission(
                id = "perm_hover",
                sessionId = "ses",
                name = "edit",
                patterns = listOf("src/A.kt"),
                always = emptyList(),
                meta = PermissionMeta(
                    fileDiffs = listOf(
                        PermissionFileDiff(
                            file = "src/A.kt",
                            patch = "@@ -1 +1 @@\n-old\n+new",
                            additions = 1,
                            deletions = 1,
                        ),
                    ),
                ),
            ),
        )

        val diff = view.diffViewsForTest().single()
        assertNotNull(diff.headerPopup())

        diff.setHovered(true)
        diff.setHovered(false)

        assertEquals(listOf(diff to true, diff to false), events)
        diff.expand()
        assertNull(diff.headerPopup())
    }

    fun `test diff preview shows no unavailable fallback text`() {
        view.show(
            Permission(
                id = "perm_no_patch",
                sessionId = "ses",
                name = "edit",
                patterns = listOf("src/A.kt"),
                always = emptyList(),
                meta = PermissionMeta(
                    fileDiffs = listOf(
                        PermissionFileDiff(
                            file = "src/A.kt",
                            patch = null,
                            additions = 3,
                            deletions = 1,
                        )
                    ),
                ),
            )
        )

        val text = allText(view)
        assertTrue("Should render target file in editor", view.codeLabelsForTest().single().text.containsPath("src/A.kt"))
        assertEquals("Should render target file once in labels, got: $text", 1, pathOccurrences(text, "src/A.kt"))
        // No "unavailable" fallback text expected in new design
        assertFalse("Should not render unavailable fallback, got: $text", text.contains("unavailable"))
        val badge = view.diffViewsForTest().single().badgeForTest()
        assertEquals("-1", badge.removedLabelForTest().text)
        assertEquals("+3", badge.addedLabelForTest().text)
        assertFalse(view.diffViewsForTest().single().openDiffEnabledForTest())
    }

    fun `test multiple diffs render as one expandable group`() {
        view.show(
            Permission(
                id = "perm_multi_diff",
                sessionId = "ses",
                name = "edit",
                patterns = listOf("src/A.kt", "src/B.kt"),
                always = emptyList(),
                meta = PermissionMeta(
                    fileDiffs = listOf(
                        PermissionFileDiff(
                            file = "src/A.kt",
                            patch = "@@ -1 +1 @@\n-a\n+b",
                            additions = 1,
                            deletions = 1,
                        ),
                        PermissionFileDiff(
                            file = "src/B.kt",
                            patch = "@@ -2 +2 @@\n-c\n+d",
                            additions = 2,
                            deletions = 3,
                        ),
                    ),
                ),
            )
        )

        val diffs = view.diffViewsForTest()
        assertEquals("Expected one grouped diff view", 1, diffs.size)
        assertEquals("-4", diffs.single().badgeForTest().removedLabelForTest().text)
        assertEquals("+3", diffs.single().badgeForTest().addedLabelForTest().text)
        assertEquals("2 files", diffs.single().countTextForTest())
        // Patch content should not be in text
        val text = allText(view)
        assertFalse("Should not render patch markers, got: $text", text.contains("@@"))

        diffs.single().expand()

        val editors = diffs.single().codeEditorsForTest()
        assertEquals(2, editors.size)
        val expanded = editors.joinToString("\n") { it.text }
        assertTrue("Should render first file diff after expansion, got: $expanded", expanded.contains("a"))
        assertTrue("Should render first file diff after expansion, got: $expanded", expanded.contains("b"))
        assertTrue("Should render second file diff after expansion, got: $expanded", expanded.contains("c"))
        assertTrue("Should render second file diff after expansion, got: $expanded", expanded.contains("d"))
        assertFalse("Should strip hunk markers in editor preview, got: $expanded", expanded.contains("@@"))
        val labels = findAll<JBLabel>(diffs.single()).map { it.text }
        assertTrue("Multi-file permission diffs should render filenames as plain text", labels.contains("A.kt"))
        assertTrue("Multi-file permission diffs should render filenames as plain text", labels.contains("B.kt"))
        assertTrue("Permission diffs should not render filenames as links", findAll<FileLinkLabel>(diffs.single()).isEmpty())
    }

    fun `test rule controls render collapsed when candidates exist`() {
        view.show(
            Permission(
                id = "perm7",
                sessionId = "ses",
                name = "edit",
                patterns = listOf("*.kt"),
                always = listOf("src/**"),
                meta = PermissionMeta(
                    ruleDecisions = listOf(
                        PermissionRuleCandidate("*.kt", defaultDecision = PermissionRuleDecision.DENIED),
                        PermissionRuleCandidate("src/**", PermissionRuleDecision.APPROVED),
                    ),
                ),
            )
        )

        val text = allText(view)
        assertTrue("Should contain rules title, got: $text", text.contains("Auto-approve Rules"))
        assertFalse("Rules should be collapsed by default", view.rulesForTest().isExpanded())
        assertTrue("Rules body should be lazy", view.rulesForTest().commandFieldsForTest().isEmpty())

        view.rulesForTest().toggle()

        val approve = view.rulesForTest().approveButtonsForTest()
        val deny = view.rulesForTest().denyButtonsForTest()
        assertEquals(2, approve.size)
        assertEquals(2, deny.size)
        assertEquals("Add to allowed", approve[0].toolTipText)
        assertEquals("Remove from allowed", approve[1].toolTipText)
        assertEquals("Add to denied", deny[1].toolTipText)
        val commands = view.rulesForTest().commandFieldsForTest()
        assertEquals(2, commands.size)
        assertEquals("*.kt", commands[0].text)
        assertEquals("src/**", commands[1].text)
        layoutTree(view)
        val hintY = SwingUtilities.convertPoint(view.rulesForTest().hintLabelsForTest()[0], 0, 0, view).y
        val fieldY = SwingUtilities.convertPoint(commands[0], 0, 0, view).y
        assertTrue("Rule hint should render below the controls row", hintY > fieldY)
        assertTrue(allText(view).contains("Future matching calls will use the default permission setting: Reject."))
        assertTrue(allText(view).contains("This request and future matching calls will be allowed."))
        assertEquals("Allow once", view.runButtonForTest().text)
        assertEquals("Reject", view.denyButtonForTest().text)
        assertEquals("Expected exactly 6 buttons including rule toggles", 6, buttons(view).size)
        view.runButtonForTest().doClick()
        assertNull(replies.single().third)
    }

    fun `test no rule controls render when no candidates`() {
        view.show(permission())

        val text = allText(view)
        assertFalse("Should not contain rules title, got: $text", text.contains("Auto-approve Rules"))
        assertFalse(view.rulesForTest().isVisible)
        assertEquals("Allow once", view.runButtonForTest().text)
    }

    fun `test responding state disables buttons`() {
        view.show(
            Permission(
                id = "perm8",
                sessionId = "ses",
                name = "edit",
                patterns = listOf("*.kt"),
                always = emptyList(),
                meta = PermissionMeta(),
                state = PermissionRequestState.RESPONDING,
            )
        )

        assertFalse(view.runButtonForTest().isEnabled)
        assertFalse(view.denyButtonForTest().isEnabled)
    }

    fun `test responding state keeps buttons disabled when rules change`() {
        view.show(
            Permission(
                id = "perm_responding_rules",
                sessionId = "ses",
                name = "bash",
                patterns = listOf("git status"),
                always = listOf("git status"),
                meta = PermissionMeta(
                    ruleDecisions = listOf(PermissionRuleCandidate("git status")),
                ),
                state = PermissionRequestState.RESPONDING,
            )
        )

        view.rulesForTest().update(listOf(PermissionRuleCandidate("git status", PermissionRuleDecision.APPROVED)))

        assertFalse(view.runButtonForTest().isEnabled)
        assertFalse(view.denyButtonForTest().isEnabled)
    }

    fun `test responding state shows responding message`() {
        view.show(
            Permission(
                id = "perm_responding",
                sessionId = "ses",
                name = "edit",
                patterns = listOf("*.kt"),
                always = emptyList(),
                meta = PermissionMeta(),
                state = PermissionRequestState.RESPONDING,
            )
        )

        val text = allText(view)
        assertTrue("Should show responding message, got: $text", text.contains("Sending response"))
    }

    fun `test error state shows error message`() {
        view.show(
            Permission(
                id = "perm_error",
                sessionId = "ses",
                name = "edit",
                patterns = listOf("*.kt"),
                always = emptyList(),
                meta = PermissionMeta(),
                message = "Boom",
                state = PermissionRequestState.ERROR,
            )
        )

        val text = allText(view)
        assertTrue("Should show error message, got: $text", text.contains("Boom"))
        // ERROR state should keep buttons enabled so user can retry
        assertTrue(view.runButtonForTest().isEnabled)
        assertTrue(view.denyButtonForTest().isEnabled)
    }

    fun `test error state shows fallback error text when no message`() {
        view.show(
            Permission(
                id = "perm_error_fallback",
                sessionId = "ses",
                name = "edit",
                patterns = listOf("*.kt"),
                always = emptyList(),
                meta = PermissionMeta(),
                message = null,
                state = PermissionRequestState.ERROR,
            )
        )

        val text = allText(view)
        assertTrue("Should show fallback error text, got: $text", text.contains("Failed to send"))
    }

    fun `test allow button uses bundle text and replies once`() {
        view.show(permission())

        // run button (previously "Allow") should trigger once reply
        view.runButtonForTest().doClick()

        assertEquals(1, replies.size)
        assertEquals("once", replies.single().second.reply)
        assertNull(replies.single().third)
    }

    fun `test deny button uses bundle text and rejects`() {
        view.show(permission())

        view.denyButtonForTest().doClick()

        assertEquals(1, replies.size)
        assertEquals("reject", replies.single().second.reply)
        assertNull(replies.single().third)
    }

    fun `test approved rule changes label and replies with rules`() {
        view.show(
            Permission(
                id = "perm_rules",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(
                    command = "git add .",
                    ruleDecisions = listOf(
                        PermissionRuleCandidate("git *"),
                        PermissionRuleCandidate("git add *"),
                    ),
                ),
            )
        )

        assertEquals("Allow once", view.runButtonForTest().text)
        view.rulesForTest().toggle()
        view.rulesForTest().approveButtonsForTest()[1].doClick()

        assertEquals("Allow", view.runButtonForTest().text)
        assertEquals("Reject", view.denyButtonForTest().text)
        assertTrue(view.runButtonForTest().isEnabled)
        assertFalse(view.denyButtonForTest().isEnabled)
        assertTrue(allText(view).contains("This request and future matching calls will be allowed."))
        view.runButtonForTest().doClick()

        assertEquals(1, replies.size)
        assertEquals("perm_rules", replies.single().first)
        assertEquals("once", replies.single().second.reply)
        assertEquals(listOf("git add *"), replies.single().third?.approvedAlways)
        assertEquals(emptyList<String>(), replies.single().third?.deniedAlways)
    }

    fun `test denied rule changes label and replies with denied rules`() {
        view.show(
            Permission(
                id = "perm_deny_rules",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(
                    command = "git clean -fd",
                    ruleDecisions = listOf(PermissionRuleCandidate("git clean *")),
                ),
            )
        )

        view.rulesForTest().toggle()
        view.rulesForTest().approveButtonsForTest()[0].doClick()
        assertEquals("Remove from allowed", view.rulesForTest().approveButtonsForTest()[0].toolTipText)
        view.rulesForTest().denyButtonsForTest()[0].doClick()

        assertEquals("Remove from denied", view.rulesForTest().denyButtonsForTest()[0].toolTipText)
        assertEquals("Allow", view.runButtonForTest().text)
        assertEquals("Reject", view.denyButtonForTest().text)
        assertFalse(view.runButtonForTest().isEnabled)
        assertTrue(view.denyButtonForTest().isEnabled)
        assertTrue(allText(view).contains("This request and future matching calls will be rejected."))
        view.denyButtonForTest().doClick()

        assertEquals("reject", replies.single().second.reply)
        assertEquals(emptyList<String>(), replies.single().third?.approvedAlways)
        assertEquals(listOf("git clean *"), replies.single().third?.deniedAlways)
    }

    fun `test reject with changed rules replies with rules`() {
        view.show(
            Permission(
                id = "perm_reject_rules",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(
                    command = "git push",
                    ruleDecisions = listOf(PermissionRuleCandidate("git push *")),
                ),
            )
        )

        view.rulesForTest().toggle()
        view.rulesForTest().denyButtonsForTest()[0].doClick()
        view.denyButtonForTest().doClick()

        assertEquals("reject", replies.single().second.reply)
        assertEquals(emptyList<String>(), replies.single().third?.approvedAlways)
        assertEquals(listOf("git push *"), replies.single().third?.deniedAlways)
    }

    fun `test active rule toggle clears back to allow once`() {
        view.show(
            Permission(
                id = "perm_clear_rules",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(
                    command = "git status",
                    ruleDecisions = listOf(PermissionRuleCandidate("git status")),
                ),
            )
        )

        view.rulesForTest().toggle()
        view.rulesForTest().approveButtonsForTest()[0].doClick()
        view.rulesForTest().approveButtonsForTest()[0].doClick()

        assertEquals("Add to allowed", view.rulesForTest().approveButtonsForTest()[0].toolTipText)
        assertEquals("Allow once", view.runButtonForTest().text)
        view.runButtonForTest().doClick()
        assertNull(replies.single().third)
    }

    fun `test rules expansion persists for new view`() {
        view.show(
            Permission(
                id = "perm_persist_rules",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(
                    command = "pwd",
                    ruleDecisions = listOf(PermissionRuleCandidate("pwd")),
                ),
            )
        )

        view.rulesForTest().toggle()
        assertTrue(KiloPluginSettings.getPermissionRulesExpanded())

        val next = PermissionView(reply = { id, dto, rules -> replies.add(Triple(id, dto, rules)) })
        try {
            next.show(
                Permission(
                    id = "perm_persist_rules_next",
                    sessionId = "ses",
                    name = "bash",
                    patterns = emptyList(),
                    always = emptyList(),
                    meta = PermissionMeta(
                        command = "pwd",
                        ruleDecisions = listOf(PermissionRuleCandidate("pwd")),
                    ),
                )
            )
            assertTrue(next.rulesForTest().isExpanded())
            assertEquals(1, next.rulesForTest().commandFieldsForTest().size)
        } finally {
            next.dispose()
        }
    }

    // ------ shared card shell ------

    fun `test view contains DialogView after show`() {
        view.show(permission())

        val panels = findAll<DialogView>(view)
        assertTrue("Expected a DialogView after show", panels.isNotEmpty())
    }

    fun `test permission icon is rendered in header`() {
        view.show(permission())

        val labels = findAll<JBLabel>(view)
        assertTrue(
            "Expected permission warning icon in header",
            labels.any { it.icon == AllIcons.General.Warning },
        )
    }

    fun `test permission description renders as content row`() {
        view.show(
            Permission(
                id = "perm_desc",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(
                    command = "bun test",
                    raw = mapOf("description" to "Run the targeted tests"),
                ),
            )
        )

        val text = allText(view)
        assertTrue("Expected description content row, got: $text", text.contains("Run the targeted tests"))
        assertTrue("Expected permission header, got: $text", text.contains("Permission required"))
    }

    // ------ button types ------

    fun `test run button uses default style key`() {
        view.show(permission())

        val btn = view.runButtonForTest()
        assertEquals(true, btn.getClientProperty(DarculaButtonUI.DEFAULT_STYLE_KEY))
    }

    fun `test deny button does not have default style key`() {
        view.show(permission())

        val btn = view.denyButtonForTest()
        val key = btn.getClientProperty(DarculaButtonUI.DEFAULT_STYLE_KEY)
        assertTrue("Deny should not be primary", key == null || key == false)
    }

    fun `test session question buttons use question surface background`() {
        view.show(permission())

        assertEquals(SessionUiStyle.View.Surface.bgColor(), view.runButtonForTest().background)
        assertEquals(SessionUiStyle.View.Surface.bgColor(), view.denyButtonForTest().background)
    }

    // ------ code labels use transcript style ------

    fun `test code label uses ui font family after applyStyle`() {
        view.show(
            Permission(
                id = "perm_codefont",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(command = "git log"),
            )
        )
        val style = SessionEditorStyle.create(family = "Courier New", size = 18)
        view.applyStyle(style)

        val labels = view.codeLabelsForTest()
        assertNotNull("Should have at least one code label for command", labels.firstOrNull())
        assertEquals("Code label font family should use editor family", style.editorFont.name, labels[0].font.name)
        assertEquals(style.editorFont.size, labels[0].font.size)
    }

    fun `test permission header uses headerFont not editor font family`() {
        view.show(
            Permission(
                id = "perm_font",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(command = "ls"),
            )
        )
        val style = SessionEditorStyle.create(family = "Courier New", size = 18)
        view.applyStyle(style)

        val header = view.headerFontForTest()
        assertFalse("Permission header should not use editor font family", header.name == "Courier New")
        assertTrue("Permission header should be bold", header.isBold)
        assertEquals("Permission header should equal headerFont", style.headerFont, header)
    }

    fun `test command editor uses markdown code block background`() {
        view.show(
            Permission(
                id = "perm_bg",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(command = "pwd"),
            )
        )

        val labels = view.codeLabelsForTest()
        assertFalse("Expected code labels", labels.isEmpty())
        assertEquals(MdCommon.defaults(SessionEditorStyle.current()).preBg, labels[0].background)
    }

    fun `test command editor is retained and disposed`() {
        val base = EditorFactory.getInstance().allEditors.size
        view.show(
            Permission(
                id = "perm_retain",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(command = "git status"),
            )
        )
        val editor = view.codeLabelsForTest().single()
        editor.getEditor(true)
        val count = EditorFactory.getInstance().allEditors.size

        repeat(40) { i ->
            view.show(
                Permission(
                    id = "perm_retain",
                    sessionId = "ses",
                    name = "bash",
                    patterns = emptyList(),
                    always = emptyList(),
                    meta = PermissionMeta(command = "echo $i"),
                    state = if (i % 2 == 0) PermissionRequestState.PENDING else PermissionRequestState.RESPONDING,
                )
            )
            assertSame(editor, view.codeLabelsForTest().single())
            view.codeLabelsForTest().single().getEditor(true)
            assertEquals(count, EditorFactory.getInstance().allEditors.size)
        }

        view.hideView()
        UIUtil.dispatchAllInvocationEvents()

        assertTrue(view.codeLabelsForTest().isEmpty())
        assertEquals(base, EditorFactory.getInstance().allEditors.size)
    }

    fun `test rule command field uses editor font after applyStyle`() {
        view.show(
            Permission(
                id = "perm_rule_codefont",
                sessionId = "ses",
                name = "bash",
                patterns = emptyList(),
                always = emptyList(),
                meta = PermissionMeta(
                    command = "git log --oneline -10",
                    ruleDecisions = listOf(PermissionRuleCandidate("git log *")),
                ),
            )
        )
        val style = SessionEditorStyle.create(family = "Courier New", size = 18)
        view.applyStyle(style)
        view.rulesForTest().toggle()

        val field = view.rulesForTest().commandFieldsForTest().single()
        assertEquals("git log *", field.text)
        assertEquals(style.editorFont.name, field.font.name)
        assertEquals(style.editorFont.size, field.font.size)
    }

    fun `test rule command fields are retained and disposed`() {
        val base = EditorFactory.getInstance().allEditors.size
        view.show(permissionWithRules("perm_rules_retain", listOf("git status *", "git push *")))
        view.rulesForTest().toggle()

        val fields = view.rulesForTest().commandFieldsForTest()
        assertEquals(2, fields.size)
        fields.forEach { it.getEditor(true) }
        val count = EditorFactory.getInstance().allEditors.size
        val components = componentCount(view.rulesForTest())

        repeat(40) {
            view.show(permissionWithRules("perm_rules_retain", listOf("git status *", "git push *")))

            val next = view.rulesForTest().commandFieldsForTest()
            assertEquals(2, next.size)
            assertSame(fields[0], next[0])
            assertSame(fields[1], next[1])
            assertEquals(components, componentCount(view.rulesForTest()))
            next.forEach { it.getEditor(true) }
            assertEquals(count, EditorFactory.getInstance().allEditors.size)
        }

        view.hideView()
        UIUtil.dispatchAllInvocationEvents()

        assertTrue(view.rulesForTest().commandFieldsForTest().isEmpty())
        assertEquals(base, EditorFactory.getInstance().allEditors.size)
    }

    fun `test diff editors are lazy and disposed after churn`() {
        val base = EditorFactory.getInstance().allEditors.size

        repeat(20) { i ->
            view.show(
                Permission(
                    id = "perm_diff_$i",
                    sessionId = "ses",
                    name = "edit",
                    patterns = listOf("src/A.kt"),
                    always = emptyList(),
                    meta = PermissionMeta(
                        fileDiffs = listOf(
                            PermissionFileDiff(
                                file = "src/A.kt",
                                patch = "@@ -1 +1 @@\n-old$i\n+new$i",
                                additions = 1,
                                deletions = 1,
                            ),
                        ),
                    ),
                ),
            )
            val diff = view.diffViewsForTest().single()
            assertFalse(diff.bodyCreated())
            diff.expand()
            diff.codeEditorsForTest().forEach { it.getEditor(true) }
            view.hideView()
            UIUtil.dispatchAllInvocationEvents()
            assertEquals(base, EditorFactory.getInstance().allEditors.size)
        }
    }

    fun `test diff view is retained and keeps expansion across same-request re-render`() {
        fun request(state: PermissionRequestState) = Permission(
            id = "perm_retain_diff",
            sessionId = "ses",
            name = "edit",
            patterns = listOf("src/A.kt"),
            always = emptyList(),
            meta = PermissionMeta(
                fileDiffs = listOf(
                    PermissionFileDiff(
                        file = "src/A.kt",
                        patch = "@@ -1 +1 @@\n-old\n+new",
                        additions = 1,
                        deletions = 1,
                    ),
                ),
            ),
            state = state,
        )

        view.show(request(PermissionRequestState.PENDING))
        val diff = view.diffViewsForTest().single()
        diff.expand()
        assertTrue(diff.isExpanded())

        // The RESPONDING tick re-renders the same request; the card must survive so the
        // expanded inline preview is not torn down.
        view.show(request(PermissionRequestState.RESPONDING))

        assertSame(diff, view.diffViewsForTest().single())
        assertTrue("Expanded preview should persist across re-render", diff.isExpanded())
    }

    fun `test stale rule command fields are released on rebuild`() {
        val base = EditorFactory.getInstance().allEditors.size
        view.show(permissionWithRules("perm_rules_rebuild", listOf("git status *")))
        view.rulesForTest().toggle()
        view.rulesForTest().commandFieldsForTest().single().getEditor(true)
        val count = EditorFactory.getInstance().allEditors.size

        repeat(20) { i ->
            view.show(permissionWithRules("perm_rules_rebuild", listOf("git command $i *")))

            val fields = view.rulesForTest().commandFieldsForTest()
            assertEquals(1, fields.size)
            fields.single().getEditor(true)
            assertEquals(count, EditorFactory.getInstance().allEditors.size)
        }

        view.hideView()
        UIUtil.dispatchAllInvocationEvents()

        assertTrue(view.rulesForTest().commandFieldsForTest().isEmpty())
        assertEquals(base, EditorFactory.getInstance().allEditors.size)
    }

    private fun permission() = Permission(
        id = "perm1",
        sessionId = "ses_test",
        name = "edit",
        patterns = listOf("*.kt"),
        always = emptyList(),
        meta = PermissionMeta(),
        message = "Review file changes",
    )

    private fun permissionWithRules(id: String, patterns: List<String>) = Permission(
        id = id,
        sessionId = "ses_test",
        name = "bash",
        patterns = emptyList(),
        always = emptyList(),
        meta = PermissionMeta(
            command = "git status",
            ruleDecisions = patterns.map { PermissionRuleCandidate(it) },
        ),
    )

    private fun buttons(root: Container): List<AbstractButton> = root.components.flatMap { comp ->
        val item = if (comp is AbstractButton) listOf(comp) else emptyList()
        if (comp is Container) item + buttons(comp) else item
    }

    private fun textAreas(root: Container): List<JBTextArea> = buildList {
        fun visit(component: java.awt.Component) {
            if (component is JBTextArea) add(component)
            if (component is Container) component.components.forEach(::visit)
        }
        visit(root)
    }

    private fun allText(root: Container): String = buildString {
        fun collect(c: Container) {
            for (comp in c.components) {
                if (!comp.isVisible) continue
                if (comp is javax.swing.text.JTextComponent) append(comp.text).append(" ")
                if (comp is javax.swing.JLabel) append(comp.text).append(" ")
                if (comp is AbstractButton) append(comp.text).append(" ")
                if (comp is Container) collect(comp)
            }
        }
        collect(root)
    }

    private fun layoutTree(root: Container) {
        root.setSize(900, 600)
        fun layout(node: Container) {
            node.doLayout()
            for (child in node.components) {
                if (child is Container) layout(child)
            }
        }
        layout(root)
    }

    private fun componentCount(root: Container): Int =
        1 + root.components.sumOf { if (it is Container) componentCount(it) else 1 }

    private fun occurrences(text: String, token: String): Int {
        if (token.isEmpty()) return 0
        return text.split(token).size - 1
    }

    private fun String.containsPath(path: String) = pathOccurrences(this, path) > 0

    private fun pathOccurrences(text: String, path: String): Int = occurrences(text.replace("<wbr>", ""), path)

    private inline fun <reified T> findAll(root: Container): List<T> = findAllCls(root, T::class.java)

    private fun <T> findAllCls(root: Container, cls: Class<T>): List<T> {
        val result = mutableListOf<T>()
        if (cls.isInstance(root)) result.add(cls.cast(root))
        for (child in root.components) {
            if (cls.isInstance(child)) result.add(cls.cast(child))
            if (child is Container && child !is AbstractButton) {
                result.addAll(findAllCls(child, cls))
            }
        }
        return result
    }
}
