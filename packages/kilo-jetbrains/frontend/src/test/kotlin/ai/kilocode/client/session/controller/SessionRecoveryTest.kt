package ai.kilocode.client.session.controller

import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.model.SessionState
import ai.kilocode.client.session.model.SessionModelEvent
import ai.kilocode.client.session.model.Outcome
import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.ConfigDto
import ai.kilocode.rpc.dto.HostedSystemEventDto
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.MessageErrorDto
import ai.kilocode.rpc.dto.MessageTimeDto
import ai.kilocode.rpc.dto.MessageWithPartsDto
import ai.kilocode.rpc.dto.PartDto
import ai.kilocode.rpc.dto.PermissionReplyDto
import ai.kilocode.rpc.dto.PermissionRequestDto
import ai.kilocode.rpc.dto.ProfileDto
import ai.kilocode.rpc.dto.PromptDto
import ai.kilocode.rpc.dto.PromptPartDto
import ai.kilocode.rpc.dto.QuestionInfoDto
import ai.kilocode.rpc.dto.QuestionReplyDto
import ai.kilocode.rpc.dto.QuestionRequestDto
import ai.kilocode.rpc.dto.SessionActivityDto
import ai.kilocode.rpc.dto.SessionActivityKindDto
import ai.kilocode.rpc.dto.SessionStatusDto
import ai.kilocode.rpc.dto.SessionVisibilityDto
import ai.kilocode.rpc.dto.SessionVisibilityStatusDto
import ai.kilocode.rpc.dto.TokensDto
import com.intellij.openapi.util.Disposer
import kotlinx.coroutines.CompletableDeferred

/**
 * Tests for pending permission/question recovery after history load.
 *
 * VS Code rehydrates pending prompts by calling list endpoints after
 * reconnect. JetBrains now does the same in [ai.kilocode.client.session.controller.SessionController.recoverPending].
 */
class SessionRecoveryTest : SessionControllerTestBase() {

