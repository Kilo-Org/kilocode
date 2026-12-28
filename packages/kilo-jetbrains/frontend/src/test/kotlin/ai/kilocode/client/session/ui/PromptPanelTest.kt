package ai.kilocode.client.session.ui

import ai.kilocode.client.actions.SpeechInputAction
import ai.kilocode.client.session.SpinnerIcon
import ai.kilocode.client.session.ui.style.SessionEditorStyle
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.model.PromptAttachment
import ai.kilocode.client.session.ui.attachment.AttachmentCard
import ai.kilocode.client.session.ui.attachment.AttachmentCardItem
import ai.kilocode.client.session.ui.style.SessionUiStyle
import ai.kilocode.client.session.ui.prompt.KiloPromptCompletionProvider
import ai.kilocode.client.session.ui.prompt.MentionAction
import ai.kilocode.client.session.ui.prompt.PROMPT_ATTACHMENT_PASTE_HANDLER_KEY
import ai.kilocode.client.session.ui.prompt.PromptAttachmentPasteHandler
import ai.kilocode.client.session.ui.prompt.PromptAttachmentPasteProvider
import ai.kilocode.client.session.ui.prompt.PromptDataKeys
import ai.kilocode.client.session.ui.prompt.PromptPanel
import ai.kilocode.client.session.ui.prompt.SessionIssue
import ai.kilocode.client.session.ui.prompt.SessionIssueAction
import ai.kilocode.client.session.ui.prompt.PromptTextPasteProvider
import ai.kilocode.client.session.ui.prompt.SlashAction
import ai.kilocode.client.session.ui.selection.SessionSelection
import ai.kilocode.client.speech.SpeechCapture
import ai.kilocode.client.test.CopyProviderSink
import ai.kilocode.client.testing.FakeWorkspaceRpcApi
import ai.kilocode.client.ui.LiveBadgeIcon
import ai.kilocode.rpc.dto.CommandDto
import ai.kilocode.rpc.dto.FileSearchResultDto
import ai.kilocode.rpc.dto.KiloWorkspaceStateDto
import ai.kilocode.rpc.dto.KiloWorkspaceStatusDto
import ai.kilocode.rpc.dto.PromptPartDto
import ai.kilocode.rpc.dto.WorkspaceFileDto
import com.intellij.ide.actions.UndoRedoAction
import com.intellij.icons.AllIcons
import com.intellij.codeInsight.lookup.Lookup
import com.intellij.codeInsight.lookup.LookupManager
import com.intellij.codeInsight.lookup.LookupPositionStrategy
import com.intellij.codeInsight.lookup.impl.LookupImpl
import com.intellij.notification.Notification
import com.intellij.notification.NotificationType
import com.intellij.notification.Notifications
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionPlaces
import com.intellij.openapi.actionSystem.ActionUiKind
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.actionSystem.DataKey
import com.intellij.openapi.actionSystem.DataSink
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.actionSystem.IdeActions
import com.intellij.openapi.actionSystem.KeyboardShortcut
import com.intellij.openapi.actionSystem.PlatformCoreDataKeys
import com.intellij.openapi.actionSystem.Shortcut
import com.intellij.openapi.actionSystem.UiDataProvider
import com.intellij.openapi.actionSystem.ex.ActionUtil
import com.intellij.openapi.actionSystem.impl.SimpleDataContext
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.editor.DefaultLanguageHighlighterColors
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.editor.FoldRegion
import com.intellij.openapi.editor.HighlighterColors
import com.intellij.openapi.editor.SpellCheckingEditorCustomizationProvider
import com.intellij.openapi.editor.actions.PasteAction
import com.intellij.openapi.editor.colors.CodeInsightColors
import com.intellij.openapi.editor.colors.EditorColorsManager
import com.intellij.openapi.editor.colors.EditorColorsScheme
import com.intellij.openapi.editor.ex.EditorEx
import com.intellij.openapi.editor.markup.TextAttributes
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.fileTypes.PlainTextFileType
import com.intellij.openapi.fileTypes.PlainTextLanguage
import com.intellij.openapi.keymap.Keymap
import com.intellij.openapi.keymap.KeymapManager
import com.intellij.openapi.keymap.KeymapUtil
import com.intellij.testFramework.PlatformTestUtil
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.testFramework.replaceService
import com.intellij.ui.AnimatedIcon
import com.intellij.ui.EditorTextField
import com.intellij.ui.EditorCustomization
import com.intellij.ui.LanguageTextField
import com.intellij.ui.components.JBLabel
import com.intellij.util.Producer
import com.intellij.util.ui.EmptyIcon
import com.intellij.ui.scale.JBUIScale
import com.intellij.util.DocumentUtil
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.UIUtil
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import java.awt.BorderLayout
import java.awt.Color
import java.awt.Component
import java.awt.Container
import java.awt.DefaultKeyboardFocusManager
import java.awt.Font
import java.awt.KeyboardFocusManager
import java.awt.datatransfer.DataFlavor
import java.awt.datatransfer.StringSelection
import java.awt.datatransfer.Transferable
import java.awt.event.FocusEvent
import java.awt.event.InputEvent
import java.awt.event.KeyEvent
import java.awt.event.MouseEvent
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64
import javax.imageio.ImageIO
import javax.swing.JButton
import javax.swing.JComponent
import javax.swing.JPanel
import javax.swing.ImageIcon
import javax.swing.ScrollPaneConstants
import javax.swing.SwingUtilities
import javax.swing.KeyStroke

private const val FLOATING = "com.intellij.openapi.editor.toolbar.floating.EditorFloatingToolbar"

@Suppress("UnstableApiUsage")
class PromptPanelTest : BasePlatformTestCase() {
    private val roots = mutableListOf<SessionRootPanel>()
    private lateinit var scope: CoroutineScope
    private lateinit var rpc: FakeWorkspaceRpcApi
    private lateinit var workspaces: KiloWorkspaceService

    override fun setUp() {
        super.setUp()
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        rpc = FakeWorkspaceRpcApi()
        workspaces = KiloWorkspaceService(scope, rpc)
    }

    override fun tearDown() {
        try {
            roots.asReversed().forEach { it.removeNotify() }
            roots.clear()
            scope.cancel()
        } finally {
            super.tearDown()
        }
    }

    fun `test prompt input uses transcript font settings`() {
        val style = SessionEditorStyle.current()
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val font = panel.inputFont()

        assertEquals(style.transcriptFont.name, font.name)
        assertEquals(style.transcriptFont.size, font.size)
    }

