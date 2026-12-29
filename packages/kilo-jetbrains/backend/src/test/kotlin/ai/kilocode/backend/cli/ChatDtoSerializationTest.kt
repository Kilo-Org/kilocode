package ai.kilocode.backend.cli

import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.DiffFileDto
import ai.kilocode.rpc.dto.MessageDto
import ai.kilocode.rpc.dto.MessageErrorDto
import ai.kilocode.rpc.dto.MessageSummaryDto
import ai.kilocode.rpc.dto.MessageTimeDto
import ai.kilocode.rpc.dto.PartDto
import ai.kilocode.rpc.dto.PartTimeDto
import ai.kilocode.rpc.dto.PermissionRequestDto
import ai.kilocode.rpc.dto.PromptDto
import ai.kilocode.rpc.dto.PromptPartDto
import ai.kilocode.rpc.dto.QuestionInfoDto
import ai.kilocode.rpc.dto.QuestionRequestDto
import ai.kilocode.rpc.dto.SessionStatusDto
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Round-trip serialization tests for [ChatEventDto].
 *
 * Verifies that the @SerialName values match the real CLI event type strings
 * and that polymorphic serialization/deserialization works end-to-end.
 */
class ChatDtoSerializationTest {

    private val json = Json {
        ignoreUnknownKeys = true
        classDiscriminator = "type"
    }

    // ================================================================
    // Serial name round-trips — confirms @SerialName matches CLI types
    // ================================================================

    @Test
    fun `MessageUpdated serializes with correct type discriminator`() {
        val event: ChatEventDto = ChatEventDto.MessageUpdated(
            sessionID = "ses_1",
            info = msg("msg_1"),
        )
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"message.updated""""), "Expected type=message.updated in: $encoded")

        val decoded = json.decodeFromString(ChatEventDto.serializer(), encoded)
        assertTrue(decoded is ChatEventDto.MessageUpdated)
        assertEquals("ses_1", (decoded as ChatEventDto.MessageUpdated).sessionID)
    }

    @Test
    fun `PartUpdated serializes with type message dot part dot updated`() {
        val event: ChatEventDto = ChatEventDto.PartUpdated(
            sessionID = "ses_1",
            part = part("p1"),
        )
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"message.part.updated""""), "Expected type=message.part.updated in: $encoded")

        val decoded = json.decodeFromString(ChatEventDto.serializer(), encoded)
        assertTrue(decoded is ChatEventDto.PartUpdated)
    }

    @Test
    fun `PartDelta serializes with type message dot part dot delta`() {
        val event: ChatEventDto = ChatEventDto.PartDelta("ses_1", "msg_1", "part_1", "text", "hello")
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"message.part.delta""""), "Expected type=message.part.delta in: $encoded")

        val decoded = json.decodeFromString(ChatEventDto.serializer(), encoded) as ChatEventDto.PartDelta
        assertEquals("hello", decoded.delta)
    }

    @Test
    fun `PartRemoved serializes with type message dot part dot removed`() {
        val event: ChatEventDto = ChatEventDto.PartRemoved("ses_1", "msg_1", "part_1")
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"message.part.removed""""), "Expected type=message.part.removed in: $encoded")

        val decoded = json.decodeFromString(ChatEventDto.serializer(), encoded) as ChatEventDto.PartRemoved
        assertEquals("part_1", decoded.partID)
    }

    @Test
    fun `TurnOpen serializes with type session dot turn dot open`() {
        val event: ChatEventDto = ChatEventDto.TurnOpen("ses_1")
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"session.turn.open""""), "Expected type=session.turn.open in: $encoded")

        val decoded = json.decodeFromString(ChatEventDto.serializer(), encoded)
        assertTrue(decoded is ChatEventDto.TurnOpen)
    }

    @Test
    fun `TurnClose serializes with type session dot turn dot close`() {
        val event: ChatEventDto = ChatEventDto.TurnClose("ses_1", "completed")
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"session.turn.close""""), "Expected type=session.turn.close in: $encoded")

        val decoded = json.decodeFromString(ChatEventDto.serializer(), encoded) as ChatEventDto.TurnClose
        assertEquals("completed", decoded.reason)
        assertNull(decoded.error)
    }

