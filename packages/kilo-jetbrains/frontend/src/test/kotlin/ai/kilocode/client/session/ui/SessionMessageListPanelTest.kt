package ai.kilocode.client.session.ui

import ai.kilocode.client.session.SessionFileOpener
import ai.kilocode.client.session.model.Permission
import ai.kilocode.client.session.model.PermissionMeta
import ai.kilocode.client.session.model.Outcome
import ai.kilocode.client.session.model.Question
import ai.kilocode.client.session.model.QuestionItem
import ai.kilocode.client.session.model.QuestionOption
import ai.kilocode.client.session.model.SessionModel
import ai.kilocode.client.session.model.SessionState
import ai.kilocode.client.session.model.ToolCallRef
import ai.kilocode.client.session.settings.BlockDisplay
import ai.kilocode.client.session.settings.ReasoningDisplay
import ai.kilocode.client.session.settings.TranscriptDisplay
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.session.ui.style.SessionEditorStyle
import ai.kilocode.client.session.ui.style.SessionUiStyle
import ai.kilocode.client.session.views.LoginRequiredView
import ai.kilocode.client.session.views.PlanExitView
import ai.kilocode.client.session.views.SessionOutcomeView
import ai.kilocode.client.session.views.base.DialogView
import ai.kilocode.client.session.views.base.PartHeader
import ai.kilocode.client.session.views.permission.PermissionView
import ai.kilocode.client.session.views.question.QuestionResultView
import ai.kilocode.client.session.views.question.QuestionView
import ai.kilocode.client.session.ui.selection.SessionCopyTarget
import ai.kilocode.client.session.views.MessageErrorView
import ai.kilocode.client.session.views.MessageToolbar
import ai.kilocode.client.session.views.MessageView
import ai.kilocode.client.session.views.PromptAttachmentView
import ai.kilocode.client.session.views.ReasoningView
import ai.kilocode.client.session.views.TextView
import ai.kilocode.client.session.views.TurnView
import ai.kilocode.client.session.views.base.PartView
import ai.kilocode.client.session.views.tool.ReadToolView
import ai.kilocode.client.session.views.tool.ShellToolView
import ai.kilocode.client.session.views.tool.TaskToolView
import ai.kilocode.client.session.views.tool.ToolView
import ai.kilocode.client.session.views.todo.TodoWriteView
import ai.kilocode.client.ui.DiffStatBadge
import ai.kilocode.client.ui.HoverIcon
import ai.kilocode.client.ui.UiStyle
import ai.kilocode.client.ui.layout.Stack
import ai.kilocode.rpc.dto.DiffFileDto
import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.HostedSystemEventDto
import ai.kilocode.rpc.dto.MessageDto
import ai.kilocode.rpc.dto.MessageErrorDto
import ai.kilocode.rpc.dto.MessageSummaryDto
import ai.kilocode.rpc.dto.MessageTimeDto
import ai.kilocode.rpc.dto.MessageWithPartsDto
import ai.kilocode.rpc.dto.PartDto
import ai.kilocode.rpc.dto.SessionRevertDto
import ai.kilocode.rpc.dto.SessionDto
import ai.kilocode.rpc.dto.SessionTimeDto
import ai.kilocode.rpc.dto.TodoDto
import com.intellij.ide.ui.laf.darcula.ui.DarculaButtonUI
import com.intellij.openapi.Disposable
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.util.registry.Registry
import com.intellij.openapi.util.registry.RegistryKeyDescriptor
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.components.ActionLink
import com.intellij.ui.components.JBHtmlPane
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextArea
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.UIUtil
import java.awt.Color
import java.awt.Component
import java.awt.Container
import java.awt.Cursor
import java.awt.Point
import java.awt.event.ContainerAdapter
import java.awt.event.ContainerEvent
import java.awt.event.MouseEvent
import java.awt.image.BufferedImage
import javax.swing.JButton
import javax.swing.JComponent
import javax.swing.JPanel
import javax.swing.RepaintManager
import javax.swing.ScrollPaneConstants
import javax.swing.SwingUtilities

private val PATCH = """
    diff --git a/src/A.kt b/src/A.kt
    --- a/src/A.kt
    +++ b/src/A.kt
    @@ -1,1 +1,2 @@
    -old
    +new
    +more
""".trimIndent()

/**
 * Tests for [SessionMessageListPanel] — structural and index integrity.
 *
 * Uses [BasePlatformTestCase] for a real IntelliJ Application; layout
 * is not measured (no screen), but the structural / index state is fully
 * testable.
 */
@Suppress("UnstableApiUsage")
class SessionMessageListPanelTest : BasePlatformTestCase() {

    private lateinit var model: SessionModel
    private lateinit var parent: Disposable
    private lateinit var panel: SessionMessageListPanel
    private val openFile: SessionFileOpener = { _, _ -> }

    override fun setUp() {
        super.setUp()
        parent = Disposer.newDisposable("test")
        model = SessionModel()
        panel = SessionMessageListPanel(model, parent, openFile = openFile, schedule = { it() })
    }

    override fun tearDown() {
        try {
            Disposer.dispose(parent)
        } finally {
            super.tearDown()
        }
    }

    // ------ initial state ------

    fun `test empty panel has no turns`() {
        assertEquals(0, panel.turnCount())
        assertEquals("", panel.dump())
    }

    fun `test exposes authoritative prompt stream state`() {
        model.upsertMessage(msg("u1", "user"))
        model.updateContent("u1", part("p1", "u1", "text", "hello from prompt"))
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p2", "a1", "text", "K1-PROMPT-STREAM"))
        model.setState(SessionState.Idle)

        assertEquals("hello from prompt", panel.messageText("user"))
        assertEquals("K1-PROMPT-STREAM", panel.messageText("assistant"))
        assertEquals("", panel.messageErrors())
        assertEquals("Idle", panel.stateName())
        assertNull(panel.stateMessage())
        assertNull(panel.sessionId())
    }

    fun `test reports assistant errors and error state detail`() {
        model.upsertMessage(msg("a1", "assistant").copy(error = failure("boom")))
        model.setState(SessionState.Error("boom", "APIError"))

        assertTrue(panel.messageErrors().contains("boom"))
        assertEquals("Error", panel.stateName())
        assertEquals("boom", panel.stateMessage())
    }

    fun `test reports cloud terminal failures on the user prompt`() {
        model.upsertMessage(msg("u1", "user"))
        model.setTerminal(ChatEventDto.MessageTerminal(
            sessionID = "ses",
            messageID = "u1",
            status = "failed",
            delivery = "accepted",
            accepted = true,
        ))

        assertTrue(panel.messageErrors().contains("user: terminal=failed"))
    }

    fun `test cloud terminal failures explain rejection and delivery failure`() {
        model.upsertMessage(msg("u1", "user"))
        model.setTerminal(ChatEventDto.MessageTerminal("ses", "u1", "failed", "queued", false))
        assertEquals(KiloBundle.message("session.cloud.message.failed.notAccepted"), cards("u1").single().text())

        model.upsertMessage(msg("u2", "user"))
        model.setTerminal(ChatEventDto.MessageTerminal("ses", "u2", "failed", "queued", true))
        assertEquals(KiloBundle.message("session.cloud.message.failed.notSent"), cards("u2").single().text())
    }

    fun `test modified files card follows turn anchor summary`() {
        model.upsertMessage(msg("u1", "user").copy(summary = summary("src/A.kt")))

        val turn = panel.findTurn("u1")!!
        val card = components(turn).filterIsInstance<ModifiedFilesView>().single()

        assertSame(card, turn.components.last())
        assertTrue(card.isVisible)
        assertEquals("1 file", card.countText())
    }

    fun `test message updated summary updates modified files card`() {
        model.upsertMessage(msg("u1", "user"))
        assertTrue(components(panel.findTurn("u1")!!).filterIsInstance<ModifiedFilesView>().isEmpty())

        model.upsertMessage(msg("u1", "user").copy(summary = summary("src/A.kt")))

        val card = components(panel.findTurn("u1")!!).filterIsInstance<ModifiedFilesView>().single()
        assertTrue(card.isVisible)
        assertEquals("1 file", card.countText())
    }

    // ------ failed turns ------