    fun `test prompt input uses prompt background`() {
        val style = SessionEditorStyle.current()
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })

        assertEquals(SessionUiStyle.View.Prompt.bgColor(style), panel.defaultFocusedComponent.background)
    }

    fun `test prompt editor hides floating toolbar`() {
        val control = toolbarControl()
        realize(control, 260, 400)
        UIUtil.dispatchAllInvocationEvents()

        assertTrue(hasFloatingToolbar(control.getEditor(false)!!.component))

        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })

        realize(panel, 260, 400)
        UIUtil.dispatchAllInvocationEvents()
        val editor = (panel.defaultFocusedComponent as EditorTextField).getEditor(false)!!

        assertFalse(hasFloatingToolbar(editor.component))
    }

    fun `test prompt editor disables spellchecking`() {
        var applied: EditorEx? = null
        val provider = object : SpellCheckingEditorCustomizationProvider() {
            override fun getDisabledCustomization(): EditorCustomization {
                return EditorCustomization { ed -> applied = ed }
            }
        }
        ApplicationManager.getApplication().replaceService(
            SpellCheckingEditorCustomizationProvider::class.java,
            provider,
            testRootDisposable,
        )
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })

        realize(panel, 260, 400)
        val editor = (panel.defaultFocusedComponent as EditorTextField).getEditor(false)!!

        assertSame(editor, applied)
    }

    fun `test prompt editor horizontal insets use dedicated prompt inset`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })

        realize(panel, 260, 400)
        val editor = (panel.defaultFocusedComponent as EditorTextField).getEditor(false)!!
        val ins = editor.scrollPane.viewportBorder.getBorderInsets(editor.scrollPane)
        val pad = JBUI.scale(SessionUiStyle.View.Prompt.EDITOR_HORIZONTAL_INSET)

        assertEquals(pad, ins.left)
        assertEquals(pad, ins.right)
    }

    fun `test prompt shell right padding matches bottom padding`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val shell = panel.shellForTest()
        val ins = shell.border.getBorderInsets(shell)

        assertEquals(JBUI.scale(SessionUiStyle.View.Prompt.SHELL_HORIZONTAL_PADDING), ins.left)
        assertEquals(JBUI.scale(SessionUiStyle.View.Prompt.SHELL_VERTICAL_PADDING), ins.bottom)
        assertEquals(ins.bottom, ins.right)
    }

    fun `test prompt focus outline follows editor focus`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        realize(panel, 260, 400)
        panel.setBounds(0, 0, 260, panel.preferredSize.height)
        panel.doLayout()

        val editor = (panel.defaultFocusedComponent as EditorTextField).getEditor(false)!!
        val current = KeyboardFocusManager.getCurrentKeyboardFocusManager()
        val focus = TestFocusManager()
        KeyboardFocusManager.setCurrentKeyboardFocusManager(focus)
        try {
            assertEquals(SessionUiStyle.View.Prompt.separator().rgb, paint(panel, panel.width / 2, 0).rgb)

            focus.focus(editor.contentComponent)
            editor.contentComponent.focusListeners.forEach {
                it.focusGained(FocusEvent(editor.contentComponent, FocusEvent.FOCUS_GAINED))
            }

            assertTrue(SessionUiStyle.View.Prompt.separator().rgb != paint(panel, panel.width / 2, 0).rgb)
            assertEquals(JBUI.CurrentTheme.Focus.focusColor().rgb, paint(panel, panel.width / 2, 1).rgb)
            assertEquals(JBUI.CurrentTheme.Focus.focusColor().rgb, paint(panel, 1, panel.height / 2).rgb)
            assertEquals(JBUI.CurrentTheme.Focus.focusColor().rgb, paint(panel, panel.width - 1, panel.height / 2).rgb)
        } finally {
            KeyboardFocusManager.setCurrentKeyboardFocusManager(current)
        }
    }

    fun `test editor tab prompt reserves focus inset and paints session backdrop`() {
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            onEnhance = { _, _ -> },
            hostedInEditorTab = true,
        )
        realize(panel, 260, 400)
        panel.setBounds(0, 0, 260, panel.preferredSize.height)
        panel.doLayout()
        val ins = panel.insets

        assertEquals(JBUI.scale(SessionUiStyle.View.Prompt.FOCUS_WIDTH), ins.bottom)
        assertEquals(ins.bottom, ins.left)
        assertEquals(ins.bottom, ins.right)
        assertEquals(SessionUiStyle.Colors.sessionBackground().rgb, paint(panel, 0, panel.height / 2).rgb)
        assertEquals(SessionUiStyle.Colors.sessionBackground().rgb, paint(panel, panel.width - 1, panel.height / 2).rgb)
        assertEquals(SessionUiStyle.Colors.sessionBackground().rgb, paint(panel, panel.width / 2, panel.height - 1).rgb)

        val editor = (panel.defaultFocusedComponent as EditorTextField).getEditor(false)!!
        val current = KeyboardFocusManager.getCurrentKeyboardFocusManager()
        val focus = TestFocusManager()
        KeyboardFocusManager.setCurrentKeyboardFocusManager(focus)
        try {
            focus.focus(editor.contentComponent)
            editor.contentComponent.focusListeners.forEach {
                it.focusGained(FocusEvent(editor.contentComponent, FocusEvent.FOCUS_GAINED))
            }

            assertEquals(
                JBUI.CurrentTheme.Focus.focusColor().rgb,
                paint(panel, panel.width / 2, panel.height - 1 - ins.bottom).rgb,
            )
            assertEquals(
                JBUI.CurrentTheme.Focus.focusColor().rgb,
                paint(panel, ins.left + 1, panel.height / 2).rgb,
            )
            assertEquals(
                JBUI.CurrentTheme.Focus.focusColor().rgb,
                paint(panel, panel.width - ins.right - 1, panel.height / 2).rgb,
            )
        } finally {
            KeyboardFocusManager.setCurrentKeyboardFocusManager(current)
        }
    }

    fun `test applyStyle updates prompt input and height`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val style = SessionEditorStyle.create(family = "Courier New", size = 26)

        panel.applyStyle(style)

        assertEquals(style.transcriptFont.name, panel.inputFont().name)
        assertEquals(style.transcriptFont.size, panel.inputFont().size)
        assertTrue(panel.preferredSize.height >= 26)
    }

    fun `test applyStyle refreshes prompt editor chrome colors`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val bg = Color(0x21, 0x32, 0x43)
        val scheme = EditorColorsManager.getInstance().globalScheme.clone() as EditorColorsScheme
        scheme.setAttributes(
            HighlighterColors.TEXT,
            TextAttributes(Color(0xEA, 0xEA, 0xEA), bg, null, null, Font.PLAIN),
        )
        scheme.setAttributes(
            DefaultLanguageHighlighterColors.DOC_CODE_BLOCK,
            TextAttributes(null, bg, null, null, Font.PLAIN),
        )
        val style = SessionEditorStyle.create(scheme = scheme)
        val promptBg = SessionUiStyle.View.Prompt.bgColor(style)

        realize(panel, 260, 400)
        val editor = (panel.defaultFocusedComponent as EditorTextField).getEditor(false)!!
        editor.scrollPane.background = Color.BLACK
        editor.scrollPane.viewport.background = Color.BLACK
        editor.contentComponent.background = Color.BLACK

        panel.applyStyle(style)

        assertEquals(promptBg, panel.defaultFocusedComponent.background)
        assertEquals(promptBg, editor.backgroundColor)
        assertEquals(promptBg, editor.scrollPane.background)
        assertEquals(promptBg, editor.scrollPane.viewport.background)
        assertEquals(promptBg, editor.contentComponent.background)
    }

    fun `test prompt editor grows when lines are added`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val editor = panel.defaultFocusedComponent as EditorTextField
        val min = editor.preferredSize.height

        realize(panel, 260, 400)
        editor.text = "one\ntwo\nthree\nfour\nfive"

        assertTrue(editor.preferredSize.height > min)
    }

    fun `test prompt editor keeps compact empty minimum`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val editor = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        val view = editor.getEditor(false)!!
        val min = view.lineHeight * SessionUiStyle.View.Prompt.EDITOR_LINES +
            JBUI.scale(SessionUiStyle.View.Prompt.EDITOR_CHROME)

        assertEquals(min, editor.preferredSize.height)
    }

    fun `test empty prompt ignores narrow placeholder preferred height`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val editor = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 80, 400)
        UIUtil.dispatchAllInvocationEvents()
        val view = editor.getEditor(false)!!
        val min = view.lineHeight * SessionUiStyle.View.Prompt.EDITOR_LINES +
            JBUI.scale(SessionUiStyle.View.Prompt.EDITOR_CHROME)

        assertEquals(min, editor.preferredSize.height)
    }

    fun `test empty prompt minimum ignores user scale factor`() {
        // The empty-prompt minimum is line height (ide scale) plus scaled chrome. Under a
        // raised user scale factor it must equal that computed minimum, not a doubled value.
        val original = JBUIScale.scale(1f)
        try {
            JBUIScale.setUserScaleFactorForTest(2f)
            val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
            val editor = panel.defaultFocusedComponent as EditorTextField

            realize(panel, 400, 400)
            UIUtil.dispatchAllInvocationEvents()
            val view = editor.getEditor(false)!!
            val min = view.lineHeight * SessionUiStyle.View.Prompt.EDITOR_LINES +
                JBUI.scale(SessionUiStyle.View.Prompt.EDITOR_CHROME)

            assertEquals(min, editor.preferredSize.height)
        } finally {
            JBUIScale.setUserScaleFactorForTest(original)
        }
    }

    fun `test empty prompt panel stays compact at narrow width`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val editor = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 80, 900)
        UIUtil.dispatchAllInvocationEvents()
        val chrome = (panel.shellForTest().preferredSize.height - editor.preferredSize.height).coerceAtLeast(0)
        val ins = panel.insets

        assertEquals(editor.preferredSize.height + chrome + ins.top + ins.bottom, panel.preferredSize.height)
        assertTrue(panel.preferredSize.height < 180)
    }

    fun `test prompt editor grows when single line wraps`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val editor = panel.defaultFocusedComponent as EditorTextField
        val min = editor.preferredSize.height

        realize(panel, 180, 400)
        editor.text = List(80) { "wrapped" }.joinToString(" ")
        UIUtil.dispatchAllInvocationEvents()

        assertTrue(editor.preferredSize.height > min)
    }

    fun `test enhanced prompt result resizes wrapped input`() {
        var complete: ((Result<String>) -> Unit)? = null
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, done -> complete = done })
        val editor = panel.defaultFocusedComponent as EditorTextField
        val min = editor.preferredSize.height
        panel.setReady(true)
        realize(panel, 180, 400)
        editor.text = "draft"

        enhanceButton(panel).doClick()
        complete!!(Result.success(List(80) { "enhanced" }.joinToString(" ")))
        UIUtil.dispatchAllInvocationEvents()

        assertTrue(editor.preferredSize.height > min)
    }

    fun `test empty enhance explanation resizes wrapped input`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val editor = panel.defaultFocusedComponent as EditorTextField
        val min = editor.preferredSize.height
        panel.setReady(true)
        realize(panel, 80, 400)

        enhanceButton(panel).doClick()
        UIUtil.dispatchAllInvocationEvents()

        assertTrue(editor.preferredSize.height > min)
        assertEquals(KiloBundle.message("prompt.action.enhance.description"), editor.text)
    }

    fun `test prompt shell height is capped by session root`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val editor = panel.defaultFocusedComponent as EditorTextField
        val root = realize(panel, 260, 600)

        editor.text = (1..40).joinToString("\n") { "line $it" }
        root.doLayout()
        panel.doLayout()
        UIUtil.dispatchAllInvocationEvents()

        val chrome = (panel.preferredSize.height - editor.preferredSize.height).coerceAtLeast(0)
        assertTrue(editor.preferredSize.height <= root.height / 3 - chrome + 1)
        assertEquals(
            ScrollPaneConstants.VERTICAL_SCROLLBAR_AS_NEEDED,
            editor.getEditor(false)!!.scrollPane.verticalScrollBarPolicy,
        )
    }

    fun `test attachment strip is included in session root cap`() {
        val plain = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val attached = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        realize(plain, 260, 600)
        realize(attached, 260, 600)
        val plainEditor = plain.defaultFocusedComponent as EditorTextField
        val attachedEditor = attached.defaultFocusedComponent as EditorTextField

        plainEditor.text = (1..40).joinToString("\n") { "line $it" }
        attached.addAttachmentForTest(PromptAttachment("a", "a.txt", "text/plain", "file:///tmp/a.txt"))
        attachedEditor.text = (1..40).joinToString("\n") { "line $it" }
        UIUtil.dispatchAllInvocationEvents()

        assertTrue(attachedEditor.preferredSize.height < plainEditor.preferredSize.height)
    }

    fun `test prompt editor hides scrollbars until content overflows cap`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        realize(panel, 180, 400)

        val field = panel.defaultFocusedComponent as EditorTextField
        val editor = field.getEditor(false)!!

        assertEquals(ScrollPaneConstants.VERTICAL_SCROLLBAR_NEVER, editor.scrollPane.verticalScrollBarPolicy)
        assertEquals(ScrollPaneConstants.HORIZONTAL_SCROLLBAR_NEVER, editor.scrollPane.horizontalScrollBarPolicy)
        assertTrue(editor.settings.isUseSoftWraps)
        assertFalse(editor.settings.isPaintSoftWraps)
        assertFalse(editor.settings.isBlockCursor)

        field.text = (1..40).joinToString("\n") { "line $it" }
        UIUtil.dispatchAllInvocationEvents()

        assertEquals(ScrollPaneConstants.VERTICAL_SCROLLBAR_AS_NEEDED, editor.scrollPane.verticalScrollBarPolicy)
        assertEquals(ScrollPaneConstants.HORIZONTAL_SCROLLBAR_NEVER, editor.scrollPane.horizontalScrollBarPolicy)

        field.text = "short"
        UIUtil.dispatchAllInvocationEvents()

        assertEquals(ScrollPaneConstants.VERTICAL_SCROLLBAR_NEVER, editor.scrollPane.verticalScrollBarPolicy)
    }

    fun `test prompt editor highlights validated commands and mentions`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField
        rpc.fileResolver = { emptyList() }

        realize(panel, 260, 400)
        field.text = "/new use ${MentionAction.GIT_CHANGES.token} and @unknown "
        field.getEditor(false)!!.caretModel.moveToOffset(field.text.length)
        panel.refreshHighlights()
        waitForSend { spans(field).any { it.first == "@unknown" } }

        val spans = spans(field)
        assertTrue(spans.contains("/new" to DefaultLanguageHighlighterColors.KEYWORD))
        assertTrue(spans.contains(MentionAction.GIT_CHANGES.token to DefaultLanguageHighlighterColors.METADATA))
        assertTrue(spans.contains("@unknown" to CodeInsightColors.WRONG_REFERENCES_ATTRIBUTES))
    }

    fun `test prompt edits after editor recreation dispose the original highlights`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField
        realize(panel, 260, 400)
        panel.setText("/new ${MentionAction.GIT_CHANGES.token} ")
        val before = field.getEditor(false)!!
        val highlights = before.markupModel.allHighlighters.toList()
        assertEquals(2, highlights.size)

        field.setDocument(field.document)
        val editor = field.getEditor(false)!!
        assertNotSame(before, editor)
        assertSame(before.document, editor.document)
        WriteCommandAction.runWriteCommandAction(project) {
            editor.document.insertString(editor.document.textLength, "pasted text")
        }

        assertTrue(highlights.none { it.isValid })
        assertEquals(2, editor.markupModel.allHighlighters.size)
        assertTrue(spans(field).contains("/new" to DefaultLanguageHighlighterColors.KEYWORD))
        assertTrue(spans(field).contains(MentionAction.GIT_CHANGES.token to DefaultLanguageHighlighterColors.METADATA))
    }

    fun `test prompt highlights exist before the first edit`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField
        panel.setText("/new ${MentionAction.GIT_CHANGES.token} ")

        realize(panel, 260, 400)

        assertEquals(2, field.getEditor(false)!!.markupModel.allHighlighters.size)
        assertTrue(spans(field).contains("/new" to DefaultLanguageHighlighterColors.KEYWORD))
        assertTrue(spans(field).contains(MentionAction.GIT_CHANGES.token to DefaultLanguageHighlighterColors.METADATA))
    }

    fun `test prompt highlighters and editors stay bounded across recreation`() {
        val baseline = EditorFactory.getInstance().allEditors.size
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField
        panel.setText("/new ${MentionAction.GIT_CHANGES.token} ")
        val root = realize(panel, 260, 400)
        UIUtil.dispatchAllInvocationEvents()
        val count = components(panel).size

        repeat(100) { index ->
            val before = field.getEditor(false)!!
            val highlights = before.markupModel.allHighlighters.toList()
            if (index % 2 == 0) field.setDocument(field.document)
            if (index % 2 != 0) field.isEnabled = !field.isEnabled
            UIUtil.dispatchAllInvocationEvents()
            val editor = field.getEditor(false)!!
            assertNotSame(before, editor)
            assertSame(before.document, editor.document)
            assertTrue(before.isDisposed)
            assertTrue(highlights.none { it.isValid })
            assertEquals(2, editor.markupModel.allHighlighters.size)
            repeat(2) {
                WriteCommandAction.runWriteCommandAction(project) {
                    editor.document.insertString(editor.document.textLength, "x")
                }
                panel.refreshHighlights()
                assertSame(editor, field.getEditor(false))
                assertEquals(2, editor.markupModel.allHighlighters.size)
            }
            assertSame(field, panel.defaultFocusedComponent)
            assertEquals(count, components(panel).size)
            assertEquals(baseline + 1, EditorFactory.getInstance().allEditors.size)
        }

        val highlights = field.getEditor(false)!!.markupModel.allHighlighters.toList()
        root.removeNotify()
        roots.remove(root)
        UIUtil.dispatchAllInvocationEvents()
        assertTrue(highlights.none { it.isValid })
        assertEquals(baseline, EditorFactory.getInstance().allEditors.size)
    }

    fun `test prompt editor does not expose file editor for platform undo`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        val editor = field.getEditor(false)!!
        val sink = TestSink()
        (field as UiDataProvider).uiDataSnapshot(sink)

        assertNull(sink.file)
        assertSame(true, editor.getUserData(EditorTextField.SUPPLEMENTARY_KEY))
    }

    fun `test prompt editor platform undo redo actions do not throw`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        val editor = field.getEditor(false)!!
        WriteCommandAction.runWriteCommandAction(project) {
            editor.document.insertString(0, "hello")
        }
        assertSame(true, editor.contentComponent.getClientProperty(UndoRedoAction.IGNORE_SWING_UNDO_MANAGER))
        val sink = TestSink()
        (field as UiDataProvider).uiDataSnapshot(sink)
        assertNull(sink.file)

        updatePlatformAction(IdeActions.ACTION_UNDO, editor)
        updatePlatformAction(IdeActions.ACTION_REDO, editor)
        assertEquals("hello", editor.document.text)
    }

    fun `test prompt editor component undo redo shortcuts target prompt editor`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        val editor = field.getEditor(false)!!
        WriteCommandAction.runWriteCommandAction(project) {
            editor.document.insertString(0, "hello")
        }

        invokeComponentAction("Kilo Session Undo", editor)
        assertEquals("", editor.document.text)
        invokeComponentAction("Kilo Session Redo", editor)
        assertEquals("hello", editor.document.text)
    }

    fun `test prompt editor height sync skips bulk document updates`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        val editor = field.getEditor(false)!!
        WriteCommandAction.runWriteCommandAction(project) {
            DocumentUtil.executeInBulk(editor.document, true) {
                editor.document.insertString(0, "hello")
            }
        }
        UIUtil.dispatchAllInvocationEvents()

        assertEquals("hello", editor.document.text)
    }

    fun `test prompt editor highlights missing mention as wrong reference`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField
        rpc.fileResolver = { emptyList() }

        realize(panel, 260, 400)
        field.text = "@missing "
        field.getEditor(false)!!.caretModel.moveToOffset(field.text.length)
        panel.refreshHighlights()
        waitForSend { spans(field).contains("@missing" to CodeInsightColors.WRONG_REFERENCES_ATTRIBUTES) }

        assertTrue(spans(field).contains("@missing" to CodeInsightColors.WRONG_REFERENCES_ATTRIBUTES))
    }

    fun `test accepted file mention highlights immediately`() {
        rpc.searchResult = FileSearchResultDto(files = listOf(file("src/deploy.ts")))
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        field.text = "@dep"
        val editor = field.getEditor(false)!!
        editor.caretModel.moveToOffset(field.text.length)

        invokeCompletionAction(editor)
        waitForLookupItems(editor)
        acceptLookup(editor)
        waitForSend { spans(field).contains("@src/deploy.ts" to DefaultLanguageHighlighterColors.METADATA) }

        assertTrue(spans(field).contains("@src/deploy.ts" to DefaultLanguageHighlighterColors.METADATA))
    }

    fun `test invalid edited file mention highlights after caret leaves token`() {
        rpc.searchResult = FileSearchResultDto(files = listOf(file("src/deploy.ts")))
        rpc.fileResolver = { path -> if (path == "src/deploy.ts") listOf(file(path)) else emptyList() }
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        field.text = "@dep"
        val editor = field.getEditor(false)!!
        editor.caretModel.moveToOffset(field.text.length)
        invokeCompletionAction(editor)
        waitForLookupItems(editor)
        acceptLookup(editor)
        waitForSend { spans(field).contains("@src/deploy.ts" to DefaultLanguageHighlighterColors.METADATA) }

        val offset = field.text.indexOf(' ')
        WriteCommandAction.runWriteCommandAction(project) {
            editor.document.insertString(offset, "x")
        }
        editor.caretModel.moveToOffset(offset + 1)
        UIUtil.dispatchAllInvocationEvents()
        editor.caretModel.moveToOffset(field.text.length)
        waitForSend { spans(field).contains("@src/deploy.tsx" to CodeInsightColors.WRONG_REFERENCES_ATTRIBUTES) }

        assertTrue(spans(field).contains("@src/deploy.tsx" to CodeInsightColors.WRONG_REFERENCES_ATTRIBUTES))
    }

    fun `test prompt clear removes prompt highlighters`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        field.text = "use ${MentionAction.GIT_CHANGES.token}"
        UIUtil.dispatchAllInvocationEvents()
        assertEquals(1, field.getEditor(false)!!.markupModel.allHighlighters.size)

        panel.clear()
        UIUtil.dispatchAllInvocationEvents()

        assertEquals(0, field.getEditor(false)!!.markupModel.allHighlighters.size)
    }

    fun `test prompt highlighters stay bounded across edits`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        repeat(50) {
            field.text = if (it % 2 == 0) {
                "/new ${MentionAction.GIT_CHANGES.token}"
            } else {
                "/new ${MentionAction.GIT_CHANGES.token} now"
            }
            UIUtil.dispatchAllInvocationEvents()
            assertTrue(field.getEditor(false)!!.markupModel.allHighlighters.size <= 2)
        }
    }

    fun `test prompt local completion shortcut opens mention lookup`() {
        rpc.searchResult = ai.kilocode.rpc.dto.FileSearchResultDto(
            files = listOf(ai.kilocode.rpc.dto.WorkspaceFileDto("src/deploy.ts", "deploy.ts")),
        )
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        field.text = "@dep"
        val editor = field.getEditor(false)!!
        editor.caretModel.moveToOffset(field.text.length)

        invokeCompletionAction(editor)
        val items = waitForLookupItems(editor)

        assertTrue("items=$items", items.contains("src/deploy.ts"))
    }

    fun `test prompt local completion shortcut opens slash lookup`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        field.text = "/ne"
        val editor = field.getEditor(false)!!
        editor.caretModel.moveToOffset(field.text.length)

        invokeCompletionAction(editor)
        val items = waitForLookupItems(editor)

        assertTrue("items=$items", items.contains("new"))
    }

    fun `test slash lookup reopens while typing after it closes`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        // The whole-token set does not open a lookup (matches a paste / programmatic set, not typing).
        field.text = "/n"
        val editor = field.getEditor(false)!!
        editor.caretModel.moveToOffset(field.text.length)
        assertNull("no lookup expected before typing", LookupManager.getActiveLookup(editor))

        // A single keystroke inside the slash token reopens the completion, simulating the popup
        // having closed during fast typing.
        WriteCommandAction.runWriteCommandAction(project) {
            editor.document.insertString(editor.caretModel.offset, "e")
        }
        editor.caretModel.moveToOffset(editor.document.textLength)

        val items = waitForLookupItems(editor)
        assertTrue("items=$items", items.contains("new"))
    }

    fun `test slash lookup refreshes when server commands load`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        field.text = "/deploy"
        val editor = field.getEditor(false)!!
        editor.caretModel.moveToOffset(field.text.length)

        invokeCompletionAction(editor)
        val before = waitForLookupItems(editor)
        assertFalse("before=$before", before.contains("deploy"))

        rpc.state.value = KiloWorkspaceStateDto(KiloWorkspaceStatusDto.READY, commands = listOf(CommandDto("deploy")))

        assertTrue("expected deploy after load", waitForLookupItem(editor, "deploy"))
    }

    fun `test prompt completion lookup is positioned above caret`() {
        rpc.searchResult = FileSearchResultDto(
            files = listOf(WorkspaceFileDto("src/deploy.ts", "deploy.ts")),
        )
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> }, completion = completion())
        val field = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        field.text = "@dep"
        val editor = field.getEditor(false)!!
        editor.caretModel.moveToOffset(field.text.length)

        invokeCompletionAction(editor)
        waitForLookupItems(editor)
        val lookup = LookupManager.getActiveLookup(editor) as? LookupImpl ?: error("missing lookup")

        assertEquals(LookupPositionStrategy.ONLY_ABOVE, lookup.presentation.positionStrategy)
    }

    fun `test prompt editor shrinks when lines are removed`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val editor = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        val min = editor.preferredSize.height
        editor.text = "one\ntwo\nthree\nfour\nfive"
        assertTrue(editor.preferredSize.height > min)

        editor.text = "one"

        assertEquals(min, editor.preferredSize.height)
    }

    fun `test prompt editor shrinks after clear`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val editor = panel.defaultFocusedComponent as EditorTextField

        realize(panel, 260, 400)
        val min = editor.preferredSize.height
        editor.text = "one\ntwo\nthree\nfour\nfive"
        assertTrue(editor.preferredSize.height > min)

        panel.clear()

        assertEquals(min, editor.preferredSize.height)
    }

    fun `test prompt editor exposes selection copy provider`() {
        val selection = SessionSelection()
        val panel = PromptPanel(project = project, selection = selection, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val editor = panel.defaultFocusedComponent as EditorTextField
        val host = JPanel()
        host.add(panel)
        host.addNotify()
        try {
            editor.text = "alpha prompt"

            editor.getEditor(true)!!.selectionModel.setSelection(0, 5)
            val sink = TestSink()
            (editor as UiDataProvider).uiDataSnapshot(sink)
            sink.copy!!.performCopy(DataContext.EMPTY_CONTEXT)

            assertEquals("alpha", CopyPasteManager.getInstance().getContents(DataFlavor.stringFlavor))
        } finally {
            editor.getEditor(false)?.let(EditorFactory.getInstance()::releaseEditor)
            selection.dispose()
        }
    }

    fun `test prompt editor copies full content without selection`() {
        val selection = SessionSelection()
        val panel = PromptPanel(project = project, selection = selection, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val editor = panel.defaultFocusedComponent as EditorTextField
        val host = JPanel()
        host.add(panel)
        host.addNotify()
        try {
            editor.text = "alpha prompt"

            val sink = TestSink()
            (editor as UiDataProvider).uiDataSnapshot(sink)
            sink.copy!!.performCopy(DataContext.EMPTY_CONTEXT)

            assertEquals("alpha prompt", CopyPasteManager.getInstance().getContents(DataFlavor.stringFlavor))
        } finally {
            editor.getEditor(false)?.let(EditorFactory.getInstance()::releaseEditor)
            selection.dispose()
        }
    }

    fun `test attachment only prompt can send`() {
        var sent = false
        val panel = PromptPanel(project, { text, files ->
            sent = text.isBlank() && files.single().url == "file:///tmp/a.png"
        }, {}, { _, _ -> })
        panel.setReady(true)

        panel.addAttachmentForTest(PromptAttachment("a", "a.png", "image/png", "file:///tmp/a.png"))
        panel.send()
        waitForSend { sent }

        assertTrue(sent)
    }

    fun `test dialog prompt hides runtime submit and approve controls`() {
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            onEnhance = { _, _ -> },
            rounded = false,
            showSubmit = false,
            approve = false,
        )

        assertFalse(components(panel).contains(panel.buttonForTest()))
        // The session menu (auto-approve + sharing) has nothing to offer before a session exists,
        // same reasoning as hiding the auto-approve shield itself.
        assertFalse(buttons(panel).any { it.accessibleContext.accessibleName == KiloBundle.message("prompt.action.menu") })
    }

    fun `test session menu button shown by default and does not throw without a registered action`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })

        val menu = buttons(panel).single { it.accessibleContext.accessibleName == KiloBundle.message("prompt.action.menu") }
        assertEquals(KiloBundle.message("prompt.action.menu"), menu.toolTipText)

        // Kilo.Session.PromptMenu is not registered with ActionManager in the test fixture (the
        // plugin's declared actions never are — see SessionContextMenuActionsTest), so this exercises
        // the null-guard in showMenu() rather than a real popup.
        menu.doClick()
    }

    fun `test dialog prompt with hidden submit still offers speech input`() {
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            cs = scope,
            speechCapture = SpeechCaptureStub(),
            onTranscribe = { "dictated prompt" },
            showSubmit = false,
        )
        panel.setReady(true)

        assertTrue(buttons(panel).contains(speechButton(panel)))
        assertFalse(buttons(panel).contains(panel.buttonForTest()))
    }

    fun `test hidden submit button still exposes send context from editor`() {
        var sent: String? = null
        val panel = PromptPanel(
            project = project,
            onSend = { text, _ -> sent = text },
            onAbort = {},
            onEnhance = { _, _ -> },
            showSubmit = false,
        )
        val editor = panel.defaultFocusedComponent as EditorTextField
        panel.setReady(true)
        editor.text = "create it"

        val sink = TestSink()
        (editor as UiDataProvider).uiDataSnapshot(sink)
        val send = sink.send as ai.kilocode.client.session.ui.prompt.SendPromptContext
        assertTrue(send.isSendEnabled)
        send.send()
        waitForSend { sent != null }

        assertEquals("create it", sent)
    }

    fun `test submit resolves mentions from current text`() {
        var text: String? = null
        var sent: List<PromptPartDto>? = null
        val part = PromptPartDto(type = "file", mime = "text/plain", url = "file:///repo/src/x.kt")
        val panel = PromptPanel(
            project = project,
            onSend = { _, files -> sent = files },
            onAbort = {},
            onEnhance = { _, _ -> },
            onMentions = { value ->
                text = value
                listOf(part)
            },
        )
        val editor = panel.defaultFocusedComponent as EditorTextField
        panel.setReady(true)

        editor.text = "read @src/x.kt"
        panel.send()
        waitForSend { sent != null }

        assertEquals("read @src/x.kt", text)
        assertEquals(listOf(part), sent)
    }

    fun `test cancelling submit mention resolution re-enables send`() {
        val entered = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<Unit>()
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            onEnhance = { _, _ -> },
            onMentions = {
                entered.complete(Unit)
                gate.await()
                emptyList()
            },
            cs = scope,
        )
        val editor = panel.defaultFocusedComponent as EditorTextField
        panel.setReady(true)
        editor.text = "send @file"

        panel.send()
        waitForSend { entered.isCompleted && !panel.isSendEnabled }
        scope.cancel(CancellationException("test cancellation"))
        waitForSend { panel.isSendEnabled }

        assertTrue(panel.isSendEnabled)
    }

    fun `test clear removes attachments`() {
        val panel = PromptPanel(project, { _, _ -> }, {}, { _, _ -> })

        panel.addAttachmentForTest(PromptAttachment("a", "a.txt", "text/plain", "file:///tmp/a.txt"))
        assertEquals(1, panel.attachmentCountForTest())

        panel.clear()

        assertEquals(0, panel.attachmentCountForTest())
    }

    fun `test removed attachment can be added again`() {
        val item = PromptAttachment("a", "a.txt", "text/plain", "file:///tmp/a.txt")
        val panel = PromptPanel(project, { _, _ -> }, {}, { _, _ -> })

        panel.addAttachmentForTest(item)
        attachmentRemoveButton(panel, item).doClick()
        panel.addAttachmentForTest(item)

        assertEquals(1, panel.attachmentCountForTest())
    }

    fun `test attachment card is compact icon only with tooltip metadata and hover remove`() {
        val item = PromptAttachment("a", "a.txt", "text/plain", "file:///tmp/a%20b.txt")
        val panel = PromptPanel(project, { _, _ -> }, {}, { _, _ -> })

        panel.addAttachmentForTest(item)

        val button = attachmentRemoveButton(panel, item)
        val card = attachmentCard(panel)

        assertFalse(button.isVisible)
        assertTrue(card.toolTipText.contains("a.txt"))
        assertTrue(card.toolTipText.contains("text/plain"))
        assertTrue(card.toolTipText.contains("/tmp/a b.txt"))
        assertFalse(card.toolTipText.contains("file:///"))
        assertTrue(card.toolTipText.startsWith("<html>"))
        assertTrue(card.toolTipText.contains("Name: a.txt<br>Type: text/plain<br>Location: /tmp/a b.txt"))
        assertFalse(labels(card).any { it.text == "a.txt" || it.text == "text/plain" || it.text == "/tmp/a b.txt" })
        assertTrue(components(card).filterIsInstance<javax.swing.JComponent>().any { it !== button && it.toolTipText == card.toolTipText })
        assertEquals(JBUI.scale(SessionUiStyle.View.Attachment.CARD_WIDTH), card.preferredSize.width)
        assertEquals(JBUI.scale(SessionUiStyle.View.Attachment.CARD_HEIGHT), card.preferredSize.height)
        assertEquals(0, card.getComponentZOrder(button))

        val label = labels(card).first()
        label.dispatchEvent(MouseEvent(label, MouseEvent.MOUSE_ENTERED, System.currentTimeMillis(), 0, 1, 1, 0, false))

        assertTrue(button.isVisible)
        val icon = button.icon
        button.dispatchEvent(MouseEvent(button, MouseEvent.MOUSE_ENTERED, System.currentTimeMillis(), 0, 1, 1, 0, false))
        assertNotSame(icon, button.icon)
        button.dispatchEvent(MouseEvent(button, MouseEvent.MOUSE_EXITED, System.currentTimeMillis(), 0, 1, 1, 0, false))
        assertSame(icon, button.icon)
    }

    fun `test attachment tooltip hides embedded binary content`() {
        val item = PromptAttachment("a", "a.png", "image/png", "data:image/png;base64,aGVsbG8=")
        val panel = PromptPanel(project, { _, _ -> }, {}, { _, _ -> })

        panel.addAttachmentForTest(item)

        val tip = attachmentCard(panel).toolTipText

        assertTrue(tip.contains("Name: a.png"))
        assertTrue(tip.contains("Type: image/png"))
        assertTrue(tip.contains("Location: ${KiloBundle.message("prompt.attachment.embedded")}"))
        assertFalse(tip.contains("data:image/png"))
        assertFalse(tip.contains("base64"))
        assertFalse(tip.contains("aGVsbG8="))
    }

    fun `test attachment child click opens item`() {
        var opened = false
        val card = AttachmentCard(
            AttachmentCardItem("a.txt", "text/plain", "file:///tmp/a.txt"),
            open = { opened = true },
        )

        val label = labels(card).first()
        label.dispatchEvent(MouseEvent(label, MouseEvent.MOUSE_CLICKED, System.currentTimeMillis(), 0, 1, 1, 1, false))

        assertTrue(opened)
    }

    fun `test attachment card previews embedded image data`() {
        val image = BufferedImage(2, 2, BufferedImage.TYPE_INT_ARGB)
        val out = ByteArrayOutputStream()
        ImageIO.write(image, "png", out)
        val card = AttachmentCard(
            AttachmentCardItem("a.png", "image/png", "data:image/png;base64,${Base64.getEncoder().encodeToString(out.toByteArray())}"),
        )

        card.addNotify()
        repeat(20) {
            UIUtil.dispatchAllInvocationEvents()
            if (labels(card).any { it.icon is ImageIcon }) return@repeat
            Thread.sleep(20)
        }

        assertTrue(labels(card).any { it.icon is ImageIcon })
    }

    fun `test reasoning picker hides when variants are empty`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })

        panel.reasoning.setItems(emptyList())

        assertFalse(panel.reasoning.isVisible)
    }

    fun `test reasoning picker shows selected variant`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })

        panel.reasoning.setItems(listOf(ReasoningPicker.Item("low", "Low"), ReasoningPicker.Item("high", "High")), "high")

        assertTrue(panel.reasoning.isVisible)
        assertEquals("high", panel.reasoning.selectedForTest()?.id)
        assertEquals("High ▾", panel.reasoning.text)
    }

    fun `test reasoning picker cycle advances and wraps`() {
        val picker = ReasoningPicker()
        var selected: ReasoningPicker.Item? = null
        picker.onSelect = { selected = it }
        picker.setItems(listOf(ReasoningPicker.Item("low", "Low"), ReasoningPicker.Item("high", "High")), "low")

        picker.cycle()
        assertEquals("high", picker.selectedForTest()?.id)
        assertEquals("high", selected?.id)

        picker.cycle()
        assertEquals("low", picker.selectedForTest()?.id)
    }

    fun `test reasoning picker canCycle is false when hidden or single variant`() {
        val picker = ReasoningPicker()

        picker.setItems(emptyList())
        assertFalse(picker.canCycle())

        picker.setItems(listOf(ReasoningPicker.Item("low", "Low")), "low")
        assertFalse(picker.canCycle())

        picker.setItems(listOf(ReasoningPicker.Item("low", "Low"), ReasoningPicker.Item("high", "High")), "low")
        assertTrue(picker.canCycle())
    }

    fun `test reasoning picker aligns unchecked rows`() {
        val picker = ReasoningPicker()
        val low = ReasoningPicker.Item("low", "Low")
        val high = ReasoningPicker.Item("high", "High")

        picker.setItems(listOf(low, high), "high")

        val icon = picker.iconForTest(low)
        assertTrue(icon is EmptyIcon)
        assertSame(AllIcons.Actions.Checked, picker.iconForTest(high))
        assertEquals(AllIcons.Actions.Checked.iconWidth, icon.iconWidth)
        assertEquals(AllIcons.Actions.Checked.iconHeight, icon.iconHeight)
    }

    fun `test reset visibility can be toggled`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })

        panel.setResetVisible(true)

        assertTrue(panel.resetVisibleForTest())
    }

    fun `test session issues button is hidden when there are no issues`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })

        panel.setIssues(emptyList())

        assertFalse(panel.issuesButtonForTest().isVisible)
    }

    fun `test session issues button appears for an actionable issue`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val issue = SessionIssue("mcp-auth:anaconda", "Anaconda MCP", listOf(SessionIssueAction("Sign in") {}))

        panel.setIssues(listOf(issue))
        realize(panel, 260, 400)
        panel.setBounds(0, 0, 260, panel.preferredSize.height)
        layoutTree(panel)

        val button = panel.issuesButtonForTest()
        assertTrue(button.isVisible)
        assertEquals(KiloBundle.message("prompt.issues.title"), button.toolTipText)
        assertEquals(listOf(issue), panel.issuesForTest())
        val point = SwingUtilities.convertPoint(button.parent, button.location, panel.shellForTest())
        assertTrue("issues button should be in the right half", point.x > panel.shellForTest().width / 2)
        assertTrue("issues button should be in the top half", point.y < panel.shellForTest().height / 2)
    }

    fun `test session issues keep multiple future actions`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val issues = listOf(
            SessionIssue("mcp-auth:anaconda", "Anaconda MCP", listOf(SessionIssueAction("Sign in") {})),
            SessionIssue("other", "Other provider", listOf(SessionIssueAction("Resolve") {})),
        )

        panel.setIssues(issues)

        assertEquals(issues, panel.issuesForTest())
    }

    fun `test session issue action invokes its supplied recovery`() {
        var clicked = false
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val issue = SessionIssue(
            "mcp-auth:anaconda",
            "Anaconda MCP",
            listOf(
                SessionIssueAction("Sign in") { clicked = true },
                SessionIssueAction("Open in Settings") {},
            ),
        )
        panel.setIssues(listOf(issue))
        val provider = panel.issueActions().single() as DefaultActionGroup
        val actions = provider.getChildren(null)
        assertEquals("Anaconda MCP", provider.templatePresentation.text)
        assertEquals(listOf("Sign in", "Open in Settings"), actions.map { it.templatePresentation.text })
        assertTrue(actions.all { it.templatePresentation.icon == null })
        val action = actions.first()

        action.actionPerformed(
            AnActionEvent.createEvent(
                action,
                DataContext.EMPTY_CONTEXT,
                null,
                ActionPlaces.UNKNOWN,
                ActionUiKind.NONE,
                null,
            ),
        )

        assertTrue(clicked)
    }

    /**
     * Mirrors `SessionUi.mcpAuthIssue(name, busy = true)`: while a sign-in is in flight the
     * composer must offer a way out instead of only a disabled "Signing in..." entry.
     */
    fun `test a busy session issue offers a disabled sign in entry alongside an enabled cancel`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        var cancelled = false
        val issue = SessionIssue(
            "mcp-auth:anaconda",
            "Anaconda MCP",
            listOf(
                SessionIssueAction("Signing in\u2026", enabled = false) {},
                SessionIssueAction("Cancel") { cancelled = true },
                SessionIssueAction("Open in Settings") {},
            ),
        )
        panel.setIssues(listOf(issue))
        val provider = panel.issueActions().single() as DefaultActionGroup
        val actions = provider.getChildren(null)
        assertEquals(listOf("Signing in\u2026", "Cancel", "Open in Settings"), actions.map { it.templatePresentation.text })

        fun eventFor(action: AnAction) =
            AnActionEvent.createEvent(action, DataContext.EMPTY_CONTEXT, null, ActionPlaces.UNKNOWN, ActionUiKind.NONE, null)
        val signIn = actions[0]
        val cancel = actions[1]
        val signInEvent = eventFor(signIn)
        val cancelEvent = eventFor(cancel)
        signIn.update(signInEvent)
        cancel.update(cancelEvent)
        assertFalse("Signing in... must stay disabled while busy", signInEvent.presentation.isEnabled)
        assertTrue("Cancel must be clickable while busy", cancelEvent.presentation.isEnabled)

        cancel.actionPerformed(cancelEvent)

        assertTrue(cancelled)
    }

    fun `test prompt editor exposes send context`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val sink = TestSink()

        (panel.defaultFocusedComponent as UiDataProvider).uiDataSnapshot(sink)

        assertSame(panel, sink.send)
    }

    fun `test prompt button exposes send context`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val sink = TestSink()

        (panel.buttonForTest() as UiDataProvider).uiDataSnapshot(sink)

        assertSame(panel, sink.send)
    }

    fun `test prompt paste provider invokes registered handler`() {
        val editor = createEditor()
        val item = FileListTransferable(listOf(File.createTempFile("kilo-paste", ".txt")))
        var seen: Transferable? = null
        editor.putUserData(PROMPT_ATTACHMENT_PASTE_HANDLER_KEY, PromptAttachmentPasteHandler { seen = it })

        try {
            PromptAttachmentPasteProvider().performPaste(pasteContext(editor, item))

            assertSame(item, seen)
        } finally {
            EditorFactory.getInstance().releaseEditor(editor)
        }
    }

    fun `test file list paste adds attachment`() {
        val panel = PromptPanel(project, { _, _ -> }, {}, { _, _ -> })
        val file = File.createTempFile("kilo-paste", ".txt")
        file.writeText("hello")

        PlatformTestUtil.waitForFuture(panel.processPasteForTest(FileListTransferable(listOf(file))))
        UIUtil.dispatchAllInvocationEvents()

        assertEquals(1, panel.attachmentCountForTest())
    }

    fun `test frontend text file attachment stays file reference`() {
        val file = File.createTempFile("kilo-paste", ".txt")
        file.writeText("hello")

        val item = ai.kilocode.client.session.model.PromptAttachmentExtractor.files(listOf(file)).single()

        assertTrue(item.reference)
        assertTrue(item.url.startsWith("file://"))
        assertEquals(item.url, item.part().url)
    }

    fun `test pasted frontend file sends reference payload`() {
        var sent: ai.kilocode.rpc.dto.PromptPartDto? = null
        val panel = PromptPanel(project, { _, files -> sent = files.single() }, {}, { _, _ -> })
        val file = File.createTempFile("kilo-paste", ".txt")
        file.writeText("hello")
        panel.setReady(true)

        PlatformTestUtil.waitForFuture(panel.processPasteForTest(FileListTransferable(listOf(file))))
        UIUtil.dispatchAllInvocationEvents()
        panel.send()
        waitForSend { sent != null }

        val item = sent!!
        assertEquals("text/plain", item.mime)
        assertEquals(file.toPath().toUri().toString(), item.url)
    }

    fun `test raw image paste adds attachment`() {
        val panel = PromptPanel(project, { _, _ -> }, {}, { _, _ -> })
        val image = BufferedImage(2, 2, BufferedImage.TYPE_INT_ARGB)

        PlatformTestUtil.waitForFuture(panel.processPasteForTest(ImageTransferable(image)))
        UIUtil.dispatchAllInvocationEvents()

        assertEquals(1, panel.attachmentCountForTest())
    }

    fun `test file paste ignores companion image flavor`() {
        val panel = PromptPanel(project, { _, _ -> }, {}, { _, _ -> })
        val file = File.createTempFile("kilo-paste", ".png")
        file.writeBytes(byteArrayOf())
        val image = BufferedImage(2, 2, BufferedImage.TYPE_INT_ARGB)

        PlatformTestUtil.waitForFuture(panel.processPasteForTest(FileImageTransferable(listOf(file), image)))
        UIUtil.dispatchAllInvocationEvents()

        assertEquals(1, panel.attachmentCountForTest())
    }

    fun `test normal text paste is not intercepted`() {
        val editor = createEditor()
        val provider = PromptAttachmentPasteProvider()
        editor.putUserData(PROMPT_ATTACHMENT_PASTE_HANDLER_KEY, PromptAttachmentPasteHandler {})

        try {
            assertFalse(provider.isPasteEnabled(pasteContext(editor, StringSelection("hello"))))
        } finally {
            EditorFactory.getInstance().releaseEditor(editor)
        }
    }

    fun `test large text paste collapses into a single fold region`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)
        val text = (1..20).joinToString("\n") { "line $it" }

        PromptTextPasteProvider().performPaste(pasteContext(ed, StringSelection(text)))

        assertEquals(text, ed.document.text)
        val regions = ed.foldingModel.allFoldRegions
        assertEquals(1, regions.size)
        assertFalse(regions.single().isExpanded)
        assertEquals(KiloBundle.message("prompt.paste.collapsed", 20), regions.single().placeholderText)
        assertEquals(text, panel.text())
    }

    fun `test large text paste replaces the current selection`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)
        WriteCommandAction.runWriteCommandAction(project) {
            ed.document.setText("keep [replace me] keep")
        }
        ed.selectionModel.setSelection(5, 17)
        val text = (1..20).joinToString("\n") { "line $it" }

        PromptTextPasteProvider().performPaste(pasteContext(ed, StringSelection(text)))

        assertEquals("keep $text keep", ed.document.text)
        assertEquals(1, ed.foldingModel.allFoldRegions.size)
    }

    fun `test short text paste is not claimed and creates no fold`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)

        assertFalse(PromptTextPasteProvider().isPasteEnabled(pasteContext(ed, StringSelection("hi\nthere"))))
        assertEquals(0, ed.foldingModel.allFoldRegions.size)
    }

    fun `test each large paste becomes its own fold`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)
        val provider = PromptTextPasteProvider()
        val piles = (1..3).map { pile -> (1..20).joinToString("\n") { "pile $pile line $it" } }

        piles.forEach { provider.performPaste(pasteContext(ed, StringSelection(it))) }

        assertEquals(piles.joinToString(""), ed.document.text)
        val regions = ed.foldingModel.allFoldRegions.sortedBy { it.startOffset }
        assertEquals(3, regions.size)
        assertEquals(listOf(false, false, false), regions.map { it.isExpanded })
        assertEquals(piles.map { KiloBundle.message("prompt.paste.collapsed", 20) }, regions.map { it.placeholderText })
    }

    fun `test pasting the same large text repeatedly keeps every copy folded`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)
        val provider = PromptTextPasteProvider()
        val text = (1..20).joinToString("\n") { "same $it" }

        repeat(3) { provider.performPaste(pasteContext(ed, StringSelection(text))) }

        assertEquals(text.repeat(3), ed.document.text)
        val regions = ed.foldingModel.allFoldRegions
        assertEquals(3, regions.size)
        assertEquals(listOf(false, false, false), regions.map { it.isExpanded })
    }

    fun `test unfolding one paste leaves the others folded`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)
        val provider = PromptTextPasteProvider()
        repeat(3) { pile -> provider.performPaste(pasteContext(ed, StringSelection((1..20).joinToString("\n") { "pile $pile line $it" }))) }
        val middle = ed.foldingModel.allFoldRegions.sortedBy { it.startOffset }[1]

        ed.foldingModel.runBatchFoldingOperation { middle.setExpanded(true) }
        UIUtil.dispatchAllInvocationEvents()

        val regions = ed.foldingModel.allFoldRegions.sortedBy { it.startOffset }
        assertEquals(listOf(false, true, false), regions.map { it.isExpanded })
    }

    fun `test folds survive detach and reattach independently`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val root = realize(panel, 260, 400)
        val field = panel.defaultFocusedComponent as EditorTextField
        val provider = PromptTextPasteProvider()
        repeat(3) { pile ->
            provider.performPaste(pasteContext(field.getEditor(true)!!, StringSelection((1..20).joinToString("\n") { "pile $pile line $it" })))
        }
        val before = field.getEditor(true)!!
        val middle = before.foldingModel.allFoldRegions.sortedBy { it.startOffset }[1]
        before.foldingModel.runBatchFoldingOperation { middle.setExpanded(true) }
        UIUtil.dispatchAllInvocationEvents()

        root.removeNotify()
        root.addNotify()
        UIUtil.dispatchAllInvocationEvents()

        val ed = field.getEditor(true)!!
        val regions = ed.foldingModel.allFoldRegions.sortedBy { it.startOffset }
        assertEquals(3, regions.size)
        assertEquals(listOf(false, true, false), regions.map { it.isExpanded })
    }

    fun `test fold gutter appears only while a paste is tracked`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)

        assertFalse(ed.settings.isFoldingOutlineShown)
        assertEquals(0, ed.gutterComponentEx.preferredSize.width)

        PromptTextPasteProvider().performPaste(pasteContext(ed, StringSelection((1..20).joinToString("\n") { "line $it" })))

        assertTrue(ed.settings.isFoldingOutlineShown)
        assertTrue(ed.gutterComponentEx.preferredSize.width > 0)

        panel.clear()

        assertFalse(ed.settings.isFoldingOutlineShown)
        assertEquals(0, ed.gutterComponentEx.preferredSize.width)
    }

    fun `test deleting a folded paste hides the fold gutter`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)
        PromptTextPasteProvider().performPaste(pasteContext(ed, StringSelection((1..20).joinToString("\n") { "line $it" })))
        assertTrue(ed.settings.isFoldingOutlineShown)

        WriteCommandAction.runWriteCommandAction(project) { ed.document.setText("") }
        UIUtil.dispatchAllInvocationEvents()

        assertEquals(0, ed.foldingModel.allFoldRegions.size)
        assertFalse(ed.settings.isFoldingOutlineShown)
        assertEquals(0, ed.gutterComponentEx.preferredSize.width)
    }

    fun `test deleting one of two pasted blocks keeps the fold gutter`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)
        val provider = PromptTextPasteProvider()
        provider.performPaste(pasteContext(ed, StringSelection((1..20).joinToString("\n") { "first $it" })))
        ed.caretModel.moveToOffset(ed.document.textLength)
        provider.performPaste(pasteContext(ed, StringSelection((1..20).joinToString("\n") { "second $it" })))
        assertEquals(2, ed.foldingModel.allFoldRegions.size)

        val first = ed.foldingModel.allFoldRegions.minBy { it.startOffset }
        WriteCommandAction.runWriteCommandAction(project) {
            ed.document.deleteString(first.startOffset, first.endOffset)
        }
        UIUtil.dispatchAllInvocationEvents()

        assertEquals(1, ed.foldingModel.allFoldRegions.size)
        assertTrue(ed.settings.isFoldingOutlineShown)
    }

    fun `test emptying the draft through setText hides the fold gutter`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)
        PromptTextPasteProvider().performPaste(pasteContext(ed, StringSelection((1..20).joinToString("\n") { "line $it" })))

        panel.setText("")
        UIUtil.dispatchAllInvocationEvents()

        assertFalse(ed.settings.isFoldingOutlineShown)
        assertEquals(0, ed.gutterComponentEx.preferredSize.width)
    }

    fun `test gutter exposes a fold handle for the pasted block`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)
        PromptTextPasteProvider().performPaste(pasteContext(ed, StringSelection((1..20).joinToString("\n") { "line $it" })))

        val handle = foldHandle(ed)

        assertNotNull(handle)
        assertSame(ed.foldingModel.allFoldRegions.single(), handle)
    }

    fun `test a single line paste also gets a fold handle`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)

        PromptTextPasteProvider().performPaste(pasteContext(ed, StringSelection("x".repeat(4001))))

        assertEquals(1, ed.foldingModel.allFoldRegions.size)
        assertTrue(ed.foldingModel.allFoldRegions.single().isGutterMarkEnabledForSingleLine)
        assertNotNull(foldHandle(ed))
    }

    fun `test collapse region shortcut folds an expanded paste back`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val ed = realizedEditor(panel)
        PromptTextPasteProvider().performPaste(pasteContext(ed, StringSelection((1..20).joinToString("\n") { "line $it" })))
        ed.foldingModel.runBatchFoldingOperation { ed.foldingModel.allFoldRegions.single().setExpanded(true) }
        UIUtil.dispatchAllInvocationEvents()
        assertTrue(ed.foldingModel.allFoldRegions.single().isExpanded)

        ed.caretModel.moveToOffset(0)
        val action = ActionManager.getInstance().getAction("CollapseRegion")
        val ctx = SimpleDataContext.builder()
            .add(CommonDataKeys.EDITOR, ed)
            .add(CommonDataKeys.PROJECT, project)
            .build()
        val event = AnActionEvent.createEvent(action, ctx, null, ActionPlaces.UNKNOWN, ActionUiKind.NONE, null)
        ActionUtil.updateAction(action, event)
        ActionUtil.performAction(action, event)
        UIUtil.dispatchAllInvocationEvents()

        assertFalse(ed.foldingModel.allFoldRegions.single().isExpanded)
    }

    fun `test folding a paste back survives detach and reattach`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val root = realize(panel, 260, 400)
        val field = panel.defaultFocusedComponent as EditorTextField
        val text = (1..20).joinToString("\n") { "line $it" }
        PromptTextPasteProvider().performPaste(pasteContext(field.getEditor(true)!!, StringSelection(text)))
        val before = field.getEditor(true)!!
        before.foldingModel.runBatchFoldingOperation { before.foldingModel.allFoldRegions.single().setExpanded(true) }
        before.foldingModel.runBatchFoldingOperation { before.foldingModel.allFoldRegions.single().setExpanded(false) }
        UIUtil.dispatchAllInvocationEvents()

        root.removeNotify()
        root.addNotify()
        UIUtil.dispatchAllInvocationEvents()

        val ed = field.getEditor(true)!!
        assertEquals(text, ed.document.text)
        assertFalse(ed.foldingModel.allFoldRegions.single().isExpanded)
    }

    fun `test an unfolded paste stays unfolded across detach and reattach`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val root = realize(panel, 260, 400)
        val field = panel.defaultFocusedComponent as EditorTextField
        val text = (1..20).joinToString("\n") { "line $it" }
        PromptTextPasteProvider().performPaste(pasteContext(field.getEditor(true)!!, StringSelection(text)))
        val before = field.getEditor(true)!!
        before.foldingModel.runBatchFoldingOperation { before.foldingModel.allFoldRegions.single().setExpanded(true) }
        UIUtil.dispatchAllInvocationEvents()

        root.removeNotify()
        root.addNotify()
        UIUtil.dispatchAllInvocationEvents()

        // The region is restored expanded, so the gutter handle can still fold it back.
        val ed = field.getEditor(true)!!
        assertTrue(ed.foldingModel.allFoldRegions.single().isExpanded)
        assertNotNull(foldHandle(ed))
    }

    fun `test detaching and reattaching the panel keeps the paste collapsed`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val root = realize(panel, 260, 400)
        val field = panel.defaultFocusedComponent as EditorTextField
        val text = (1..20).joinToString("\n") { "line $it" }
        PromptTextPasteProvider().performPaste(pasteContext(field.getEditor(true)!!, StringSelection(text)))

        root.removeNotify()
        root.addNotify()
        UIUtil.dispatchAllInvocationEvents()

        val ed = field.getEditor(true)!!
        assertEquals(text, ed.document.text)
        val regions = ed.foldingModel.allFoldRegions
        assertEquals(1, regions.size)
        assertFalse(regions.single().isExpanded)
    }

    fun `test disabled media model blocks pasted image`() {
        val panel = PromptPanel(project, { _, _ -> }, {}, { _, _ -> })
        panel.setAttachmentEnabled(false)

        PlatformTestUtil.waitForFuture(panel.processPasteForTest(ImageTransferable(BufferedImage(2, 2, BufferedImage.TYPE_INT_ARGB))))
        UIUtil.dispatchAllInvocationEvents()

        assertEquals(0, panel.attachmentCountForTest())
    }

    fun `test disabled media model allows file reference attachment`() {
        val panel = PromptPanel(project, { _, _ -> }, {}, { _, _ -> })
        val file = File.createTempFile("kilo-paste", ".php")
        file.writeText("<?php echo 'hello';")
        val item = ai.kilocode.client.session.model.PromptAttachmentExtractor.files(listOf(file)).single()
        panel.setAttachmentEnabled(false)

        panel.addAttachmentForTest(item)

        assertEquals(1, panel.attachmentCountForTest())
    }

    fun `test text-only prompt rejects restored file drafts and image paste but sends text`() {
        val calls = mutableListOf<Pair<String, List<PromptPartDto>>>()
        val panel = PromptPanel(project, { text, parts -> calls += text to parts }, {}, files = false)
        panel.setReady(true)
        panel.setDraft("plain text", listOf(
            PromptAttachment(id = "notes", name = "notes.txt", mime = "text/plain", url = "file:///tmp/notes.txt", reference = true),
        ))
        assertTrue(panel.attachments().isEmpty())
        PlatformTestUtil.waitForFuture(panel.processPasteForTest(
            ImageTransferable(BufferedImage(2, 2, BufferedImage.TYPE_INT_ARGB)),
        ))
        UIUtil.dispatchAllInvocationEvents()
        assertTrue(panel.attachments().isEmpty())
        val editor = realizedEditor(panel)
        val paste = PromptAttachmentPasteProvider()
        paste.performPaste(pasteContext(editor, ImageTransferable(BufferedImage(2, 2, BufferedImage.TYPE_INT_ARGB))))
        panel.setText("plain text")
        panel.send()
        waitForSend { calls.size == 1 }
        assertEquals("plain text", calls.single().first)
        assertTrue(calls.single().second.isEmpty())
        assertTrue(panel.attachments().isEmpty())
    }

    fun `test prompt button switches between send and stop state`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })

        assertEquals(KeymapUtil.createTooltipText("Send", "Kilo.SendPrompt"), panel.buttonForTest().toolTipText)
        assertFalse(panel.isStopEnabled)

        panel.setBusy(true)

        assertEquals("Stop", panel.buttonForTest().toolTipText)
        assertSame(AllIcons.Actions.Suspend, panel.buttonForTest().icon)
        assertTrue(panel.isStopEnabled)
    }

    fun `test selector tooltips include their cycle shortcut`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })

        assertEquals(KeymapUtil.createTooltipText("Select mode", "Kilo.Session.CycleMode"), panel.mode.toolTipText)
        assertEquals(KeymapUtil.createTooltipText("Select model", "Kilo.Session.CycleModel"), panel.model.toolTipText)
        assertEquals(
            KeymapUtil.createTooltipText("Select reasoning effort", "Kilo.Session.CycleReasoning"),
            panel.reasoning.toolTipText,
        )
    }

    fun `test reset control tooltip includes its shortcut`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        panel.setResetVisible(true)

        val reset = buttons(panel).first { it.accessibleContext.accessibleName == KiloBundle.message("model.picker.reset") }

        assertEquals(KeymapUtil.createTooltipText(KiloBundle.message("model.picker.reset"), "Kilo.Session.ResetModel"), reset.toolTipText)
    }

    fun `test send icon matches scroll button theme colors`() {
        assertTrue(resource("/icons/send.svg").contains("fill=\"#0066B8\""))
        assertTrue(resource("/icons/send_dark.svg").contains("fill=\"#0A7BD8\""))
    }

    // A running session keeps Stop on the button even with a draft (typed, or restored after a send
    // whose turn kept running). The draft can still be queued through the Send shortcut.
    fun `test busy keeps stop on the button while a draft is still sendable`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        panel.setReady(true)
        ApplicationManager.getApplication().invokeAndWait { panel.setText("hello") }
        UIUtil.dispatchAllInvocationEvents()
        assertTrue(panel.isSendEnabled)
        assertNotSame(AllIcons.Actions.Suspend, panel.buttonForTest().icon)

        panel.setBusy(true)

        assertTrue(panel.isSendEnabled)
        assertTrue(panel.isStopEnabled)
        assertSame(AllIcons.Actions.Suspend, panel.buttonForTest().icon)
        val tip = panel.buttonForTest().toolTipText
        assertTrue(tip.contains(KiloBundle.message("prompt.button.stop")))
        val send = KeymapUtil.getFirstKeyboardShortcutText("Kilo.SendPrompt")
        if (send.isNotEmpty()) assertTrue(tip.contains(KiloBundle.message("prompt.button.stop.tooltip.send", send)))

        panel.setBusy(false)

        assertNotSame(AllIcons.Actions.Suspend, panel.buttonForTest().icon)
    }

    fun `test busy keeps stop on the button as attachments come and go`() {
        val item = PromptAttachment("a", "a.png", "image/png", "file:///tmp/a.png")
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        panel.setReady(true)
        panel.setBusy(true)

        assertSame(AllIcons.Actions.Suspend, panel.buttonForTest().icon)

        panel.addAttachmentForTest(item)

        assertTrue(panel.isSendEnabled)
        assertTrue(panel.isStopEnabled)
        assertSame(AllIcons.Actions.Suspend, panel.buttonForTest().icon)

        attachmentRemoveButton(panel, item).doClick()

        assertFalse(panel.isSendEnabled)
        assertSame(AllIcons.Actions.Suspend, panel.buttonForTest().icon)

        panel.addAttachmentForTest(item)
        panel.clear()

        assertFalse(panel.isSendEnabled)
        assertTrue(panel.isStopEnabled)
        assertSame(AllIcons.Actions.Suspend, panel.buttonForTest().icon)
    }


    fun `test auto approve button toggles and updates tooltip`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val button = autoApproveButton(panel)
        var seen: Boolean? = null
        panel.onAutoApproveToggle = { seen = it }

        assertFalse(button.isSelected)
        assertEquals(KiloBundle.message("prompt.action.autoApprove.enable"), button.accessibleContext.accessibleName)
        assertEquals(KiloBundle.message("prompt.action.autoApprove.disabled.tooltip"), button.toolTipText)
        val icon = button.icon

        button.doClick()

        assertEquals(true, seen)

        panel.setAutoApprove(true)

        assertTrue(button.isSelected)
        assertNotSame(icon, button.icon)
        assertEquals(KiloBundle.message("prompt.action.autoApprove.disable"), button.accessibleContext.accessibleName)
        assertEquals(KiloBundle.message("prompt.action.autoApprove.enabled.tooltip"), button.toolTipText)

        button.doClick()

        assertEquals(false, seen)

        panel.setAutoApprove(false)

        assertSame(icon, button.icon)
    }

    fun `test auto approve shield keeps its state and action when restrictions change`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {})
        val button = autoApproveButton(panel)
        val enable = KiloBundle.message("prompt.action.autoApprove.enable")
        val manual = KiloBundle.message("policy.automatic")

        panel.setAutoApprove(false, enabled = false, reason = manual)
        assertFalse(button.isEnabled)
        assertFalse(button.isSelected)
        assertEquals("Auto-approve is disabled. $manual", button.toolTipText)
        assertEquals("$enable. $manual", button.accessibleContext.accessibleName)

        val limit = KiloBundle.message("policy.unrestricted")
        val off = KiloBundle.message("prompt.action.autoApprove.disabled.tooltip")
        panel.setAutoApprove(false, reason = limit)
        assertTrue(button.isEnabled)
        assertEquals("$off $limit", button.toolTipText)
        assertEquals("$enable. $limit", button.accessibleContext.accessibleName)

        val on = KiloBundle.message("prompt.action.autoApprove.enabled.tooltip")
        val disable = KiloBundle.message("prompt.action.autoApprove.disable")
        panel.setAutoApprove(true, reason = limit)
        assertTrue(button.isSelected)
        assertEquals("$on $limit", button.toolTipText)
        assertEquals("$disable. $limit", button.accessibleContext.accessibleName)

        panel.setAutoApprove(true)
        assertEquals(on, button.toolTipText)
        assertEquals(disable, button.accessibleContext.accessibleName)
    }

    fun `test auto approve enhance separator and send buttons sit in order`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val auto = autoApproveButton(panel)
        val enhance = enhanceButton(panel)
        val send = panel.buttonForTest()
        val items = auto.parent.components.toList()
        val sep = items[items.indexOf(enhance) + 2] as JComponent

        assertTrue(SwingUtilities.isDescendingFrom(auto, panel.shellForTest()))
        assertSame(auto.parent, enhance.parent)
        assertSame(auto.parent, send.parent)
        assertEquals(2, items.indexOf(enhance) - items.indexOf(auto))
        assertEquals(4, items.indexOf(send) - items.indexOf(enhance))
        assertEquals(JBUI.scale(1), sep.preferredSize.width)
        assertNotNull(sep.border)
    }

    fun `test speech button records and replaces the current selection`() {
        val capture = SpeechCaptureStub()
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            cs = scope,
            speechCapture = capture,
            onTranscribe = { "dictated prompt" },
        )
        val editor = realizedEditor(panel)
        panel.setReady(true)
        WriteCommandAction.runWriteCommandAction(project) {
            editor.document.setText("keep replace keep")
        }
        editor.selectionModel.setSelection(5, 12)
        val speech = speechButton(panel)
        val items = speech.parent.components.toList()
        val idleIcon = speech.icon

        assertEquals(2, items.indexOf(panel.buttonForTest()) - items.indexOf(speech))

        speech.doClick()
        waitForSend { speech.toolTipText == speechTooltip("prompt.speech.stop") }
        val recording = speech.icon
        assertTrue(recording is LiveBadgeIcon)
        assertSame(AllIcons.CodeWithMe.CwmMicOn, (recording as LiveBadgeIcon).icon)
        speech.doClick()
        waitForSend { panel.text() == "keep dictated prompt keep" }
        assertSame(idleIcon, speech.icon)

        assertEquals(1, capture.starts)
        assertEquals(1, capture.stops)
        assertEquals("keep dictated prompt keep", editor.document.text)
    }

    fun `test speech error uses friendly tooltip and notifies only on transition`() {
        val notes = mutableListOf<Notification>()
        val listener = object : Notifications {
            override fun notify(notification: Notification) {
                notes.add(notification)
            }
        }
        ApplicationManager.getApplication().messageBus.connect(testRootDisposable).subscribe(Notifications.TOPIC, listener)
        project.messageBus.connect(testRootDisposable).subscribe(Notifications.TOPIC, listener)
        val detail = "Kilo Core request failed (500): technical detail"
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            cs = scope,
            speechCapture = SpeechCaptureStub(),
            onTranscribe = { error(detail) },
        )
        panel.setReady(true)
        val speech = speechButton(panel)

        speech.doClick()
        waitForSend { speech.toolTipText == speechTooltip("prompt.speech.stop") }
        speech.doClick()
        waitForSend { speech.toolTipText == KiloBundle.message("prompt.speech.error") && notes.isNotEmpty() }

        assertEquals(KiloBundle.message("prompt.speech.error"), speech.toolTipText)
        assertFalse(speech.toolTipText.contains(detail))
        assertSame(AllIcons.CodeWithMe.CwmMicOff, speech.icon)
        assertEquals(KiloBundle.message("prompt.speech.error.title"), notes.single().title)
        assertFalse(notes.single().content.contains(detail))

        panel.setReady(false)
        panel.setReady(true)
        panel.setReady(false)

        assertEquals(1, notes.size)
        assertTrue(panel.isSpeechEnabled)
        panel.toggleSpeech()
        assertFalse(panel.isSpeechEnabled)
    }

    fun `test speech limit automatically transcribes and shows one localized warning`() {
        val notes = mutableListOf<Notification>()
        val listener = object : Notifications {
            override fun notify(notification: Notification) {
                notes.add(notification)
            }
        }
        ApplicationManager.getApplication().messageBus.connect(testRootDisposable).subscribe(Notifications.TOPIC, listener)
        project.messageBus.connect(testRootDisposable).subscribe(Notifications.TOPIC, listener)
        val capture = SpeechCaptureStub()
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            cs = scope,
            speechCapture = capture,
            onTranscribe = { "truncated prompt" },
        )
        panel.setReady(true)
        val speech = speechButton(panel)

        speech.doClick()
        waitForSend { speech.toolTipText == speechTooltip("prompt.speech.stop") }
        capture.limit()
        capture.limit()
        waitForSend { panel.text() == "truncated prompt" && notes.size == 1 }

        assertEquals(1, capture.stops)
        assertEquals(speechTooltip("prompt.speech.start"), speech.toolTipText)
        assertEquals(KiloBundle.message("prompt.speech.limit", 2), notes.single().title)
        assertEquals(NotificationType.WARNING, notes.single().type)
    }

    fun `test speech action stays enabled while microphone is starting after disconnect`() {
        val capture = PendingSpeechCapture()
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            cs = scope,
            speechCapture = capture,
        )

        assertFalse(panel.isSpeechEnabled)
        panel.setReady(true)
        assertTrue(panel.isSpeechEnabled)
        realizedEditor(panel)
        speechButton(panel).doClick()
        panel.setReady(false)

        assertTrue(panel.isSpeechEnabled)
    }

    fun `test send while recording transcribes and submits an empty draft`() {
        val capture = SpeechCaptureStub()
        var sent: String? = null
        val panel = PromptPanel(
            project = project,
            onSend = { text, _ -> sent = text },
            onAbort = {},
            cs = scope,
            speechCapture = capture,
            onTranscribe = { "run the tests" },
        )
        panel.setReady(true)

        speechButton(panel).doClick()
        waitForSend { panel.isSendEnabled }
        panel.send()
        waitForSend { sent != null }

        assertEquals("run the tests", sent)
        assertEquals(1, capture.stops)
    }

    fun `test recording can be stopped after connection becomes unavailable`() {
        val capture = SpeechCaptureStub()
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            cs = scope,
            speechCapture = capture,
            onTranscribe = { "dictated text" },
        )
        panel.setReady(true)
        val speech = speechButton(panel)

        speech.doClick()
        waitForSend { speech.toolTipText == speechTooltip("prompt.speech.stop") }
        panel.setReady(false)

        assertTrue(speech.isEnabled)
        speech.doClick()
        waitForSend { capture.stops == 1 && panel.text() == "dictated text" }
    }

    fun `test recording banner returns after a covering error and stop inserts without sending`() {
        val capture = SpeechCaptureStub()
        val gate = CompletableDeferred<String>()
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> fail("Stopping voice input must not send the prompt") },
            onAbort = {},
            cs = scope,
            speechCapture = capture,
            onTranscribe = { gate.await() },
        )
        panel.setReady(true)
        val speech = speechButton(panel)
        speech.doClick()
        val banner = panel.banner
        val recording = banner.components.single() as Container
        waitForSend { speech.toolTipText == speechTooltip("prompt.speech.stop") }

        val error = JBLabel("Connection failed")
        banner.push(error)
        panel.setReady(false)
        assertSame(error, banner.components.single())
        assertNull(recording.parent)

        banner.pull(error)
        assertSame(recording, banner.components.single())
        val stop = buttons(recording).single()
        assertTrue(stop.isVisible)
        assertSame(AllIcons.Actions.Suspend, stop.icon)
        assertEquals(KiloBundle.message("prompt.speech.stop"), stop.accessibleContext.accessibleName)
        stop.doClick()

        assertSame(recording, banner.components.single())
        val status = recording.components.single { it.isVisible } as JBLabel
        assertEquals(KiloBundle.message("prompt.speech.transcribing"), status.text)
        banner.push(error)
        banner.pull(error)
        assertSame(recording, banner.components.single())
        assertTrue(status.isVisible)
        gate.complete("dictated text")
        waitForSend { panel.text() == "dictated text" }
        assertEquals("dictated text", panel.text())
        assertFalse(banner.isVisible)
        assertEquals(1, capture.stops)
    }

    fun `test voice banner does not return after transcription finishes while covered`() {
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            cs = scope,
            speechCapture = SpeechCaptureStub(),
            onTranscribe = { "dictated text" },
        )
        panel.setReady(true)
        val speech = speechButton(panel)
        speech.doClick()
        val error = JBLabel("Connection failed")
        panel.banner.push(error)
        waitForSend { speech.toolTipText == speechTooltip("prompt.speech.stop") }

        assertSame(error, panel.banner.components.single())
        speech.doClick()
        waitForSend { panel.text() == "dictated text" }
        assertSame(error, panel.banner.components.single())
        panel.banner.pull(error)

        assertFalse(panel.banner.isVisible)
        assertEquals("dictated text", panel.text())
    }

    fun `test speech action is local to prompt editor and survives reattachment`() {
        val manager = ActionManager.getInstance()
        val action = SpeechInputAction()
        manager.registerAction(SpeechInputAction.ID, action)
        Disposer.register(testRootDisposable) { manager.unregisterAction(SpeechInputAction.ID) }
        val capture = SpeechCaptureStub()
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            cs = scope,
            speechCapture = capture,
            onTranscribe = { "dictated text" },
        )
        val global = action.shortcutSet
        val editor = realizedEditor(panel)
        val root = roots.last()

        val actions = ActionUtil.getActions(editor.contentComponent)
        assertEquals("actions=${actions.map(manager::getId)}", 1,
            actions.count { ActionUtil.getDelegateChainRootAction(it) === action })
        assertSame("The global action keeps its KeymapManager-owned shortcuts", global, action.shortcutSet)
        root.removeNotify()
        assertFalse(ActionUtil.getActions(editor.contentComponent)
            .any { ActionUtil.getDelegateChainRootAction(it) === action })
        root.addNotify()
        UIUtil.dispatchAllInvocationEvents()
        val attached = (panel.defaultFocusedComponent as EditorTextField).getEditor(true)!!
        val local = ActionUtil.getActions(attached.contentComponent)
            .first { ActionUtil.getDelegateChainRootAction(it) === action }
        assertEquals(1, ActionUtil.getActions(attached.contentComponent)
            .count { ActionUtil.getDelegateChainRootAction(it) === action })
        assertSame(global, action.shortcutSet)

        panel.setReady(true)
        local.actionPerformed(AnActionEvent.createFromAnAction(local, null, ActionPlaces.UNKNOWN,
            com.intellij.openapi.actionSystem.impl.SimpleDataContext.getSimpleContext(PromptDataKeys.SPEECH, panel)))
        waitForSend { panel.isSendEnabled }
        assertTrue(panel.banner.isVisible)
        root.removeNotify()
        assertFalse(panel.banner.isVisible)
        assertEquals(1, capture.cancels)
    }

    fun `test speech action local shortcut refreshes after remap`() {
        val manager = ActionManager.getInstance()
        val action = SpeechInputAction()
        manager.registerAction(SpeechInputAction.ID, action)
        Disposer.register(testRootDisposable) { manager.unregisterAction(SpeechInputAction.ID) }
        val keymap = KeymapManager.getInstance().activeKeymap
        val original = keymap.getShortcuts(SpeechInputAction.ID).toList()
        val before = KeyboardShortcut(KeyStroke.getKeyStroke(KeyEvent.VK_F9, InputEvent.ALT_DOWN_MASK), null)
        val after = KeyboardShortcut(KeyStroke.getKeyStroke(KeyEvent.VK_F10, InputEvent.ALT_DOWN_MASK), null)
        remap(keymap, listOf(before))
        try {
            val panel = PromptPanel(
                project = project,
                onSend = { _, _ -> },
                onAbort = {},
                cs = scope,
                speechCapture = SpeechCaptureStub(),
            )
            val global = action.shortcutSet
            val editor = realizedEditor(panel)
            panel.setReady(true)
            val speech = speechButton(panel)
            speech.doClick()
            waitForSend { speech.toolTipText == speechTooltip("prompt.speech.stop") }
            val recording = panel.banner.components.single() as Container
            recording.size = JBUI.size(400, 40)
            layoutTree(recording)
            assertTrue(labels(recording).none { it.isVisible })
            val stop = buttons(recording).single()
            val row = stop.parent
            val items = row.components.filter { it.isVisible }
            assertEquals(2, items.size)
            val wave = items.first()
            assertEquals(JBUI.scale(216), wave.width)
            assertSame(stop, items.last())
            val left = SwingUtilities.convertPoint(row, 0, 0, recording).x
            assertEquals((recording.width - row.width) / 2, left)

            recording.size = JBUI.size(100, 40)
            layoutTree(recording)
            assertTrue(wave.width in 1 until wave.preferredSize.width)
            assertEquals(stop.preferredSize.width, stop.width)
            assertTrue(SwingUtilities.convertPoint(stop, stop.width, 0, recording).x <= recording.width)

            fun local() = ActionUtil.getActions(editor.contentComponent)
                .first { ActionUtil.getDelegateChainRootAction(it) === action }
                .shortcutSet.shortcuts.toList()
            assertEquals(listOf(before), local())
            assertTrue(stop.toolTipText.contains(KiloBundle.message("prompt.speech.stop")))
            assertTrue(stop.toolTipText.contains(KeymapUtil.getShortcutText(before)))
            assertSame(global, action.shortcutSet)

            remap(keymap, listOf(after))
            UIUtil.dispatchAllInvocationEvents()

            assertEquals(listOf(after), local())
            assertTrue(stop.toolTipText.contains(KeymapUtil.getShortcutText(after)))
            assertFalse(stop.toolTipText.contains(KeymapUtil.getShortcutText(before)))
            assertEquals(1, ActionUtil.getActions(editor.contentComponent)
                .count { ActionUtil.getDelegateChainRootAction(it) === action })
            assertSame(global, action.shortcutSet)

            remap(keymap, emptyList())
            UIUtil.dispatchAllInvocationEvents()
            assertEquals(KiloBundle.message("prompt.speech.stop"), stop.toolTipText)
        } finally {
            remap(keymap, original)
        }
    }

    fun `test send is disabled while speech transcription is pending`() {
        val capture = SpeechCaptureStub()
        val gate = CompletableDeferred<String>()
        var sent: String? = null
        val panel = PromptPanel(
            project = project,
            onSend = { text, _ -> sent = text },
            onAbort = {},
            cs = scope,
            speechCapture = capture,
            onTranscribe = { gate.await() },
        )
        panel.setReady(true)
        panel.setText("existing draft")
        val speech = speechButton(panel)

        speech.doClick()
        waitForSend { speech.toolTipText == speechTooltip("prompt.speech.stop") }
        speech.doClick()
        waitForSend { speech.toolTipText == KiloBundle.message("prompt.speech.transcribing") }
        panel.send()

        assertFalse(panel.isSendEnabled)
        assertNull(sent)
        gate.complete("dictated text")
        waitForSend { panel.text().contains("dictated text") }
        assertNull(sent)
    }

    fun `test dialog prompt notifies validation while speech is active`() {
        val gate = CompletableDeferred<String>()
        val panel = PromptPanel(
            project = project,
            onSend = { _, _ -> },
            onAbort = {},
            cs = scope,
            speechCapture = SpeechCaptureStub(),
            onTranscribe = { gate.await() },
            showSubmit = false,
        )
        val changes = mutableListOf<Boolean>()
        panel.onChange = { changes.add(panel.isSpeechActive) }
        panel.setReady(true)
        val speech = speechButton(panel)

        assertFalse(panel.isSpeechActive)
        speech.doClick()
        assertTrue(panel.isSpeechActive)
        waitForSend { speech.toolTipText == speechTooltip("prompt.speech.stop") }
        speech.doClick()
        assertTrue(panel.isSpeechActive)
        gate.complete("dictated prompt")
        waitForSend { !panel.isSpeechActive }

        assertEquals("dictated prompt", panel.text())
        assertTrue(changes.contains(true))
        assertEquals(false, changes.last())
    }

    fun `test enhance button follows connection and busy state`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val enhance = enhanceButton(panel)

        assertFalse(enhance.isEnabled)

        panel.setReady(true)
        assertTrue(enhance.isEnabled)

        panel.setBusy(true)
        assertFalse(enhance.isEnabled)

        panel.setBusy(false)
        assertTrue(enhance.isEnabled)
    }

    fun `test enhance button rewrites active draft`() {
        var seen: String? = null
        var complete: ((Result<String>) -> Unit)? = null
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { text, done ->
            seen = text
            complete = done
        })
        val editor = panel.defaultFocusedComponent as EditorTextField
        val enhance = enhanceButton(panel)
        panel.setReady(true)
        editor.text = "  make a plan  "

        enhance.doClick()

        assertEquals("make a plan", seen)
        assertFalse(enhance.isEnabled)
        assertTrue(enhance.icon is AnimatedIcon)
        assertSame(SpinnerIcon.icon, enhance.icon)
        val icon = enhance.icon

        panel.setReady(true)

        assertSame(icon, enhance.icon)

        complete!!(Result.success("Use a focused implementation plan"))

        assertEquals("Use a focused implementation plan", editor.text)
        assertTrue(enhance.isEnabled)
        assertFalse(enhance.icon is AnimatedIcon)
    }

    fun `test edit while enhancing ignores stale completion`() {
        var complete: ((Result<String>) -> Unit)? = null
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, done -> complete = done })
        val editor = panel.defaultFocusedComponent as EditorTextField
        val enhance = enhanceButton(panel)
        panel.setReady(true)
        editor.text = "first draft"

        enhance.doClick()
        editor.text = "edited draft"
        complete!!(Result.success("stale result"))

        assertEquals("edited draft", editor.text)
        assertTrue(enhance.isEnabled)
    }

    fun `test cancelled enhancement restores button without notification`() {
        val notes = mutableListOf<Notification>()
        val listener = object : Notifications {
            override fun notify(notification: Notification) {
                notes.add(notification)
            }
        }
        ApplicationManager.getApplication().messageBus.connect(testRootDisposable).subscribe(Notifications.TOPIC, listener)
        project.messageBus.connect(testRootDisposable).subscribe(Notifications.TOPIC, listener)
        var complete: ((Result<String>) -> Unit)? = null
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, done -> complete = done })
        val editor = panel.defaultFocusedComponent as EditorTextField
        val enhance = enhanceButton(panel)
        panel.setReady(true)
        editor.text = "keep this draft"

        enhance.doClick()
        complete!!(Result.failure(CancellationException("disposed")))

        assertEquals("keep this draft", editor.text)
        assertTrue(enhance.isEnabled)
        assertFalse(enhance.icon is AnimatedIcon)
        assertTrue(notes.isEmpty())
    }

    fun `test empty enhancement inserts explanation without request`() {
        var requests = 0
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> requests++ })
        val editor = panel.defaultFocusedComponent as EditorTextField
        panel.setReady(true)

        enhanceButton(panel).doClick()

        assertEquals(0, requests)
        assertEquals(KiloBundle.message("prompt.action.enhance.description"), editor.text)
    }

    fun `test pickers belong to rounded shell`() {
        val panel = PromptPanel(project = project, onSend = { _, _ -> }, onAbort = {}, onEnhance = { _, _ -> })
        val shell = panel.shellForTest()

        assertTrue(SwingUtilities.isDescendingFrom(panel.mode, shell))
        assertTrue(SwingUtilities.isDescendingFrom(panel.model, shell))
        assertTrue(SwingUtilities.isDescendingFrom(panel.reasoning, shell))
        assertSame(shell, panel.mode.parent.parent)
    }

    private fun autoApproveButton(panel: PromptPanel): JButton {
        val enable = KiloBundle.message("prompt.action.autoApprove.enable")
        val disable = KiloBundle.message("prompt.action.autoApprove.disable")
        return buttons(panel).first {
            val name = it.accessibleContext.accessibleName
            name == enable || name == disable
        }
    }

    private fun attachmentRemoveButton(panel: PromptPanel, item: PromptAttachment): JButton {
        val name = KiloBundle.message("prompt.attachment.remove", item.name)
        return buttons(panel).first { it.accessibleContext.accessibleName == name }
    }

    private fun attachmentCard(root: java.awt.Component): AttachmentCard {
        fun visit(node: java.awt.Component): AttachmentCard? {
            if (node is AttachmentCard) return node
            if (node is Container) {
                for (child in node.components) {
                    val card = visit(child)
                    if (card != null) return card
                }
            }
            return null
        }
        return visit(root)!!
    }

    private fun enhanceButton(panel: PromptPanel): JButton {
        val name = KiloBundle.message("prompt.action.enhance")
        return buttons(panel).first { it.accessibleContext.accessibleName == name }
    }

    private fun speechButton(panel: PromptPanel): JButton {
        val start = speechTooltip("prompt.speech.start")
        return buttons(panel).first { it.accessibleContext.accessibleName == start }
    }

    private fun speechTooltip(key: String): String =
        KeymapUtil.createTooltipText(KiloBundle.message(key), SpeechInputAction.ID)

    private fun buttons(root: java.awt.Component): List<JButton> {
        val out = mutableListOf<JButton>()
        fun visit(node: java.awt.Component) {
            if (node is JButton) out.add(node)
            if (node is Container) node.components.forEach(::visit)
        }
        visit(root)
        return out
    }

    private fun labels(root: java.awt.Component): List<JBLabel> {
        return components(root).filterIsInstance<JBLabel>()
    }

    private fun components(root: java.awt.Component): List<java.awt.Component> {
        val out = mutableListOf<java.awt.Component>()
        fun visit(node: java.awt.Component) {
            out.add(node)
            if (node is Container) node.components.forEach(::visit)
        }
        visit(root)
        return out
    }

    private fun realize(panel: Component, width: Int, height: Int): SessionRootPanel {
        val root = SessionRootPanel()
        root.setSize(width, height)
        root.content.add(JPanel(BorderLayout()).apply { add(panel, BorderLayout.SOUTH) }, BorderLayout.CENTER)
        root.addNotify()
        root.doLayout()
        panel.doLayout()
        UIUtil.dispatchAllInvocationEvents()
        roots.add(root)
        return root
    }

    private fun layoutTree(root: Container) {
        root.doLayout()
        root.components.filterIsInstance<Container>().forEach(::layoutTree)
    }

    private fun realizedEditor(panel: PromptPanel): EditorEx {
        realize(panel, 260, 400)
        val field = panel.defaultFocusedComponent as EditorTextField
        return field.getEditor(true)!!
    }

    /** The fold region a click in the gutter's folding area would toggle, if any. */
    private fun foldHandle(ed: EditorEx): FoldRegion? {
        val y = ed.visualLineToY(0) + ed.lineHeight / 2
        val gutter = ed.gutterComponentEx
        return (0..gutter.preferredSize.width).firstNotNullOfOrNull { gutter.findFoldingAnchorAt(it, y) }
    }

    private fun toolbarControl(): EditorTextField {
        val doc = LanguageTextField.createDocument(
            "",
            PlainTextLanguage.INSTANCE,
            project,
            LanguageTextField.SimpleDocumentCreator(),
        )
        return EditorTextField(doc, project, PlainTextFileType.INSTANCE, false, false)
    }

    private fun paint(component: Component, x: Int, y: Int): Color {
        val image = BufferedImage(component.width, component.height, BufferedImage.TYPE_INT_ARGB)
        val g = image.createGraphics()
        try {
            component.paint(g)
        } finally {
            g.dispose()
        }
        return Color(image.getRGB(x, y), true)
    }

    private fun completion() = KiloPromptCompletionProvider(
        workspace = workspaces.workspace("/test"),
        service = workspaces,
        actions = listOf(
            SlashAction(SlashAction.NEW.name, "New") {},
            SlashAction("next", "Next") {},
        ),
        mentions = listOf(MentionAction(
            MentionAction.GIT_CHANGES.name,
            "Git Changes",
            available = MentionAction.GIT_CHANGES.available,
        )),
        scope = scope,
    )

    private fun invokeCompletionAction(editor: Editor) {
        val action = ActionUtil.getActions(editor.contentComponent).first { item ->
            item.templatePresentation.text == "Kilo Prompt Completion"
        }
        val event = event(action, editor)
        ActionUtil.updateAction(action, event)
        ActionUtil.performAction(action, event)
    }

    private fun invokeComponentAction(text: String, editor: Editor) {
        val action = ActionUtil.getActions(editor.contentComponent).first { item ->
            item.templatePresentation.text == text
        }
        val event = event(action, editor)
        ActionUtil.updateAction(action, event)
        assertTrue("action $text should be enabled", event.presentation.isEnabled)
        ActionUtil.performAction(action, event)
        UIUtil.dispatchAllInvocationEvents()
    }

    private fun updatePlatformAction(id: String, editor: Editor) {
        val action = ActionManager.getInstance().getAction(id) ?: error("missing action $id")
        val ctx = DataContext { data ->
            when (data) {
                CommonDataKeys.PROJECT.name -> project
                CommonDataKeys.EDITOR.name -> editor
                PlatformCoreDataKeys.CONTEXT_COMPONENT.name -> editor.contentComponent
                else -> null
            }
        }
        val event = AnActionEvent.createEvent(action, ctx, null, ActionPlaces.UNKNOWN, ActionUiKind.NONE, null)
        ActionUtil.updateAction(action, event)
    }

    private fun waitForLookupItems(editor: Editor): List<String> {
        repeat(50) {
            UIUtil.dispatchAllInvocationEvents()
            val items = LookupManager.getActiveLookup(editor)?.items.orEmpty().map { item -> item.lookupString }
            if (items.isNotEmpty()) return items
            Thread.sleep(20)
        }
        return LookupManager.getActiveLookup(editor)?.items.orEmpty().map { it.lookupString }
    }

    private fun waitForLookupItem(editor: Editor, value: String): Boolean {
        repeat(50) {
            UIUtil.dispatchAllInvocationEvents()
            val items = LookupManager.getActiveLookup(editor)?.items.orEmpty().map { it.lookupString }
            if (items.contains(value)) return true
            Thread.sleep(20)
        }
        return false
    }

    private fun acceptLookup(editor: Editor) {
        val lookup = LookupManager.getActiveLookup(editor) as? LookupImpl ?: error("missing lookup")
        lookup.finishLookup(Lookup.NORMAL_SELECT_CHAR)
        UIUtil.dispatchAllInvocationEvents()
    }

    private fun file(path: String) = WorkspaceFileDto(
        path = path,
        name = path.substringAfterLast('/'),
    )

    private fun event(action: AnAction, editor: Editor): AnActionEvent {
        val ctx = DataContext { id ->
            when (id) {
                CommonDataKeys.EDITOR.name -> editor
                CommonDataKeys.PROJECT.name -> project
                else -> null
            }
        }
        return AnActionEvent.createEvent(action, ctx, null, ActionPlaces.UNKNOWN, ActionUiKind.NONE, null)
    }

    private fun spans(field: EditorTextField): List<Pair<String, com.intellij.openapi.editor.colors.TextAttributesKey?>> {
        val editor = field.getEditor(false)!!
        return editor.markupModel.allHighlighters.map {
            field.text.substring(it.startOffset, it.endOffset) to it.textAttributesKey
        }
    }

    private fun hasFloatingToolbar(component: Component): Boolean {
        if (component.javaClass.name == FLOATING) return true
        if (component !is Container) return false
        return component.components.any(::hasFloatingToolbar)
    }

    private fun createEditor(): Editor {
        val factory = EditorFactory.getInstance()
        return factory.createEditor(factory.createDocument(""), project)
    }

    private fun waitForSend(done: () -> Boolean) {
        repeat(50) {
            UIUtil.dispatchAllInvocationEvents()
            if (done()) return
            Thread.sleep(20)
        }
    }

    private fun remap(keymap: Keymap, shortcuts: List<Shortcut>) {
        ApplicationManager.getApplication().runWriteAction {
            keymap.getShortcuts(SpeechInputAction.ID).forEach { keymap.removeShortcut(SpeechInputAction.ID, it) }
            shortcuts.forEach { keymap.addShortcut(SpeechInputAction.ID, it) }
        }
    }

    private fun pasteContext(editor: Editor, item: Transferable) = DataContext { id ->
        when (id) {
            CommonDataKeys.EDITOR.name -> editor
            PasteAction.TRANSFERABLE_PROVIDER.name -> Producer { item }
            else -> null
        }
    }

    private fun resource(path: String): String {
        val stream = PromptPanel::class.java.getResourceAsStream(path) ?: error("missing resource $path")
        return stream.use { it.readBytes().decodeToString() }
    }

    private class SpeechCaptureStub : SpeechCapture {
        var starts = 0
        var stops = 0
        var cancels = 0
        @Volatile
        private var cap: ((String, Long) -> Unit)? = null

        override suspend fun start(
            cap: (String, Long) -> Unit,
            fail: (String, Throwable) -> Unit,
        ): String {
            this.cap = cap
            starts++
            return "recording"
        }

        override suspend fun stop(id: String): ByteArray {
            assertEquals("recording", id)
            stops++
            return byteArrayOf(1, 2, 3)
        }

        override fun cancel(id: String) {
            assertEquals("recording", id)
            cancels++
        }

        fun limit() {
            requireNotNull(cap).invoke("recording", 120_000)
        }
    }

    private class PendingSpeechCapture : SpeechCapture {
        private val started = CompletableDeferred<String>()

        override suspend fun start(
            cap: (String, Long) -> Unit,
            fail: (String, Throwable) -> Unit,
        ): String = started.await()

        override suspend fun stop(id: String): ByteArray = byteArrayOf()

        override fun cancel(id: String) = Unit
    }

    private class FileListTransferable(private val files: List<File>) : Transferable {
        override fun getTransferDataFlavors(): Array<DataFlavor> = arrayOf(DataFlavor.javaFileListFlavor)

        override fun isDataFlavorSupported(flavor: DataFlavor): Boolean = flavor == DataFlavor.javaFileListFlavor

        override fun getTransferData(flavor: DataFlavor): Any {
            if (!isDataFlavorSupported(flavor)) throw java.awt.datatransfer.UnsupportedFlavorException(flavor)
            return files
        }
    }

    private class ImageTransferable(private val image: BufferedImage) : Transferable {
        override fun getTransferDataFlavors(): Array<DataFlavor> = arrayOf(DataFlavor.imageFlavor)

        override fun isDataFlavorSupported(flavor: DataFlavor): Boolean = flavor == DataFlavor.imageFlavor

        override fun getTransferData(flavor: DataFlavor): Any {
            if (!isDataFlavorSupported(flavor)) throw java.awt.datatransfer.UnsupportedFlavorException(flavor)
            return image
        }
    }

    private class FileImageTransferable(
        private val files: List<File>,
        private val image: BufferedImage,
    ) : Transferable {
        override fun getTransferDataFlavors(): Array<DataFlavor> = arrayOf(
            DataFlavor.javaFileListFlavor,
            DataFlavor.imageFlavor,
        )

        override fun isDataFlavorSupported(flavor: DataFlavor): Boolean {
            return flavor == DataFlavor.javaFileListFlavor || flavor == DataFlavor.imageFlavor
        }

        override fun getTransferData(flavor: DataFlavor): Any {
            if (flavor == DataFlavor.javaFileListFlavor) return files
            if (flavor == DataFlavor.imageFlavor) return image
            throw java.awt.datatransfer.UnsupportedFlavorException(flavor)
        }
    }

    private class TestFocusManager : DefaultKeyboardFocusManager() {
        fun focus(component: Component) {
            setGlobalFocusOwner(component)
        }
    }

    private class TestSink : CopyProviderSink() {
        var send: Any? = null
        var file: Any? = null

        override fun <T : Any> set(key: DataKey<T>, data: T?) {
            super.set(key, data)
            if (key == PromptDataKeys.SEND) send = data
            if (key == PlatformCoreDataKeys.FILE_EDITOR) file = data
        }
    }

}