    @Test
    fun `TurnClose round-trips public failure detail`() {
        val event: ChatEventDto = ChatEventDto.TurnClose("ses_1", "error", "Model catalog request failed")
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""error":"Model catalog request failed""""), "Expected error detail in: $encoded")

        val decoded = json.decodeFromString(ChatEventDto.serializer(), encoded) as ChatEventDto.TurnClose
        assertEquals("ses_1", decoded.sessionID)
        assertEquals("error", decoded.reason)
        assertEquals("Model catalog request failed", decoded.error)
    }

    @Test
    fun `TurnClose decodes older payload without failure detail`() {
        val encoded = """{"type":"session.turn.close","sessionID":"ses_1","reason":"error"}"""

        val decoded = json.decodeFromString(ChatEventDto.serializer(), encoded) as ChatEventDto.TurnClose
        assertEquals("ses_1", decoded.sessionID)
        assertEquals("error", decoded.reason)
        assertNull(decoded.error)
    }

    @Test
    fun `Error serializes with type session dot error`() {
        val event: ChatEventDto = ChatEventDto.Error("ses_1", MessageErrorDto("timeout", "Timed out"))
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"session.error""""), "Expected type=session.error in: $encoded")
    }

    @Test
    fun `SessionStatusChanged serializes with full retry detail`() {
        val event: ChatEventDto = ChatEventDto.SessionStatusChanged(
            sessionID = "ses_1",
            status = SessionStatusDto("retry", "Retrying", attempt = 3, next = 5000L),
        )
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"session.status""""), "Expected type=session.status in: $encoded")
        assertTrue(encoded.contains(""""attempt":3"""), "Expected attempt in: $encoded")
        assertTrue(encoded.contains(""""next":5000"""), "Expected next in: $encoded")

        val decoded = json.decodeFromString(ChatEventDto.serializer(), encoded) as ChatEventDto.SessionStatusChanged
        assertEquals(3, decoded.status.attempt)
        assertEquals(5000L, decoded.status.next)
    }

    @Test
    fun `SessionStatusChanged serializes with offline requestID`() {
        val event: ChatEventDto = ChatEventDto.SessionStatusChanged(
            sessionID = "ses_1",
            status = SessionStatusDto("offline", "No connection", requestID = "req_abc"),
        )
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""requestID":"req_abc""""), "Expected requestID in: $encoded")

        val decoded = json.decodeFromString(ChatEventDto.serializer(), encoded) as ChatEventDto.SessionStatusChanged
        assertEquals("req_abc", decoded.status.requestID)
    }

    @Test
    fun `PermissionAsked serializes with correct type`() {
        val event: ChatEventDto = ChatEventDto.PermissionAsked(
            sessionID = "ses_1",
            request = PermissionRequestDto("p1", "ses_1", "edit", listOf("*.kt")),
        )
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"permission.asked""""))
    }

    @Test
    fun `QuestionAsked serializes with correct type`() {
        val event: ChatEventDto = ChatEventDto.QuestionAsked(
            sessionID = "ses_1",
            request = QuestionRequestDto("q1", "ses_1", listOf(QuestionInfoDto("pick", "h"))),
        )
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"question.asked""""))
    }

    @Test
    fun `TodoUpdated serializes with correct type`() {
        val event: ChatEventDto = ChatEventDto.TodoUpdated("ses_1", emptyList())
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"todo.updated""""))
    }

    @Test
    fun `SessionIdle serializes with correct type`() {
        val event: ChatEventDto = ChatEventDto.SessionIdle("ses_1")
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"session.idle""""))
    }