    fun `test hosted snapshot resolves stale interactions without historical approval side effects`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY)
        val m = controller(id)
        collect(m)
        flush()
        emit(ChatEventDto.QuestionAsked(id, QuestionRequestDto("old", id, emptyList())))
        rpc.pendingError = IllegalStateException("Unavailable")
        emit(ChatEventDto.Resnapshot(id, "start"))
        emit(ChatEventDto.PermissionAsked(id, PermissionRequestDto("p1", id, "edit", emptyList())))
        emit(ChatEventDto.PermissionReplied(id, "p1"))
        emit(ChatEventDto.QuestionAsked(id, QuestionRequestDto("old", id, emptyList())))
        emit(ChatEventDto.QuestionRejected(id, "old"))
        emit(ChatEventDto.SessionStatusChanged(id, SessionStatusDto("idle")))
        emit(ChatEventDto.Resnapshot(id, "complete"))
        assertTrue(m.model.state is SessionState.Idle)
        assertTrue(rpc.permissionReplies.isEmpty())
    }

    fun `test hosted snapshot preserves current interactions when pending probe is unavailable`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        val m = controller(id)
        collect(m)
        flush()
        rpc.pendingError = IllegalStateException("Unavailable")
        emit(ChatEventDto.Resnapshot(id, "start"))
        emit(ChatEventDto.QuestionAsked(id, QuestionRequestDto("old", id, emptyList())))
        emit(ChatEventDto.QuestionRejected(id, "old"))
        emit(ChatEventDto.QuestionAsked(id, QuestionRequestDto("new", id, emptyList())))
        emit(ChatEventDto.Resnapshot(id, "complete"))
        assertEquals("new", (m.model.state as SessionState.AwaitingQuestion).question.id)
        assertTrue(rpc.questionReplies.isEmpty())
    }

    fun `test hosted successful empty probe clears stale awaiting card`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        val m = controller(id)
        collect(m)
        flush()
        rpc.pendingGate = CompletableDeferred()
        emit(ChatEventDto.Resnapshot(id, "start"))
        emit(ChatEventDto.QuestionAsked(id, QuestionRequestDto("stale", id, emptyList())))
        emit(ChatEventDto.Resnapshot(id, "complete"))
        assertTrue(m.model.state is SessionState.AwaitingQuestion)
        rpc.pendingGate!!.complete(Unit)
        flush()
        assertTrue(m.model.state is SessionState.Idle)
    }

    fun `test hosted resnapshot refreshes the visibility decision`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        rpc.visibility = SessionVisibilityDto(SessionVisibilityStatusDto.VISIBLE)
        val m = controller(id)
        collect(m)
        flush()
        val calls = rpc.visibilityCalls.size

        emit(ChatEventDto.Resnapshot(id, "start"))
        emit(ChatEventDto.Resnapshot(id, "complete"))
        flush()

        assertTrue(rpc.visibilityCalls.size > calls)
    }

    fun `test restored local session applies visibility decision and keeps tokens`() {
        val id = "ses_restored"
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        rpc.session = session(id, title = "Restored")
        rpc.history += MessageWithPartsDto(
            msg("a1", id, "assistant").copy(cost = 0.42, tokens = TokensDto(200, 100, 0, 0, 0)),
            emptyList(),
        )
        rpc.visibility = SessionVisibilityDto(SessionVisibilityStatusDto.RESTRICTED)

        val m = controller(id)
        collect(m)
        flush()

        assertTrue(rpc.visibilityCalls.any { it.first == id })
        assertNull(edt<Double?> { m.model.header.cost })
        assertEquals(300L, edt<Long?> { m.model.header.context?.tokens })

        rpc.visibility = SessionVisibilityDto(SessionVisibilityStatusDto.VISIBLE, expiresAt = 5_000)
        appRpc.state.value = appRpc.state.value.copy(policy = appRpc.state.value.policy.copy(revision = 9))
        flush()

        assertEquals(0.42, edt<Double?> { m.model.header.cost })
        assertEquals(300L, edt<Long?> { m.model.header.context?.tokens })
    }

    fun `test restored hosted session shows permitted nonzero cost and hides restriction`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        rpc.session = session(id, title = "Hosted restored")
        rpc.histories[id] = mutableListOf(
            MessageWithPartsDto(
                msg("a1", id, "assistant").copy(cost = 1.25, tokens = TokensDto(10, 5, 0, 0, 0)),
                emptyList(),
            ),
        )
        rpc.visibility = SessionVisibilityDto(SessionVisibilityStatusDto.VISIBLE, expiresAt = 5_000)

        val permitted = controller(id)
        collect(permitted)
        flush()

        assertTrue(rpc.visibilityCalls.any { it.first == id })
        assertEquals(1.25, edt<Double?> { permitted.model.header.cost })
        assertEquals(15L, edt<Long?> { permitted.model.header.context?.tokens })

        rpc.visibility = SessionVisibilityDto(SessionVisibilityStatusDto.RESTRICTED)
        val before = rpc.visibilityCalls.size
        val restricted = controller(id)
        collect(restricted)
        flush()

        assertTrue(rpc.visibilityCalls.drop(before).any { it.first == id })
        assertNull(edt<Double?> { restricted.model.header.cost })
        assertEquals(15L, edt<Long?> { restricted.model.header.context?.tokens })
    }

    fun `test hosted session visibility refreshes when viewer scope changes`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        appRpc.state.value = KiloAppStateDto(
            KiloAppStatusDto.READY,
            profile = ProfileDto(email = "viewer@example.com", currentOrgId = "org_a"),
        )
        rpc.visibility = SessionVisibilityDto(SessionVisibilityStatusDto.VISIBLE)
        val m = controller(id)
        collect(m)
        flush()
        val calls = rpc.visibilityCalls.size

        rpc.visibility = SessionVisibilityDto(SessionVisibilityStatusDto.RESTRICTED)
        appRpc.state.value = appRpc.state.value.copy(
            profile = ProfileDto(email = "viewer@example.com", currentOrgId = "org_b"),
        )
        flush()

        assertTrue(rpc.visibilityCalls.size > calls)
    }

    fun `test hosted permission carries its hosted flag and replies without saved rules`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        val m = controller(id)
        collect(m)
        flush()

        emit(ChatEventDto.PermissionAsked(id, PermissionRequestDto(
            id = "perm_hosted",
            sessionID = id,
            permission = "bash",
            patterns = listOf("git *"),
            rules = listOf("git *"),
            always = listOf("git *"),
        )))

        val card = (m.model.state as SessionState.AwaitingPermission).permission
        assertEquals("perm_hosted", card.id)
        assertTrue(card.hosted)

        // The card is the only producer of a rules payload, and a hosted one sends none.
        edt { m.replyPermission("perm_hosted", PermissionReplyDto("once", interactive = true)) }
        flush()

        assertTrue(rpc.permissionRulesSaved.isEmpty())
        assertTrue(projectRpc.refreshedConfigs.isEmpty())
        assertEquals(1, rpc.permissionReplies.size)
        assertEquals("perm_hosted", rpc.permissionReplies.single().first)
        assertEquals("once", rpc.permissionReplies.single().third.reply)
        assertTrue(rpc.permissionReplies.single().third.interactive)
    }

    fun `test hosted newer live interaction wins over delayed empty snapshot probe`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        val m = controller(id)
        collect(m)
        flush()
        rpc.pendingGate = CompletableDeferred()
        emit(ChatEventDto.Resnapshot(id, "start"))
        emit(ChatEventDto.SessionStatusChanged(id, SessionStatusDto("idle")))
        emit(ChatEventDto.Resnapshot(id, "complete"))
        emit(ChatEventDto.QuestionAsked(id, QuestionRequestDto("live", id, emptyList())))
        rpc.pendingGate!!.complete(Unit)
        flush()
        assertEquals("live", (m.model.state as SessionState.AwaitingQuestion).question.id)
    }

    fun `test hosted resolved snapshot request is not resurrected by stale successful probe`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        val m = controller(id)
        collect(m)
        flush()
        rpc.pendingQuestionList.add(QuestionRequestDto("old", id, emptyList()))
        emit(ChatEventDto.Resnapshot(id, "start"))
        emit(ChatEventDto.QuestionAsked(id, QuestionRequestDto("old", id, emptyList())))
        emit(ChatEventDto.QuestionRejected(id, "old"))
        emit(ChatEventDto.SessionStatusChanged(id, SessionStatusDto("idle")))
        emit(ChatEventDto.Resnapshot(id, "complete"))
        assertTrue(m.model.state is SessionState.Idle)
    }

    fun `test hosted terminal replay is message correlated and preserves another busy turn`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        rpc.session = rpc.session.copy(id = id)
        projectRpc.state.value = workspaceReady()
        val m = controller(id)
        collect(m)
        flush()
        emit(ChatEventDto.MessageUpdated(id, msg("msg1", id, "user")))
        emit(ChatEventDto.SessionStatusChanged(id, SessionStatusDto("busy")))
        val event = ChatEventDto.MessageTerminal(id, "msg1", "failed", "sent", true)
        repeat(5) { emit(event) }
        assertTrue(m.model.state is SessionState.Busy)
        assertEquals("failed", m.model.message("msg1")?.terminal?.status)
        assertTrue(rpc.prompts.isEmpty())
        assertTrue(rpc.commands.isEmpty())
        edt { assertFalse("An older failure must stay passive during a newer turn", m.canRetryTerminal()) }
        emit(ChatEventDto.Resnapshot(id, "start"))
        emit(ChatEventDto.MessageUpdated(id, msg("msg1", id, "user")))
        emit(event)
        emit(ChatEventDto.SessionStatusChanged(id, SessionStatusDto("busy")))
        rpc.statuses.value = mapOf(id to SessionStatusDto("busy"))
        emit(ChatEventDto.Resnapshot(id, "complete"))
        assertEquals(1, m.model.messages().size)
        assertEquals("failed", m.model.message("msg1")?.terminal?.status)
        assertTrue(m.model.state is SessionState.Busy)
    }

    fun `test hosted fence replaces running tool snapshot before applying live output`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        val m = controller(id)
        collect(m)
        flush()
        emit(ChatEventDto.SessionStatusChanged(id, SessionStatusDto("busy")))
        emit(ChatEventDto.MessageUpdated(id, msg("msg1", id, "assistant")))
        emit(ChatEventDto.PartUpdated(id, part("shell", id, "msg1", "tool", tool = "bash", state = "running")))
        assertTrue(m.model.state is SessionState.Busy)

        emit(ChatEventDto.Resnapshot(id, "start"))
        emit(ChatEventDto.MessageUpdated(id, msg("msg1", id, "assistant")))
        emit(ChatEventDto.PartUpdated(id, part("shell", id, "msg1", "tool", tool = "bash", state = "completed")))
        emit(ChatEventDto.PartUpdated(id, part("answer", id, "msg1", "text", text = "done")))
        emit(ChatEventDto.SessionStatusChanged(id, SessionStatusDto("idle")))
        rpc.statuses.value = mapOf(id to SessionStatusDto("idle"))
        emit(ChatEventDto.Resnapshot(id, "complete"))
        emit(ChatEventDto.PartDelta(id, "msg1", "answer", "text", "!"))

        assertTrue(m.model.state is SessionState.Idle)
        assertEquals(ai.kilocode.client.session.model.ToolExecState.COMPLETED,
            (m.model.content("msg1", "shell") as ai.kilocode.client.session.model.Tool).state)
        assertTrue(m.model.toString().contains("done!"))
    }

    fun `test hosted repeated snapshot removes stale parts without duplicating final text`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        val m = controller(id)
        collect(m)
        flush()
        emit(ChatEventDto.MessageUpdated(id, msg("msg1", id, "assistant")))
        emit(ChatEventDto.PartUpdated(id, part("old", id, "msg1", "text", text = "obsolete")))
        repeat(100) {
            emit(ChatEventDto.Resnapshot(id, "start"))
            emit(ChatEventDto.MessageUpdated(id, msg("msg1", id, "assistant")))
            emit(ChatEventDto.PartUpdated(id, part("final", id, "msg1", "text", text = "final output")))
            emit(ChatEventDto.Resnapshot(id, "complete"))
        }
        assertModel("assistant#msg1\ntext#final:\n  final output", m)
        assertEquals(1, m.model.messages().size)
    }

    fun `test hosted snapshot recovery does not override newer live busy state`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        val m = controller(id)
        collect(m)
        flush()
        emit(ChatEventDto.Resnapshot(id, "start"))
        emit(ChatEventDto.MessageUpdated(id, msg("msg1", id, "assistant")))
        emit(ChatEventDto.SessionStatusChanged(id, SessionStatusDto("idle")))
        rpc.statuses.value = mapOf(id to SessionStatusDto("busy"))
        emit(ChatEventDto.Resnapshot(id, "complete"))
        emit(ChatEventDto.SessionStatusChanged(id, SessionStatusDto("busy")))
        assertTrue(m.model.state is SessionState.Busy)
    }

    fun `test hosted materialized snapshot wins over delayed initial HTTP history`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        rpc.history.add(MessageWithPartsDto(msg("old", id, "assistant"), emptyList()))
        rpc.historyGate = CompletableDeferred()
        val m = controller(id)
        collect(m)
        flush()
        emit(ChatEventDto.Resnapshot(id, "start"))
        emit(ChatEventDto.MessageUpdated(id, msg("new", id, "assistant")))
        emit(ChatEventDto.PartUpdated(id, part("answer", id, "new", "text", text = "new result")))
        emit(ChatEventDto.Resnapshot(id, "complete"))
        rpc.historyGate!!.complete(Unit)
        flush()
        assertModel("assistant#new\ntext#answer:\n  new result", m)
    }

    fun `test cloud create prompt survives empty initial history without being sent twice`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        val gate = CompletableDeferred<Unit>()
        rpc.historyGate = gate
        rpc.pendingError = IllegalStateException("HTTP 503")
        val m = controller(id)
        collect(m)
        flush()
        val prompt = PromptDto(
            parts = listOf(PromptPartDto(type = "text", text = "Tell me about Kilo Code")),
            messageID = "msg_initial",
            agent = "code", providerID = "kilo", modelID = "kilo-auto/free",
        )

        edt { m.seedHostedPrompt(prompt) }
        assertEquals("msg_initial", m.model.messages().single().info.id)
        assertTrue(m.model.showSession)
        assertTrue(rpc.prompts.isEmpty())

        gate.complete(Unit)
        flush()
        assertEquals("msg_initial", m.model.messages().single().info.id)
        assertTrue(m.model.showSession)
        assertTrue(m.canRetryPreparation())
        assertTrue(rpc.prompts.isEmpty())

        emit(ChatEventDto.Resnapshot(id, "start"))
        emit(ChatEventDto.Resnapshot(id, "complete"))
        assertEquals("msg_initial", m.model.messages().single().info.id)

        emit(ChatEventDto.MessageUpdated(id, msg("msg_initial", id, "user")))
        emit(ChatEventDto.PartUpdated(id, part("real", id, "msg_initial", "text", text = "Tell me about Kilo Code")))
        assertFalse(m.model.isOptimistic("msg_initial"))
        assertEquals(listOf("real"), m.model.messages().single().parts.keys.toList())
    }

    fun `test hosted history loads when readiness stays unknown`() {
        val id = "hosted:kilo-cloud:worktree_unknown:ses_unknown"
        val before = rpc.historyCalls
        controller(id, ready = false)

        assertEquals("Unknown readiness must not load immediately", before, rpc.historyCalls)
        pause(SessionController.HOSTED_UNKNOWN_GRACE_MS)
        flush()
        assertTrue("Unknown readiness must eventually fall back to loading history", rpc.historyCalls > before)
    }

    fun `test failed preparation retry keeps the optimistic prompt retryable`() {
        val id = "hosted:kilo-cloud:worktree_retry:ses_retry"
        projectRpc.state.value = workspaceReady()
        val m = controller(id)
        collect(m)
        flush()
        edt {
            m.seedHostedPrompt(PromptDto(
                parts = listOf(PromptPartDto(type = "text", text = "Prepare this workspace")),
                messageID = "msg_retry", agent = "code", providerID = "kilo", modelID = "gpt-5",
            ))
        }
        val failure = HostedSystemEventDto(id, "preparing", action = "attempt_failed",
            failure = "workspace_setup_failed", triggerMessageID = "msg_retry")
        rpc.promptThrows = IllegalStateException("Cloud unavailable")
        edt { m.retryPreparation(failure) }
        flush()

        edt {
            assertTrue(m.model.state is SessionState.Error)
            assertEquals(1, m.model.messages().count { it.info.role == "user" })
            assertTrue("The failed retry must leave the prompt retryable", m.canRetryPreparation())
        }
    }

    fun `test preparation retry requires the current failure and preserves native pending state`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        projectRpc.state.value = workspaceReady()
        val m = controller(id)
        collect(m)
        flush()
        edt {
            m.seedHostedPrompt(PromptDto(
                parts = listOf(PromptPartDto(type = "text", text = "Prepare this workspace")),
                messageID = "msg_initial", agent = "code", providerID = "kilo", modelID = "gpt-5",
            ))
        }
        val failure = HostedSystemEventDto(id, "preparing", action = "attempt_failed",
            failure = "workspace_setup_failed", triggerMessageID = "msg_initial")

        for (status in listOf(
            SessionStatusDto("busy"),
            SessionStatusDto("retry", message = "Retrying", attempt = 2),
            SessionStatusDto("offline", message = "Offline", requestID = "request"),
        )) {
            emit(ChatEventDto.SessionStatusChanged(id, status))
            edt {
                val state = m.model.state
                assertTrue(state.isBusy())
                assertFalse("Native Busy alone must still block retries", m.canRetryPreparation())
                assertTrue("The authoritative failure can authorize retry for its own prompt", m.canRetryPreparation(failure))
                assertFalse(m.canRetryPreparation(failure.copy(triggerMessageID = "older")))
                assertFalse(m.canRetryPreparation(failure.copy(sessionID = "another")))
                assertSame("Retry eligibility must not change native state", state, m.model.state)
            }
        }

        edt { m.retryPreparation(failure) }
        flush()
        assertEquals(1, rpc.prompts.size)
        val first = rpc.prompts.single().third.messageID!!
        edt {
            assertTrue(m.model.state is SessionState.Busy)
            assertFalse("The previous failure cannot authorize another retry of a new prompt", m.canRetryPreparation(failure))
            m.retryPreparation(failure)
        }
        flush()
        assertEquals(1, rpc.prompts.size)
        edt { m.retryPreparation(failure.copy(triggerMessageID = first, attemptID = "second")) }
        flush()
        assertEquals(2, rpc.prompts.size)
        val current = failure.copy(triggerMessageID = rpc.prompts.last().third.messageID, attemptID = "third")

        for (event in listOf(
            ChatEventDto.QuestionAsked(id, QuestionRequestDto("question", id, listOf(QuestionInfoDto("Proceed?", "Question")))),
            ChatEventDto.PermissionAsked(id, PermissionRequestDto("permission", id, "edit", listOf("*.kt"))),
            ChatEventDto.Error(id, MessageErrorDto("APIError", statusCode = 401,
                responseBody = """{"code":"PAID_MODEL_AUTH_REQUIRED"}""")),
        )) {
            if (event is ChatEventDto.PermissionAsked) emit(ChatEventDto.QuestionRejected(id, "question"))
            emit(event)
            edt {
                val state = m.model.state
                assertTrue(when (event) {
                    is ChatEventDto.QuestionAsked -> state is SessionState.AwaitingQuestion
                    is ChatEventDto.PermissionAsked -> state is SessionState.AwaitingPermission
                    is ChatEventDto.Error -> state is SessionState.LoginRequired
                    else -> false
                })
                assertFalse(m.canRetryPreparation(current))
                m.retryPreparation(current)
                assertSame(state, m.model.state)
            }
            flush()
            assertEquals("Preparation retry must not resolve or replace pending input", 2, rpc.prompts.size)
        }
        assertTrue(rpc.permissionReplies.isEmpty())
        assertTrue(rpc.questionReplies.isEmpty())
    }

    fun `test older untriggered preparation cannot retry a newer terminal or idle prompt`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        rpc.session = rpc.session.copy(id = id)
        projectRpc.state.value = workspaceReady()
        val m = controller(id)
        flush()
        emit(ChatEventDto.MessageUpdated(id, msg("u2", id, "user").copy(time = MessageTimeDto(200.0))))
        emit(ChatEventDto.PartUpdated(id, part("text", id, "u2", "text", text = "A newer request")))
        val failure = HostedSystemEventDto(id, "preparing", action = "attempt_failed",
            failure = "workspace_setup_failed", observedAt = 110.0)

        for (state in listOf(
            SessionState.Busy("Working"),
            SessionState.Error("Newer error"),
            SessionState.TurnEnded(Outcome.FAILED),
            SessionState.Idle,
        )) {
            edt {
                m.model.setState(state)
                assertFalse(m.canRetryPreparation(failure))
                m.retryPreparation(failure)
                assertSame("An older setup failure must not authorize a new request", state, m.model.state)
                assertTrue("Explicit identity still takes precedence over the clock",
                    m.canRetryPreparation(failure.copy(triggerMessageID = "u2")))
            }
            flush()
            assertTrue(rpc.prompts.isEmpty())
        }
    }

    fun `test hosted pending question survives late initial history failure without a fence`() {
        stale("question", false)
    }

    fun `test hosted pending permission survives late initial history failure without a fence`() {
        stale("permission", false)
    }

    fun `test hosted question survives late initial history failure and subsequent fence`() {
        stale("question", true)
    }

    fun `test hosted permission survives late initial history failure and subsequent fence`() {
        stale("permission", true)
    }

    private fun stale(kind: String, fence: Boolean) {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        rpc.session = rpc.session.copy(id = id)
        projectRpc.state.value = workspaceReady()
        val gate = CompletableDeferred<Unit>()
        rpc.historyGate = gate
        rpc.pendingError = IllegalStateException("HTTP 503")
        val m = controller(id)
        val changes = collectModelEvents(m)
        flush()
        assertEquals(1, rpc.historyCalls)
        hide(m)
        edt {
            m.seedHostedPrompt(PromptDto(
                parts = listOf(PromptPartDto(type = "text", text = "Current request")),
                messageID = "current", agent = "code", providerID = "kilo", modelID = "gpt-5",
            ))
        }
        val event = if (kind == "question") {
            ChatEventDto.QuestionAsked(id, QuestionRequestDto("request", id, listOf(QuestionInfoDto("Proceed?", "Question"))))
        } else {
            ChatEventDto.PermissionAsked(id, PermissionRequestDto("request", id, "edit", listOf("*.kt")))
        }
        emit(event)
        val state = m.model.state
        assertTrue(when (kind) {
            "question" -> state is SessionState.AwaitingQuestion
            else -> state is SessionState.AwaitingPermission
        })
        val failure = HostedSystemEventDto(id, "preparing", action = "attempt_failed",
            failure = "workspace_setup_failed", triggerMessageID = "current")

        gate.completeExceptionally(IllegalStateException("HTTP 503"))
        flush()

        edt {
            assertSame("A superseded initial history failure must preserve the current request", state, m.model.state)
            assertFalse(m.canRetryPreparation(failure))
            m.retryPreparation(failure)
            assertSame(state, m.model.state)
        }
        flush()
        if (fence) {
            emit(ChatEventDto.Resnapshot(id, "start"))
            emit(ChatEventDto.MessageUpdated(id, msg("current", id, "user")))
            emit(ChatEventDto.PartUpdated(id, part("native", id, "current", "text", text = "Current request")))
            emit(event)
            emit(ChatEventDto.Resnapshot(id, "complete"))
            val current = m.model.state
            assertEquals(state::class, current::class)
            assertEquals("request", when (current) {
                is SessionState.AwaitingQuestion -> current.question.id
                is SessionState.AwaitingPermission -> current.permission.id
                else -> null
            })
            edt { assertFalse(m.canRetryPreparation(failure)) }
            assertFalse("The real fence must replace the seeded prompt", m.model.isOptimistic("current"))
        }
        assertTrue("No intermediate history error may replace the interaction",
            changes.filterIsInstance<SessionModelEvent.StateChanged>().none { it.state is SessionState.Error })
        assertEquals("current", m.model.messages().single().info.id)
        assertTrue(rpc.prompts.isEmpty())
        assertTrue(rpc.permissionReplies.isEmpty())
        assertTrue(rpc.questionReplies.isEmpty())
    }

    fun `test hosted current initial history failure remains a real error`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        rpc.session = rpc.session.copy(id = id)
        projectRpc.state.value = workspaceReady()
        val gate = CompletableDeferred<Unit>()
        rpc.historyGate = gate
        val m = controller(id)
        flush()

        gate.completeExceptionally(IllegalStateException("HTTP 503"))
        flush()

        val state = m.model.state as SessionState.Error
        assertEquals(KiloBundle.message("hosted.session.error.unavailable"), state.message)
        assertTrue(state.retryable)
        assertFalse(state.dismissible)
    }

    fun `test hosted new prompt invalidates initial history failure before native status arrives`() {
        val id = "hosted:kilo-cloud:worktree_one:ses_one"
        rpc.session = rpc.session.copy(id = id)
        projectRpc.state.value = workspaceReady()
        val gate = CompletableDeferred<Unit>()
        rpc.historyGate = gate
        val m = controller(id)
        val changes = collectModelEvents(m)
        flush()
        edt { m.prompt("A newer request") }
        flush()
        assertEquals(1, rpc.prompts.size)
        val state = m.model.state

        gate.completeExceptionally(IllegalStateException("HTTP 503"))
        flush()

        assertSame(state, m.model.state)
        assertEquals("A newer request", (m.model.messages().single().parts.values.single() as ai.kilocode.client.session.model.Text).content.toString())
        assertTrue(changes.filterIsInstance<SessionModelEvent.StateChanged>().none { it.state is SessionState.Error })
    }

    override fun setUp() {
        super.setUp()
        // Set a pre-existing session in the fake API
        rpc.session = rpc.session.copy(id = "ses_test")
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
    }

    fun `test pending permission is recovered on history load`() {
        rpc.pendingPermissionList.add(
            PermissionRequestDto(
                id = "perm_pending",
                sessionID = "ses_test",
                permission = "read",
                patterns = listOf("*.json"),
            )
        )

        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertTrue(m.model.state is SessionState.AwaitingPermission)
        val perm = (m.model.state as SessionState.AwaitingPermission).permission
        assertEquals("perm_pending", perm.id)
        assertEquals("read", perm.name)
    }

    fun `test pending question is recovered when no pending permissions`() {
        rpc.pendingQuestionList.add(
            QuestionRequestDto(
                id = "q_pending",
                sessionID = "ses_test",
                questions = listOf(QuestionInfoDto("What?", "Q")),
            )
        )

        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertTrue(m.model.state is SessionState.AwaitingQuestion)
        val q = (m.model.state as SessionState.AwaitingQuestion).question
        assertEquals("q_pending", q.id)
    }

    fun `test pending from other session is ignored`() {
        rpc.pendingPermissionList.add(
            PermissionRequestDto(
                id = "perm_other",
                sessionID = "ses_other",  // different session
                permission = "read",
                patterns = emptyList(),
            )
        )

        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        // State should remain Idle — other session's pending is irrelevant
        assertEquals(SessionState.Idle, m.model.state)
    }

    fun `test provider error is recovered from assistant history`() {
        rpc.history.add(MessageWithPartsDto(
            msg("msg1", "ses_test", "assistant").copy(error = MessageErrorDto(type = "APIError", message = "OpenRouter balance is too low")),
            emptyList(),
        ))

        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertSession(
            """
            assistant#msg1

            [code] [kilo/gpt-5] [error] [OpenRouter balance is too low]
            """,
            m,
        )
    }

    fun `test aborted assistant history recovers interrupted outcome`() {
        rpc.history.add(MessageWithPartsDto(
            msg("msg1", "ses_test", "assistant").copy(error = MessageErrorDto(type = "MessageAbortedError", message = "aborted")),
            emptyList(),
        ))

        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertSession(
            """
            assistant#msg1

            [code] [kilo/gpt-5] [interrupted]
            """,
            m,
        )
    }

    fun `test permission takes priority over question in recovery`() {
        rpc.pendingPermissionList.add(
            PermissionRequestDto(
                id = "perm_pending",
                sessionID = "ses_test",
                permission = "edit",
                patterns = emptyList(),
            )
        )
        rpc.pendingQuestionList.add(
            QuestionRequestDto(
                id = "q_pending",
                sessionID = "ses_test",
                questions = listOf(QuestionInfoDto("What?", "Q")),
            )
        )

        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        // Permission list non-empty → AwaitingPermission wins
        assertTrue(m.model.state is SessionState.AwaitingPermission)
    }

    // ------ Status seeding from KiloSessionService.statuses ------

    fun `test busy status is seeded from statuses map`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("busy"))
        // recoverPending() reads the service's status map once, and that map arrives through a flow, so
        // the seed has to be observable before the controller loads or recovery races it to Idle.
        assertTrue(waitFor { sessions.statuses.value["ses_test"]?.type == "busy" })

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertSession(
            """
            [code] [kilo/gpt-5] [busy] [considering next steps]
            """,
            m, show = true,
        )
    }

    fun `test retry status is seeded with message attempt and next`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto(
            type = "retry",
            message = "Rate limited",
            attempt = 3,
            next = 5000L,
        ))
        assertTrue(waitFor { sessions.statuses.value["ses_test"]?.type == "retry" })

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertSession(
            """
            [code] [kilo/gpt-5] [retry] [Rate limited]
            """,
            m, show = true,
        )
        val state = m.model.state as SessionState.Retry
        assertEquals(3, state.attempt)
        assertEquals(5000L, state.next)
    }

    fun `test offline status is seeded with message and requestId`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto(
            type = "offline",
            message = "No network",
            requestID = "req_xyz",
        ))
        assertTrue(waitFor { sessions.statuses.value["ses_test"]?.type == "offline" })

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertSession(
            """
            [code] [kilo/gpt-5] [offline] [No network]
            """,
            m, show = true,
        )
        assertEquals("req_xyz", (m.model.state as SessionState.Offline).requestId)
    }

    /**
     * A session reopened after a failed turn is idle on the server, so recovery has to fall back to the
     * transcript. Without it the reopened UI shows the failure with no way to act on it, while the UI
     * that was open when it failed still offers Retry.
     */
    fun `test failed tail recovers into error even when the server reports idle`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("idle"))
        rpc.history.add(MessageWithPartsDto(msg("msg1", "ses_test", "user"), emptyList()))
        rpc.history.add(MessageWithPartsDto(
            msg("msg2", "ses_test", "assistant").copy(
                parentID = "msg1",
                error = MessageErrorDto(type = "APIError", message = "missing credentials"),
            ),
            emptyList(),
        ))

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        val state = m.model.state
        assertTrue("Recovery must not drop the failure", state is SessionState.Error)
        assertEquals("missing credentials", (state as SessionState.Error).message)
        edt { assertTrue("The reopened session must offer Retry too", m.canRetry()) }
    }

    fun `test aborted tail recovers as interrupted even when the server reports idle`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("idle"))
        rpc.history.add(MessageWithPartsDto(
            msg("msg1", "ses_test", "assistant").copy(
                error = MessageErrorDto(type = MessageErrorDto.ABORTED, message = "aborted"),
            ),
            emptyList(),
        ))

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        val state = m.model.state
        assertTrue(state is SessionState.TurnEnded)
        assertEquals(
            ai.kilocode.client.session.model.Outcome.INTERRUPTED,
            (state as SessionState.TurnEnded).outcome,
        )
    }

    fun `test incomplete tail recovers even when the server reports idle`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("idle"))
        rpc.history.add(MessageWithPartsDto(
            msg("msg1", "ses_test", "assistant").copy(finish = "unknown"),
            emptyList(),
        ))

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        val state = m.model.state
        assertTrue(state is SessionState.TurnEnded)
        assertEquals(
            ai.kilocode.client.session.model.Outcome.INCOMPLETE,
            (state as SessionState.TurnEnded).outcome,
        )
        assertEquals("unknown", state.finish)
    }

    fun `test normal finish does not recover an outcome`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("idle"))
        rpc.history.add(MessageWithPartsDto(
            msg("msg1", "ses_test", "assistant").copy(finish = "stop"),
            emptyList(),
        ))

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertEquals(SessionState.Idle, m.model.state)
    }

    fun `test tail error wins over incomplete finish during recovery`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("idle"))
        rpc.history.add(MessageWithPartsDto(
            msg("msg1", "ses_test", "assistant").copy(
                finish = "unknown",
                error = MessageErrorDto(type = "APIError", message = "missing credentials"),
            ),
            emptyList(),
        ))

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        val state = m.model.state
        assertTrue(state is SessionState.Error)
        assertEquals("missing credentials", (state as SessionState.Error).message)
    }

    /** An unrecognised status carries no live work either, so the transcript still decides. */
    fun `test unknown status falls through to the failed tail`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("something-new"))
        rpc.history.add(MessageWithPartsDto(
            msg("msg1", "ses_test", "assistant").copy(
                error = MessageErrorDto(type = "APIError", message = "missing credentials"),
            ),
            emptyList(),
        ))

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        val state = m.model.state
        assertTrue(state is SessionState.Error)
        assertEquals("missing credentials", (state as SessionState.Error).message)
    }

    /** A tail that failed does not outrank a question the server is still waiting on. */
    fun `test pending question wins over a failed tail`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("idle"))
        rpc.pendingQuestionList.add(
            QuestionRequestDto(
                id = "q_pending",
                sessionID = "ses_test",
                questions = listOf(QuestionInfoDto("Proceed?", "Q")),
            )
        )
        rpc.history.add(MessageWithPartsDto(
            msg("msg1", "ses_test", "assistant").copy(
                error = MessageErrorDto(type = "APIError", message = "missing credentials"),
            ),
            emptyList(),
        ))

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertTrue(m.model.state is SessionState.AwaitingQuestion)
    }

    fun `test retry status wins over a failed tail`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("retry", "Rate limited", attempt = 2, next = 1000L))
        rpc.history.add(MessageWithPartsDto(
            msg("msg1", "ses_test", "assistant").copy(
                error = MessageErrorDto(type = "APIError", message = "missing credentials"),
            ),
            emptyList(),
        ))
        assertTrue(waitFor { sessions.statuses.value["ses_test"]?.type == "retry" })

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        val state = m.model.state
        assertTrue("The CLI is still retrying, so that outranks the tail", state is SessionState.Retry)
        assertEquals(2, (state as SessionState.Retry).attempt)
    }

    /** Live work still wins: a busy server must not be overridden by an older failed turn. */
    fun `test busy status wins over a failed tail`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("busy"))
        rpc.history.add(MessageWithPartsDto(
            msg("msg1", "ses_test", "assistant").copy(
                error = MessageErrorDto(type = "APIError", message = "missing credentials"),
            ),
            emptyList(),
        ))
        assertTrue(waitFor { sessions.statuses.value["ses_test"]?.type == "busy" })

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertTrue(m.model.state is SessionState.Busy)
    }

    fun `test idle status in map leaves controller in Idle`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("idle"))

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertSession(
            """
            [code] [kilo/gpt-5] [idle]
            """,
            m, show = false,
        )
    }

    fun `test missing status entry leaves controller in Idle`() {
        rpc.statuses.value = emptyMap()

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertSession(
            """
            [code] [kilo/gpt-5] [idle]
            """,
            m, show = false,
        )
    }

    fun `test pending permission overrides a seeded busy status`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("busy"))
        rpc.pendingPermissionList.add(
            PermissionRequestDto(
                id = "perm_p",
                sessionID = "ses_test",
                permission = "read",
                patterns = listOf("*.kt"),
            )
        )

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertSession(
            """
            permission#perm_p
            tool: <none>
            name: read
            patterns: *.kt
            always: <none>
            file: <none>
            state: PENDING
            metadata: <none>

            [code] [kilo/gpt-5] [awaiting-permission]
            """,
            m, show = true,
        )
    }

    // ------ Child session permission recovery from history ------

    fun `test history with task part and pending child permission recovers to AwaitingPermission`() {
        rpc.history.add(
            MessageWithPartsDto(
                info = msg("msg1", "ses_test", "assistant"),
                parts = listOf(
                    PartDto(
                        id = "part_task",
                        sessionID = "ses_test",
                        messageID = "msg1",
                        type = "tool",
                        tool = "task",
                        metadata = mapOf("sessionId" to "ses_child"),
                    ),
                ),
            )
        )
        rpc.pendingPermissionList.add(
            PermissionRequestDto(
                id = "child_perm_1",
                sessionID = "ses_child",
                permission = "read",
                patterns = listOf("*.json"),
            )
        )

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY)
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertTrue(m.model.state is SessionState.AwaitingPermission)
        val perm = (m.model.state as SessionState.AwaitingPermission).permission
        assertEquals("child_perm_1", perm.id)
        assertEquals("ses_child", perm.sessionId)
    }

    fun `test pending child permission from unrelated session is ignored`() {
        rpc.pendingPermissionList.add(
            PermissionRequestDto(
                id = "perm_unrelated",
                sessionID = "ses_other_child",
                permission = "read",
                patterns = emptyList(),
            )
        )

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY)
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        // No task part linking ses_other_child — its permissions must be ignored
        assertEquals(SessionState.Idle, m.model.state)
    }

    fun `test root pending permission takes priority over child pending permission`() {
        rpc.history.add(
            MessageWithPartsDto(
                info = msg("msg1", "ses_test", "assistant"),
                parts = listOf(
                    PartDto(
                        id = "part_task",
                        sessionID = "ses_test",
                        messageID = "msg1",
                        type = "tool",
                        tool = "task",
                        metadata = mapOf("sessionId" to "ses_child"),
                    ),
                ),
            )
        )
        rpc.pendingPermissionList.add(
            PermissionRequestDto(
                id = "root_perm",
                sessionID = "ses_test",
                permission = "edit",
                patterns = listOf("*.kt"),
            )
        )
        rpc.pendingPermissionList.add(
            PermissionRequestDto(
                id = "child_perm",
                sessionID = "ses_child",
                permission = "read",
                patterns = listOf("*.json"),
            )
        )

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY)
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        // Root recovery runs first and sets AwaitingPermission for root perm
        assertTrue(m.model.state is SessionState.AwaitingPermission)
        val perm = (m.model.state as SessionState.AwaitingPermission).permission
        assertEquals("root_perm", perm.id)
    }

    fun `test pending question overrides a seeded retry status`() {
        rpc.statuses.value = mapOf("ses_test" to SessionStatusDto("retry", "Rate limited", attempt = 1, next = 1000L))
        rpc.pendingQuestionList.add(
            QuestionRequestDto(
                id = "q_p",
                sessionID = "ses_test",
                questions = listOf(QuestionInfoDto("Proceed?", "Q")),
            )
        )

        appRpc.state.value = ai.kilocode.rpc.dto.KiloAppStateDto(ai.kilocode.rpc.dto.KiloAppStatusDto.READY, config = ai.kilocode.rpc.dto.ConfigDto(model = "kilo/gpt-5"))
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        assertSession(
            """
            question#q_p
            tool: <none>
            header: Q
            prompt: Proceed?
            multiple: false
            custom: true

            [code] [kilo/gpt-5] [awaiting-question]
            """,
            m, show = true,
        )
    }

    // ------ Reconnect recovery (non-READY -> READY for an already-loaded session) ------

    /**
     * The primary regression: a plan follow-up `question.asked` lost during a reconnect gap left the
     * session Busy forever even though the CLI still reports it via the pending-question endpoint.
     */
    fun `test reconnect recovers a missed question over stale Busy`() {
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        // A turn opened but its QuestionAsked event was lost — exactly the state a missed live
        // event leaves behind.
        emit(ChatEventDto.TurnOpen("ses_test"))
        assertTrue(m.model.state is SessionState.Busy)

        // The CLI still reports the question through the pending-list endpoint.
        rpc.pendingQuestionList.add(question("q_missed"))

        // A backend reconnect: app state leaves READY and comes back. Flush between the two writes
        // so the controller's collector actually observes the intermediate CONNECTING value —
        // otherwise StateFlow conflation would coalesce the round trip into a no-op (same READY
        // payload as before) before the collector ever gets scheduled.
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.CONNECTING)
        flush()
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        flush()

        assertTrue(m.model.state is SessionState.AwaitingQuestion)
        assertEquals("q_missed", (m.model.state as SessionState.AwaitingQuestion).question.id)
    }

    fun `test initial ready does not trigger a second reconnect recovery`() {
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.DISCONNECTED)
        projectRpc.state.value = workspaceReady()
        controller("ses_test")
        flush()
        val calls = rpc.pendingQuestionCalls

        // A restored tab sees DISCONNECTED -> READY on the first connection. History load already
        // recovered pending prompts, so this first READY must not start another recovery pass.
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        flush()

        assertEquals(1, calls)
        assertEquals(calls, rpc.pendingQuestionCalls)
    }

    fun `test ready to ready config update does not trigger reconnect recovery`() {
        projectRpc.state.value = workspaceReady()
        controller("ses_test")
        flush()
        val calls = rpc.pendingQuestionCalls

        // Status stays READY; only the config payload changes (e.g. a model list refresh).
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-4"))
        flush()

        assertEquals(calls, rpc.pendingQuestionCalls)
    }

    fun `test stale reconnect recovery cannot overwrite a live QuestionAsked`() {
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        emit(ChatEventDto.TurnOpen("ses_test"))
        assertTrue(m.model.state is SessionState.Busy)

        // Hold the reconnect recovery's REST fetch open so a live QuestionAsked can land first.
        // Flush between the two app-state writes so the collector actually observes the
        // intermediate CONNECTING value instead of StateFlow coalescing the round trip away.
        val gate = CompletableDeferred<Unit>()
        rpc.pendingGate = gate
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.CONNECTING)
        flush()
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        settle()

        emit(ChatEventDto.QuestionAsked("ses_test", question("q_live")))
        assertTrue(m.model.state is SessionState.AwaitingQuestion)

        gate.complete(Unit)
        flush()

        // The stale snapshot (taken before q_live existed) must not overwrite it with Busy.
        assertTrue(m.model.state is SessionState.AwaitingQuestion)
        assertEquals("q_live", (m.model.state as SessionState.AwaitingQuestion).question.id)
    }

    fun `test stale reconnect recovery cannot resurrect an already replied question`() {
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        emit(ChatEventDto.QuestionAsked("ses_test", question("q1")))
        assertTrue(m.model.state is SessionState.AwaitingQuestion)
        // The server still reports it pending at the instant recovery's snapshot is taken —
        // the reply below races that snapshot, arriving before the commit.
        rpc.pendingQuestionList.add(question("q1"))

        val gate = CompletableDeferred<Unit>()
        rpc.pendingGate = gate
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.CONNECTING)
        flush()
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        settle()

        emit(ChatEventDto.QuestionReplied("ses_test", "q1"))
        assertTrue(m.model.state is SessionState.Busy)

        gate.complete(Unit)
        flush()

        // The stale snapshot must not resurrect a question that was already answered.
        assertTrue(m.model.state is SessionState.Busy)
    }

    fun `test stale reconnect recovery cannot replace a locally answered question`() {
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        emit(ChatEventDto.QuestionAsked("ses_test", question("q_live")))
        rpc.pendingQuestionList.add(question("q_stale"))

        val gate = CompletableDeferred<Unit>()
        rpc.pendingGate = gate
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.CONNECTING)
        flush()
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        settle()

        edt { m.replyQuestion("q_live", QuestionReplyDto(listOf(listOf("Continue here")))) }
        gate.complete(Unit)
        flush()

        // The reply echo can be delayed or lost during the same reconnect. The local action is
        // authoritative and must invalidate the stale q_stale snapshot before it commits.
        assertTrue(m.model.state is SessionState.AwaitingQuestion)
        assertEquals("q_live", (m.model.state as SessionState.AwaitingQuestion).question.id)
    }

    fun `test stale reconnect recovery cannot replace a locally answered permission`() {
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        emit(ChatEventDto.PermissionAsked("ses_test", permission("perm_live")))
        rpc.pendingPermissionList.add(permission("perm_stale"))

        val gate = CompletableDeferred<Unit>()
        rpc.pendingGate = gate
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.CONNECTING)
        flush()
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        settle()

        edt { m.replyPermission("perm_live", PermissionReplyDto("once")) }
        gate.complete(Unit)
        flush()

        val state = m.model.state as SessionState.AwaitingPermission
        assertEquals("perm_live", state.permission.id)
    }

    fun `test stale reconnect recovery cannot replace a locally rejected question`() {
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        emit(ChatEventDto.QuestionAsked("ses_test", question("q_live")))
        rpc.pendingQuestionList.add(question("q_stale"))

        val gate = CompletableDeferred<Unit>()
        rpc.pendingGate = gate
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.CONNECTING)
        flush()
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        settle()

        edt { m.rejectQuestion("q_live") }
        gate.complete(Unit)
        flush()

        assertTrue(m.model.state is SessionState.AwaitingQuestion)
        assertEquals("q_live", (m.model.state as SessionState.AwaitingQuestion).question.id)
    }

    fun `test reconnect recovery result is discarded after controller disposal`() {
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        rpc.pendingQuestionList.add(question("q_late"))
        val gate = CompletableDeferred<Unit>()
        rpc.pendingGate = gate
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.CONNECTING)
        flush()
        appRpc.state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto(model = "kilo/gpt-5"))
        settle()

        Disposer.dispose(m)
        gate.complete(Unit)
        flush()

        assertEquals(SessionState.Idle, m.model.state)
    }

    // ------ Backend-activity reconcile and stuck-busy watchdog ------

    /**
     * The badge path the Agent Manager uses kept the `question.asked` the transcript's per-session
     * stream dropped. Backend activity still reports the wait, so the controller must probe the
     * pending-question endpoint rather than stay Busy forever.
     */
    fun `test backend activity question recovers a missed prompt over stale Busy`() {
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        emit(ChatEventDto.TurnOpen("ses_test"))
        assertTrue(m.model.state is SessionState.Busy)

        rpc.pendingQuestionList.add(question("q_activity"))
        rpc.activity.value = mapOf("ses_test" to SessionActivityDto("/test", SessionActivityKindDto.QUESTION))

        assertTrue(waitFor { m.model.state is SessionState.AwaitingQuestion })
        assertEquals("q_activity", (m.model.state as SessionState.AwaitingQuestion).question.id)
    }

    fun `test backend activity reconcile is skipped while a prompt is already shown`() {
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        emit(ChatEventDto.QuestionAsked("ses_test", question("q_live")))
        assertTrue(m.model.state is SessionState.AwaitingQuestion)
        val before = rpc.pendingQuestionCalls

        rpc.activity.value = mapOf("ses_test" to SessionActivityDto("/test", SessionActivityKindDto.QUESTION))
        // Let the activity grace window elapse so a probe would have fired if the gate did not hold.
        waitFor(700) { false }

        assertEquals(before, rpc.pendingQuestionCalls)
        assertEquals("q_live", (m.model.state as SessionState.AwaitingQuestion).question.id)
    }

    fun `test backend activity for another session does not probe`() {
        projectRpc.state.value = workspaceReady()
        controller("ses_test")
        flush()
        val before = rpc.pendingQuestionCalls

        rpc.activity.value = mapOf("ses_other" to SessionActivityDto("/test", SessionActivityKindDto.QUESTION))
        waitFor(700) { false }

        assertEquals(before, rpc.pendingQuestionCalls)
    }

    fun `test stale activity recovery cannot overwrite a live QuestionAsked`() {
        projectRpc.state.value = workspaceReady()
        val m = controller("ses_test")
        flush()

        emit(ChatEventDto.TurnOpen("ses_test"))
        assertTrue(m.model.state is SessionState.Busy)

        // Hold the activity probe's fetch open so a live QuestionAsked can land first.
        val before = rpc.pendingPermissionCalls
        val gate = CompletableDeferred<Unit>()
        rpc.pendingGate = gate
        rpc.activity.value = mapOf("ses_test" to SessionActivityDto("/test", SessionActivityKindDto.QUESTION))
        assertTrue(waitFor { rpc.pendingPermissionCalls > before })

        emit(ChatEventDto.QuestionAsked("ses_test", question("q_live")))
        assertTrue(m.model.state is SessionState.AwaitingQuestion)

        gate.complete(Unit)
        flush()

        // The probe's stale snapshot (taken before q_live existed) must not overwrite it.
        assertTrue(m.model.state is SessionState.AwaitingQuestion)
        assertEquals("q_live", (m.model.state as SessionState.AwaitingQuestion).question.id)
    }

    private fun question(id: String) = QuestionRequestDto(
        id = id,
        sessionID = "ses_test",
        questions = listOf(QuestionInfoDto("Ready to implement?", "Plan ready")),
    )

    private fun permission(id: String) = PermissionRequestDto(
        id = id,
        sessionID = "ses_test",
        permission = "read",
        patterns = listOf("*.json"),
    )
}