    fun `test preparation failure overrides stale native states for the same prompt`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("u1", "user"))
        val failure = HostedSystemEventDto("ses", "preparing", action = "attempt_failed",
            failure = "workspace_setup_failed", triggerMessageID = "u1", observedAt = 110.0)
        val message = "Workspace setup failed\nSetup command 1 failed (exit code 1)\nbash: no such directory"
        item.setPreparationFailure(failure, message)
        val card = find<SessionOutcomeView>(item)!!
        val area = text(card, message)!!

        for (state in listOf(
            SessionState.Busy("Preparing"),
            SessionState.Retry("Native retry", 2, 0),
            SessionState.Offline("Native offline", "request"),
            SessionState.Error("HTTP 503"),
            SessionState.TurnEnded(Outcome.FAILED),
            SessionState.Idle,
        )) {
            model.setState(state)
            assertTrue("Preparation must explain $state", card.isVisible)
            assertSame(area, text(card, message))
            assertSame(failure, item.preparationFailure())
            assertFalse("Stale native progress must not contradict the preparation error", item.progress.isVisible)
            assertNotNull(button(card, KiloBundle.message("session.outcome.retry")))
            assertEquals("Presentation must not rewrite native state", state, model.state)
        }
    }

    fun `test preparation failure yields immediately to a distinct newer prompt`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("u1", "user").copy(time = MessageTimeDto(100.0)))
        model.setState(SessionState.Busy("Native task"))
        val failure = HostedSystemEventDto("ses", "preparing", action = "attempt_failed",
            failure = "workspace_setup_failed", triggerMessageID = "u1", observedAt = 110.0)
        item.setPreparationFailure(failure, "Setup failed")
        val card = find<SessionOutcomeView>(item)!!
        assertTrue(card.isVisible)

        model.upsertMessage(msg("u2", "user").copy(time = MessageTimeDto(200.0)))

        assertFalse("A new message must supersede preparation even without a state event", card.isVisible)
        assertTrue("Newer native progress remains available", item.progress.isVisible)
        assertNull(item.preparationFailure())
        assertEquals(SessionState.Busy("Native task"), model.state)
        item.setPreparationFailure(failure.copy(triggerMessageID = null), "Setup failed")
        assertFalse("A known older timestamp must also protect the newer turn", card.isVisible)
        for (state in listOf(
            SessionState.Error("Newer prompt failed"),
            SessionState.TurnEnded(Outcome.FAILED),
            SessionState.Idle,
        )) {
            model.setState(state)
            assertNull("Terminal native states must not revive an older preparation", item.preparationFailure())
            if (state is SessionState.Error) assertNotNull(text(card, "Newer prompt failed"))
            if (state is SessionState.Idle) assertFalse(card.isVisible)
            item.setPreparationFailure(failure.copy(triggerMessageID = "u2"), "Setup failed")
            assertTrue("Explicit prompt identity takes precedence over the fallback clock", card.isVisible)
            item.setPreparationFailure(failure.copy(triggerMessageID = null), "Setup failed")
            assertNull(item.preparationFailure())
        }
    }

    fun `test preparation failure never replaces question permission login or revert`() {
        val item = panelWithPrompts()
        model.upsertMessage(msg("u1", "user"))
        val failure = HostedSystemEventDto("ses", "preparing", action = "attempt_failed",
            failure = "workspace_setup_failed", triggerMessageID = "u1")
        item.setPreparationFailure(failure, "Setup failed")
        val card = find<SessionOutcomeView>(item)!!

        for (state in listOf(
            SessionState.AwaitingQuestion(question()),
            SessionState.AwaitingPermission(permission()),
            SessionState.LoginRequired("Sign in required"),
            SessionState.Reverting("Rolling back", SessionState.Reverting.Kind.ROLLBACK),
        )) {
            model.setState(state)
            item.setPreparationFailure(failure.copy(revision = 2), "More setup detail")
            assertFalse("Preparation must not replace $state", card.isVisible)
            assertNull(item.preparationFailure())
            assertEquals(state is SessionState.AwaitingQuestion, find<QuestionView>(item)!!.isVisible)
            assertEquals(state is SessionState.AwaitingPermission, find<PermissionView>(item)!!.isVisible)
            assertEquals(state is SessionState.LoginRequired, find<LoginRequiredView>(item)!!.isVisible)
            assertEquals(state, model.state)
        }
    }

    fun `test preparation failure churn retains the outcome tree and releases resources`() {
        val baseline = EditorFactory.getInstance().allEditors.size
        val item = panelWithRetry { true }
        model.upsertMessage(msg("u1", "user"))
        val failure = HostedSystemEventDto("ses", "preparing", action = "attempt_failed",
            failure = "workspace_setup_failed", triggerMessageID = "u1")
        item.setPreparationFailure(failure, "Setup failed")
        val card = find<SessionOutcomeView>(item)!!
        val areas = components(card).filterIsInstance<JBTextArea>()
        val buttons = components(card).filterIsInstance<JButton>()
        val scroll = components(card).filterIsInstance<JBScrollPane>().single()
        val count = components(item).size
        repeat(300) { index ->
            item.setPreparationFailure(null)
            model.setState(SessionState.Busy("Preparation $index"))
            item.setPreparationFailure(failure.copy(revision = index.toLong()), "Setup failed $index")
            assertTrue(card.isVisible)
            assertSame(card, find<SessionOutcomeView>(item))
            assertEquals(count, components(item).size)
            assertEquals(areas, components(card).filterIsInstance<JBTextArea>())
            assertEquals(buttons, components(card).filterIsInstance<JButton>())
            assertSame(scroll, components(card).filterIsInstance<JBScrollPane>().single())
            assertNotNull(text(card, "Setup failed $index"))
        }
        item.setPreparationFailure(null)
        model.clear()
        Disposer.dispose(parent)
        assertEquals(baseline, EditorFactory.getInstance().allEditors.size)
        assertEquals(0, item.componentCount)
    }

    fun `test Cloud terminal failure renders on original prompt while newer turn stays busy`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("u2", "user"))
        model.setState(SessionState.Busy("newer turn"))
        val terminal = ChatEventDto.MessageTerminal("ses", "u1", "failed", "sent", true)

        model.setTerminal(terminal)

        val card = cards("u1").single()
        assertEquals(KiloBundle.message("session.cloud.message.failed"), card.text())
        assertTrue(cards("u2").isEmpty())
        assertEquals(SessionState.Busy("newer turn"), model.state)
        assertNull(model.message("u1")!!.info.error)
        val count = components(panel).size
        repeat(300) { model.setTerminal(terminal) }
        assertSame(card, cards("u1").single())
        assertEquals(count, components(panel).size)
    }

    fun `test tail Cloud failure keeps public detail and offers retry`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("u1", "user").copy(error = failure("Cloud capacity unavailable")))
        model.setTerminal(ChatEventDto.MessageTerminal("ses", "u1", "failed", "sent", true))
        model.setState(SessionState.TurnEnded(Outcome.FAILED, detail = "Model catalog request failed"))

        assertEquals("Cloud capacity unavailable", cards(item, "u1").single().text())
        val outcome = find<SessionOutcomeView>(item)!!
        assertNull(text(outcome, "Model catalog request failed"))
        assertNull(text(outcome, KiloBundle.message("session.outcome.failed.description")))
        assertNotNull(button(outcome, KiloBundle.message("session.outcome.retry")))
    }

    fun `test deferred interrupted terminal renders when original prompt arrives`() {
        val terminal = ChatEventDto.MessageTerminal("ses", "u1", "interrupted", "sent", true)
        model.setTerminal(terminal)
        assertEquals(0, panel.turnCount())
        model.upsertMessage(msg("u1", "user"))
        assertEquals(KiloBundle.message("session.cloud.message.interrupted"), cards("u1").single().text())
    }

    fun `test Cloud completed prompt has no error card or global state change`() {
        model.upsertMessage(msg("u1", "user"))
        model.setQueued(setOf("u1"))
        model.setState(SessionState.Busy("next turn"))
        model.setTerminal(ChatEventDto.MessageTerminal("ses", "u1", "completed", "sent", true))
        assertTrue(cards("u1").isEmpty())
        assertTrue(model.queued.isEmpty())
        assertEquals(SessionState.Busy("next turn"), model.state)
    }

    fun `test Cloud failure survives retained history refresh and replay without duplicate cards`() {
        val terminal = ChatEventDto.MessageTerminal("ses", "u1", "failed", "sent", true)
        val history = listOf(MessageWithPartsDto(msg("u1", "user"), emptyList()))
        model.loadHistory(history)
        model.setTerminal(terminal)
        model.loadHistory(history)
        assertEquals(KiloBundle.message("session.cloud.message.failed"), cards("u1").single().text())
        val card = cards("u1").single()
        model.setTerminal(terminal)
        assertSame(card, cards("u1").single())
        model.clear()
        assertEquals(0, panel.turnCount())
        assertTrue(components(panel).filterIsInstance<MessageErrorView>().isEmpty())
    }

    fun `test failed message renders the provider text in the transcript`() {
        model.upsertMessage(msg("a1", "assistant"))
        assertTrue(cards("a1").isEmpty())

        model.upsertMessage(msg("a1", "assistant").copy(error = failure("The provider ended the response with an error")))

        val card = cards("a1").single()
        assertEquals("The provider ended the response with an error", card.text())
        assertSame("The failure belongs after the content it interrupted", card, panel.findMessage("a1")!!.components.last())
    }

    fun `test failed message with no text falls back to the error type`() {
        model.upsertMessage(msg("a1", "assistant").copy(error = MessageErrorDto("ProviderAuthError")))

        assertEquals("ProviderAuthError", cards("a1").single().text())
    }

    /** A Stop is a deliberate user action the footer already reports as "Stopped", not a failure. */
    fun `test stopped message renders no failure card`() {
        model.upsertMessage(msg("a1", "assistant").copy(error = MessageErrorDto(MessageErrorDto.ABORTED, "aborted")))

        assertTrue(cards("a1").isEmpty())
    }

    fun `test repeated retry failures collapse to the last failed attempt in the turn`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant").copy(parentID = "u1", error = failure("Missing credentials")))
        model.upsertMessage(msg("a2", "assistant").copy(parentID = "u1", error = failure("Missing credentials")))
        model.upsertMessage(msg("a3", "assistant").copy(parentID = "u1", error = failure("Missing credentials")))

        assertTrue(cards("a1").isEmpty())
        assertTrue(cards("a2").isEmpty())
        assertEquals("Missing credentials", cards("a3").single().text())
    }

    fun `test recovered turn hides an earlier failed attempt`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant").copy(parentID = "u1", error = failure("Missing credentials")))
        model.upsertMessage(msg("a2", "assistant").copy(parentID = "u1"))

        assertTrue(cards("a1").isEmpty())
        assertTrue(cards("a2").isEmpty())
    }

    /** The transcript keeps the reason; the footer drops its copy and keeps only the action. */
    fun `test footer offers retry without repeating the message the card shows`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("a1", "assistant").copy(error = failure("Missing credentials")))
        model.setState(SessionState.Error("Missing credentials"))

        val ov = find<SessionOutcomeView>(item)!!
        assertEquals("Missing credentials", cards(item, "a1").single().text())
        assertTrue(ov.isVisible)
        assertNull("The reason must not be printed twice", text(ov, "Missing credentials"))
        assertNotNull(button(ov, KiloBundle.message("session.outcome.retry")))
    }

    /** Nothing left to offer: the card already says it, and the turn cannot be continued. */
    fun `test footer hides when the card explains a failure that cannot be retried`() {
        val item = panelWithRetry { false }
        model.upsertMessage(msg("a1", "assistant").copy(error = failure("Missing credentials")))
        model.setState(SessionState.Error("Missing credentials"))

        val ov = find<SessionOutcomeView>(item)!!
        assertEquals("Missing credentials", cards(item, "a1").single().text())
        assertFalse(ov.isVisible)
    }

    /** A failure with no errored message of its own has no card, so the footer still explains it. */
    fun `test footer keeps the message when the transcript cannot explain it`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("u1", "user"))
        model.setState(SessionState.Error("Missing provider credentials", "ProviderAuthError"))

        val ov = find<SessionOutcomeView>(item)!!
        assertTrue(ov.isVisible)
        assertNotNull(text(ov, "Missing provider credentials"))
        assertNotNull(button(ov, KiloBundle.message("session.outcome.retry")))
    }

    fun `test retryable cloud history error offers retry without dismiss`() {
        val item = panelWithRetry { true }
        model.setState(SessionState.Error("The Cloud session is not available yet.", retryable = true, dismissible = false))

        val ov = find<SessionOutcomeView>(item)!!
        assertTrue(ov.isVisible)
        assertNotNull(text(ov, "The Cloud session is not available yet."))
        assertNotNull(button(ov, KiloBundle.message("session.outcome.retry")))
        assertNull(button(ov, KiloBundle.message("session.outcome.dismiss")))
    }

    fun `test permanent cloud history error offers dismiss without retry`() {
        val item = panelWithRetry(dismiss = {}) { false }
        model.setState(SessionState.Error("This Cloud session no longer exists.", dismissible = true))

        val ov = find<SessionOutcomeView>(item)!!
        assertTrue(ov.isVisible)
        assertNull(button(ov, KiloBundle.message("session.outcome.retry")))
        assertNotNull(button(ov, KiloBundle.message("session.outcome.dismiss")))
    }

    fun `test failed outcome with detail renders concrete message when no card explains it`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("u1", "user"))
        model.setState(SessionState.TurnEnded(Outcome.FAILED, detail = "Model catalog request failed"))

        val ov = find<SessionOutcomeView>(item)!!
        assertTrue(ov.isVisible)
        assertNotNull(text(ov, "Model catalog request failed"))
        assertNull(text(ov, KiloBundle.message("session.outcome.failed.description")))
        assertNotNull(button(ov, KiloBundle.message("session.outcome.retry")))
        assertEquals("Model catalog request failed", item.stateMessage())
    }

    fun `test failed outcome with detail keeps compact footer when assistant card explains it`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("a1", "assistant").copy(error = failure("Provider overloaded")))
        model.setState(SessionState.TurnEnded(Outcome.FAILED, detail = "Model catalog request failed"))

        val ov = find<SessionOutcomeView>(item)!!
        assertEquals("Provider overloaded", cards(item, "a1").single().text())
        assertNull(text(ov, "Model catalog request failed"))
        assertNull(text(ov, KiloBundle.message("session.outcome.failed.description")))
        assertNotNull(button(ov, KiloBundle.message("session.outcome.retry")))
    }

    fun `test failed outcome with detail keeps compact footer when message terminal explains it`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("u1", "user"))
        model.setTerminal(ChatEventDto.MessageTerminal("ses", "u1", "failed", "sent", true))
        model.setState(SessionState.TurnEnded(Outcome.FAILED, detail = "Model catalog request failed"))

        val ov = find<SessionOutcomeView>(item)!!
        assertEquals(
            KiloBundle.message("session.cloud.message.failed"),
            cards(item, "u1").single().text(),
        )
        assertNull(text(ov, "Model catalog request failed"))
        assertNull(text(ov, KiloBundle.message("session.outcome.failed.description")))
        assertNotNull(button(ov, KiloBundle.message("session.outcome.retry")))
    }

    fun `test failed outcome with blank detail keeps generic fallback`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("u1", "user"))
        model.setState(SessionState.TurnEnded(Outcome.FAILED, detail = "   "))

        val ov = find<SessionOutcomeView>(item)!!
        assertNotNull(text(ov, KiloBundle.message("session.outcome.failed.description")))
        assertNotNull(button(ov, KiloBundle.message("session.outcome.retry")))
    }

    fun `test generic failed close drops its description when the card explains the turn`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("a1", "assistant").copy(error = failure("Provider overloaded")))
        model.setState(SessionState.TurnEnded(Outcome.FAILED))

        val ov = find<SessionOutcomeView>(item)!!
        assertEquals("Provider overloaded", cards(item, "a1").single().text())
        assertNull(text(ov, KiloBundle.message("session.outcome.failed.description")))
        assertNotNull(button(ov, KiloBundle.message("session.outcome.retry")))
    }

    fun `test incomplete outcome shows footer without message failure card`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("a1", "assistant").copy(finish = "unknown"))
        model.setState(SessionState.TurnEnded(Outcome.INCOMPLETE, "unknown"))

        val ov = find<SessionOutcomeView>(item)!!
        assertTrue(cards(item, "a1").isEmpty())
        assertNotNull(text(ov, KiloBundle.message("session.outcome.incomplete.title")))
        assertNotNull(text(ov, KiloBundle.message("session.outcome.incomplete.description")))
        assertNull(button(ov, KiloBundle.message("session.outcome.retry")))
    }

    fun `test failure landing after the error state still collapses the footer`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("a1", "assistant"))
        model.setState(SessionState.Error("Missing credentials"))
        val ov = find<SessionOutcomeView>(item)!!
        assertNotNull("Precondition: no card yet, so the footer explains it", text(ov, "Missing credentials"))

        model.upsertMessage(msg("a1", "assistant").copy(error = failure("Missing credentials")))

        assertEquals("Missing credentials", cards(item, "a1").single().text())
        assertNull("The footer must drop its copy once the card has one", text(ov, "Missing credentials"))
    }

    /** The card is the durable record, so no session state may take it away. */
    fun `test failure card survives every state the session moves through`() {
        model.upsertMessage(msg("a1", "assistant").copy(error = failure("Missing credentials")))

        for (state in listOf(
            SessionState.Error("Missing credentials"),
            SessionState.TurnEnded(Outcome.FAILED),
            SessionState.Busy("thinking"),
            SessionState.Idle,
        )) {
            model.setState(state)
            assertEquals("card must stay in $state", "Missing credentials", cards("a1").single().text())
        }
    }

    fun `test unrelated session error leaves the message failure alone`() {
        val item = panelWithRetry { true }
        model.upsertMessage(msg("a1", "assistant").copy(error = failure("Missing credentials")))
        model.setState(SessionState.Error("Workspace failed"))

        val ov = find<SessionOutcomeView>(item)!!
        assertEquals("Missing credentials", cards(item, "a1").single().text())
        assertNotNull("A different failure still needs its own text", text(ov, "Workspace failed"))
    }

    fun `test history load paints a failure that arrived before the panel existed`() {
        model.loadHistory(
            listOf(
                MessageWithPartsDto(
                    msg("a1", "assistant").copy(error = failure("Context window exceeded")),
                    emptyList(),
                ),
            ),
        )

        assertEquals("Context window exceeded", cards("a1").single().text())
    }

    /**
     * A superseded failure is history: the user cannot act on it, and a red card stranded between two
     * later turns is noise. It also keeps the card in lockstep with the footer, which only ever
     * describes the tail.
     */
    fun `test failure card is dropped once a later turn supersedes it`() {
        model.upsertMessage(msg("a1", "assistant").copy(error = failure("Provider overloaded")))
        assertEquals("Provider overloaded", cards("a1").single().text())

        model.upsertMessage(msg("u2", "user"))
        model.upsertMessage(msg("a2", "assistant"))

        assertTrue("Nothing in the middle of the transcript", cards("a1").isEmpty())
        assertTrue(cards("a2").isEmpty())
    }

    fun `test only the newest failed turn shows its reason`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant").copy(parentID = "u1", error = failure("Missing credentials")))
        model.upsertMessage(msg("u2", "user"))
        model.upsertMessage(msg("a2", "assistant").copy(parentID = "u2", error = failure("Missing credentials")))

        assertTrue(cards("a1").isEmpty())
        assertEquals("Missing credentials", cards("a2").single().text())
    }

    fun `test clearing the failure removes its card`() {
        model.upsertMessage(msg("a1", "assistant").copy(error = failure("Provider overloaded")))
        assertEquals(1, cards("a1").size)

        model.upsertMessage(msg("a1", "assistant"))

        assertTrue(cards("a1").isEmpty())
    }

    /** message.updated also fires on every token/cost delta, so an unchanged failure must be inert. */
    fun `test repeated identical failure update does not refresh panel`() {
        val failed = msg("a1", "assistant").copy(error = failure("Provider overloaded"))
        model.upsertMessage(failed)
        val view = panel.findMessage("a1")!!
        val card = cards("a1").single()
        val repaint = TrackingRepaintManager(setOf(panel, view, card))
        val old = RepaintManager.currentManager(panel)

        try {
            RepaintManager.setCurrentManager(repaint)

            model.upsertMessage(failed)

            assertSame("The card must be reused, not rebuilt", card, cards("a1").single())
            assertTrue(repaint.dirty.isEmpty())
            assertTrue(repaint.invalid.isEmpty())
        } finally {
            RepaintManager.setCurrentManager(old)
        }
    }

    fun `test streamed content stays above the failure card`() {
        model.upsertMessage(msg("a1", "assistant").copy(error = failure("Provider overloaded")))
        model.updateContent("a1", part("p1", "a1", "text", "partial answer"))

        val view = panel.findMessage("a1")!!
        assertTrue(view.components.first() is TextView)
        assertSame(cards("a1").single(), view.components.last())
    }

    /**
     * SessionLayout sizes the card and then reads its preferred size, so the text area has to measure
     * itself at that width. Reporting an unwrapped single line would clip a long provider error.
     */
    fun `test long failure text is measured at the transcript width`() {
        model.upsertMessage(
            msg("a1", "assistant").copy(error = failure("Snowflake Cortex: missing credentials. ".repeat(20))),
        )

        panel.setSize(320, 4000)
        layout(panel)

        val card = cards("a1").single()
        val area = components(card).filterIsInstance<JBTextArea>().single()
        val line = area.getFontMetrics(area.font).height
        val chrome = area.insets.top + area.insets.bottom

        assertTrue("the card must wrap, not report one line: ${card.height}", card.height > line * 3 + chrome)
        assertEquals("the card must be exactly as tall as the wrapped text", area.preferredSize.height, card.height)
    }

    /**
     * The right side is wider than the left on purpose: the prompt navigator's rail is drawn over that
     * edge, and the transcript reserves a full-size tick plus the smallest standard gap so a tick never
     * sits on top of the content.
     */
    fun `test transcript reserves the rail edge beside the content`() {
        model.upsertMessage(msg("a1", "assistant"))

        panel.setSize(600, 400)
        panel.doLayout()
        val turn = panel.components.first { it is TurnView }
        val left = turn.x
        val right = panel.width - turn.x - turn.width

        assertEquals(JBUI.scale(SessionUiStyle.SessionLayout.INNER_HORIZONTAL), left)
        assertEquals(JBUI.scale(SessionUiStyle.SessionLayout.INNER_RIGHT), right)
        assertTrue("the rail edge must clear a full-size tick", right >= JBUI.scale(SessionUiStyle.PromptRail.TICK_HOVER))
    }

    fun `test reflow drops cached panel measurements`() {
        val child = Growing(20)
        panel.add(child, 0)
        panel.setSize(600, 400)
        layout(panel)
        child.markValid()
        child.size = 80

        panel.reflow()

        assertEquals(80, child.height)
    }

    fun `test reflow is skipped until the panel has a width`() {
        val child = Growing(20)
        panel.add(child, 0)
        panel.setSize(0, 400)
        layout(panel)
        child.markValid()
        child.size = 80

        // At zero width an HTML pane collapses to a one-char column, so reflow must report no
        // change instead of locking the transcript height in against that bogus measurement.
        assertFalse(panel.reflow())

        // Once the panel is laid out with a real width the child measures to its true height.
        panel.setSize(600, 400)
        layout(panel)
        assertEquals(80, child.height)
    }

    fun `test deferred reflow re-arms on first real width layout`() {
        val child = Growing(20)
        panel.add(child, 0)
        // A real turn makes turnViews non-empty, so a zero-width reflow latches pendingReflow instead
        // of no-opping the way the turnless zero-width test above does.
        model.upsertMessage(msg("u1", "user"))
        panel.setSize(0, 400)
        layout(panel)
        assertFalse(panel.reflow())

        // The first layout at a real width consumes the parked reflow and schedules a pass.
        panel.setSize(600, 400)
        panel.doLayout()

        // Simulate an HTML pane that only reports its settled height after the first layout: the child
        // stays valid at the same width, so a plain layout keeps the cached height and only the
        // re-armed forgetAll() reflow re-measures it.
        child.markValid()
        child.size = 80

        // Draining the EDT runs the scheduled reflow. Without the doLayout re-arm nothing is queued
        // and the child would stay at its stale cached height.
        UIUtil.dispatchAllInvocationEvents()

        assertEquals(80, child.height)
    }

    fun `test reflow budget terminates when height never settles`() {
        var reflows = 0
        panel.onReflow = { reflows++ }
        // loadHistory rebuilds the transcript (and schedules the reflow chain) after wiping existing
        // children, so add the ever-growing child afterwards — it grows on every measurement, so the
        // idle chain restarts its settle window on every pass. Without the hard budget the invokeLater
        // chain would repost forever and this drain would spin; the budget bounds it.
        model.loadHistory(listOf(MessageWithPartsDto(msg("u1", "user"), emptyList())))
        panel.add(EverGrowing(), 0)
        panel.setSize(600, 400)

        UIUtil.dispatchAllInvocationEvents()

        // Reaching this line proves the chain terminated. The pass count is bounded by the hard
        // budget (REFLOW_PASSES * 4), so a regression that reset it alongside `remaining` would
        // either hang here or blow past this bound.
        assertTrue("reflow passes must be bounded by the budget, was $reflows", reflows in 1..30)
    }

    fun `test streaming session settles reflow within the pass window`() {
        var reflows = 0
        panel.onReflow = { reflows++ }
        // Same ever-growing child, but a streaming (Busy) session: a moving height is incoming
        // content, not the layout still settling, so the chain must count its passes down and stop
        // after REFLOW_PASSES instead of restarting the settle window and draining the full budget
        // the idle case relies on. recoverPending()'s non-Busy states (awaiting-permission, retry,
        // offline) intentionally keep the idle settle behavior and are not gated here.
        model.loadHistory(listOf(MessageWithPartsDto(msg("u1", "user"), emptyList())))
        model.setState(SessionState.Busy("thinking"))
        panel.add(EverGrowing(), 0)
        panel.setSize(600, 400)

        UIUtil.dispatchAllInvocationEvents()

        // A handful of passes (~REFLOW_PASSES), well short of the idle budget (~25). Dropping or
        // inverting the Busy term restarts the window every pass and blows past this bound.
        assertTrue("streaming reflow must settle in the pass window, was $reflows", reflows in 1..10)
    }

    fun `test non-streaming active state keeps the reflow settle window`() {
        var reflows = 0
        panel.onReflow = { reflows++ }
        // Retry is isBusy() == true but not SessionState.Busy: no deltas arrive, so a moving height
        // means the panes are still settling and the window must keep restarting toward the idle
        // budget rather than collapsing to REFLOW_PASSES. recoverPending() can seed this right after
        // load, and it is the only case that tells `is SessionState.Busy` apart from `isBusy()`.
        model.loadHistory(listOf(MessageWithPartsDto(msg("u1", "user"), emptyList())))
        model.setState(SessionState.Retry("retrying", 1, 0L))
        panel.add(EverGrowing(), 0)
        panel.setSize(600, 400)

        UIUtil.dispatchAllInvocationEvents()

        // Reaches the idle budget region (~25), not the streaming window (~7). Reverting the gate to
        // isBusy() would collapse this to REFLOW_PASSES and fail here.
        assertTrue("non-streaming state must keep re-measuring, was $reflows", reflows in 11..30)
    }

    fun `test apply style drops cached panel measurements`() {
        val child = Growing(20)
        panel.add(child, 0)
        panel.setSize(600, 400)
        layout(panel)
        child.markValid()
        child.size = 80

        panel.applyStyle(SessionEditorStyle.current())
        layout(panel)

        assertEquals(80, child.height)
    }

    fun `test top level user turns use prompt gap after previous turn`() {
        model.upsertMessage(msg("u1", "user"))
        model.updateContent("u1", part("p1", "u1", "text", text = "first"))
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p2", "a1", "text", text = "answer"))
        model.upsertMessage(msg("u2", "user"))
        model.updateContent("u2", part("p3", "u2", "text", text = "second"))

        panel.setSize(600, 1000)
        layout(panel)
        val first = panel.findTurn("u1")!!
        val second = panel.findTurn("u2")!!

        assertEquals(
            JBUI.scale(SessionUiStyle.SessionLayout.USER_PROMPT_GAP),
            second.y - first.bounds.maxY.toInt(),
        )
    }

    fun `test queued turn shows badge and remove action`() {
        var deleted: String? = null
        Disposer.dispose(parent)
        parent = Disposer.newDisposable("test-queued")
        model = SessionModel()
        panel = SessionMessageListPanel(model, parent, openFile = openFile, deleteQueued = { deleted = it }, schedule = { it() })
        model.upsertMessage(msg("u1", "user"))
        model.updateContent("u1", part("p1", "u1", "text", text = "first"))
        model.upsertMessage(msg("u2", "user"))
        model.updateContent("u2", part("p2", "u2", "text", text = "second"))

        model.setQueued(setOf("u2"))

        val u1 = panel.findMessage("u1")!!
        val u2 = panel.findMessage("u2")!!
        assertFalse(components(u1).filterIsInstance<JBLabel>().any { it.text == KiloBundle.message("session.queued") })
        assertTrue(components(u2).filterIsInstance<JBLabel>().any { it.text == KiloBundle.message("session.queued") })

        val remove = components(u2).filterIsInstance<HoverIcon>().single()
        assertEquals(KiloBundle.message("session.queued.remove"), remove.toolTipText)
        assertEquals(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR), remove.cursor)
        remove.doClick()

        assertEquals("u2", deleted)
    }

    // ------ TurnAdded ------

    fun `test user message creates turn and is findable by message id`() {
        model.upsertMessage(msg("u1", "user"))

        assertEquals(1, panel.turnCount())
        assertNotNull(panel.findMessage("u1"))
        assertEquals("user", panel.findMessage("u1")!!.role)
        assertEquals(panel.dump(), "turn#u1: user#u1")
    }

    fun `test assistant message added to existing turn`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))

        assertEquals(1, panel.turnCount())
        assertNotNull(panel.findMessage("a1"))
        assertEquals("turn#u1: user#u1, assistant#a1", panel.dump())
    }

    fun `test second user message creates a second turn`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.upsertMessage(msg("u2", "user"))
        model.upsertMessage(msg("a2", "assistant"))

        assertEquals(2, panel.turnCount())
        assertNotNull(panel.findMessage("u2"))
        assertNotNull(panel.findMessage("a2"))
        assertEquals("""
            turn#u1: user#u1, assistant#a1
            turn#u2: user#u2, assistant#a2
        """.trimIndent().trim(), panel.dump())
    }

    fun `test turn view hides when all messages are reverted`() {
        // Messages carry content so their visibility reflects revert state rather than emptiness.
        model.loadHistory(listOf(
            MessageWithPartsDto(msg("u1", "user"), listOf(part("u1p", "u1", "text", "hi"))),
            MessageWithPartsDto(msg("a1", "assistant"), listOf(part("a1p", "a1", "text", "ok"))),
            MessageWithPartsDto(msg("u2", "user"), listOf(part("u2p", "u2", "text", "more"))),
            MessageWithPartsDto(msg("a2", "assistant"), listOf(part("a2p", "a2", "text", "done"))),
        ))

        model.setRevert(SessionRevertDto("u2"))

        assertTrue(panel.findTurn("u1")!!.isVisible)
        assertTrue(panel.findMessage("u1")!!.isVisible)
        assertFalse(panel.findTurn("u2")!!.isVisible)
        assertFalse(panel.findMessage("u2")!!.isVisible)
        assertFalse(panel.findMessage("a2")!!.isVisible)
    }

    fun `test turn view shows again when revert clears`() {
        model.loadHistory(listOf(
            MessageWithPartsDto(msg("u1", "user"), listOf(part("u1p", "u1", "text", "hi"))),
            MessageWithPartsDto(msg("u2", "user"), listOf(part("u2p", "u2", "text", "more"))),
        ))
        model.setRevert(SessionRevertDto("u2"))

        model.setRevert(null)

        assertTrue(panel.findTurn("u2")!!.isVisible)
        assertTrue(panel.findMessage("u2")!!.isVisible)
    }

    fun `test empty user anchor is hidden while its turn and assistant content stay visible`() {
        model.loadHistory(listOf(
            MessageWithPartsDto(msg("u1", "user"), emptyList()),
            MessageWithPartsDto(msg("a1", "assistant"), listOf(part("a1p", "a1", "text", "hi"))),
        ))

        // The bare user anchor renders nothing, so it is hidden...
        assertFalse(panel.findMessage("u1")!!.isVisible)
        // ...but the turn and its assistant content remain visible.
        assertTrue(panel.findMessage("a1")!!.isVisible)
        assertTrue(panel.findTurn("u1")!!.isVisible)
    }

    // ------ live-only auto-expand ------

    // The terminal and reasoning display settings default to EXPANDED, so without the live gate a
    // history rebuild would build every heavy body on the EDT (the JFR hotspot this gate removes).

    fun `test history load does not auto-expand terminal block`() {
        model.loadHistory(listOf(
            MessageWithPartsDto(
                msg("a1", "assistant"),
                listOf(toolPart("t1", "a1", "bash", "c1", state = "completed", input = mapOf("command" to "pwd"))),
            ),
        ))

        val shell = panel.findMessage("a1")!!.part("t1") as ShellToolView
        assertFalse("history load must not auto-expand terminal blocks", shell.isExpanded())
        assertFalse("history load must not build the terminal body", shell.bodyCreated())
    }

    fun `test history load does not auto-open reasoning`() {
        model.loadHistory(listOf(
            MessageWithPartsDto(
                msg("a1", "assistant"),
                listOf(part("r1", "a1", "reasoning", text = "thinking")),
            ),
        ))

        val reasoning = panel.findMessage("a1")!!.part("r1") as ReasoningView
        assertFalse("history load must not auto-open reasoning", reasoning.isExpanded())
    }

    fun `test live streaming turn auto-expands terminal block`() {
        model.setState(SessionState.Busy("Working"))
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", toolPart("t1", "a1", "bash", "c1", state = "running", input = mapOf("command" to "pwd")))

        val shell = panel.findMessage("a1")!!.part("t1") as ShellToolView
        assertTrue("a live block in the active turn must auto-expand", shell.isExpanded())
    }

    fun `test settled turn update does not auto-expand terminal block`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", toolPart("t1", "a1", "bash", "c1", state = "running", input = mapOf("command" to "pwd")))
        model.updateContent("a1", toolPart("t1", "a1", "bash", "c1", state = "completed", input = mapOf("command" to "pwd")))

        val shell = panel.findMessage("a1")!!.part("t1") as ShellToolView
        assertFalse("a settled turn must stay collapsed", shell.isExpanded())
    }

    fun `test settings re-apply expands history blocks`() {
        KiloPluginSettings.setTerminalCommandDisplay(BlockDisplay.COLLAPSED)
        try {
            model.loadHistory(listOf(
                MessageWithPartsDto(
                    msg("a1", "assistant"),
                    listOf(toolPart("t1", "a1", "bash", "c1", state = "completed", input = mapOf("command" to "pwd"))),
                ),
            ))
            val shell = panel.findMessage("a1")!!.part("t1") as ShellToolView
            assertFalse(shell.isExpanded())

            // The production TranscriptDisplayListener applies with the default force=false, so cover
            // that path: an explicit settings change must reach a settled/history card.
            panel.syncTranscriptDisplay(
                TranscriptDisplay(reasoning = ReasoningDisplay.EXPANDED, terminal = BlockDisplay.EXPANDED),
            )

            assertTrue("an explicit settings change must re-apply to history", shell.isExpanded())
        } finally {
            KiloPluginSettings.unsetTerminalCommandDisplay()
        }
    }

    fun `test settings re-apply collapses history blocks`() {
        KiloPluginSettings.setTerminalCommandDisplay(BlockDisplay.EXPANDED)
        try {
            model.loadHistory(listOf(
                MessageWithPartsDto(
                    msg("a1", "assistant"),
                    listOf(toolPart("t1", "a1", "bash", "c1", state = "completed", input = mapOf("command" to "pwd"))),
                ),
            ))
            val shell = panel.findMessage("a1")!!.part("t1") as ShellToolView
            // History load keeps it collapsed despite the EXPANDED setting; open it manually first so
            // the settings change has a rendered block to collapse.
            panel.syncTranscriptDisplay(
                TranscriptDisplay(reasoning = ReasoningDisplay.EXPANDED, terminal = BlockDisplay.EXPANDED),
                force = true,
            )
            assertTrue(shell.isExpanded())

            panel.syncTranscriptDisplay(
                TranscriptDisplay(reasoning = ReasoningDisplay.EXPANDED, terminal = BlockDisplay.COLLAPSED),
            )

            assertFalse("an explicit collapse must reach a settled/history card", shell.isExpanded())
        } finally {
            KiloPluginSettings.unsetTerminalCommandDisplay()
        }
    }

    fun `test settings re-apply opens history reasoning`() {
        KiloPluginSettings.setReasoningDisplay(ReasoningDisplay.HEADLINE)
        try {
            model.loadHistory(listOf(
                MessageWithPartsDto(
                    msg("a1", "assistant"),
                    listOf(part("r1", "a1", "reasoning", text = "thinking")),
                ),
            ))
            val reasoning = panel.findMessage("a1")!!.part("r1") as ReasoningView
            assertFalse(reasoning.isExpanded())

            panel.syncTranscriptDisplay(
                TranscriptDisplay(reasoning = ReasoningDisplay.EXPANDED, terminal = BlockDisplay.EXPANDED),
            )

            assertTrue("an explicit settings change must open history reasoning", reasoning.isExpanded())
        } finally {
            KiloPluginSettings.unsetReasoningDisplay()
        }
    }

    fun `test turn removed mid-rebuild is not re-added as a ghost`() {
        // Defer drain slices so a removal can land while turns are still queued. The rebuild drains
        // 4 turns per slice, so 6 turns leave the last two queued after the first slice.
        val pending = ArrayDeque<() -> Unit>()
        val item = SessionMessageListPanel(model, parent, openFile = openFile, schedule = { pending.add(it) })
        model.loadHistory((1..6).flatMap { n ->
            listOf(
                MessageWithPartsDto(msg("u$n", "user"), listOf(part("u${n}p", "u$n", "text", "u$n"))),
                MessageWithPartsDto(msg("a$n", "assistant"), listOf(part("a${n}p", "a$n", "text", "a$n"))),
            )
        })
        // One slice builds u1..u4; u5 and u6 remain queued.
        pending.removeFirst().invoke()
        assertNotNull(item.findTurn("u4"))
        assertNull("u5 is still queued after the first slice", item.findTurn("u5"))

        // Remove the queued trailing turn entirely (user anchor plus assistant), so no regrouping
        // merges its messages into a neighbor.
        model.removeMessage("u5")
        model.removeMessage("a5")
        while (pending.isNotEmpty()) pending.removeFirst().invoke()

        assertNull("a turn removed mid-rebuild must not be rebuilt", item.findTurn("u5"))
        assertNull(item.findMessage("u5"))
        assertNull(item.findMessage("a5"))
        // Unaffected turns still render.
        assertNotNull(item.findTurn("u6"))
    }

    // ------ TurnRemoved ------

    fun `test removing only message removes the turn`() {
        model.upsertMessage(msg("u1", "user"))
        model.removeMessage("u1")

        assertEquals(0, panel.turnCount())
        assertNull(panel.findMessage("u1"))
    }

    fun `test removing user anchor of two-message turn creates new standalone turn for assistant`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))

        model.removeMessage("u1")

        assertEquals(1, panel.turnCount())
        assertNull(panel.findMessage("u1"))
        assertNotNull(panel.findMessage("a1"))
        assertEquals("turn#a1: assistant#a1", panel.dump())
    }

    fun `test removing middle user message merges turns`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.upsertMessage(msg("u2", "user"))
        model.upsertMessage(msg("a2", "assistant"))

        model.removeMessage("u2")

        assertEquals(1, panel.turnCount())
        assertNull(panel.findMessage("u2"))
        assertNotNull(panel.findMessage("a2"))  // now in u1's turn
        assertEquals("turn#u1: user#u1, assistant#a1, assistant#a2", panel.dump())
    }

    // ------ secondary index integrity ------

    fun `test findTurn returns the owning TurnView`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))

        val tv = panel.findTurn("a1")
        assertNotNull(tv)
        assertEquals("u1", tv!!.id)
    }

    fun `test indexes are null after message removal`() {
        model.upsertMessage(msg("u1", "user"))
        model.removeMessage("u1")

        assertNull(panel.findMessage("u1"))
        assertNull(panel.findTurn("u1"))
    }

    // ------ content events ------

    fun `test ContentAdded adds TextView to MessageView`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "hello"))

        val mv = panel.findMessage("a1")!!
        assertEquals(listOf("p1"), mv.partIds())
        assertTrue(mv.part("p1") is TextView)
    }

    fun `test user prompt text part gets copy toolbar`() {
        model.upsertMessage(msg("u1", "user"))
        model.updateContent("u1", part("p1", "u1", "text", text = "hello"))

        val view = panel.findMessage("u1")!!.part("p1") as TextView
        val message = panel.findMessage("u1")!!
        val target = components(message).filterIsInstance<SessionCopyTarget>().single { it.copyToolbar != null }
        val toolbar = target.copyToolbar as MessageToolbar
        val placeholder = target.copyAnchor

        assertFalse(components(message).filterIsInstance<MessageToolbar>().any { it === toolbar })
        assertNull(toolbar.parent)
        assertFalse(view.hasCopyToolbar())
        assertTrue(message.promptToolbarActive())
        assertEquals(toolbar.preferredSize.width, placeholder.preferredSize.width)
        assertTrue(placeholder.preferredSize.height > toolbar.preferredSize.height)
    }

    fun `test user prompt toolbar omits rollback when revert handler is absent`() {
        model.upsertMessage(msg("u1", "user"))
        model.updateContent("u1", part("p1", "u1", "text", text = "hello"))

        val message = panel.findMessage("u1")!!
        val toolbar = components(message).filterIsInstance<SessionCopyTarget>().single { it.copyToolbar != null }.copyToolbar as MessageToolbar

        assertFalse(components(toolbar).filterIsInstance<JButton>().any { it.toolTipText == KiloBundle.message("revert.message.rollback") })
    }

    fun `test user prompt toolbar shows rollback when revert handler is present`() {
        var called: String? = null
        panel = SessionMessageListPanel(model, parent, openFile = openFile, revert = { called = it }, schedule = { it() })
        model.upsertMessage(msg("u1", "user"))
        model.updateContent("u1", part("p1", "u1", "text", text = "hello"))

        val message = panel.findMessage("u1")!!
        val toolbar = components(message).filterIsInstance<SessionCopyTarget>().single { it.copyToolbar != null }.copyToolbar as MessageToolbar
        val rollback = components(toolbar)
            .filterIsInstance<JButton>()
            .first { it.toolTipText == KiloBundle.message("revert.message.rollback") }
        rollback.doClick()

        assertEquals(Cursor.HAND_CURSOR, rollback.cursor.type)
        assertEquals("u1", called)
    }

    fun `test rollback state shows inline prompt progress and suppresses toolbar`() {
        var cancelled = false
        panel = SessionMessageListPanel(model, parent, openFile = openFile, revert = {}, cancelRevert = { cancelled = true }, schedule = { it() })
        model.upsertMessage(msg("u1", "user"))
        model.updateContent("u1", part("p1", "u1", "text", text = "hello"))
        val message = panel.findMessage("u1")!!
        val target = components(message).filterIsInstance<SessionCopyTarget>().single { it.copyToolbar != null }

        model.setState(SessionState.Reverting("Rolling back...", SessionState.Reverting.Kind.ROLLBACK, "u1"))

        val progress = components(message).filterIsInstance<RevertProgress>().single()
        assertNull(target.copyToolbar)
        components(progress).filterIsInstance<ActionLink>().single().doClick()
        assertTrue(cancelled)

        model.setState(SessionState.Idle)

        assertTrue(components(message).filterIsInstance<RevertProgress>().isEmpty())
        assertNotNull(target.copyToolbar)
    }

    fun `test latest non blank assistant text part gets copy toolbar`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "first"))
        model.updateContent("a1", part("p2", "a1", "text", text = "second"))

        val first = panel.findMessage("a1")!!.part("p1") as TextView
        val second = panel.findMessage("a1")!!.part("p2") as TextView

        assertFalse(first.hasCopyToolbar())
        assertTrue(second.hasCopyToolbar())
    }

    fun `test assistant copy toolbar moves back when latest text is removed`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "first"))
        model.updateContent("a1", part("p2", "a1", "text", text = "second"))
        val first = panel.findMessage("a1")!!.part("p1") as TextView

        model.removeContent("a1", "p2")

        assertTrue(first.hasCopyToolbar())
    }

    fun `test assistant copy target spans newest assistant message in turn`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.upsertMessage(msg("a2", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "first"))
        model.updateContent("a2", part("p2", "a2", "text", text = "second"))

        val first = panel.findMessage("a1")!!.part("p1") as TextView
        val second = panel.findMessage("a2")!!.part("p2") as TextView

        assertFalse(first.hasCopyToolbar())
        assertTrue(second.hasCopyToolbar())
    }

    fun `test text markdown link uses panel url opener`() {
        val urls = mutableListOf<String>()
        val item = SessionMessageListPanel(model, parent, openFile = openFile, openUrl = { urls.add(it) }, schedule = { it() })
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "[docs](https://kilocode.ai/docs)"))

        val view = item.findMessage("a1")!!.part("p1") as TextView
        view.md.simulateLink("https://kilocode.ai/docs")

        assertEquals(listOf("https://kilocode.ai/docs"), urls)
    }

    fun `test hover hook follows active part transitions`() {
        val events = mutableListOf<String>()
        val item = SessionMessageListPanel(
            model,
            parent,
            openFile = openFile,
            schedule = { it() },
        ).also {
            it.onHover = { view, on -> events.add("${view.contentId}:$on") }
        }
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", toolPart("p1", "a1", "bash", "call1", input = mapOf("command" to "first")))
        model.updateContent("a1", toolPart("p2", "a1", "bash", "call2", input = mapOf("command" to "second")))
        val first = item.findMessage("a1")!!.part("p1") as PartView
        val second = item.findMessage("a1")!!.part("p2") as PartView

        first.setHovered(true)
        second.setHovered(true)
        first.setHovered(false)
        second.setHovered(false)

        assertEquals(listOf("p1:true", "p2:true", "p2:false"), events)
    }

    fun `test ContentDelta appends text to TextView`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "hello "))
        model.appendDelta("a1", "p1", "world")

        val tv = panel.findMessage("a1")!!.part("p1") as TextView
        assertEquals("hello world", tv.markdown())
    }

    fun `test empty ContentDelta does not refresh panel`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "hello"))
        val mv = panel.findMessage("a1")!!
        val tv = mv.part("p1") as TextView
        val repaint = TrackingRepaintManager(setOf(panel, mv, tv))
        val old = RepaintManager.currentManager(panel)

        try {
            RepaintManager.setCurrentManager(repaint)

            model.appendDelta("a1", "p1", "")

            assertEquals("hello", tv.markdown())
            assertTrue(repaint.dirty.isEmpty())
            assertTrue(repaint.invalid.isEmpty())
        } finally {
            RepaintManager.setCurrentManager(old)
        }
    }

    fun `test identical ContentUpdated does not refresh panel`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "hello"))
        val mv = panel.findMessage("a1")!!
        val tv = mv.part("p1") as TextView
        val comp = tv.md.component
        val repaint = TrackingRepaintManager(setOf(panel, mv, tv))
        val old = RepaintManager.currentManager(panel)

        try {
            RepaintManager.setCurrentManager(repaint)

            model.updateContent("a1", part("p1", "a1", "text", text = "hello"))

            assertSame(tv, mv.part("p1"))
            assertSame(comp, tv.md.component)
            assertTrue(repaint.dirty.isEmpty())
            assertTrue(repaint.invalid.isEmpty())
        } finally {
            RepaintManager.setCurrentManager(old)
        }
    }

    // ------ settled turns / validate roots (B) ------

    fun `test turns are validate roots when idle`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.upsertMessage(msg("u2", "user"))

        assertTrue(panel.findTurn("u1")!!.isValidateRoot())
        assertTrue(panel.findTurn("u2")!!.isValidateRoot())
    }

    fun `test streaming turn is not a validate root while busy`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.upsertMessage(msg("u2", "user"))
        model.upsertMessage(msg("a2", "assistant"))

        model.setState(SessionState.Busy("thinking"))

        assertTrue("prior turn stays a validate root", panel.findTurn("u1")!!.isValidateRoot())
        assertFalse("streaming turn must not be a validate root", panel.findTurn("u2")!!.isValidateRoot())
    }

    fun `test turns settle again when idle`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("u2", "user"))
        model.setState(SessionState.Busy("thinking"))

        model.setState(SessionState.Idle)

        assertTrue(panel.findTurn("u1")!!.isValidateRoot())
        assertTrue(panel.findTurn("u2")!!.isValidateRoot())
    }

    fun `test turn added while busy becomes the active non-root turn`() {
        model.upsertMessage(msg("u1", "user"))
        model.setState(SessionState.Busy("thinking"))
        assertFalse(panel.findTurn("u1")!!.isValidateRoot())

        model.upsertMessage(msg("u2", "user"))

        assertTrue("previous turn settles once a newer turn is active", panel.findTurn("u1")!!.isValidateRoot())
        assertFalse("newest turn is the active streaming turn", panel.findTurn("u2")!!.isValidateRoot())
    }

    fun `test validate roots flag disables turn isolation`() {
        disableValidateRoots()
        model.upsertMessage(msg("u1", "user"))

        assertFalse(panel.findTurn("u1")!!.isValidateRoot())
    }

    fun `test settled turns still follow panel width top down`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "answer"))
        val turn = panel.findTurn("a1")!!
        assertTrue("idle turn is a validate root", turn.isValidateRoot())

        panel.setSize(600, 2000)
        layout(panel)
        val wide = turn.width

        panel.setSize(500, 2000)
        layout(panel)

        assertTrue("validate-root turns must still relayout top-down", turn.width < wide)
        assertTrue(turn.isValidateRoot())
    }

    // ------ streaming stress / teardown ------

    fun `test many streamed turns stay bounded and fully tear down`() {
        val empty = count(panel)

        repeat(40) { i ->
            model.upsertMessage(msg("u$i", "user"))
            model.updateContent("u$i", part("up$i", "u$i", "text", text = "q$i"))
            model.upsertMessage(msg("a$i", "assistant"))
            model.updateContent("a$i", part("ap$i", "a$i", "text", text = "```kotlin\nval x = $i\n```"))
            repeat(20) { j -> model.appendDelta("a$i", "ap$i", " tok$j") }
        }
        assertEquals(40, panel.turnCount())

        // Retained instances stay identical while streaming into an earlier message,
        // and streaming deltas must not grow the component tree.
        val tv = panel.findMessage("a0")!!.part("ap0") as TextView
        val comp = tv.md.component
        val count = count(panel)
        repeat(50) { model.appendDelta("a0", "ap0", " x$it") }

        assertSame(tv, panel.findMessage("a0")!!.part("ap0"))
        assertSame(comp, tv.md.component)
        assertEquals(count, count(panel))

        model.clear()

        assertEquals(0, panel.turnCount())
        assertTrue("transcript turns must be removed on clear", panel.components.none { it is TurnView })
        assertEquals("clear must return the transcript to its empty component tree", empty, count(panel))
    }

    fun `test ContentDelta preserves TextView and markdown component`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "first\n\nsecond"))
        val mv = panel.findMessage("a1")!!
        val tv = mv.part("p1") as TextView
        val comp = tv.md.component
        val first = (comp as JPanel).components.first()

        model.appendDelta("a1", "p1", " more")

        assertSame(tv, mv.part("p1"))
        assertSame(comp, tv.md.component)
        assertSame(tv.copyButton(), (mv.part("p1") as TextView).copyButton())
        assertSame(first, comp.components.first())
        assertEquals("first\n\nsecond more", tv.markdown())
    }

    fun `test streaming assistant text keeps copy toolbar stable and bounded`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "start"))
        val mv = panel.findMessage("a1")!!
        val tv = mv.part("p1") as TextView
        val comp = tv.md.component
        val btn = tv.copyButton()
        val count = count(tv)

        repeat(200) { model.appendDelta("a1", "p1", " token$it") }

        assertSame(tv, mv.part("p1"))
        assertSame(comp, tv.md.component)
        assertSame(btn, tv.copyButton())
        assertEquals(count, count(tv))
        assertTrue(tv.hasCopyToolbar())
    }

    fun `test streaming new assistant text updates copy target without rebuilding previous text`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "first"))
        val first = panel.findMessage("a1")!!.part("p1") as TextView
        val comp = first.md.component
        val button = first.copyButton()

        model.appendDelta("a1", "p2", "second")

        val second = panel.findMessage("a1")!!.part("p2") as TextView
        assertSame(first, panel.findMessage("a1")!!.part("p1"))
        assertSame(comp, first.md.component)
        assertSame(button, first.copyButton())
        assertFalse(first.hasCopyToolbar())
        assertTrue(second.hasCopyToolbar())
    }

    fun `test prompt box paints at wrapped prompt coordinates`() {
        model.upsertMessage(msg("u1", "user"))
        model.updateContent("u1", part("file1", "u1", "file", text = null))
        model.updateContent("u1", part("p1", "u1", "text", text = "hello"))
        val message = panel.findMessage("u1")!!
        message.setSize(400, message.preferredSize.height)
        message.doLayout()
        layout(message)
        val box = promptBox(message)
        val point = SwingUtilities.convertPoint(box, Point(), message)
        val attachment = components(message).filterIsInstance<PromptAttachmentView>().single()
        val attachmentPoint = SwingUtilities.convertPoint(attachment, Point(), box)
        assertTrue("attachment should be inside prompt box below prompt text", attachmentPoint.y > 0)

        val image = BufferedImage(message.width, message.height, BufferedImage.TYPE_INT_ARGB)
        val graphics = image.createGraphics()
        message.paint(graphics)
        graphics.dispose()

        // The borderless bubble fills its surface; probing the box edges and center verifies it
        // paints the fill at the wrapped coordinates.
        val fill = SessionUiStyle.View.Prompt.bgColor(SessionEditorStyle.current()).rgb
        assertEquals(fill, Color(image.getRGB(point.x + box.width / 2, point.y), true).rgb)
        assertEquals(fill, Color(image.getRGB(point.x + box.width / 2, point.y + box.height - 1), true).rgb)
        assertEquals(fill, Color(image.getRGB(point.x + box.width / 2, point.y + box.height / 2), true).rgb)
    }

    fun `test created ContentDelta is not double applied`() {
        model.upsertMessage(msg("a1", "assistant"))

        model.appendDelta("a1", "p1", "hello")

        val tv = panel.findMessage("a1")!!.part("p1") as TextView
        assertEquals("hello", tv.markdown())
    }

    fun `test ContentRemoved removes PartView from MessageView`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "x"))
        model.removeContent("a1", "p1")

        val mv = panel.findMessage("a1")!!
        assertTrue(mv.partIds().isEmpty())
    }

    fun `test managed tool errors stay visible at their own parts in history even after a newer turn`() {
        val tools = listOf(
            "read", "grep", "glob", "bash", "catalog_private", "read_mcp_resource", "execute",
            "write", "edit", "apply_patch", "lint_report", "todoread", "todowrite",
        ).map { name ->
            val message = if (name == "bash") "zsh is blocked by your organization's policy."
            else """Tool "$name" is blocked by your organization's fallback policy."""
            toolPart(name, "a1", name, name).denied(message)
        }
        model.loadHistory(listOf(
            MessageWithPartsDto(msg("a1", "assistant"), tools),
            MessageWithPartsDto(msg("u2", "user"), emptyList()),
        ))

        panel.setSize(320, 4000)
        layout(panel)
        assertEquals(tools.map { it.error }, cards("a1").map { it.text() })
        for (tool in tools) {
            val part = panel.findPart("a1", tool.id)!!
            val area = text(part, tool.error!!)!!
            assertTrue(tool.id, part.isVisible && area.isVisible && area.height > 0)
            assertEquals(tool.id, area.preferredSize.height, part.height)
        }
        assertTrue(cards("u2").isEmpty())
        assertEquals("", panel.messageErrors())
    }

    fun `test live managed refusal replaces only its tool and leaves ordinary errors generic`() {
        val baseline = EditorFactory.getInstance().allEditors.size
        model.upsertMessage(msg("a1", "assistant"))
        val read = toolPart("p1", "a1", "read", "c1")
        val denied = read.denied("""Tool "read" is blocked by your organization's policy.""")
        model.updateContent("a1", read)
        assertTrue(panel.findPart("a1", "p1") is ReadToolView)
        model.updateContent("a1", denied)
        val card = cards("a1").single()
        val size = count(panel)
        repeat(200) {
            model.updateContent("a1", denied)
            assertSame(card, cards("a1").single())
            assertEquals(size, count(panel))
        }
        assertEquals(denied.error, card.text())

        model.updateContent("a1", denied.copy(metadata = emptyMap()))
        val ordinary = panel.findPart("a1", "p1") as ReadToolView
        assertTrue(ordinary.labelText().endsWith(KiloBundle.message("session.part.tool.error")))
        assertFalse(ordinary.isExpanded())
        assertTrue(cards("a1").isEmpty())
        model.clear()
        assertEquals(baseline, EditorFactory.getInstance().allEditors.size)
    }

    fun `test unmarked failures and caught code mode output do not become policy cards`() {
        val message = """Tool "catalog_private" is blocked by your organization's policy."""
        val failed = toolPart("p1", "a1", "catalog_private", "c1", "error").copy(error = message)
        val caught = toolPart("p2", "a1", "execute", "c2", "completed").copy(output = message)
        val todo = toolPart("p3", "a1", "todowrite", "c3", "error").copy(error = "failed")
        model.loadHistory(listOf(MessageWithPartsDto(msg("a1", "assistant"), listOf(failed, caught, todo))))

        for (id in listOf("p1", "p2")) {
            val view = panel.findPart("a1", id) as ToolView
            assertFalse(view.isExpanded())
            assertEquals(message, view.bodyText())
        }
        assertNull(panel.findPart("a1", "p3"))
        assertTrue(cards("a1").isEmpty())
    }

    fun `test collapsed task keeps managed child errors visible and removes stale reasons`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", toolPart("task", "a1", "task", "c1", metadata = mapOf("sessionId" to "ses_child")))
        val read = childTool("read", "read")
        model.upsertChildTool("ses_child", read)
        val task = panel.findPart("a1", "task") as TaskToolView
        task.collapse()
        val message = """Tool "read" is blocked by your organization's policy."""
        model.upsertChildTool("ses_child", read.denied(message))
        model.upsertChildTool("ses_child", childTool("grep", "grep").copy(state = "error", error = "not found"))

        panel.setSize(320, 400)
        layout(panel)
        assertSame(task, panel.findPart("a1", "task"))
        assertFalse(task.isExpanded())
        assertEquals(message, cards("a1").single().text())
        assertTrue(text(task, message)!!.height > 0)
        model.removeChildTool("ses_child", read.id)
        assertTrue(cards("a1").isEmpty())
    }

    fun `test child tool update refreshes collapsed task view without replacing it`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent(
            "a1",
            toolPart(
                "part_task",
                "a1",
                "task",
                "call_task",
                input = mapOf("subagent_type" to "explore", "description" to "Find files"),
                metadata = mapOf("sessionId" to "ses_child"),
            ),
        )
        model.upsertChildTool("ses_child", childTool("child_read", "read"))
        val view = panel.findMessage("a1")!!.part("part_task") as TaskToolView

        assertTrue(view.isExpanded())
        view.collapse()
        model.upsertChildTool("ses_child", childTool("child_read", "grep"))

        val updated = panel.findMessage("a1")!!.part("part_task") as TaskToolView
        assertSame(view, updated)
        assertFalse(updated.isExpanded())
        updated.expand()
        assertTrue(taskText(updated).single().contains("Grep"))
        assertTrue(taskText(updated).single().contains("pattern=query"))
    }

    // ------ HistoryLoaded ------

    fun `test HistoryLoaded rebuilds panel from scratch`() {
        // Prime with some messages
        model.upsertMessage(msg("u0", "user"))

        model.loadHistory(listOf(
            MessageWithPartsDto(msg("u1", "user"), emptyList()),
            MessageWithPartsDto(msg("a1", "assistant"), emptyList()),
            MessageWithPartsDto(msg("u2", "user"), emptyList()),
        ))

        assertNull(panel.findMessage("u0"))  // old message gone
        assertNotNull(panel.findMessage("u1"))
        assertNotNull(panel.findMessage("a1"))
        assertNotNull(panel.findMessage("u2"))
        assertEquals("""
            turn#u1: user#u1, assistant#a1
            turn#u2: user#u2
        """.trimIndent().trim(), panel.dump())
    }

    fun `test HistoryLoaded with parts populates MessageView content`() {
        model.loadHistory(listOf(
            MessageWithPartsDto(
                msg("a1", "assistant"),
                listOf(part("p1", "a1", "text", text = "preloaded")),
            ),
        ))

        val mv = panel.findMessage("a1")!!
        assertEquals(listOf("p1"), mv.partIds())
        val tv = mv.part("p1") as TextView
        assertEquals("preloaded", tv.markdown())
    }

    // ------ Cleared ------

    fun `test Cleared wipes all panel state`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))

        model.clear()

        assertEquals(0, panel.turnCount())
        assertNull(panel.findMessage("u1"))
        assertNull(panel.findMessage("a1"))
        assertEquals("", panel.dump())
    }

    // ------ turn ordering ------

    fun `test turn insertion order is preserved`() {
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("u2", "user"))
        model.upsertMessage(msg("u3", "user"))

        assertEquals(listOf("u1", "u2", "u3"), panel.turnIds())
    }

    fun `test applyStyle updates existing transcript without rebuilding`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "hello"))
        val turn = panel.findTurn("a1")!!
        val message = panel.findMessage("a1")!!
        val text = message.part("p1") as TextView
        val comp = text.md.component
        val style = SessionEditorStyle.create(family = "Courier New", size = 24)

        panel.applyStyle(style)

        assertSame(turn, panel.findTurn("a1"))
        assertSame(message, panel.findMessage("a1"))
        assertSame(text, panel.findMessage("a1")!!.part("p1"))
        assertSame(comp, text.md.component)
        assertTrue(text.md.overrideSheet().contains(style.transcriptFont.name))
        assertTrue(text.md.overrideSheet().contains("Courier New"))
        assertTrue(text.md.overrideSheet().contains("24pt"))
    }

    fun `test new content after applyStyle uses queued style`() {
        model.upsertMessage(msg("a1", "assistant"))
        val style = SessionEditorStyle.create(family = "Courier New", size = 25)
        panel.applyStyle(style)

        model.updateContent("a1", part("p1", "a1", "text", text = "hello"))

        val text = panel.findMessage("a1")!!.part("p1") as TextView
        assertTrue(text.md.overrideSheet().contains(style.transcriptFont.name))
        assertTrue(text.md.overrideSheet().contains("Courier New"))
        assertTrue(text.md.overrideSheet().contains("25pt"))
    }

    // ------ active view tests ------

    fun `test footer stays attached through state churn and transcript changes`() {
        UIUtil.dispatchAllInvocationEvents()
        val factory = EditorFactory.getInstance()
        val editors = factory.allEditors.size
        val banner = RevertBanner(model, {}, {}, {})
        val item = panelWithPrompts(banner)
        val footer = item.components.toList()
        val changes = mutableListOf<Component>()
        item.addContainerListener(object : ContainerAdapter() {
            override fun componentAdded(event: ContainerEvent) {
                if (event.child !is TurnView) changes.add(event.child)
            }

            override fun componentRemoved(event: ContainerEvent) {
                if (event.child !is TurnView) changes.add(event.child)
            }
        })

        val busy = SessionState.Busy("Working")
        val awaiting = SessionState.AwaitingQuestion(question())
        model.setState(busy)
        model.setState(awaiting)
        val size = count(item)
        repeat(200) {
            model.setState(busy)
            model.setState(awaiting)
        }
        assertTrue("state changes must not detach or reattach footer cards", changes.isEmpty())
        assertEquals(footer, item.components.toList())
        assertEquals(size, count(item))

        val history = listOf(MessageWithPartsDto(msg("u1", "user"), emptyList()))
        model.loadHistory(history)
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "```kotlin\nval answer = 1\n```"))
        model.upsertMessage(msg("u2", "user"))
        assertTrue(factory.allEditors.size > editors)
        assertEquals(listOf(item.findTurn("u1"), item.findTurn("u2")) + footer, item.components.toList())
        model.removeMessage("u2")
        assertEquals(listOf(item.findTurn("u1")) + footer, item.components.toList())

        model.clear()
        UIUtil.dispatchAllInvocationEvents()
        assertEquals(footer, item.components.toList())
        assertEquals(editors, factory.allEditors.size)
        assertTrue("history, new turns and clear must not reattach footer cards", changes.isEmpty())
        Disposer.dispose(parent)
        assertEquals(0, item.componentCount)
    }

    fun `test replacing the outcome card preserves footer order`() {
        val banner = RevertBanner(model, {}, {}, {})
        val item = panelWithPrompts(banner)
        val previous = item.outcome
        val next = SessionOutcomeView()
        val before = item.components.takeWhile { it !== previous }

        model.setState(SessionState.Error("Failed"))
        item.outcome = next

        assertNull(previous!!.parent)
        assertTrue(next.isVisible)
        assertEquals(before + listOf(next, banner, item.progress), item.components.toList())

        item.outcome = null
        assertNull(next.parent)
        assertEquals(before + listOf(banner, item.progress), item.components.toList())
    }

    fun `test active question is anchored before progress footer`() {
        val item = panelWithPrompts()
        model.upsertMessage(msg("u1", "user"))
        model.setState(SessionState.AwaitingQuestion(question()))

        val qv = find<QuestionView>(item)!!
        val pv = find<PermissionView>(item)!!
        val comps = item.components.toList()

        assertTrue(qv.isVisible)
        assertFalse(pv.isVisible)
        assertSame(item.progress, comps.last())
        assertTrue(comps.indexOf(qv) < comps.indexOf(item.progress))
    }

    fun `test active permission replaces active question`() {
        val item = panelWithPrompts()
        model.setState(SessionState.AwaitingQuestion(question()))
        model.setState(SessionState.AwaitingPermission(permission()))

        val qv = find<QuestionView>(item)!!
        val pv = find<PermissionView>(item)!!
        val comps = item.components.toList()

        assertFalse(qv.isVisible)
        assertTrue(pv.isVisible)
        assertSame(item.progress, comps.last())
    }

    fun `test idle hides active prompt and keeps progress footer last`() {
        val item = panelWithPrompts()
        model.setState(SessionState.AwaitingQuestion(question()))
        model.setState(SessionState.Idle)

        val qv = find<QuestionView>(item)!!
        val pv = find<PermissionView>(item)!!

        assertFalse(qv.isVisible)
        assertFalse(pv.isVisible)
        assertSame(item.progress, item.components.last())
    }

    fun `test cleared hides active prompt`() {
        val item = panelWithPrompts()
        model.setState(SessionState.AwaitingPermission(permission()))
        model.clear()

        val pv = find<PermissionView>(item)!!

        assertFalse(pv.isVisible)
        assertSame(item.progress, item.components.last())
    }

    // ------ reveal resync (hidden-session catch-up) ------

    fun `test syncActiveState resurfaces an active question`() {
        val item = panelWithPrompts()
        model.setState(SessionState.AwaitingQuestion(question()))

        val qv = find<QuestionView>(item)!!
        // Directly force-hide the view the way a stale/hidden component might end up, then
        // resync from the current model state — this is what SessionUi does when a hidden
        // session's component becomes visible again.
        qv.hideView()
        assertFalse(qv.isVisible)

        item.syncActiveState()

        assertTrue(qv.isVisible)
        assertSame(item.progress, item.components.last())
        assertTrue(item.components.indexOf(qv) < item.components.indexOf(item.progress))
    }

    fun `test syncActiveState resurfaces an active permission`() {
        val item = panelWithPrompts()
        model.setState(SessionState.AwaitingPermission(permission()))

        val pv = find<PermissionView>(item)!!
        pv.hideView()
        assertFalse(pv.isVisible)

        item.syncActiveState()

        assertTrue(pv.isVisible)
        assertSame(item.progress, item.components.last())
    }

    fun `test syncActiveState is a no-op when idle`() {
        val item = panelWithPrompts()
        model.upsertMessage(msg("u1", "user"))

        val qv = find<QuestionView>(item)!!
        val pv = find<PermissionView>(item)!!

        item.syncActiveState()

        assertFalse(qv.isVisible)
        assertFalse(pv.isVisible)
        assertSame(item.progress, item.components.last())
    }

    fun `test login required state makes LoginRequiredView visible and hides others`() {
        val item = panelWithPrompts()
        model.setState(SessionState.LoginRequired("Sign in required."))

        val lv = find<LoginRequiredView>(item)!!
        val qv = find<QuestionView>(item)!!
        val pv = find<PermissionView>(item)!!

        assertTrue(lv.isVisible)
        assertFalse(qv.isVisible)
        assertFalse(pv.isVisible)
        assertSame(item.progress, item.components.last())
    }

    fun `test login required is anchored before progress footer`() {
        val item = panelWithPrompts()
        model.setState(SessionState.LoginRequired("Sign in required."))

        val lv = find<LoginRequiredView>(item)!!
        val comps = item.components.toList()

        assertTrue(comps.indexOf(lv) < comps.indexOf(item.progress))
        assertSame(item.progress, comps.last())
    }

    fun `test returning to idle hides login required view`() {
        val item = panelWithPrompts()
        model.setState(SessionState.LoginRequired("Sign in required."))
        model.setState(SessionState.Idle)

        val lv = find<LoginRequiredView>(item)!!

        assertFalse(lv.isVisible)
        assertSame(item.progress, item.components.last())
    }

    fun `test error state makes outcome view visible and hides others`() {
        val item = panelWithPrompts()
        model.setState(SessionState.Error("OpenRouter balance is too low", "APIError"))

        val ov = find<SessionOutcomeView>(item)!!
        val qv = find<QuestionView>(item)!!
        val pv = find<PermissionView>(item)!!
        val lv = find<LoginRequiredView>(item)!!

        assertTrue(ov.isVisible)
        assertFalse(qv.isVisible)
        assertFalse(pv.isVisible)
        assertFalse(lv.isVisible)
        assertNotNull(text(item, "OpenRouter balance is too low"))
        assertSame(item.progress, item.components.last())
    }

    fun `test turn ended state makes outcome view visible`() {
        val item = panelWithPrompts()
        model.setState(SessionState.TurnEnded(Outcome.INTERRUPTED))

        val ov = find<SessionOutcomeView>(item)!!
        val comps = item.components.toList()

        assertTrue(ov.isVisible)
        assertNotNull(text(item, KiloBundle.message("session.outcome.interrupted.note")))
        assertTrue(comps.indexOf(ov) < comps.indexOf(item.progress))
        assertSame(item.progress, comps.last())
    }

    fun `test returning to idle hides outcome view`() {
        val item = panelWithPrompts()
        model.setState(SessionState.TurnEnded(Outcome.FAILED))
        model.setState(SessionState.Idle)

        val ov = find<SessionOutcomeView>(item)!!

        assertFalse(ov.isVisible)
        assertSame(item.progress, item.components.last())
    }

    fun `test login required button invokes openProfile callback`() {
        var called = false
        val lv = LoginRequiredView(openProfile = { called = true }, dismiss = {})
        lv.show("Sign in required.")

        lv.openProfileButton().doClick()

        assertTrue(called)
    }

    fun `test rollback banner is anchored inside transcript before progress footer`() {
        val banner = RevertBanner(model, {}, {}, {})
        val item = SessionMessageListPanel(model, parent, openFile = openFile, banner = banner, schedule = { it() })
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))

        model.setRevert(SessionRevertDto("u1"))

        val comps = item.components.toList()
        val turn = comps.first { it is TurnView }

        assertTrue(banner.isVisible)
        assertTrue(comps.indexOf(turn) < comps.indexOf(banner))
        assertTrue(comps.indexOf(banner) < comps.indexOf(item.progress))
        assertSame(item.progress, comps.last())
    }

    fun `test rollback banner uses session dialog card with standard actions`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1"))
        banner.update()

        assertNotNull(find<DialogView>(banner))
        assertNotNull(components(banner).filterIsInstance<PartHeader>().singleOrNull())

        val buttons = components(banner).filterIsInstance<JButton>()
            .filter { it !is ActionLink && it.text.isNotEmpty() }
        assertEquals(
            listOf(KiloBundle.message("revert.banner.redo"), KiloBundle.message("revert.banner.redo.all")),
            buttons.map { it.text },
        )
        assertEquals(listOf(KiloBundle.message("revert.banner.redo")), buttons.filter { it.isVisible }.map { it.text })
        assertEquals(true, buttons.single { it.text == KiloBundle.message("revert.banner.redo") }
            .getClientProperty(DarculaButtonUI.DEFAULT_STYLE_KEY))
        assertNull(buttons.single { it.text == KiloBundle.message("revert.banner.redo.all") }
            .getClientProperty(DarculaButtonUI.DEFAULT_STYLE_KEY))

        val hint = components(banner)
            .filterIsInstance<JBLabel>()
            .first { it.text == KiloBundle.message("revert.banner.hint") }
        assertEquals(UIUtil.getLabelForeground().rgb, hint.foreground.rgb)
    }

    fun `test rollback banner reuses file rows across updates`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", snapshot = "snap1"))
        model.setDiff(listOf(DiffFileDto("src/A.kt", 1, 0), DiffFileDto("src/B.kt", 2, 1)))
        banner.update()
        val rows = components(banner).filterIsInstance<Stack>().filter { stack ->
            stack.components.any { it is DiffStatBadge }
        }
        val count = components(banner).filterIsInstance<DiffStatBadge>().size

        model.setDiff(listOf(DiffFileDto("src/B.kt", 4, 2), DiffFileDto("src/A.kt", 3, 2)))
        banner.update()
        val next = components(banner).filterIsInstance<Stack>().filter { stack ->
            stack.components.any { it is DiffStatBadge }
        }

        assertSame(rows[1], next[0])
        assertSame(rows[0], next[1])
        assertEquals(count, components(banner).filterIsInstance<DiffStatBadge>().size)
        val badges = components(banner).filterIsInstance<DiffStatBadge>()
        assertEquals("+4", badges[0].addedLabelForTest().text)
        assertEquals("-2", badges[0].removedLabelForTest().text)
        assertEquals("+3", badges[1].addedLabelForTest().text)
        assertEquals("-2", badges[1].removedLabelForTest().text)
    }

    fun `test rollback banner caps file list with scroll pane`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", snapshot = "snap1"))
        model.setDiff((1..80).map { DiffFileDto("src/file-$it.kt", it, 0) })

        banner.update()

        val scroll = components(banner).filterIsInstance<JBScrollPane>().single()
        assertTrue(scroll.verticalScrollBarPolicy == ScrollPaneConstants.VERTICAL_SCROLLBAR_AS_NEEDED)
        assertTrue(scroll.horizontalScrollBarPolicy == ScrollPaneConstants.HORIZONTAL_SCROLLBAR_AS_NEEDED)
        val rows = rowLabels(banner).mapNotNull { it.parent }
        val rowHeight = rows.first().preferredSize.height
        val cap = rowHeight * RevertBanner.MAX_FILE_ROWS + UiStyle.Gap.xs() * (RevertBanner.MAX_FILE_ROWS - 1)
        assertEquals(cap, scroll.preferredSize.height)
    }

    fun `test rollback banner shortens duplicate file names with parents`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", snapshot = "snap1"))
        model.setDiff(listOf(
            DiffFileDto("apps/main/src/App.kt", 1, 0),
            DiffFileDto("packages/ui/src/App.kt", 2, 1),
            DiffFileDto("packages/ui/src/Button.kt", 3, 0),
        ))

        banner.update()

        val labels = rowLabels(banner).map { it.text to it.toolTipText }
        assertTrue(labels.contains("main/src/App.kt" to "apps/main/src/App.kt"))
        assertTrue(labels.contains("ui/src/App.kt" to "packages/ui/src/App.kt"))
        assertTrue(labels.contains("Button.kt" to "packages/ui/src/Button.kt"))
    }

    fun `test rollback banner uses full path tooltip for entire file row`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.setSession(SessionDto(
            id = "ses",
            projectID = "proj",
            directory = "/workspace/root",
            title = "Session",
            version = "1",
            time = SessionTimeDto(0.0, 0.0),
        ))
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", snapshot = "snap1"))
        model.setDiff(listOf(
            DiffFileDto("project/dir1/shared-alpha.txt", 0, 4),
            DiffFileDto("project/dir2/shared-alpha.txt", 0, 4),
        ))

        banner.update()

        val label = rowLabels(banner).first { it.text == "dir1/shared-alpha.txt" }
        val row = label.parent as JComponent
        assertEquals("/workspace/root/project/dir1/shared-alpha.txt", row.toolTipText)
        assertTrue(components(row).filterIsInstance<JComponent>().all { it.toolTipText == "/workspace/root/project/dir1/shared-alpha.txt" })
    }

    fun `test rollback banner opens rolled back diff`() {
        val diff = DiffFileDto("src/A.kt", 1, 0, PATCH, "modified")
        val opened = mutableListOf<List<DiffFileDto>>()
        val titles = mutableListOf<String>()
        val keys = mutableListOf<String>()
        val banner = RevertBanner(model, {}, {}, {})
        banner.setDiffOpener({ files, title, key ->
            opened.add(files)
            titles.add(title)
            keys.add(key)
        }, "ses_1")
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", snapshot = "snap1", diffs = listOf(diff)))

        banner.update()

        val button = components(banner).filterIsInstance<HoverIcon>()
            .first { it.toolTipText == KiloBundle.message("session.part.tool.openDiff") }
        assertTrue(button.isVisible)
        assertTrue(button.isEnabled)
        button.doClick()

        assertEquals(listOf(diff), opened.single())
        assertEquals(KiloBundle.message("revert.banner.openDiff.title"), titles.single())
        assertEquals("revert:ses_1:u1", keys.single())
    }

    fun `test rollback banner hides open diff without a snapshot`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", snapshot = null))
        model.setDiff(listOf(DiffFileDto("src/A.kt", 1, 0, PATCH)))

        banner.update()

        assertTrue(components(banner).filterIsInstance<HoverIcon>()
            .none { it.toolTipText == KiloBundle.message("session.part.tool.openDiff") })
    }

    fun `test rollback banner opens session diff when revert diff is absent`() {
        val diff = DiffFileDto("src/A.kt", 1, 0, PATCH, "modified")
        val opened = mutableListOf<List<DiffFileDto>>()
        val banner = RevertBanner(model, {}, {}, {})
        banner.setDiffOpener({ files, _, _ -> opened.add(files) }, "ses_1")
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", snapshot = "snap1"))
        model.setDiff(listOf(diff))

        banner.update()

        val button = components(banner).filterIsInstance<HoverIcon>()
            .first { it.toolTipText == KiloBundle.message("session.part.tool.openDiff") }
        assertTrue(button.isVisible)
        assertTrue(button.isEnabled)
        button.doClick()

        assertEquals(listOf(diff), opened.single())
    }

    fun `test rollback banner shows redo all only for multiple reverted messages`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.upsertMessage(msg("u2", "user"))
        model.upsertMessage(msg("a2", "assistant"))

        model.setRevert(SessionRevertDto("u1"))
        banner.update()

        assertTrue(components(banner).filterIsInstance<JButton>().first { it.text == KiloBundle.message("revert.banner.redo.all") }.isVisible)

        model.setRevert(SessionRevertDto("u2"))
        banner.update()

        assertFalse(components(banner).filterIsInstance<JButton>().first { it.text == KiloBundle.message("revert.banner.redo.all") }.isVisible)
    }

    fun `test rollback banner buttons invoke actions`() {
        var redo = 0
        var all = 0
        val banner = RevertBanner(model, { redo++ }, { all++ }, {})
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.upsertMessage(msg("u2", "user"))
        model.setRevert(SessionRevertDto("u1"))
        banner.update()

        components(banner).filterIsInstance<JButton>().first { it.text == KiloBundle.message("revert.banner.redo") }.doClick()
        components(banner).filterIsInstance<JButton>().first { it.text == KiloBundle.message("revert.banner.redo.all") }.doClick()

        assertEquals(1, redo)
        assertEquals(1, all)
    }

    fun `test rollback state disables banner actions and shows inline progress`() {
        var cancelled = false
        val banner = RevertBanner(model, {}, {}, { cancelled = true })
        model.upsertMessage(msg("u1", "user"))
        model.upsertMessage(msg("a1", "assistant"))
        model.upsertMessage(msg("u2", "user"))
        model.setRevert(SessionRevertDto("u1"))
        banner.update()

        banner.setReverting(SessionState.Reverting("Rolling back...", SessionState.Reverting.Kind.ROLLBACK, "u1"))

        val buttons = components(banner).filterIsInstance<JButton>().filter { it.text.isNotEmpty() }
        assertTrue(buttons.filter { it.text == KiloBundle.message("revert.banner.redo") }.all { !it.isEnabled })
        assertTrue(buttons.filter { it.text == KiloBundle.message("revert.banner.redo.all") }.all { !it.isEnabled })
        val progress = components(banner).filterIsInstance<RevertProgress>().single()
        components(progress).filterIsInstance<ActionLink>().single().doClick()
        assertTrue(cancelled)

        banner.setReverting(SessionState.Idle)

        assertTrue(buttons.filter { it.text == KiloBundle.message("revert.banner.redo") }.all { it.isEnabled })
        assertTrue(buttons.filter { it.text == KiloBundle.message("revert.banner.redo.all") }.all { it.isEnabled })
        assertTrue(components(banner).filterIsInstance<RevertProgress>().isEmpty())
    }

    fun `test rollback banner explains legacy revert with no workspace status`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", snapshot = null))
        banner.update()

        val notice = components(banner).filterIsInstance<JBLabel>()
            .single { it.name == "revert-workspace-notice" }

        assertTrue(notice.isVisible)
        assertTrue(notice.text.contains(KiloBundle.message("revert.banner.workspace.legacy")))
        assertTrue(components(banner).filterIsInstance<DiffStatBadge>().isEmpty())
    }

    fun `test rollback banner hides notice when legacy revert has a snapshot`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", snapshot = "snap1"))
        banner.update()

        val notice = components(banner).filterIsInstance<JBLabel>()
            .single { it.name == "revert-workspace-notice" }
        assertFalse(notice.isVisible)
    }

    fun `test rollback banner hides notice when workspace was restored`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", snapshot = "snap1", workspace = "restored"))
        banner.update()

        val notice = components(banner).filterIsInstance<JBLabel>()
            .single { it.name == "revert-workspace-notice" }
        assertFalse(notice.isVisible)
    }

    fun `test rollback banner explains snapshots disabled`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", workspace = "snapshots-disabled"))
        banner.update()

        val notice = components(banner).filterIsInstance<JBLabel>()
            .single { it.name == "revert-workspace-notice" }

        assertTrue(notice.isVisible)
        assertTrue(notice.text.startsWith("<html>"))
        assertTrue(notice.text.contains(KiloBundle.message("revert.banner.workspace.snapshotsDisabled")))
    }

    fun `test rollback banner opens checkpoints settings only when snapshots are disabled`() {
        var opened = false
        val banner = RevertBanner(model, {}, {}, {}, openSettingsAction = { opened = true })
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", workspace = "snapshots-disabled"))
        banner.update()

        val button = components(banner).filterIsInstance<JButton>()
            .first { it.text == KiloBundle.message("revert.banner.workspace.enableSnapshots") }
        assertTrue(button.isVisible)
        button.doClick(0)
        assertTrue(opened)

        model.setRevert(SessionRevertDto("u1", workspace = "unavailable"))
        banner.update()

        assertNull(button.parent)

        model.setRevert(SessionRevertDto("u1", snapshot = "snap1", workspace = "restored"))
        banner.update()

        assertNull(button.parent)
    }

    fun `test rollback banner retains latest snapshot action state while reverting`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", workspace = "unavailable"))
        banner.update()
        banner.setReverting(SessionState.Reverting("Rolling back...", SessionState.Reverting.Kind.ROLLBACK, "u1"))

        model.setRevert(SessionRevertDto("u1", workspace = "snapshots-disabled"))
        banner.update()
        assertTrue(components(banner).filterIsInstance<RevertProgress>().isNotEmpty())
        assertTrue(components(banner).filterIsInstance<JButton>()
            .none { it.text == KiloBundle.message("revert.banner.workspace.enableSnapshots") })

        banner.setReverting(SessionState.Idle)
        assertTrue(components(banner).filterIsInstance<JButton>()
            .any { it.text == KiloBundle.message("revert.banner.workspace.enableSnapshots") })

        banner.setReverting(SessionState.Reverting("Rolling back...", SessionState.Reverting.Kind.ROLLBACK, "u1"))
        model.setRevert(SessionRevertDto("u1", workspace = "unavailable"))
        banner.update()
        banner.setReverting(SessionState.Idle)

        assertTrue(components(banner).filterIsInstance<JButton>()
            .none { it.text == KiloBundle.message("revert.banner.workspace.enableSnapshots") })
    }

    fun `test rollback banner explains missing checkpoint`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", workspace = "unavailable"))
        banner.update()

        val notice = components(banner).filterIsInstance<JBLabel>()
            .single { it.name == "revert-workspace-notice" }

        assertTrue(notice.isVisible)
        assertTrue(notice.text.contains(KiloBundle.message("revert.banner.workspace.unavailable")))
    }

    fun `test rollback banner explains non-git workspace`() {
        val banner = RevertBanner(model, {}, {}, {})
        model.upsertMessage(msg("u1", "user"))
        model.setRevert(SessionRevertDto("u1", workspace = "not-a-git-repo"))
        banner.update()

        val notice = components(banner).filterIsInstance<JBLabel>()
            .single { it.name == "revert-workspace-notice" }

        assertTrue(notice.isVisible)
        assertTrue(notice.text.contains(KiloBundle.message("revert.banner.workspace.notAGitRepo")))
    }

    // ------ question tool suppression ------

    fun `test active linked question hides matching running question tool`() {
        val item = panelWithPrompts()
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", toolPart("tp1", "a1", "question", "call1", state = "running"))

        val mv = item.findMessage("a1")!!
        assertEquals(listOf("tp1"), mv.partIds())

        model.setState(SessionState.AwaitingQuestion(question(tool = ToolCallRef("a1", "call1"))))

        assertTrue(mv.partIds().isEmpty())
        assertFalse("a hidden-only message must not leave an empty row", mv.isVisible)
    }

    fun `test clearing active question restores hidden question tool`() {
        val item = panelWithPrompts()
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", toolPart("tp1", "a1", "question", "call1", state = "running"))

        model.setState(SessionState.AwaitingQuestion(question(tool = ToolCallRef("a1", "call1"))))
        val mv = item.findMessage("a1")!!
        assertTrue(mv.partIds().isEmpty())

        model.setState(SessionState.Idle)

        assertEquals(listOf("tp1"), mv.partIds())
        assertTrue(mv.isVisible)
    }

    fun `test question arrival and reply retain transcript parts and release editors on clear`() {
        UIUtil.dispatchAllInvocationEvents()
        val factory = EditorFactory.getInstance()
        val baseline = factory.allEditors.size
        val empty = count(panel)
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", part("p1", "a1", "text", text = "Earlier answer\n\n```kotlin\nval prior = 1\n```"))
        val prior = panel.findMessage("a1")!!.part("p1") as TextView
        val markdown = prior.md.component as JPanel
        val pane = markdown.components.filterIsInstance<JBHtmlPane>().single()

        model.upsertMessage(msg("u2", "user"))
        model.upsertMessage(msg("a2", "assistant"))
        model.upsertMessage(msg("a2", "assistant")) // Later parts are not on the view's original message.
        model.updateContent("a2", part("before", "a2", "text", text = "Before the question"))
        model.updateContent("a2", toolPart("tool", "a2", "question", "call1", state = "running"))
        model.updateContent("a2", part("after", "a2", "text", text = "After the question"))
        val view = panel.findMessage("a2")!!
        val before = view.part("before")
        val tool = view.part("tool")!!
        val after = view.part("after")
        val size = count(view)
        val editors = factory.allEditors.size
        assertTrue("the transcript must own an editor for this leak check", editors > baseline)

        val awaiting = SessionState.AwaitingQuestion(question(tool = ToolCallRef("a2", "call1")))
        val busy = SessionState.Busy("Continuing")
        repeat(200) {
            model.setState(awaiting)
            assertSame(view, tool.parent)
            assertEquals(listOf("before", "after"), view.partIds())
            assertSame(prior, panel.findMessage("a1")!!.part("p1"))
            assertSame(markdown, pane.parent)

            model.setState(busy)
            assertEquals(listOf("before", "tool", "after"), view.partIds())
            assertSame(tool, view.part("tool"))
            assertSame(before, view.part("before"))
            assertSame(after, view.part("after"))
            assertSame(prior, panel.findMessage("a1")!!.part("p1"))
            assertSame(markdown, prior.md.component)
            assertSame(markdown, pane.parent)
        }
        assertEquals(size, count(view))
        assertEquals(editors, factory.allEditors.size)

        model.clear()
        UIUtil.dispatchAllInvocationEvents()
        assertEquals(empty, count(panel))
        assertEquals(baseline, factory.allEditors.size)
    }

    fun `test changing the active question restores only the previously linked tool`() {
        val item = panelWithPrompts()
        model.upsertMessage(msg("a1", "assistant"))
        model.upsertMessage(msg("a2", "assistant"))
        model.updateContent("a1", toolPart("tp1", "a1", "question", "call1", state = "running"))
        model.updateContent("a2", toolPart("tp2", "a2", "question", "call1", state = "running"))
        val first = item.findMessage("a1")!!
        val second = item.findMessage("a2")!!
        val tool = first.part("tp1")

        model.setState(SessionState.AwaitingQuestion(question(tool = ToolCallRef("a1", "call1"))))
        assertNull(first.part("tp1"))
        assertNotNull(second.part("tp2"))

        model.setState(SessionState.AwaitingQuestion(question("q2", ToolCallRef("a2", "call1"))))
        assertSame(tool, first.part("tp1"))
        assertNull(second.part("tp2"))
    }

    fun `test active question does not hide unrelated question tool`() {
        val item = panelWithPrompts()
        model.upsertMessage(msg("a1", "assistant"))
        // tool part with a different callId
        model.updateContent("a1", toolPart("tp1", "a1", "question", "other-call", state = "running"))

        model.setState(SessionState.AwaitingQuestion(question(tool = ToolCallRef("a1", "call1"))))

        val mv = item.findMessage("a1")!!
        assertEquals(listOf("tp1"), mv.partIds())
    }

    fun `test completed question tool remains visible while question active`() {
        val item = panelWithPrompts()
        model.upsertMessage(msg("a1", "assistant"))
        // completed state — must NOT be suppressed even when callId matches
        // No structured input/metadata so it renders as ToolView
        model.updateContent("a1", toolPart("tp1", "a1", "question", "call1", state = "completed"))

        model.setState(SessionState.AwaitingQuestion(question(tool = ToolCallRef("a1", "call1"))))

        val mv = item.findMessage("a1")!!
        assertEquals(listOf("tp1"), mv.partIds())
        assertTrue(mv.part("tp1") is ToolView)
    }

    fun `test todo tools are suppressed until todowrite completes`() {
        val item = panelWithPrompts()
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", toolPart("read", "a1", "todoread", "call1", state = "completed"))
        model.updateContent("a1", toolPart("write", "a1", "todowrite", "call2", state = "running"))

        val mv = item.findMessage("a1")!!
        assertEquals(emptyList<String>(), mv.partIds())

        model.updateContent(
            "a1",
            toolPart(
                "write", "a1", "todowrite", "call2", state = "completed",
                todos = listOf(TodoDto("Done", "completed", "high")),
            ),
        )

        assertEquals(listOf("write"), mv.partIds())
        assertTrue(mv.part("write") is TodoWriteView)
    }

    fun `test question arriving after its request stays hidden until the result replaces it`() {
        val item = panelWithPrompts()
        model.upsertMessage(msg("a1", "assistant"))
        model.setState(SessionState.AwaitingQuestion(question(tool = ToolCallRef("a1", "call1"))))
        model.updateContent("a1", toolPart("tp1", "a1", "question", "call1", state = "running"))

        val mv = item.findMessage("a1")!!
        assertNull(mv.part("tp1"))
        assertFalse(mv.isVisible)

        // Complete with structured data — should replace ToolView with QuestionResultView
        model.updateContent(
            "a1",
            toolPart(
                "tp1", "a1", "question", "call1", state = "completed",
                input = mapOf("questions" to """[{"question":"Which strategy?"},{"question":"Which checks?"}]"""),
                metadata = mapOf("answers" to """[["Comprehensive"],["Build"]]"""),
            ),
        )

        assertTrue("Completed question with data should be QuestionResultView", mv.part("tp1") is QuestionResultView)
        assertEquals(listOf("tp1"), mv.partIds())
        assertTrue(mv.isVisible)

        val result = mv.part("tp1")
        model.setState(SessionState.Idle)
        assertSame(result, mv.part("tp1"))
    }

    fun `test completed plan update replaces tool view and keeps open file action`() {
        val opened = mutableListOf<String>()
        val item = SessionMessageListPanel(model, parent, openFile = { href, _ -> opened.add(href) }, schedule = { it() })
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent("a1", toolPart("tp1", "a1", "plan_exit", "call1", state = "running"))

        val mv = item.findMessage("a1")!!
        assertTrue(mv.part("tp1") is ToolView)

        model.updateContent(
            "a1",
            toolPart(
                "tp1", "a1", "plan_exit", "call1", state = "completed",
                metadata = mapOf("plan" to ".kilo/plans/x.md"),
            ),
        )

        val view = mv.part("tp1") as PlanExitView
        view.simulateLink(".kilo/plans/x.md")

        assertEquals(listOf(".kilo/plans/x.md"), opened)
    }

    fun `test entering a second hoverable part clears stale first hover`() {
        model.upsertMessage(msg("a1", "assistant"))
        model.updateContent(
            "a1",
            toolPart(
                "tp1", "a1", "question", "call1", state = "completed",
                input = mapOf("questions" to """[{"question":"First?"}]"""),
                metadata = mapOf("answers" to """[["Yes"]]"""),
            ),
        )
        model.updateContent(
            "a1",
            toolPart(
                "tp2", "a1", "question", "call2", state = "completed",
                input = mapOf("questions" to """[{"question":"Second?"}]"""),
                metadata = mapOf("answers" to """[["No"]]"""),
            ),
        )
        val first = panel.findMessage("a1")!!.part("tp1") as QuestionResultView
        val second = panel.findMessage("a1")!!.part("tp2") as QuestionResultView

        first.toggle()
        second.toggle()

        enter(header(first))
        assertEquals(SessionUiStyle.View.Surface.headerHoverBgColor().rgb, header(first).background.rgb)

        enter(header(second))

        assertEquals(SessionUiStyle.View.Surface.headerBgColor().rgb, header(first).background.rgb)
        assertEquals(SessionUiStyle.View.Surface.headerHoverBgColor().rgb, header(second).background.rgb)
    }

    // ------ helpers ------

    private fun panelWithPrompts(banner: RevertBanner? = null): SessionMessageListPanel {
        val q = QuestionView(
            project = project,
            reply = { _, _, _ -> },
            reject = { _ -> },
        )
        val p = PermissionView(
            reply = { _, _, _ -> },
        )
        val l = LoginRequiredView(openProfile = {}, dismiss = {})
        val o = SessionOutcomeView()
        return SessionMessageListPanel(model, parent, q, p, l, openFile, banner = banner, schedule = { it() }).also { it.outcome = o }
    }

    private inline fun <reified T> find(root: Container): T? = findCls(root, T::class.java)

    private fun text(root: Container, value: String) = components(root).filterIsInstance<JBTextArea>().firstOrNull { it.text == value }

    private fun <T> findCls(root: Container, cls: Class<T>): T? {
        if (cls.isInstance(root)) return cls.cast(root)
        for (child in root.components) {
            if (cls.isInstance(child)) return cls.cast(child)
            if (child is Container) {
                val item = findCls(child, cls)
                if (item != null) return item
            }
        }
        return null
    }

    private fun question(id: String = "q1", tool: ToolCallRef? = null) = Question(
        id = id,
        tool = tool,
        items = listOf(
            QuestionItem(
                question = "Proceed?",
                header = "Confirm",
                options = listOf(QuestionOption("Yes", "Continue")),
                multiple = false,
                custom = true,
            ),
        ),
    )

    private fun permission(id: String = "p1") = Permission(
        id = id,
        sessionId = "ses",
        name = "edit",
        patterns = listOf("*.kt"),
        always = emptyList(),
        meta = PermissionMeta(),
    )

    private fun msg(id: String, role: String) = MessageDto(
        id = id, sessionID = "ses", role = role, time = MessageTimeDto(0.0),
    )

    private fun failure(message: String) = MessageErrorDto("APIError", message)

    private fun cards(msgId: String): List<MessageErrorView> = cards(panel, msgId)

    private fun cards(item: SessionMessageListPanel, msgId: String): List<MessageErrorView> {
        val view = item.findMessage(msgId) ?: return emptyList()
        return components(view).filterIsInstance<MessageErrorView>()
    }

    /** Panel whose footer can offer Retry, so the split between card text and footer action is testable. */
    private fun panelWithRetry(dismiss: (() -> Unit)? = null, retryable: () -> Boolean): SessionMessageListPanel {
        val o = SessionOutcomeView(retry = {}, retryable = retryable, dismiss = dismiss)
        return SessionMessageListPanel(model, parent, openFile = openFile, schedule = { it() }).also { it.outcome = o }
    }

    private fun button(root: Container, label: String) =
        components(root).filterIsInstance<JButton>().firstOrNull { it.text == label }

    private fun summary(path: String) = MessageSummaryDto(
        diffs = listOf(DiffFileDto(path, 2, 1, PATCH)),
    )

    private fun part(id: String, mid: String, type: String, text: String? = null) = PartDto(
        id = id, sessionID = "ses", messageID = mid, type = type, text = text,
    )

    private fun toolPart(
        id: String,
        mid: String,
        tool: String,
        callId: String,
        state: String = "running",
        input: Map<String, String> = emptyMap(),
        metadata: Map<String, String> = emptyMap(),
        todos: List<TodoDto> = emptyList(),
    ) = PartDto(
        id = id, sessionID = "ses", messageID = mid, type = "tool", tool = tool, callID = callId, state = state,
        input = input, metadata = metadata, todos = todos,
    )

    private fun PartDto.denied(message: String) = copy(
        state = "error", error = message, metadata = mapOf("managedPermission" to "denied"),
    )

    private fun childTool(id: String, tool: String) = PartDto(
        id = id,
        sessionID = "ses_child",
        messageID = "child_msg",
        type = "tool",
        tool = tool,
        state = "completed",
        input = mapOf("filePath" to "src/Main.kt", "pattern" to "query"),
    )

    // The hover surface is the base header row (child 0) of the card.
    private fun header(view: QuestionResultView) = view.components[0] as JPanel

    private fun enter(component: Component) {
        component.dispatchEvent(MouseEvent(
            component,
            MouseEvent.MOUSE_ENTERED,
            System.currentTimeMillis(),
            0,
            1,
            1,
            0,
            false,
        ))
    }

    private fun count(root: Component): Int {
        if (root !is Container) return 1
        return 1 + root.components.sumOf(::count)
    }

    private fun layout(root: Container) {
        root.doLayout()
        for (child in root.components) if (child is Container) layout(child)
    }

    /** The plugin's `<registryKey>` extensions are not loaded in tests, so contribute the key here. */
    private fun disableValidateRoots() {
        val key = "kilo.session.validateRoots"
        Registry.mutateContributedKeys {
            it + (key to RegistryKeyDescriptor(key, "test", "true", false, false, null, null))
        }
        Disposer.register(testRootDisposable) {
            Registry.mutateContributedKeys { it - key }
        }
        Registry.get(key).setValue(false, testRootDisposable)
    }

    private fun promptBox(root: MessageView): Component {
        return components(root).first { it.parent != root && it is JPanel && it.components.any { child -> child is TextView } }
    }

    private fun components(root: Component): List<Component> {
        val out = mutableListOf<Component>()
        fun visit(node: Component) {
            out.add(node)
            if (node is Container) node.components.forEach(::visit)
        }
        visit(root)
        return out
    }

    private fun rowLabels(root: Component): List<JBLabel> = components(root)
        .filterIsInstance<Stack>()
        .filter { stack -> stack.components.any { it is DiffStatBadge } }
        .mapNotNull { stack -> components(stack).filterIsInstance<JBLabel>().firstOrNull() }

    private fun taskText(view: TaskToolView): List<String> {
        val scroll = components(view).filterIsInstance<JBScrollPane>().single()
        val stack = components(scroll.viewport.view).filterIsInstance<Stack>().single()
        return stack.components.map { row ->
            components(row).filterIsInstance<JBLabel>()
                .mapNotNull { label -> label.text.takeIf { it.isNotBlank() } }
                .joinToString(" ")
        }
    }

    private class TrackingRepaintManager(private val watched: Set<JComponent>) : RepaintManager() {
        val dirty = mutableListOf<JComponent>()
        val invalid = mutableListOf<JComponent>()

        override fun addDirtyRegion(c: JComponent, x: Int, y: Int, w: Int, h: Int) {
            if (c in watched) dirty.add(c)
            super.addDirtyRegion(c, x, y, w, h)
        }

        override fun addInvalidComponent(invalidComponent: JComponent) {
            if (invalidComponent in watched) invalid.add(invalidComponent)
            super.addInvalidComponent(invalidComponent)
        }
    }

    private class Growing(var size: Int) : JPanel() {
        private var valid = false

        override fun isValid() = valid

        override fun invalidate() {
            valid = false
            super.invalidate()
        }

        fun markValid() {
            valid = true
        }

        override fun getPreferredSize() = java.awt.Dimension(0, size)
    }

    /** Reports a taller preferred height on every measurement, so a reflow chain never stabilizes. */
    private class EverGrowing : JPanel() {
        private var size = 10

        override fun getPreferredSize(): java.awt.Dimension {
            size += 10
            return java.awt.Dimension(0, size)
        }
    }
}