    @Test
    fun `SessionCompacted serializes with correct type`() {
        val event: ChatEventDto = ChatEventDto.SessionCompacted("ses_1")
        val encoded = json.encodeToString(ChatEventDto.serializer(), event)
        assertTrue(encoded.contains(""""type":"session.compacted""""))
    }

    @Test
    fun `PartDto callID is preserved in round-trip`() {
        val part = PartDto(
            id = "p1", sessionID = "s1", messageID = "m1",
            type = "tool", tool = "bash", callID = "call_abc",
        )
        val encoded = json.encodeToString(PartDto.serializer(), part)
        assertTrue(encoded.contains(""""callID":"call_abc""""))

        val decoded = json.decodeFromString(PartDto.serializer(), encoded)
        assertEquals("call_abc", decoded.callID)
    }

    @Test
    fun `PartDto rich tool fields are preserved in round-trip`() {
        val part = PartDto(
            id = "p1", sessionID = "s1", messageID = "m1",
            type = "tool", tool = "bash", callID = "call_abc",
            input = mapOf("command" to "git log", "description" to "Show history"),
            metadata = mapOf("source" to "state"),
            output = "abc123 init",
            error = "failed",
            time = PartTimeDto(start = 1.0, end = 2.0),
        )
        val encoded = json.encodeToString(PartDto.serializer(), part)
        assertTrue(encoded.contains(""""input""""))
        assertTrue(encoded.contains(""""output":"abc123 init""""))

        val decoded = json.decodeFromString(PartDto.serializer(), encoded)
        assertEquals("git log", decoded.input["command"])
        assertEquals("Show history", decoded.input["description"])
        assertEquals("state", decoded.metadata["source"])
        assertEquals("abc123 init", decoded.output)
        assertEquals("failed", decoded.error)
        assertEquals(1.0, decoded.time?.start)
        assertEquals(2.0, decoded.time?.end)
    }

    @Test
    fun `PartDto file fields are preserved in round-trip`() {
        val part = PartDto(
            id = "p1", sessionID = "s1", messageID = "m1",
            type = "file", mime = "image/png", url = "file:///tmp/a.png", filename = "a.png",
        )
        val encoded = json.encodeToString(PartDto.serializer(), part)
        assertTrue(encoded.contains(""""mime":"image/png""""))
        assertTrue(encoded.contains(""""url":"file:///tmp/a.png""""))
        assertTrue(encoded.contains(""""filename":"a.png""""))

        val decoded = json.decodeFromString(PartDto.serializer(), encoded)
        assertEquals("image/png", decoded.mime)
        assertEquals("file:///tmp/a.png", decoded.url)
        assertEquals("a.png", decoded.filename)
    }

    @Test
    fun `MessageDto summary diffs are preserved in round-trip`() {
        val msg = msg("msg_1").copy(
            summary = MessageSummaryDto(
                diffs = listOf(DiffFileDto("src/A.kt", 2, 1, "@@ patch", "modified")),
            ),
        )

        val encoded = json.encodeToString(MessageDto.serializer(), msg)
        assertTrue(encoded.contains(""""summary""""))
        assertTrue(encoded.contains(""""diffs""""))

        val decoded = json.decodeFromString(MessageDto.serializer(), encoded)
        val diff = decoded.summary?.diffs?.single()
        assertEquals("src/A.kt", diff?.file)
        assertEquals("@@ patch", diff?.patch)
        assertEquals("modified", diff?.status)
    }

    @Test
    fun `MessageDto summary defaults to null`() {
        val encoded = json.encodeToString(MessageDto.serializer(), msg("msg_1"))

        val decoded = json.decodeFromString(MessageDto.serializer(), encoded)

        assertNull(decoded.summary)
    }

    @Test
    fun `PromptDto variant is preserved in round-trip`() {
        val prompt = PromptDto(
            parts = listOf(
                PromptPartDto("text", "hello"),
                PromptPartDto(type = "file", mime = "image/png", url = "file:///tmp/a.png", filename = "a.png"),
            ),
            providerID = "kilo",
            modelID = "gpt-5",
            agent = "code",
            variant = "medium",
        )
        val encoded = json.encodeToString(PromptDto.serializer(), prompt)

        assertTrue(encoded.contains(""""variant":"medium""""))
        val decoded = json.decodeFromString(PromptDto.serializer(), encoded)
        assertEquals("medium", decoded.variant)
        assertEquals("file", decoded.parts[1].type)
        assertEquals("image/png", decoded.parts[1].mime)
        assertEquals("file:///tmp/a.png", decoded.parts[1].url)
        assertEquals("a.png", decoded.parts[1].filename)
    }

    // ------ helpers ------

    private fun msg(id: String) = MessageDto(
        id = id, sessionID = "ses_1", role = "assistant",
        time = MessageTimeDto(created = 0.0),
    )

    private fun part(id: String) = PartDto(
        id = id, sessionID = "ses_1", messageID = "msg_1", type = "text",
    )
}
