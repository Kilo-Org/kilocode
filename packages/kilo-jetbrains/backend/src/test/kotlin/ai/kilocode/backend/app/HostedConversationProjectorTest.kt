package ai.kilocode.backend.app

import ai.kilocode.rpc.dto.ChatEventDto
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class HostedConversationProjectorTest {
    private val projector = HostedConversationProjector()

    private fun project(type: String, json: String): List<ChatEventDto> =
        projector.project(type, Json.parseToJsonElement(json).jsonObject)

    private fun parts(events: List<ChatEventDto>) = events.filterIsInstance<ChatEventDto.PartUpdated>().map { it.part }

    private fun delta(assistant: String, ordinal: Int, text: String): String =
        """{"properties":{"sessionID":"ses_1","event":{"type":"session.text.delta","data":{"assistantMessageID":"$assistant","ordinal":$ordinal,"delta":"$text"}}}}"""

    @Test
    fun `owns only conversation rows`() {
        assertTrue(HostedConversationProjector.owns("conversation.source"))
        assertTrue(HostedConversationProjector.owns("conversation.message.updated"))
        assertTrue(HostedConversationProjector.owns("conversation.event"))
        assertFalse(HostedConversationProjector.owns("message.part.delta"))
        assertFalse(HostedConversationProjector.owns(null))
    }

    @Test
    fun `user message projects info and its single text part at position zero`() {
        val events = project(
            "conversation.message.updated",
            """{"payload":{"type":"conversation.message.updated","properties":{"sessionID":"ses_1","message":{"id":"msg_u","type":"user","time":{"created":10},"text":"hello"},"parentID":""}}}""",
        )
        val info = assertIs<ChatEventDto.MessageUpdated>(events[0]).info
        assertEquals("user", info.role)
        assertEquals("ses_1", info.sessionID)
        assertEquals("msg_u", info.id)
        val part = parts(events).single()
        assertEquals("msg_u_000000", part.id)
        assertEquals("text", part.type)
        assertEquals("hello", part.text)
    }

    @Test
    fun `assistant message projects text reasoning and tool with stable ids`() {
        val events = project(
            "conversation.message.updated",
            """{"properties":{"sessionID":"ses_1","message":{"id":"msg_a","type":"assistant","time":{"created":20,"completed":30},"agent":"build","model":{"providerID":"kilo","id":"m"},
            "content":[
              {"type":"text","text":"answer"},
              {"type":"reasoning","text":"thinking"},
              {"type":"tool","id":"call_1","name":"shell","state":{"status":"completed","input":{"command":"ls"},"content":[{"text":"out"}]},"time":{"ran":21,"completed":22}}
            ]}}}""",
        )
        val info = assertIs<ChatEventDto.MessageUpdated>(events[0]).info
        assertEquals("assistant", info.role)
        assertEquals(30.0, info.time.completed)
        val byId = parts(events).associateBy { it.id }
        assertEquals("answer", byId["msg_a_000000"]?.text)
        assertEquals("thinking", byId["msg_a_000001"]?.text)
        val bash = byId["msg_a_000002"]!!
        assertEquals("bash", bash.tool)
        assertEquals("completed", bash.state)
        assertEquals("out", bash.output)
        assertEquals("call_1", bash.callID)
    }

    @Test
    fun `tool states map streaming to pending and failures carry the message`() {
        val events = project(
            "conversation.message.updated",
            """{"properties":{"sessionID":"ses_1","message":{"id":"msg_a","type":"assistant","time":{"created":1},
            "content":[
              {"type":"tool","id":"c1","name":"read","state":{"status":"streaming","input":{}}},
              {"type":"tool","id":"c2","name":"subagent","state":{"status":"error","input":{},"error":{"message":"boom"}}}
            ]}}}""",
        )
        val byId = parts(events).associateBy { it.id }
        assertEquals("pending", byId["msg_a_000000"]?.state)
        assertEquals("task", byId["msg_a_000001"]?.tool)
        assertEquals("error", byId["msg_a_000001"]?.state)
        assertEquals("boom", byId["msg_a_000001"]?.error)
    }

    @Test
    fun `text delta streams into a part at the absolute content index`() {
        // Reasoning occupies content index 0, so the first text (kind-relative ordinal 0) is 000001.
        project(
            "conversation.message.updated",
            """{"properties":{"sessionID":"ses_1","message":{"id":"msg_a","type":"assistant","time":{"created":1},"content":[{"type":"reasoning","text":"r"}]}}}""",
        )
        val events = project("conversation.event", delta("msg_a", 0, "hi"))
        val part = parts(events).single()
        assertEquals("msg_a_000001", part.id)
        assertEquals("text", part.type)
        assertEquals("hi", part.text)

        val next = parts(project("conversation.event", delta("msg_a", 0, " there"))).single()
        assertEquals("msg_a_000001", next.id)
        assertEquals("hi there", next.text)
    }

    @Test
    fun `reasoning delta keeps its type and absolute index`() {
        project(
            "conversation.message.updated",
            """{"properties":{"sessionID":"ses_1","message":{"id":"msg_r","type":"assistant","time":{"created":1},"content":[{"type":"text","text":"t"},{"type":"reasoning","text":"r"}]}}}""",
        )
        val events = project(
            "conversation.event",
            """{"properties":{"sessionID":"ses_1","event":{"type":"session.reasoning.delta","data":{"assistantMessageID":"msg_r","ordinal":0,"delta":"hm"}}}}""",
        )
        val part = parts(events).single()
        assertEquals("msg_r_000001", part.id)
        assertEquals("reasoning", part.type)
        assertEquals("rhm", part.text)
    }

    @Test
    fun `delta before any message announces a minimal assistant message first`() {
        val events = project("conversation.event", delta("msg_x", 0, "solo"))
        val info = assertIs<ChatEventDto.MessageUpdated>(events[0]).info
        assertEquals("msg_x", info.id)
        assertEquals("assistant", info.role)
        assertEquals("msg_x_000000", parts(events).single().id)
        // A repeated delta does not re-announce the message.
        assertTrue(project("conversation.event", delta("msg_x", 0, "!")).none { it is ChatEventDto.MessageUpdated })
    }

    @Test
    fun `source event carries no transcript and unknown rows are dropped silently`() {
        assertTrue(
            project(
                "conversation.source",
                """{"properties":{"sessionID":"ses_1","source":{"version":"v2","session":{"id":"ses_1","location":{"directory":"/w"}}}}}""",
            ).isEmpty(),
        )
        assertTrue(
            project(
                "conversation.event",
                """{"properties":{"sessionID":"ses_1","event":{"type":"session.todo.updated","data":{"assistantMessageID":"msg_a","ordinal":0}}}}""",
            ).isEmpty(),
        )
        assertTrue(project("conversation.message.updated", """{"properties":{"message":{"type":"assistant"}}}""").isEmpty())
    }

    @Test
    fun `compaction projects a compaction part and summary text when completed`() {
        val events = project(
            "conversation.message.updated",
            """{"properties":{"sessionID":"ses_1","message":{"id":"msg_c","type":"compaction","time":{"created":1,"completed":2},"summary":"short","content":[{"type":"text","text":"tail"}]}}}""",
        )
        val info = assertIs<ChatEventDto.MessageUpdated>(events[0]).info
        assertEquals("assistant", info.role)
        val byId = parts(events).associateBy { it.id }
        assertEquals("compaction", byId["msg_c_000000"]?.type)
        assertEquals("short", byId["msg_c_000000_summary"]?.text)
        assertEquals("tail", byId["msg_c_000001"]?.text)
    }
}
