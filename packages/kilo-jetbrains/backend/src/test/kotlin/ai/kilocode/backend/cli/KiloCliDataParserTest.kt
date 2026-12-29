package ai.kilocode.backend.cli

import ai.kilocode.backend.workspace.CommandInfo
import ai.kilocode.backend.workspace.ProviderData
import kotlinx.serialization.json.JsonPrimitive
import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.AgentConfigPatchDto
import ai.kilocode.rpc.dto.CompactionPatchDto
import ai.kilocode.rpc.dto.ConfigDto
import ai.kilocode.rpc.dto.ConfigPatchDto
import ai.kilocode.rpc.dto.RetentionPatchDto
import ai.kilocode.rpc.dto.CustomModelDto
import ai.kilocode.rpc.dto.CustomProviderSaveDto
import ai.kilocode.rpc.dto.EditorContextDto
import ai.kilocode.rpc.dto.McpConfigDto
import ai.kilocode.rpc.dto.McpOAuthDto
import ai.kilocode.rpc.dto.PermissionAlwaysRulesDto
import ai.kilocode.rpc.dto.PermissionReplyDto
import ai.kilocode.rpc.dto.PermissionRuleDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.ModelStateDto
import ai.kilocode.rpc.dto.PartSourceDto
import ai.kilocode.rpc.dto.PartSourceTextDto
import ai.kilocode.rpc.dto.PromptDto
import ai.kilocode.rpc.dto.PromptPartDto
import ai.kilocode.rpc.dto.QuestionReplyDto
import ai.kilocode.rpc.dto.SessionChangeKindDto
import ai.kilocode.rpc.dto.SessionVisibilityStatusDto
import ai.kilocode.rpc.dto.SkillsPatchDto
import ai.kilocode.rpc.dto.WatcherPatchDto
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Nested
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Pure unit tests for [KiloCliDataParser].
 *
 * No mocks, no services, no coroutines — just JSON in → DTO out.
 * When a new parsing bug is found, copy the raw JSON that caused
 * the issue and add a test case here.
 *
 * Tests are grouped into three nested classes:
 *  - [SseEvents]  — SSE/chat event parsing
 *  - [HttpResponses] — HTTP response body parsing
 *  - [RequestBuilders] — outgoing JSON body builders and local model state
 */
class KiloCliDataParserTest {

    // ================================================================
    // Group 1 — SSE / chat event parsing
    // ================================================================

    @Nested
    inner class SseEvents {

        @Test
        fun `Cloud terminal events parse flat and wrapped public envelopes`() {
            for (status in listOf("failed", "interrupted", "completed")) {
                val type = if (status == "completed") "cloud.message.completed" else "cloud.message.failed"
                val props = """{"sessionID":"ses_cloud","messageId":"msg_prompt","status":"$status","delivery":"sent","accepted":true,"directory":"/cloud"}"""
                val flat = """{"type":"$type","properties":$props}"""
                val expected = ChatEventDto.MessageTerminal("ses_cloud", "msg_prompt", status, "sent", true)
                assertEquals(expected, KiloCliDataParser.parseChatEvent(type, flat))
                assertEquals(expected, KiloCliDataParser.parseChatEvent(type, """{"directory":"/cloud","payload":$flat}"""))
                assertEquals(listOf(expected), KiloCliDataParser.ChatEventNormalizer().parse(type, flat))
            }
        }

        @Test
        fun `event directory reads the wrapper and falls back to properties`() {
            assertEquals(
                "/repo/wt",
                KiloCliDataParser.extractEventDirectory(
                    """{"directory":"/repo/wt","payload":{"type":"server.instance.disposed","properties":{"directory":"/repo/wt"}}}""",
                ),
            )
            assertEquals(
                "/repo/wt",
                KiloCliDataParser.extractEventDirectory(
                    """{"type":"server.instance.disposed","properties":{"directory":"/repo/wt"}}""",
                ),
            )
            assertEquals(
                "/wrapper",
                KiloCliDataParser.extractEventDirectory(
                    """{"directory":"/wrapper","payload":{"type":"x","properties":{"directory":"/inner"}}}""",
                ),
            )
            assertEquals(
                "/tmp/repo ",
                KiloCliDataParser.extractEventDirectory(
                    """{"directory":"/tmp/repo ","payload":{"type":"x","properties":{}}}""",
                ),
            )
            assertEquals(
                "/tmp/repo ",
                KiloCliDataParser.extractEventDirectory(
                    """{"type":"x","properties":{"directory":"/tmp/repo "}}""",
                ),
            )
            assertNull(KiloCliDataParser.extractEventDirectory("""{"type":"global.disposed"}"""))
            assertNull(
                KiloCliDataParser.extractEventDirectory(
                    """{"directory":"  ","payload":{"type":"x","properties":{"directory":""}}}""",
                ),
            )
            assertNull(KiloCliDataParser.extractEventDirectory("not json"))
        }

        @Test
        fun `Cloud failed terminal preserves public delivery and acceptance independently`() {
            for (delivery in listOf("queued", "sent")) {
                for (accepted in listOf(false, true)) {
                    val data = """{"properties":{"sessionID":"ses_cloud","messageId":"msg_prompt","status":"failed","delivery":"$delivery","accepted":$accepted}}"""
                    assertEquals(
                        ChatEventDto.MessageTerminal("ses_cloud", "msg_prompt", "failed", delivery, accepted),
                        KiloCliDataParser.parseChatEvent("cloud.message.failed", data),
                    )
                }
            }
        }

        @Test
        fun `Cloud terminals ignore private reason error and unknown fields`() {
            val data = """{"properties":{"sessionID":"ses_cloud","messageId":"msg_prompt","status":"failed","delivery":"queued","accepted":false,"reason":"private provider details","error":{"message":"private credentials"},"unknown":{"nested":true}}}"""
            val event = KiloCliDataParser.parseChatEvent("cloud.message.failed", data)
            assertEquals(ChatEventDto.MessageTerminal("ses_cloud", "msg_prompt", "failed", "queued", false), event)
            assertFalse(event.toString().contains("private"))
            assertNull(KiloCliDataParser.parseChatEvent("cloud.message.rejected", data))
        }

        @Test
        fun `Cloud terminals reject malformed fields without throwing`() {
            val props = """{"sessionID":"ses_cloud","messageId":"msg_prompt","status":"failed","delivery":"sent","accepted":true}"""
            val invalid = listOf(
                props.replace("\"ses_cloud\"", "\"\""),
                props.replace("\"ses_cloud\"", "{}"),
                props.replace("\"msg_prompt\"", "\" \""),
                props.replace("\"msg_prompt\"", "123"),
                props.replace("\"messageId\"", "\"messageID\""),
                props.replace("\"failed\"", "\"completed\""),
                props.replace("\"failed\"", "{}"),
                props.replace("\"sent\"", "\"unknown\""),
                props.replace("\"sent\"", "[]"),
                props.replace("true", "\"true\""),
                props.replace("true", "null"),
                props.replace(",\"accepted\":true", ""),
            )
            for (value in invalid) {
                assertNull(KiloCliDataParser.parseChatEvent("cloud.message.failed", """{"properties":$value}"""), value)
            }
            for (data in listOf("{}", """{"properties":[]}""", """{"payload":false}""", """{"payload":{"properties":null}}""")) {
                assertNull(KiloCliDataParser.parseChatEvent("cloud.message.failed", data), data)
            }
        }

        @Test
        fun `Cloud completed terminal rejects inconsistent completion`() {
            for (props in listOf(
                """{"status":"failed","delivery":"sent","accepted":true}""",
                """{"status":"completed","delivery":"queued","accepted":true}""",
                """{"status":"completed","delivery":"sent","accepted":false}""",
            )) {
                val data = """{"properties":{"sessionID":"ses_cloud","messageId":"msg_prompt",${props.removeSurrounding("{", "}")}}}"""
                assertNull(KiloCliDataParser.parseChatEvent("cloud.message.completed", data))
            }
        }

        // ---- extractEventType ----

        @Test
        fun `extractEventType - parses type from JSON data`() {
            val result = KiloCliDataParser.extractEventType(
                """{"type":"global.config.updated","payload":{}}"""
            )
            assertEquals("global.config.updated", result)
        }

        @Test
        fun `extractEventType - returns unknown for missing type`() {
            assertEquals("unknown", KiloCliDataParser.extractEventType("""{"data":"something"}"""))
        }

        @Test
        fun `extractEventType - returns unknown for empty string`() {
            assertEquals("unknown", KiloCliDataParser.extractEventType(""))
        }

        // ---- parseChatEvent — GlobalEvent wrapper ----

        @Test
        fun `parseChatEvent - message updated with GlobalEvent wrapper`() {
            val data = """{
                "directory": "/tmp/test",
                "payload": {
                    "type": "message.updated",
                    "properties": {
                        "sessionID": "ses_123",
                        "info": {
                            "id": "msg_1",
                            "sessionID": "ses_123",
                            "role": "assistant",
                            "time": { "created": 1000.0 },
                            "summary": {
                                "diffs": [{"file": "src/A.kt", "additions": 3, "deletions": 1, "patch": "@@ ..."}]
                            }
                        }
                    }
                }
            }"""

            val result = KiloCliDataParser.parseChatEvent("message.updated", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.MessageUpdated)
            assertEquals("ses_123", result.sessionID)
            assertEquals("msg_1", result.info.id)
            assertEquals("assistant", result.info.role)
            val diff = result.info.summary?.diffs?.single()
            assertEquals("src/A.kt", diff?.file)
            assertEquals(3, diff?.additions)
            assertEquals(1, diff?.deletions)
            assertEquals("@@ ...", diff?.patch)
        }

        @Test
        fun `parseChatEvent - flat event without payload wrapper`() {
            val data = """{
                "type": "message.updated",
                "properties": {
                    "sessionID": "ses_456",
                    "info": {
                        "id": "msg_2",
                        "sessionID": "ses_456",
                        "role": "user",
                        "time": { "created": 2000.0 }
                    }
                }
            }"""

            val result = KiloCliDataParser.parseChatEvent("message.updated", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.MessageUpdated)
            assertEquals("ses_456", result.sessionID)
            assertEquals("user", result.info.role)
            assertNull(result.info.summary)
        }

        @Test
        fun `parseChatEvent - nested user model is history only`() {
            val data = globalEvent("""
                "type": "message.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "info": {
                        "id": "msg_1", "sessionID": "ses_1", "role": "user", "time": { "created": 1.0 },
                        "model": { "providerID": "openai", "modelID": "gpt-5" }
                    }
                }
            """)

            val event = assertIs<ChatEventDto.MessageUpdated>(KiloCliDataParser.parseChatEvent("message.updated", data))
            assertNull(event.info.providerID)
            assertNull(event.info.modelID)
        }

        // ---- parseChatEvent — specific event types ----

        @Test
        fun `parseChatEvent - message part delta`() {
            val data = globalEvent("""
                "type": "message.part.delta",
                "properties": {
                    "sessionID": "ses_1",
                    "messageID": "msg_1",
                    "partID": "part_1",
                    "field": "text",
                    "delta": "Hello world"
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.part.delta", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.PartDelta)
            assertEquals("ses_1", result.sessionID)
            assertEquals("msg_1", result.messageID)
            assertEquals("part_1", result.partID)
            assertEquals("text", result.field)
            assertEquals("Hello world", result.delta)
        }

        @Test
        fun `parseChatEvent - message part updated`() {
            val data = globalEvent("""
                "type": "message.part.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "part": {
                        "id": "part_1",
                        "sessionID": "ses_1",
                        "messageID": "msg_1",
                        "type": "text",
                        "text": "Hello"
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.part.updated", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.PartUpdated)
            assertEquals("ses_1", result.sessionID)
            assertEquals("part_1", result.part.id)
            assertEquals("text", result.part.type)
            assertEquals("Hello", result.part.text)
        }

        @Test
        fun `parseChatEvent - file part preserves metadata`() {
            val data = globalEvent("""
                "type": "message.part.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "part": {
                        "id": "file_1",
                        "sessionID": "ses_1",
                        "messageID": "msg_1",
                        "type": "file",
                        "mime": "image/png",
                        "url": "file:///tmp/a.png",
                        "filename": "a.png"
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.part.updated", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.PartUpdated)
            assertEquals("file", result.part.type)
            assertEquals("image/png", result.part.mime)
            assertEquals("file:///tmp/a.png", result.part.url)
            assertEquals("a.png", result.part.filename)
        }

        @Test
        fun `parseChatEvent - part preserves synthetic flag and source metadata`() {
            val data = globalEvent("""
                "type": "message.part.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "part": {
                        "id": "file_1",
                        "sessionID": "ses_1",
                        "messageID": "msg_1",
                        "type": "file",
                        "mime": "text/plain",
                        "url": "file:///tmp/a.kt",
                        "filename": "a.kt",
                        "synthetic": true,
                        "source": {
                            "type": "file",
                            "path": "src/a.kt",
                            "text": { "value": "@src/a.kt", "start": 4, "end": 13 }
                        }
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.part.updated", data)

            assertNotNull(result)
            assertTrue(result is ChatEventDto.PartUpdated)
            assertEquals(true, result.part.synthetic)
            assertEquals("file", result.part.source?.type)
            assertEquals("src/a.kt", result.part.source?.path)
            assertEquals("@src/a.kt", result.part.source?.text?.value)
            assertEquals(4.0, result.part.source?.text?.start)
            assertEquals(13.0, result.part.source?.text?.end)
        }

        @Test
        fun `ChatEventNormalizer - user part updated sanitizes text`() {
            val norm = KiloCliDataParser.ChatEventNormalizer()
            norm.parse("message.updated", messageUpdated("m1", "user"))

            val events = norm.parse("message.part.updated", partUpdated(
                "m1",
                "p1",
                "text",
                "before\nCalled the Read tool with the following input: {\"filePath\":\"/tmp/a.kt\"}\nafter",
            ))

            val event = events!!.single() as ChatEventDto.PartUpdated
            assertEquals("before\nafter", event.part.text)
        }

        @Test
        fun `ChatEventNormalizer - assistant part updated preserves text`() {
            val norm = KiloCliDataParser.ChatEventNormalizer()
            norm.parse("message.updated", messageUpdated("m1", "assistant"))
            val payload = "Called the Read tool with the following input: {\"filePath\":\"/tmp/a.kt\"}"

            val events = norm.parse("message.part.updated", partUpdated("m1", "p1", "text", payload))

            val event = events!!.single() as ChatEventDto.PartUpdated
            assertEquals(payload, event.part.text)
        }

        @Test
        fun `ChatEventNormalizer - user text deltas append normally`() {
            val norm = KiloCliDataParser.ChatEventNormalizer()
            norm.parse("message.updated", messageUpdated("m1", "user"))

            val first = norm.parse("message.part.delta", partDelta("m1", "p1", "hello"))
            val second = norm.parse("message.part.delta", partDelta("m1", "p1", " world"))

            assertEquals("hello", (first!!.single() as ChatEventDto.PartDelta).delta)
            assertEquals(" world", (second!!.single() as ChatEventDto.PartDelta).delta)
        }

        @Test
        fun `ChatEventNormalizer - split generated payload delta is suppressed`() {
            val norm = KiloCliDataParser.ChatEventNormalizer()
            norm.parse("message.updated", messageUpdated("m1", "user"))

            val first = norm.parse("message.part.delta", partDelta("m1", "p1", "hello\n"))
            val second = norm.parse(
                "message.part.delta",
                partDelta("m1", "p1", "Called the Read tool with the following input: {\"filePath\":\"/tmp/a.kt\"}"),
            )

            assertEquals("hello\n", (first!!.single() as ChatEventDto.PartDelta).delta)
            val event = second!!.single() as ChatEventDto.PartUpdated
            assertEquals("hello", event.part.text)
            assertFalse(event.part.text!!.contains("Read tool"))
            assertFalse(event.part.text!!.contains("/tmp/a.kt"))
        }

        @Test
        fun `ChatEventNormalizer - partial noisy line is replaced when identified`() {
            val norm = KiloCliDataParser.ChatEventNormalizer()
            norm.parse("message.updated", messageUpdated("m1", "user"))

            val first = norm.parse("message.part.delta", partDelta("m1", "p1", "before\nCalled the Read"))
            val second = norm.parse(
                "message.part.delta",
                partDelta("m1", "p1", " tool with the following input: {\"path\":\"/tmp/a.kt\"}\nafter"),
            )

            assertEquals("before\nCalled the Read", (first!!.single() as ChatEventDto.PartDelta).delta)
            val event = second!!.single() as ChatEventDto.PartUpdated
            assertEquals("before\nafter", event.part.text)
        }

        @Test
        fun `parseChatEvent - read tool part preserves input metadata and time`() {
            val data = globalEvent("""
                "type": "message.part.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "part": {
                        "id": "part_read",
                        "sessionID": "ses_1",
                        "messageID": "msg_1",
                        "type": "tool",
                        "tool": "read",
                        "callID": "call_read",
                        "metadata": { "loaded": ["README.MD"] },
                        "state": {
                            "status": "completed",
                            "input": { "filePath": "README.MD", "limit": 200 },
                            "metadata": { "source": "workspace" },
                            "title": "Read README.MD",
                            "time": { "start": 10, "end": 12 }
                        }
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.part.updated", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.PartUpdated)
            assertEquals("read", result.part.tool)
            assertEquals("completed", result.part.state)
            assertEquals("Read README.MD", result.part.title)
            assertEquals("README.MD", result.part.input["filePath"])
            assertEquals("200", result.part.input["limit"])
            assertEquals("workspace", result.part.metadata["source"])
            assertEquals("[\"README.MD\"]", result.part.metadata["loaded"])
            assertEquals(10.0, result.part.time?.start)
            assertEquals(12.0, result.part.time?.end)
        }

        @Test
        fun `parseChatEvent - todowrite part parses typed todo metadata`() {
            val data = globalEvent("""
                "type": "message.part.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "part": {
                        "id": "part_todo",
                        "sessionID": "ses_1",
                        "messageID": "msg_1",
                        "type": "tool",
                        "tool": "todowrite",
                        "callID": "call_todo",
                        "metadata": {
                            "todos": [
                                {"content": "Top wins", "status": "completed", "priority": "high", "changed": true}
                            ],
                            "view": {
                                "mode": "compact",
                                "hiddenBefore": 1,
                                "hiddenAfter": 2,
                                "changed": 1,
                                "todos": [
                                    {"content": "Visible", "status": "pending", "priority": "medium", "changed": true}
                                ]
                            }
                        },
                        "state": {
                            "status": "completed",
                            "input": {
                                "todos": [
                                    {"content": "Input fallback", "status": "pending", "priority": "low"}
                                ]
                            },
                            "metadata": {
                                "todos": [
                                    {"content": "State fallback", "status": "in_progress", "priority": "medium"}
                                ]
                            }
                        }
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.part.updated", data) as ChatEventDto.PartUpdated
            assertEquals("Top wins", result.part.todos.single().content)
            assertEquals(true, result.part.todos.single().changed)
            assertEquals("compact", result.part.todoView?.mode)
            assertEquals(1, result.part.todoView?.hiddenBefore)
            assertEquals(2, result.part.todoView?.hiddenAfter)
            assertEquals(1, result.part.todoView?.changed)
            assertEquals("Visible", result.part.todoView?.todos?.single()?.content)
            assertEquals(true, result.part.todoView?.todos?.single()?.changed)
            assertEquals("[{\"content\":\"Input fallback\",\"status\":\"pending\",\"priority\":\"low\"}]", result.part.input["todos"])
            assertTrue(result.part.metadata["view"]?.contains("compact") == true)
        }

        @Test
        fun `parseChatEvent - tool part parses typed approval metadata`() {
            val data = globalEvent("""
                "type": "message.part.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "part": {
                        "id": "part_bash",
                        "sessionID": "ses_1",
                        "messageID": "msg_1",
                        "type": "tool",
                        "tool": "bash",
                        "callID": "call_bash",
                        "state": {
                            "status": "completed",
                            "input": { "command": "pwd" },
                            "metadata": {
                                "approval": {
                                    "source": "global",
                                    "rule": { "permission": "bash", "pattern": "pwd", "action": "allow" },
                                    "outsideWorkspace": true,
                                    "outsideWorkspacePath": "/tmp/project"
                                }
                            }
                        }
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.part.updated", data) as ChatEventDto.PartUpdated

            assertEquals("global", result.part.approval?.source)
            assertEquals("bash", result.part.approval?.rulePermission)
            assertEquals("pwd", result.part.approval?.rulePattern)
            assertEquals("allow", result.part.approval?.ruleAction)
            assertEquals(true, result.part.approval?.outsideWorkspace)
            assertEquals("/tmp/project", result.part.approval?.outsideWorkspacePath)
        }

        @Test
        fun `parseChatEvent - empty top metadata todos overrides fallback todos`() {
            val data = globalEvent("""
                "type": "message.part.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "part": {
                        "id": "part_todo",
                        "sessionID": "ses_1",
                        "messageID": "msg_1",
                        "type": "tool",
                        "tool": "todowrite",
                        "metadata": { "todos": [] },
                        "state": {
                            "status": "completed",
                            "metadata": {
                                "todos": [
                                    {"content": "Fallback", "status": "pending", "priority": "medium"}
                                ]
                            }
                        }
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.part.updated", data) as ChatEventDto.PartUpdated

            assertEquals(emptyList(), result.part.todos)
        }

        @Test
        fun `live and historical tool denials keep the Core error and only the managed reason code`() {
            val message = """Command "pwd" is blocked by your organization's fallback policy."""
            val part = """{
                "id":"p1", "sessionID":"s1", "messageID":"m1", "type":"tool", "tool":"bash", "callID":"c1",
                "metadata":{"source":"cli", "managedPermission":{"reason":"invalid"}},
                "state":{
                    "status":"error", "input":{"command":"pwd"}, "error":${escape(message)},
                    "metadata":{"managedPermission":{
                        "reason":"denied", "denial":{"reason":"fallback", "subject":"command"}, "rule":"private"
                    }}
                }
            }"""
            val event = globalEvent("""
                "type":"message.part.updated", "properties":{"sessionID":"s1", "part":$part}
            """)
            val live = KiloCliDataParser.ChatEventNormalizer().parse("message.part.updated", event)?.single()
            val history = KiloCliDataParser.parseMessages("""[{
                "info":{"id":"m1", "sessionID":"s1", "role":"assistant"}, "parts":[$part]
            }]""").single().parts.single()

            assertEquals(history, assertIs<ChatEventDto.PartUpdated>(live).part)
            assertEquals(message, history.error)
            assertEquals(mapOf("source" to "cli", "managedPermission" to "denied"), history.metadata)
        }

        @Test
        fun `tool errors ignore top level and malformed managed markers`() {
            for (marker in listOf("null", "\"denied\"", "{}", """{"reason":{}}""", """{"reason":" "}""")) {
                val data = """{"properties":{"sessionID":"s1", "part":{
                    "type":"tool", "tool":"read", "metadata":{"managedPermission":{"reason":"denied"}},
                    "state":{"status":"error", "error":"not found", "metadata":{"managedPermission":$marker}}
                }}}"""
                val event = assertIs<ChatEventDto.PartUpdated>(KiloCliDataParser.parseChatEvent("message.part.updated", data))
                assertFalse("managedPermission" in event.part.metadata, marker)
                assertEquals("not found", event.part.error)
            }
        }

        @Test
        fun `parseChatEvent - bash tool part preserves command output and error`() {
            val data = globalEvent("""
                "type": "message.part.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "part": {
                        "id": "part_bash",
                        "sessionID": "ses_1",
                        "messageID": "msg_1",
                        "type": "tool",
                        "tool": "bash",
                        "callID": "call_bash",
                        "state": {
                            "status": "error",
                            "input": {
                                "command": "git remote -v",
                                "description": "View git remote URLs"
                            },
                            "metadata": { "command": "git remote -v" },
                            "output": "origin git@example.com:repo.git",
                            "error": "exit code 1",
                            "time": { "start": 20, "end": 25 }
                        }
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.part.updated", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.PartUpdated)
            assertEquals("bash", result.part.tool)
            assertEquals("error", result.part.state)
            assertEquals("git remote -v", result.part.input["command"])
            assertEquals("View git remote URLs", result.part.input["description"])
            assertEquals("origin git@example.com:repo.git", result.part.output)
            assertEquals("exit code 1", result.part.error)
            assertEquals(20.0, result.part.time?.start)
            assertEquals(25.0, result.part.time?.end)
        }

        @Test
        fun `parseChatEvent - part updated with callID`() {
            val data = globalEvent("""
                "type": "message.part.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "part": {
                        "id": "part_1",
                        "sessionID": "ses_1",
                        "messageID": "msg_1",
                        "type": "tool",
                        "tool": "bash",
                        "callID": "call_abc",
                        "state": { "status": "running" }
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.part.updated", data) as ChatEventDto.PartUpdated
            assertEquals("call_abc", result.part.callID)
            assertEquals("bash", result.part.tool)
        }

        @Test
        fun `parseChatEvent - turn open`() {
            val data = globalEvent("""
                "type": "session.turn.open",
                "properties": { "sessionID": "ses_1" }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.turn.open", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.TurnOpen)
            assertEquals("ses_1", result.sessionID)
        }

        @Test
        fun `parseChatEvent - turn close`() {
            val data = globalEvent("""
                "type": "session.turn.close",
                "properties": { "sessionID": "ses_1", "reason": "completed" }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.turn.close", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.TurnClose)
            assertEquals("ses_1", result.sessionID)
            assertEquals("completed", result.reason)
            assertNull(result.error)
        }

        @Test
        fun `parseChatEvent - turn close carries public error detail`() {
            val props = """{"sessionID":"ses_1","reason":"error","error":"  Model catalog request failed  "}"""
            val data = """{"type":"session.turn.close","properties":$props}"""
            val expected = ChatEventDto.TurnClose("ses_1", "error", "Model catalog request failed")

            assertEquals(expected, KiloCliDataParser.parseChatEvent("session.turn.close", data))
            assertEquals(
                expected,
                KiloCliDataParser.parseChatEvent(
                    "session.turn.close",
                    globalEvent(""""type":"session.turn.close","properties":$props"""),
                ),
            )
            assertEquals(listOf(expected), KiloCliDataParser.ChatEventNormalizer().parse("session.turn.close", data))
        }

        @Test
        fun `parseChatEvent - turn close extracts structured error message only`() {
            val errors = listOf(
                """{"name":"APIError","message":"Model catalog request failed","data":{"statusCode":502,"responseBody":"{\"secret\":\"raw\"}","url":"https://provider.example/v1"}}""" to
                    "Model catalog request failed",
                """{"name":"APIError","data":{"message":"Model catalog request failed","responseBody":"raw"}}""" to
                    "Model catalog request failed",
                """{"error":{"message":"Model catalog request failed","response_body":"raw"}}""" to
                    "Model catalog request failed",
                """{"message":"   ","data":{"message":"Model catalog request failed"}}""" to
                    "Model catalog request failed",
                """{"message":"","error":{"message":"Nested failure message"}}""" to
                    "Nested failure message",
            )

            for ((error, expected) in errors) {
                val data = globalEvent(
                    """"type":"session.turn.close","properties":{"sessionID":"ses_1","reason":"error","error":$error}""",
                )
                val result = KiloCliDataParser.parseChatEvent("session.turn.close", data) as ChatEventDto.TurnClose
                assertEquals(expected, result.error)
            }
        }

        @Test
        fun `parseChatEvent - turn close ignores blank malformed and unsafe error details`() {
            val details = listOf(
                "\"\"",
                "\"   \"",
                "500",
                "true",
                "[]",
                "{}",
                """{"message":42}""",
                """{"data":{}}""",
                """{"message":"   ","data":{}}""",
                "\"APIError: failed\\n    at foo.bar(Baz.kt:1)\"",
                "\"L\u2028at /app/x.js:10\"",
                "\"L\u2029at /app/x.js:10\"",
                "\"L\\u000bnext\"",
                "\"L\\u001bnext\"",
                "\"L\\u0000next\"",
                "\"Request failed at com.example.Client.send(Client.kt:42)\"",
                "\"Request failed at async foo (/app/x.js:10:5)\"",
                "\"Request failed at /app/x.js:10:5\"",
                "\"Request failed at <anonymous>:1:1\"",
                "\"Traceback (most recent call last): boom\"",
                "\"<html><body>provider failed</body></html>\"",
                "\"Error: {\\\"secret\\\":\\\"value\\\"}\"",
                "\"{\\\"error\\\":\\\"raw\\\"}\"",
                "\"See https://api.example.com/v1 for details\"",
                "\"Authorization: Bearer abcdefghijklmnopqrstuvwxyz\"",
                "\"api_key=sk-abcdefghijklmnop\"",
                "\"api_key: \\\"abc123\\\"\"",
                "\"\\\"api_key\\\": \\\"abc123\\\"\"",
                "\"client_secret=abcd1234\"",
                "\"OPENAI_API_KEY=abc123def456\"",
                "\"sk-abcdefghijklmnopqrstuvwxyz\"",
            )

            for (detail in details) {
                val data = globalEvent(
                    """"type":"session.turn.close","properties":{"sessionID":"ses_1","reason":"error","error":$detail}""",
                )
                val result = KiloCliDataParser.parseChatEvent("session.turn.close", data) as ChatEventDto.TurnClose
                assertNull(result.error, "Expected detail to be dropped: $detail")
            }
        }

        @Test
        fun `parseChatEvent - turn close keeps ordinary bracketed and token wording`() {
            val details = listOf(
                "[429] Too many requests",
                "[timeout] Model request timed out",
                "pkg-config failed: missing library",
                "sklearn.metrics import failed",
                "Invalid token: expired",
                "Error code 429: too many requests",
            )

            for (detail in details) {
                val encoded = JsonPrimitive(detail).toString()
                val data = globalEvent(
                    """"type":"session.turn.close","properties":{"sessionID":"ses_1","reason":"error","error":$encoded}""",
                )
                val result = KiloCliDataParser.parseChatEvent("session.turn.close", data) as ChatEventDto.TurnClose
                assertEquals(detail, result.error)
            }
        }

        @Test
        fun `parseChatEvent - session error`() {
            val data = globalEvent("""
                "type": "session.error",
                "properties": {
                    "sessionID": "ses_1",
                    "error": { "type": "provider_auth", "message": "Invalid key" }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.error", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.Error)
            assertEquals("ses_1", result.sessionID)
            assertEquals("provider_auth", result.error?.type)
            assertEquals("Invalid key", result.error?.message)
        }

        @Test
        fun `parseChatEvent - session error preserves API error details`() {
            val data = globalEvent("""
                "type": "session.error",
                "properties": {
                    "sessionID": "ses_1",
                    "error": {
                        "name": "APIError",
                        "message": "Unauthorized",
                        "data": {
                            "statusCode": 401,
                            "responseBody": "{\"error\":{\"code\":\"PAID_MODEL_AUTH_REQUIRED\"}}"
                        }
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.error", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.Error)
            assertEquals("ses_1", result.sessionID)
            assertEquals("APIError", result.error?.type)
            assertEquals("Unauthorized", result.error?.message)
            assertEquals(401, result.error?.statusCode)
            assertEquals("""{"error":{"code":"PAID_MODEL_AUTH_REQUIRED"}}""", result.error?.responseBody)
        }

        @Test
        fun `parseChatEvent - session error preserves nested named error details`() {
            val data = globalEvent("""
                "type": "session.error",
                "properties": {
                    "sessionID": "ses_1",
                    "error": {
                        "name": "UnknownError",
                        "data": {
                            "message": "Cannot find module '@kilocode/plugin' from '/workspace/.opencode/tool/github-triage.ts'",
                            "ref": "err_123"
                        }
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.error", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.Error)
            assertEquals("ses_1", result.sessionID)
            assertEquals("UnknownError", result.error?.type)
            assertEquals("Cannot find module '@kilocode/plugin' from '/workspace/.opencode/tool/github-triage.ts'", result.error?.message)
            assertEquals(listOf("message", "ref"), result.error?.dataKeys)
            assertEquals("err_123", result.error?.ref)
        }

        @Test
        fun `parseChatEvent - message removed`() {
            val data = globalEvent("""
                "type": "message.removed",
                "properties": { "sessionID": "ses_1", "messageID": "msg_1" }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.removed", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.MessageRemoved)
            assertEquals("ses_1", result.sessionID)
            assertEquals("msg_1", result.messageID)
        }

        @Test
        fun `parseChatEvent - message part removed`() {
            val data = globalEvent("""
                "type": "message.part.removed",
                "properties": { "sessionID": "ses_1", "messageID": "msg_1", "partID": "part_1" }
            """)

            val result = KiloCliDataParser.parseChatEvent("message.part.removed", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.PartRemoved)
            assertEquals("ses_1", result.sessionID)
            assertEquals("msg_1", result.messageID)
            assertEquals("part_1", result.partID)
        }

        // ---- session lifecycle events ----

        @Test
        fun `parseChatEvent - session idle`() {
            val data = globalEvent("""
                "type": "session.idle",
                "properties": { "sessionID": "ses_1" }
            """)
            val result = KiloCliDataParser.parseChatEvent("session.idle", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.SessionIdle)
            assertEquals("ses_1", result.sessionID)
        }

        @Test
        fun `parseChatEvent - session compacted`() {
            val data = globalEvent("""
                "type": "session.compacted",
                "properties": { "sessionID": "ses_1" }
            """)
            val result = KiloCliDataParser.parseChatEvent("session.compacted", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.SessionCompacted)
        }

        @Test
        fun `parseChatEvent - session queue changed`() {
            val data = globalEvent("""
                "type": "session.queue.changed",
                "properties": { "sessionID": "ses_1", "queued": ["msg2", "msg3"] }
            """)
            val result = KiloCliDataParser.parseChatEvent("session.queue.changed", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.SessionQueueChanged)
            assertEquals("ses_1", result.sessionID)
            assertEquals(listOf("msg2", "msg3"), result.queued)
        }

        @Test
        fun `parseChatEvent - session updated`() {
            val data = globalEvent("""
                "type": "session.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "info": {
                        "id": "ses_1",
                        "projectID": "proj_1",
                        "directory": "/tmp/project",
                        "title": "Updated title",
                        "version": "1",
                        "time": { "created": 1.0, "updated": 2.0 },
                        "summary": { "additions": 3, "deletions": 1, "files": 2 },
                        "revert": {
                            "messageID": "msg_rollback",
                            "partID": "prt_rollback",
                            "snapshot": "snap_rollback",
                            "diff": "diff --git a/src/A.kt b/src/A.kt\n--- a/src/A.kt\n+++ b/src/A.kt\n@@ -1 +1,2 @@\n-old\n+new\n+more\ndiff --git a/src/Old.kt b/src/Old.kt\ndeleted file mode 100644\n--- a/src/Old.kt\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone",
                            "workspace": "not-a-git-repo"
                        }
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.updated", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.SessionUpdated)
            assertEquals("ses_1", result.sessionID)
            assertEquals("Updated title", result.session.title)
            assertEquals(2, result.session.summary?.files)
            assertEquals("msg_rollback", result.session.revert?.messageID)
            assertEquals("prt_rollback", result.session.revert?.partID)
            assertEquals(2, result.session.revert?.diffs?.size)
            assertEquals("src/A.kt", result.session.revert?.diffs?.get(0)?.file)
            assertEquals(2, result.session.revert?.diffs?.get(0)?.additions)
            assertEquals(1, result.session.revert?.diffs?.get(0)?.deletions)
            assertEquals("modified", result.session.revert?.diffs?.get(0)?.status)
            assertEquals("src/Old.kt", result.session.revert?.diffs?.get(1)?.file)
            assertEquals("deleted", result.session.revert?.diffs?.get(1)?.status)
            assertEquals("not-a-git-repo", result.session.revert?.workspace)
        }

        @Test
        fun `parseChatEvent - session created`() {
            val data = globalEvent("""
                "type": "session.created",
                "properties": {
                    "sessionID": "ses_new",
                    "info": {
                        "id": "ses_new",
                        "projectID": "proj_1",
                        "directory": "/test",
                        "title": "Implementation",
                        "version": "1",
                        "time": { "created": 1.0, "updated": 2.0 }
                    }
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.created", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.SessionCreated)
            assertEquals("ses_new", result.sessionID)
            assertEquals("/test", result.info.directory)
        }

        @Test
        fun `parseChatEvent - session diff`() {
            val data = globalEvent("""
                "type": "session.diff",
                "properties": {
                    "sessionID": "ses_1",
                    "diff": [{"file": "src/A.kt", "additions": 3, "deletions": 1, "patch": "@@ ..."}]
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.diff", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.SessionDiffChanged)
            assertEquals(1, result.diff.size)
            assertEquals("src/A.kt", result.diff[0].file)
            assertEquals(3, result.diff[0].additions)
        }

        @Test
        fun `parseChatEvent - session diff clamps large counts`() {
            val data = globalEvent("""
                "type": "session.diff",
                "properties": {
                    "sessionID": "ses_1",
                    "diff": [{"file": "src/A.kt", "additions": 2147483648, "deletions": 9223372036854775807, "patch": "@@ ..."}]
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.diff", data) as ChatEventDto.SessionDiffChanged
            assertEquals(Int.MAX_VALUE, result.diff[0].additions)
            assertEquals(Int.MAX_VALUE, result.diff[0].deletions)
        }

        @Test
        fun `parseChatEvent - todo updated`() {
            val data = globalEvent("""
                "type": "todo.updated",
                "properties": {
                    "sessionID": "ses_1",
                    "todos": [
                        {"content": "Write tests", "status": "in_progress", "priority": "high", "changed": true},
                        {"content": "Review PR", "status": "pending", "priority": "medium"}
                    ]
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("todo.updated", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.TodoUpdated)
            assertEquals("ses_1", result.sessionID)
            assertEquals(2, result.todos.size)
            assertEquals("Write tests", result.todos[0].content)
            assertEquals("high", result.todos[0].priority)
            assertEquals(true, result.todos[0].changed)
            assertEquals(false, result.todos[1].changed)
        }

        // ---- session status events ----

        @Test
        fun `parseChatEvent - session status idle`() {
            val data = globalEvent("""
                "type": "session.status",
                "properties": { "sessionID": "ses_1", "status": {"type": "idle"} }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.status", data) as ChatEventDto.SessionStatusChanged
            assertEquals("idle", result.status.type)
            assertNull(result.status.attempt)
            assertNull(result.status.requestID)
        }

        @Test
        fun `parseChatEvent - session status retry with attempt and next`() {
            val data = globalEvent("""
                "type": "session.status",
                "properties": {
                    "sessionID": "ses_1",
                    "status": {"type": "retry", "message": "Retrying...", "attempt": 2, "next": 5000}
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.status", data) as ChatEventDto.SessionStatusChanged
            assertEquals("retry", result.status.type)
            assertEquals("Retrying...", result.status.message)
            assertEquals(2, result.status.attempt)
            assertEquals(5000L, result.status.next)
        }

        @Test
        fun `parseChatEvent - session status clamps large attempt`() {
            val data = globalEvent("""
                "type": "session.status",
                "properties": {
                    "sessionID": "ses_1",
                    "status": {"type": "retry", "message": "Retrying...", "attempt": 2147483648, "next": 9223372036854775807}
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.status", data) as ChatEventDto.SessionStatusChanged
            assertEquals(Int.MAX_VALUE, result.status.attempt)
            assertEquals(Long.MAX_VALUE, result.status.next)
        }

        @Test
        fun `parseChatEvent - session status offline with requestID`() {
            val data = globalEvent("""
                "type": "session.status",
                "properties": {
                    "sessionID": "ses_1",
                    "status": {"type": "offline", "message": "No network", "requestID": "req_abc"}
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("session.status", data) as ChatEventDto.SessionStatusChanged
            assertEquals("offline", result.status.type)
            assertEquals("No network", result.status.message)
            assertEquals("req_abc", result.status.requestID)
        }

        // ---- permission / question events ----

        @Test
        fun `parseChatEvent - permission asked`() {
            val data = globalEvent("""
                "type": "permission.asked",
                "properties": {
                    "id": "perm_1",
                    "sessionID": "ses_1",
                    "permission": "edit",
                    "patterns": ["*.kt"],
                    "always": [],
                    "metadata": {"file": "src/A.kt"},
                    "tool": {"messageID": "msg_1", "callID": "call_1"}
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("permission.asked", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.PermissionAsked)
            assertEquals("ses_1", result.sessionID)
            assertEquals("perm_1", result.request.id)
            assertEquals("edit", result.request.permission)
            assertEquals(listOf("*.kt"), result.request.patterns)
            assertEquals("src/A.kt", result.request.metadata["file"])
            assertEquals("msg_1", result.request.tool?.messageID)
        }

        @Test
        fun `parseChatEvent - permission replied`() {
            val data = globalEvent("""
                "type": "permission.replied",
                "properties": { "sessionID": "ses_1", "requestID": "perm_1" }
            """)

            val result = KiloCliDataParser.parseChatEvent("permission.replied", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.PermissionReplied)
            assertEquals("ses_1", result.sessionID)
            assertEquals("perm_1", result.requestID)
        }

        @Test
        fun `parseChatEvent - question asked`() {
            val data = globalEvent("""
                "type": "question.asked",
                "properties": {
                    "id": "q_1",
                    "sessionID": "ses_1",
                    "questions": [{"question": "Pick one", "header": "Choice", "options": [{"label": "A", "description": "Option A"}]}],
                    "tool": null
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("question.asked", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.QuestionAsked)
            assertEquals("ses_1", result.sessionID)
            assertEquals("q_1", result.request.id)
            assertEquals(1, result.request.questions.size)
            assertEquals("Pick one", result.request.questions[0].question)
            assertEquals("A", result.request.questions[0].options[0].label)
        }

        @Test
        fun `parseChatEvent - plan follow-up question preserves fields`() {
            val data = globalEvent("""
                "type": "question.asked",
                "properties": {
                    "id": "q_plan",
                    "sessionID": "ses_1",
                    "blocking": true,
                    "questions": [{
                        "question": "Ready to implement?",
                        "questionKey": "plan.followup.question",
                        "header": "Implement",
                        "headerKey": "plan.followup.header",
                        "multiple": false,
                        "custom": true,
                        "options": [{
                            "label": "Continue here",
                            "labelKey": "plan.followup.answer.continue",
                            "description": "Implement the plan in this session",
                            "descriptionKey": "plan.followup.answer.continue.description",
                            "mode": "code"
                        }]
                    }],
                    "tool": null
                }
            """)

            val result = KiloCliDataParser.parseChatEvent("question.asked", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.QuestionAsked)
            assertEquals(true, result.request.blocking)
            val item = result.request.questions.single()
            assertEquals("plan.followup.question", item.questionKey)
            assertEquals("plan.followup.header", item.headerKey)
            assertEquals(false, item.multiple)
            assertEquals(true, item.custom)
            val opt = item.options.single()
            assertEquals("plan.followup.answer.continue", opt.labelKey)
            assertEquals("plan.followup.answer.continue.description", opt.descriptionKey)
            assertEquals("code", opt.mode)
        }

        @Test
        fun `parseChatEvent - question replied`() {
            val data = globalEvent("""
                "type": "question.replied",
                "properties": { "sessionID": "ses_1", "requestID": "q_1" }
            """)

            val result = KiloCliDataParser.parseChatEvent("question.replied", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.QuestionReplied)
            assertEquals("q_1", result.requestID)
        }

        @Test
        fun `parseChatEvent - question rejected`() {
            val data = globalEvent("""
                "type": "question.rejected",
                "properties": { "sessionID": "ses_1", "requestID": "q_1" }
            """)

            val result = KiloCliDataParser.parseChatEvent("question.rejected", data)
            assertNotNull(result)
            assertTrue(result is ChatEventDto.QuestionRejected)
            assertEquals("q_1", result.requestID)
        }

        // ---- error cases ----

        @Test
        fun `parseChatEvent - unknown type returns null`() {
            val data = globalEvent("""
                "type": "some.unknown.event",
                "properties": { "sessionID": "ses_1" }
            """)
            assertNull(KiloCliDataParser.parseChatEvent("some.unknown.event", data))
        }

        @Test
        fun `parseChatEvent - malformed JSON returns null`() {
            assertNull(KiloCliDataParser.parseChatEvent("message.updated", "not json"))
        }

        @Test
        fun `parseChatEvent - missing properties returns null`() {
            assertNull(KiloCliDataParser.parseChatEvent("message.updated", """{"payload":{"type":"x"}}"""))
        }

        @Test
        fun `parseChatEvent - missing sessionID returns null`() {
            val data = globalEvent("""
                "type": "message.updated",
                "properties": { "info": { "id": "msg_1", "role": "user", "time": {} } }
            """)
            assertNull(KiloCliDataParser.parseChatEvent("message.updated", data))
        }

        // ---- parseSessionStatus ----

        @Test
        fun `parseSessionStatus - valid status event`() {
            val data = """{"sessionID":"ses_abc","status":{"type":"busy","message":"Running..."}}"""
            val result = KiloCliDataParser.parseSessionStatus(data)
            assertNotNull(result)
            assertEquals("ses_abc", result.first)
            assertEquals("busy", result.second.type)
            assertEquals("Running...", result.second.message)
        }

        @Test
        fun `parseSessionStatus - missing sessionID returns null`() {
            val data = """{"status":{"type":"idle"}}"""
            assertNull(KiloCliDataParser.parseSessionStatus(data))
        }

        @Test
        fun `parseSessionStatus - missing status defaults to idle`() {
            val data = """{"sessionID":"ses_xyz"}"""
            val result = KiloCliDataParser.parseSessionStatus(data)
            assertNotNull(result)
            assertEquals("idle", result.second.type)
            assertNull(result.second.message)
        }

        @Test
        fun `parseSessionStatus - retry preserves attempt and next`() {
            val data = globalEvent("""
                "type": "session.status",
                "properties": {
                    "sessionID": "ses_retry",
                    "status": {"type": "retry", "message": "Rate limited", "attempt": 3, "next": 10000}
                }
            """)
            val result = KiloCliDataParser.parseSessionStatus(data)
            assertNotNull(result)
            assertEquals("ses_retry", result.first)
            assertEquals("retry", result.second.type)
            assertEquals(3, result.second.attempt)
            assertEquals(10000L, result.second.next)
        }

        @Test
        fun `parseSessionStatus - offline preserves requestID`() {
            val data = globalEvent("""
                "type": "session.status",
                "properties": {
                    "sessionID": "ses_off",
                    "status": {"type": "offline", "message": "Offline", "requestID": "req_xyz"}
                }
            """)
            val result = KiloCliDataParser.parseSessionStatus(data)
            assertNotNull(result)
            assertEquals("req_xyz", result.second.requestID)
        }

        // ---- parseSessionChange ----

        @Test
        fun `parseSessionChange - created carries the session directory`() {
            val data = sessionLifecycle("session.created", "ses_new", "/repo/.kilo/worktrees/feature", "Fix the bug")
            val result = KiloCliDataParser.parseSessionChange("session.created", data)
            assertNotNull(result)
            assertEquals("ses_new", result.id)
            assertEquals("/repo/.kilo/worktrees/feature", result.directory)
            assertEquals(SessionChangeKindDto.CREATED, result.kind)
        }

        @Test
        fun `parseSessionChange - carries the parent session id`() {
            val data = globalEvent("""
                "type": "session.created",
                "properties": {
                    "info": {
                        "id": "ses_child",
                        "directory": "/repo",
                        "parentID": "ses_root"
                    }
                }
            """)

            assertEquals("ses_root", KiloCliDataParser.parseSessionChange("session.created", data)?.parentID)
        }

        @Test
        fun `parseSessionChange - updated and deleted map to their kinds`() {
            val updated = KiloCliDataParser.parseSessionChange(
                "session.updated",
                sessionLifecycle("session.updated", "ses_1", "/repo", "Renamed"),
            )
            val deleted = KiloCliDataParser.parseSessionChange(
                "session.deleted",
                sessionLifecycle("session.deleted", "ses_1", "/repo", "Renamed"),
            )
            assertEquals(SessionChangeKindDto.UPDATED, updated?.kind)
            assertEquals(SessionChangeKindDto.DELETED, deleted?.kind)
        }

        @Test
        fun `parseSessionChange - falls back to the info id when sessionID is absent`() {
            val data = globalEvent("""
                "type": "session.created",
                "properties": {
                    "info": { "id": "ses_from_info", "directory": "/repo", "title": "T" }
                }
            """)
            assertEquals("ses_from_info", KiloCliDataParser.parseSessionChange("session.created", data)?.id)
        }

        @Test
        fun `parseSessionChange - ignores unrelated types and unusable payloads`() {
            // Wrong event type.
            assertNull(
                KiloCliDataParser.parseSessionChange(
                    "session.status",
                    sessionLifecycle("session.status", "ses_1", "/repo", "T"),
                ),
            )
            // No directory to scope on.
            assertNull(
                KiloCliDataParser.parseSessionChange(
                    "session.created",
                    globalEvent("""
                        "type": "session.created",
                        "properties": { "info": { "id": "ses_1", "title": "T" } }
                    """),
                ),
            )
            // No info at all.
            assertNull(
                KiloCliDataParser.parseSessionChange(
                    "session.created",
                    globalEvent("""
                        "type": "session.created",
                        "properties": { "sessionID": "ses_1" }
                    """),
                ),
            )
            // Malformed JSON.
            assertNull(KiloCliDataParser.parseSessionChange("session.created", "not json"))
        }

        // ---- parsePermissionRequests / parseQuestionRequests ----

        @Test
        fun `parsePermissionRequests - parses list`() {
            val raw = """[
                {"id": "p1", "sessionID": "s1", "permission": "edit", "patterns": ["*.kt"], "always": [], "metadata": {}}
            ]"""
            val result = KiloCliDataParser.parsePermissionRequests(raw)
            assertEquals(1, result.size)
            assertEquals("p1", result[0].id)
            assertEquals("edit", result[0].permission)
        }

        @Test
        fun `parsePermissionRequests - empty list`() {
            assertEquals(emptyList(), KiloCliDataParser.parsePermissionRequests("[]"))
        }

        @Test
        fun `parseQuestionRequests - parses list`() {
            val raw = """[
                {"id": "q1", "sessionID": "s1", "blocking": true, "questions": [{"question": "pick", "questionKey": "q.key", "header": "h", "headerKey": "h.key", "multiple": true, "custom": false, "options": [{"label": "A", "description": "B", "mode": "code"}]}]}
            ]"""
            val result = KiloCliDataParser.parseQuestionRequests(raw)
            assertEquals(1, result.size)
            assertEquals("q1", result[0].id)
            assertEquals(true, result[0].blocking)
            assertEquals("q.key", result[0].questions[0].questionKey)
            assertEquals(true, result[0].questions[0].multiple)
            assertEquals(false, result[0].questions[0].custom)
            assertEquals("code", result[0].questions[0].options[0].mode)
        }
    }

    // ================================================================
    // Group 2 — HTTP response parsing
    // ================================================================

    @Nested
    inner class HttpResponses {

        // ---- parseConfig ----

        @Test
        fun `parseConfig - local mcp server`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{"mcp":{"sample":{"type":"local","command":["node","s.js"],"environment":{"TOKEN":"x"},"enabled":false,"timeout":12000}}}"""
            )
            val mcp = cfg.mcp["sample"]

            assertEquals("local", mcp?.type)
            assertEquals(listOf("node", "s.js"), mcp?.command)
            assertEquals(mapOf("TOKEN" to "x"), mcp?.environment)
            assertEquals(false, mcp?.enabled)
            assertEquals(12000L, mcp?.timeout)
        }

        @Test
        fun `parseConfig - remote mcp server`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{"mcp":{"remote":{"type":"remote","url":"https://mcp.example.test","headers":{"Authorization":"Bearer t"},"enabled":true,"timeout":5000}}}"""
            )
            val mcp = cfg.mcp["remote"]

            assertEquals("remote", mcp?.type)
            assertEquals("https://mcp.example.test", mcp?.url)
            assertEquals(mapOf("Authorization" to "Bearer t"), mcp?.headers)
            assertEquals(true, mcp?.enabled)
            assertEquals(5000L, mcp?.timeout)
        }

        @Test
        fun `parseConfig - mcp env alias`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{"mcp":{"sample":{"type":"local","command":["node"],"env":{"TOKEN":"x"}}}}"""
            )

            assertEquals(mapOf("TOKEN" to "x"), cfg.mcp["sample"]?.environment)
        }

        @Test
        fun `parseConfig - disabled mcp form remains present`() {
            val cfg = KiloCliDataParser.parseConfig("""{"mcp":{"sample":{"enabled":false}}}""")
            val mcp = cfg.mcp["sample"]

            assertNotNull(mcp)
            assertNull(mcp.type)
            assertEquals(false, mcp.enabled)
        }

        @Test
        fun `parseConfig - multiple mcp server shapes`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{"mcp":{"local":{"type":"local","command":["node","s.js"]},"remote":{"type":"remote","url":"https://mcp.example.test"},"off":{"enabled":false}}}"""
            )

            assertEquals(setOf("local", "remote", "off"), cfg.mcp.keys)
            assertEquals(listOf("node", "s.js"), cfg.mcp["local"]?.command)
            assertEquals("https://mcp.example.test", cfg.mcp["remote"]?.url)
            assertEquals(false, cfg.mcp["off"]?.enabled)
        }

        @Test
        fun `parseConfig - mcp oauth absent`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{"mcp":{"remote":{"type":"remote","url":"https://mcp.example.test"}}}"""
            )

            assertNull(cfg.mcp["remote"]?.oauth)
        }

        @Test
        fun `parseConfig - mcp oauth disabled`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{"mcp":{"remote":{"type":"remote","url":"https://mcp.example.test","oauth":false}}}"""
            )
            val oauth = cfg.mcp["remote"]?.oauth

            assertNotNull(oauth)
            assertEquals(false, oauth.enabled)
            assertNull(oauth.clientId)
        }

        @Test
        fun `parseConfig - mcp oauth custom client object`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{"mcp":{"remote":{"type":"remote","url":"https://mcp.example.test","oauth":{"clientId":"abc","clientSecret":"shh","scope":"read","callbackPort":19999,"redirectUri":"http://127.0.0.1:19999/cb"}}}}"""
            )
            val oauth = cfg.mcp["remote"]?.oauth

            assertNotNull(oauth)
            assertEquals(true, oauth.enabled)
            assertEquals("abc", oauth.clientId)
            assertEquals("shh", oauth.clientSecret)
            assertEquals("read", oauth.scope)
            assertEquals(19999, oauth.callbackPort)
            assertEquals("http://127.0.0.1:19999/cb", oauth.redirectUri)
        }

        @Test
        fun `parseConfig - scalars instructions and skills`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{
                    "model":"openai/gpt",
                    "small_model":"openai/small",
                    "subagent_model":"anthropic/claude",
                    "subagent_variant":"high",
                    "default_agent":"build",
                    "instructions":["one","two"],
                    "skills":{"paths":[".kilo/skills"],"urls":["https://example.test/skill.md"]}
                }"""
            )

            assertEquals("openai/gpt", cfg.model)
            assertEquals("openai/small", cfg.smallModel)
            assertEquals("anthropic/claude", cfg.subagentModel)
            assertEquals("high", cfg.subagentVariant)
            assertEquals("build", cfg.defaultAgent)
            assertEquals(listOf("one", "two"), cfg.instructions)
            assertEquals(listOf(".kilo/skills"), cfg.skills?.paths)
            assertEquals(listOf("https://example.test/skill.md"), cfg.skills?.urls)
        }

        @Test
        fun `parseConfig - context settings`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{
                    "watcher":{"ignore":["**/dist/**","tmp/**"]},
                    "compaction":{"auto":true,"threshold_percent":75.5,"prune":false}
                }"""
            )

            assertEquals(listOf("**/dist/**", "tmp/**"), cfg.watcher?.ignore)
            assertEquals(true, cfg.compaction?.auto)
            assertEquals(75.5, cfg.compaction?.threshold_percent)
            assertEquals(false, cfg.compaction?.prune)
        }

        @Test
        fun `parseConfig - malformed compaction fields do not discard config`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{
                    "model":"openai/gpt",
                    "watcher":{"ignore":["tmp/**"]},
                    "compaction":{"auto":{},"threshold_percent":[],"prune":false}
                }"""
            )

            assertEquals("openai/gpt", cfg.model)
            assertEquals(listOf("tmp/**"), cfg.watcher?.ignore)
            assertNull(cfg.compaction?.auto)
            assertNull(cfg.compaction?.threshold_percent)
            assertEquals(false, cfg.compaction?.prune)
        }

        @Test
        fun `parseConfig - shared_agent_board true`() {
            val cfg = KiloCliDataParser.parseConfig("""{"shared_agent_board":true}""")
            assertEquals(true, cfg.shared_agent_board)
        }

        @Test
        fun `parseConfig - shared_agent_board false`() {
            val cfg = KiloCliDataParser.parseConfig("""{"shared_agent_board":false}""")
            assertEquals(false, cfg.shared_agent_board)
        }

        @Test
        fun `parseConfig - shared_agent_board missing stays null so the default applies`() {
            val cfg = KiloCliDataParser.parseConfig("""{"model":"openai/gpt"}""")
            assertNull(cfg.shared_agent_board)
        }

        @Test
        fun `parseConfig - retired experimental shared_agent_board is ignored`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{"model":"openai/gpt","experimental":{"shared_agent_board":false}}"""
            )
            assertEquals("openai/gpt", cfg.model)
            assertNull(cfg.shared_agent_board)
        }

        @Test
        fun `parseConfig - malformed shared_agent_board does not discard config`() {
            val cfg = KiloCliDataParser.parseConfig("""{"model":"openai/gpt","shared_agent_board":{}}""")
            assertEquals("openai/gpt", cfg.model)
            assertNull(cfg.shared_agent_board)
        }

        @Test
        fun `parseConfig - snapshot values preserve default resolution`() {
            assertEquals(true, KiloCliDataParser.parseConfig("""{"snapshot":true}""").snapshot)
            assertEquals(false, KiloCliDataParser.parseConfig("""{"snapshot":false}""").snapshot)
            assertNull(KiloCliDataParser.parseConfig("""{"model":"openai/gpt"}""").snapshot)
        }

        @Test
        fun `parseConfig - malformed snapshot does not discard config`() {
            val cfg = KiloCliDataParser.parseConfig("""{"model":"openai/gpt","snapshot":{}}""")

            assertEquals("openai/gpt", cfg.model)
            assertNull(cfg.snapshot)
        }

        @Test
        fun `parseConfig - retention reads valid values and normalizes invalid days`() {
            val enabled = KiloCliDataParser.parseConfig(
                """{"retention":{"enabled":true,"maxAgeDays":45}}""",
            ).retention
            val invalid = KiloCliDataParser.parseConfig(
                """{"retention":{"enabled":false,"maxAgeDays":0}}""",
            ).retention

            assertEquals(true, enabled?.enabled)
            assertEquals(45, enabled?.maxAgeDays)
            assertEquals(false, invalid?.enabled)
            assertNull(invalid?.maxAgeDays)
        }

        @Test
        fun `parseConfig - malformed retention days do not discard other config`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{"model":"openai/gpt","retention":{"enabled":true,"maxAgeDays":{}}}""",
            )

            assertEquals("openai/gpt", cfg.model)
            assertEquals(true, cfg.retention?.enabled)
            assertNull(cfg.retention?.maxAgeDays)
        }

        @Test
        fun `parseConfig - agent overrides and permissions`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{"agent":{"build":{"model":"x","variant":"high","prompt":"p","description":"d","mode":"subagent","hidden":"true","disable":false,"temperature":0.2,"top_p":0.8,"steps":12,"permission":{"edit":"ask","bash":{"git *":"allow"},"webfetch":null}}}}"""
            )
            val agent = cfg.agent["build"]
            val edit = agent?.permission?.get("edit")
            val bash = agent?.permission?.get("bash")
            val webfetch = agent?.permission?.get("webfetch")

            assertEquals("x", agent?.model)
            assertEquals("high", agent?.variant)
            assertEquals("p", agent?.prompt)
            assertEquals("d", agent?.description)
            assertEquals("subagent", agent?.mode)
            assertEquals(true, agent?.hidden)
            assertEquals(false, agent?.disable)
            assertEquals(0.2, agent?.temperature)
            assertEquals(0.8, agent?.top_p)
            assertEquals(12L, agent?.steps)
            assertIs<PermissionRuleDto.Level>(edit)
            assertEquals("ask", edit.value)
            assertIs<PermissionRuleDto.Patterns>(bash)
            assertEquals(mapOf("git *" to "allow"), bash.map)
            assertIs<PermissionRuleDto.Level>(webfetch)
            assertNull(webfetch.value)
        }

        @Test
        fun `parseConfig - top-level permission map`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{"permission":{"bash":"ask","read":{"*":"allow","*.env":"deny"},"webfetch":null}}"""
            )
            val bash = cfg.permission?.get("bash")
            val read = cfg.permission?.get("read")
            val webfetch = cfg.permission?.get("webfetch")

            assertIs<PermissionRuleDto.Level>(bash)
            assertEquals("ask", bash.value)
            assertIs<PermissionRuleDto.Patterns>(read)
            assertEquals(mapOf("*" to "allow", "*.env" to "deny"), read.map)
            assertIs<PermissionRuleDto.Level>(webfetch)
            assertNull(webfetch.value)
        }

        @Test
        fun `parseConfig - empty and missing blocks`() {
            val cfg = KiloCliDataParser.parseConfig("{}")

            assertNull(cfg.model)
            assertTrue(cfg.mcp.isEmpty())
            assertTrue(cfg.agent.isEmpty())
            assertNull(cfg.skills)
        }

        @Test
        fun `parseConfig - malformed body returns empty config`() {
            assertEquals(ConfigDto(), KiloCliDataParser.parseConfig("not json"))
            assertEquals(ConfigDto(), KiloCliDataParser.parseConfig("[]"))
        }

        @Test
        fun `parseConfig - realistic mcp payload is non-empty`() {
            val cfg = KiloCliDataParser.parseConfig(
                """{
                    "model":"test/model",
                    "mcp":{
                        "sample":{
                            "type":"local",
                            "command":["node",".kilo/mcp/sample-server.js"],
                            "environment":{"TOKEN":"x"},
                            "enabled":true,
                            "timeout":12000
                        }
                    }
                }"""
            )

            assertEquals(1, cfg.mcp.size)
            assertEquals("local", cfg.mcp["sample"]?.type)
        }

        // ---- parseSession ----

        @Test
        fun `parseSession - full session response`() {
            val raw = """{
                "id": "ses_abc",
                "projectID": "proj_1",
                "directory": "/tmp/project",
                "parentID": null,
                "title": "Test session",
                "version": "1",
                "time": { "created": 1000.0, "updated": 2000.0 },
                "summary": { "additions": 10, "deletions": 5, "files": 3 }
            }"""

            val result = KiloCliDataParser.parseSession(raw)
            assertEquals("ses_abc", result.id)
            assertEquals("proj_1", result.projectID)
            assertEquals("/tmp/project", result.directory)
            assertNull(result.parentID)
            assertEquals("Test session", result.title)
            assertEquals(1000.0, result.time.created)
            assertEquals(2000.0, result.time.updated)
            assertNotNull(result.summary)
            assertEquals(10, result.summary?.additions)
            assertEquals(5, result.summary?.deletions)
            assertEquals(3, result.summary?.files)
        }

        @Test
        fun `parseSession - minimal session response`() {
            val raw = """{
                "id": "ses_min",
                "projectID": "proj_2",
                "directory": "/tmp",
                "title": "",
                "version": "0",
                "time": { "created": 0.0, "updated": 0.0 }
            }"""

            val result = KiloCliDataParser.parseSession(raw)
            assertEquals("ses_min", result.id)
            assertNull(result.summary)
            assertNull(result.share)
        }

        @Test
        fun `parseSession - reads the share url`() {
            val raw = """{
                "id": "ses_shared",
                "projectID": "proj_1",
                "directory": "/tmp",
                "title": "Shared",
                "version": "1",
                "time": { "created": 0.0, "updated": 0.0 },
                "share": { "url": "https://app.kilo.ai/s/tok" }
            }"""

            assertEquals("https://app.kilo.ai/s/tok", KiloCliDataParser.parseSession(raw).share?.url)
        }

        // ---- parseSessionVisibility ----

        @Test
        fun `parseSessionVisibility - reads each scoped decision`() {
            val visible = KiloCliDataParser.parseSessionVisibility(
                Json.parseToJsonElement("""{"status":"visible","expiresAt":1700000000000}"""),
            )
            assertEquals(SessionVisibilityStatusDto.VISIBLE, visible.status)
            assertEquals(1700000000000L, visible.expiresAt)

            val unrestricted = KiloCliDataParser.parseSessionVisibility(Json.parseToJsonElement("""{"status":"visible"}"""))
            assertEquals(SessionVisibilityStatusDto.VISIBLE, unrestricted.status)
            assertNull(unrestricted.expiresAt)

            val restricted = KiloCliDataParser.parseSessionVisibility(Json.parseToJsonElement("""{"status":"restricted"}"""))
            assertEquals(SessionVisibilityStatusDto.RESTRICTED, restricted.status)

            val unavailable = KiloCliDataParser.parseSessionVisibility(
                Json.parseToJsonElement("""{"status":"unavailable"}"""),
            )
            assertEquals(SessionVisibilityStatusDto.UNAVAILABLE, unavailable.status)
        }

        @Test
        fun `parseSessionVisibility - malformed decisions stay unavailable`() {
            val malformed = listOf(
                "{}",
                """{"status":"visible","expiresAt":"soon"}""",
                """{"status":"visible","expiresAt":null}""",
                """{"status":"visible","expiresAt":"1700000000000"}""",
                """{"status":"visible","expiresAt":-1}""",
                """{"status":{}}""",
                """{"status":["visible"]}""",
                """{"status":"other"}""",
                "null",
            )
            for (raw in malformed) {
                val result = KiloCliDataParser.parseSessionVisibility(Json.parseToJsonElement(raw))
                assertEquals(SessionVisibilityStatusDto.UNAVAILABLE, result.status, raw)
                assertNull(result.expiresAt, raw)
            }
        }

        // ---- parseSessionBoard ----

        @Test
        fun `parseSessionBoard - full board response`() {
            val raw = """{
                "ownerSessionID": "ses_root",
                "revision": 3,
                "hasMore": true,
                "cursor": "m2",
                "messages": [
                    { "id": "m1", "timestamp": 1000, "from": "main", "to": "ALL", "type": "INFO", "body": "first" },
                    { "id": "m2", "timestamp": 2000, "from": "ses_a", "to": "main", "fromLabel": "Explorer", "toLabel": "Main", "type": "RESULT", "body": "second", "reply_to": "m1" }
                ]
            }"""

            val result = KiloCliDataParser.parseSessionBoard(raw)
            assertEquals("ses_root", result.ownerSessionID)
            assertEquals(3, result.revision)
            assertTrue(result.hasMore)
            assertEquals("m2", result.cursor)
            assertEquals(2, result.messages.size)
            assertEquals("m1", result.messages[0].id)
            assertEquals(1000L, result.messages[0].timestamp)
            assertNull(result.messages[0].fromLabel)
            assertEquals("Explorer", result.messages[1].fromLabel)
            assertEquals("Main", result.messages[1].toLabel)
            assertEquals("m1", result.messages[1].reply_to)
        }

        @Test
        fun `parseSessionBoard - empty board`() {
            val raw = """{"ownerSessionID":"ses_root","revision":0,"hasMore":false,"messages":[]}"""

            val result = KiloCliDataParser.parseSessionBoard(raw)
            assertEquals(emptyList(), result.messages)
            assertNull(result.cursor)
            assertFalse(result.hasMore)
        }

        @Test
        fun `parseSessionBoard - drops a message row missing required fields`() {
            val raw = """{"ownerSessionID":"ses_root","revision":1,"hasMore":false,"messages":[""" +
                """{"id":"m1","from":"main","to":"ALL","type":"INFO","body":"ok"},""" +
                """{"id":"m2","to":"ALL","type":"INFO","body":"missing from"}""" +
                """]}"""

            val result = KiloCliDataParser.parseSessionBoard(raw)
            assertEquals(1, result.messages.size)
            assertEquals("m1", result.messages.single().id)
        }

        // ---- buildResetSessionBoardJson ----

        @Test
        fun `buildResetSessionBoardJson - encodes the revision`() {
            assertEquals("""{"revision":3}""", KiloCliDataParser.buildResetSessionBoardJson(3))
        }

        @Test
        fun `parseSession - ignores a blank or absent share url`() {
            fun session(share: String) = """{
                "id": "ses_x",
                "projectID": "proj_1",
                "directory": "/tmp",
                "title": "T",
                "version": "1",
                "time": { "created": 0.0, "updated": 0.0 }
                $share
            }"""

            assertNull(KiloCliDataParser.parseSession(session(""", "share": { "url": "" }""")).share)
            assertNull(KiloCliDataParser.parseSession(session(""", "share": {}""")).share)
        }

        // ---- parseMessages ----

        @Test
        fun `parseMessages - empty array`() {
            assertEquals(emptyList(), KiloCliDataParser.parseMessages("[]"))
        }

        @Test
        fun `parseMessages - user and assistant messages`() {
            val raw = """[
                {
                    "info": {
                        "id": "m1", "sessionID": "s1", "role": "user", "time": { "created": 1.0 },
                        "summary": { "diffs": [{"file": "src/A.kt", "additions": 2, "deletions": 1, "patch": "@@ patch"}] }
                    },
                    "parts": [{ "id": "p1", "sessionID": "s1", "messageID": "m1", "type": "text", "text": "Hello" }]
                },
                {
                    "info": { "id": "m2", "sessionID": "s1", "role": "assistant", "time": { "created": 2.0 }, "summary": true },
                    "parts": [{ "id": "p2", "sessionID": "s1", "messageID": "m2", "type": "text", "text": "Hi there" }]
                }
            ]"""

            val result = KiloCliDataParser.parseMessages(raw)
            assertEquals(2, result.size)
            assertEquals("user", result[0].info.role)
            assertEquals("src/A.kt", result[0].info.summary?.diffs?.single()?.file)
            assertEquals("@@ patch", result[0].info.summary?.diffs?.single()?.patch)
            assertEquals("Hello", result[0].parts[0].text)
            assertEquals("assistant", result[1].info.role)
            assertNull(result[1].info.summary)
            assertEquals("Hi there", result[1].parts[0].text)
        }

        @Test
        fun `parseMessages - preserves nested user and flat assistant model pairs`() {
            val raw = """[
                {
                    "info": {
                        "id": "m1", "sessionID": "s1", "role": "user", "time": { "created": 1.0 },
                        "agent": "code", "model": { "providerID": "openai", "modelID": "gpt-5", "variant": "high" }
                    },
                    "parts": []
                },
                {
                    "info": {
                        "id": "m2", "sessionID": "s1", "role": "assistant", "time": { "created": 2.0 },
                        "agent": "code", "providerID": "kilo", "modelID": "openai/gpt-5"
                    },
                    "parts": []
                }
            ]"""

            val (user, assistant) = KiloCliDataParser.parseMessages(raw).map { it.info }

            assertEquals("openai", user.providerID)
            assertEquals("gpt-5", user.modelID)
            assertEquals("kilo", assistant.providerID)
            assertEquals("openai/gpt-5", assistant.modelID)
        }

        @Test
        fun `parseMessages - falls back to the flat user model when the nested pair is incomplete`() {
            val raw = """[{
                "info": {
                    "id": "m1", "sessionID": "s1", "role": "user", "time": { "created": 1.0 },
                    "providerID": "openai", "modelID": "gpt-5", "model": { "providerID": "kilo" }
                },
                "parts": []
            }]"""

            val info = KiloCliDataParser.parseMessages(raw).single().info
            assertEquals("openai", info.providerID)
            assertEquals("gpt-5", info.modelID)
        }

        @Test
        fun `parseMessages - sanitizes user text read payloads only`() {
            val raw = """[
                {
                    "info": { "id": "m1", "sessionID": "s1", "role": "user", "time": { "created": 1.0 } },
                    "parts": [
                        { "id": "p1", "sessionID": "s1", "messageID": "m1", "type": "text", "text": "before\nCalled the Read tool with the following input: {\"filePath\":\"/tmp/user.kt\"}\nafter" },
                        { "id": "f1", "sessionID": "s1", "messageID": "m1", "type": "file", "filename": "a.png", "url": "file:///tmp/a.png" },
                        { "id": "t1", "sessionID": "s1", "messageID": "m1", "type": "tool", "tool": "read", "state": { "input": { "filePath": "/tmp/tool.kt" } } }
                    ]
                },
                {
                    "info": { "id": "m2", "sessionID": "s1", "role": "assistant", "time": { "created": 2.0 } },
                    "parts": [{ "id": "p2", "sessionID": "s1", "messageID": "m2", "type": "text", "text": "Called the Read tool with the following input: {\"filePath\":\"/tmp/assistant.kt\"}" }]
                }
            ]"""

            val result = KiloCliDataParser.parseMessages(raw)

            assertEquals("before\nafter", result[0].parts[0].text)
            assertEquals("a.png", result[0].parts[1].filename)
            assertEquals("/tmp/tool.kt", result[0].parts[2].input["filePath"])
            assertEquals(
                "Called the Read tool with the following input: {\"filePath\":\"/tmp/assistant.kt\"}",
                result[1].parts[0].text,
            )
        }

        @Test
        fun `parseMessages - preserves synthetic and source metadata`() {
            val raw = """[
                {
                    "info": { "id": "m1", "sessionID": "s1", "role": "user", "time": { "created": 1.0 } },
                    "parts": [
                        { "id": "p1", "sessionID": "s1", "messageID": "m1", "type": "text", "text": "hidden", "synthetic": true },
                        { "id": "f1", "sessionID": "s1", "messageID": "m1", "type": "file", "mime": "text/plain", "url": "file:///tmp/a.kt", "source": { "type": "file", "path": "src/a.kt", "text": { "value": "@src/a.kt", "start": 0, "end": 9 } } }
                    ]
                }
            ]"""

            val result = KiloCliDataParser.parseMessages(raw).single()

            assertEquals(true, result.parts[0].synthetic)
            assertEquals("src/a.kt", result.parts[1].source?.path)
            assertEquals("@src/a.kt", result.parts[1].source?.text?.value)
        }

        @Test
        fun `parseMessages - reads injected prompt title from text metadata`() {
            val raw = """[
                {
                    "info": { "id": "m1", "sessionID": "s1", "role": "user", "time": { "created": 1.0 } },
                    "parts": [
                        { "id": "p1", "sessionID": "s1", "messageID": "m1", "type": "text", "text": "Update the branch", "metadata": { "kilo": { "injected": { "title": "Update from main" } } } }
                    ]
                }
            ]"""

            val result = KiloCliDataParser.parseMessages(raw).single()

            assertEquals("Update from main", result.parts[0].injectedTitle)
        }

        @Test
        fun `parseMessages - message with tool parts`() {
            val raw = """[{
                "info": { "id": "m1", "sessionID": "s1", "role": "assistant", "time": { "created": 1.0 } },
                "parts": [{
                    "id": "p1",
                    "sessionID": "s1",
                    "messageID": "m1",
                    "type": "tool",
                    "tool": "read_file",
                    "state": { "status": "completed", "title": "Read file.txt" }
                }]
            }]"""

            val result = KiloCliDataParser.parseMessages(raw)
            assertEquals(1, result.size)
            val part = result[0].parts[0]
            assertEquals("tool", part.type)
            assertEquals("read_file", part.tool)
            assertEquals("completed", part.state)
            assertEquals("Read file.txt", part.title)
        }

        @Test
        fun `parseMessages - step finish part with tokens`() {
            val raw = """[{
                "info": { "id": "m1", "sessionID": "s1", "role": "assistant", "time": { "created": 1.0 } },
                "parts": [{
                    "id": "p1",
                    "sessionID": "s1",
                    "messageID": "m1",
                    "type": "step-finish",
                    "reason": "stop",
                    "cost": 0.005,
                    "tokens": { "input": 100, "output": 50, "reasoning": 10, "cache": { "read": 20, "write": 5 } }
                }]
            }]"""

            val part = KiloCliDataParser.parseMessages(raw)[0].parts[0]
            assertEquals("step-finish", part.type)
            assertEquals("stop", part.reason)
            assertEquals(0.005, part.cost)
            assertEquals(100L, part.tokens?.input)
            assertEquals(50L, part.tokens?.output)
            assertEquals(10L, part.tokens?.reasoning)
            assertEquals(20L, part.tokens?.cacheRead)
            assertEquals(5L, part.tokens?.cacheWrite)
        }

        @Test
        fun `parseMessages - message with tokens`() {
            val raw = """[{
                "info": {
                    "id": "m1", "sessionID": "s1", "role": "assistant",
                    "time": { "created": 1.0, "completed": 2.0 },
                    "finish": "unknown",
                    "tokens": { "input": 100, "output": 50, "reasoning": 10, "cache": { "read": 20, "write": 5 } },
                    "cost": 0.005
                },
                "parts": []
            }]"""

            val result = KiloCliDataParser.parseMessages(raw)
            val info = result[0].info
            assertNotNull(info.tokens)
            assertEquals(100L, info.tokens?.input)
            assertEquals(50L, info.tokens?.output)
            assertEquals(10L, info.tokens?.reasoning)
            assertEquals(20L, info.tokens?.cacheRead)
            assertEquals(5L, info.tokens?.cacheWrite)
            assertEquals("unknown", info.finish)
            assertEquals(0.005, info.cost)
            assertEquals(2.0, info.time.completed)
        }

        @Test
        fun `parseMessages - malformed JSON returns empty`() {
            assertEquals(emptyList(), KiloCliDataParser.parseMessages("not json"))
        }

        // ---- parseCloudSessions ----

        @Test
        fun `parseCloudSessions maps cloud session list`() {
            val raw = """{
                "cliSessions": [
                    {"session_id":"cloud_1","title":"Cloud One","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-02T00:00:00Z","version":2},
                    {"session_id":"cloud_2","title":null,"created_at":"2026-01-03T00:00:00Z","updated_at":"2026-01-04T00:00:00Z","version":3.5,"extra":true}
                ],
                "nextCursor": "cursor_2"
            }"""

            val result = KiloCliDataParser.parseCloudSessions(raw)

            assertEquals(2, result.sessions.size)
            assertEquals("cloud_1", result.sessions[0].id)
            assertEquals("Cloud One", result.sessions[0].title)
            assertEquals("2026-01-02T00:00:00Z", result.sessions[0].updatedAt)
            assertEquals(2.0, result.sessions[0].version)
            assertNull(result.sessions[1].title)
            assertEquals("cursor_2", result.nextCursor)
        }

        @Test
        fun `parseCloudSessions tolerates malformed response`() {
            assertEquals(emptyList(), KiloCliDataParser.parseCloudSessions("not json").sessions)
            assertNull(KiloCliDataParser.parseCloudSessions("{}").nextCursor)
        }

        // ---- parseProviders ----

        @Test
        fun `parseProviders - maps provider id, name, source, connected, and defaults`() {
            val raw = """{
                "all": [{"id":"anthropic","name":"Anthropic","source":"api","env":[],"options":{},"models":{}}],
                "default": {"code": "anthropic/claude-4"},
                "connected": ["anthropic"]
            }"""

            val result = KiloCliDataParser.parseProviders(raw)

            assertEquals(1, result.providers.size)
            assertEquals("anthropic", result.providers[0].id)
            assertEquals("Anthropic", result.providers[0].name)
            assertEquals("api", result.providers[0].source)
            assertEquals(listOf("anthropic"), result.connected)
            assertEquals(mapOf("code" to "anthropic/claude-4"), result.defaults)
        }

        @Test
        fun `parseProviders - maps model capabilities, limit, and recommendedIndex`() {
            val raw = """{
                "all": [{
                    "id": "anthropic", "name": "Anthropic", "source": "api", "env": [], "options": {},
                    "models": {
                        "claude-4": {
                            "id": "claude-4",
                            "name": "Claude 4",
                            "capabilities": {
                                "temperature": true, "reasoning": true,
                                "attachment": true, "toolcall": true
                            },
                            "limit": {"context": 200000, "input": 100000, "output": 16000},
                            "status": "active",
                            "isFree": false,
                            "hasUserByokAvailable": true,
                            "mayTrainOnYourPrompts": true,
                            "recommendedIndex": 2,
                            "variants": {"high": {}, "low": {}, "medium": {}},
                            "options": {}, "headers": {}
                        }
                    }
                }],
                "default": {}, "connected": []
            }"""

            val provider = KiloCliDataParser.parseProviders(raw).providers[0]
            val model = provider.models["claude-4"]
            assertNotNull(model)
            assertEquals("claude-4", model.id)
            assertEquals("Claude 4", model.name)
            assertTrue(model.attachment)
            assertTrue(model.reasoning)
            assertTrue(model.temperature)
            assertTrue(model.toolCall)
            assertEquals("active", model.status)
            assertFalse(model.free)
            assertTrue(model.byok)
            assertTrue(model.mayTrainOnYourPrompts)
            assertEquals(2.0, model.recommendedIndex)
            assertEquals(200000L, model.limit?.context)
            assertEquals(100000L, model.limit?.input)
            assertEquals(16000L, model.limit?.output)
        }

        @Test
        fun `parseProviders - maps model preview metadata`() {
            val raw = """{
                "all": [{
                    "id": "kilo", "name": "Kilo", "source": "api", "env": [], "options": {},
                    "models": {
                        "auto": {
                            "id": "auto",
                            "name": "Kilo Auto",
                            "inputPrice": 0.25,
                            "outputPrice": 1.5,
                            "contextLength": 256000,
                            "release_date": "2026-06-01",
                            "capabilities": {
                                "reasoning": true,
                                "input": {"text": true, "image": true, "audio": false, "video": true, "pdf": true}
                            },
                            "cost": {"input": 0.25, "output": 1.5, "cache": {"read": 0.05, "write": 0.2}},
                            "options": {"description": "Fast routed model"},
                            "autoRouting": {"models": ["openai/gpt", "anthropic/claude"]},
                            "terminalBench": {"overallScore": 0.73, "avgAttemptCostUsd": 1.25}
                        }
                    }
                }],
                "default": {}, "connected": []
            }"""

            val model = KiloCliDataParser.parseProviders(raw).providers.single().models.getValue("auto")

            assertEquals(0.25, model.inputPrice)
            assertEquals(1.5, model.outputPrice)
            assertEquals(256000L, model.contextLength)
            assertEquals("2026-06-01", model.releaseDate)
            assertNull(model.latest)
            assertEquals(0.05, model.cost?.cache?.read)
            assertEquals(true, model.capabilities?.reasoning)
            assertEquals(true, model.capabilities?.input?.image)
            assertEquals(false, model.capabilities?.input?.audio)
            assertEquals("Fast routed model", model.options?.description)
            assertEquals(listOf("openai/gpt", "anthropic/claude"), model.autoRouting?.models)
            assertEquals(0.73, model.terminalBench?.overallScore)
            assertEquals(1.25, model.terminalBench?.avgAttemptCostUsd)
        }

        @Test
        fun `parseProviders - malformed optional preview metadata is ignored`() {
            val raw = """{
                "all": [{
                    "id": "p", "name": "P", "source": "api", "env": [], "options": {},
                    "models": {"m": {"capabilities": "bad", "cost": {"input": "bad"}, "terminalBench": []}}
                }],
                "default": {}, "connected": []
            }"""

            val model = KiloCliDataParser.parseProviders(raw).providers.single().models.getValue("m")

            assertFalse(model.reasoning)
            assertNull(model.cost)
            assertNull(model.terminalBench)
        }

        @Test
        fun `parseProviders - orders variants by effort rank then name`() {
            val raw = """{
                "all": [{
                    "id": "p", "name": "P", "source": "api", "env": [], "options": {},
                    "models": {
                        "m": {
                            "capabilities": {}, "options": {}, "headers": {},
                            "variants": {"high": {}, "low": {}, "medium": {}}
                        }
                    }
                }],
                "default": {}, "connected": []
            }"""

            val model = KiloCliDataParser.parseProviders(raw).providers[0].models["m"]
            assertNotNull(model)
            assertEquals(listOf("low", "medium", "high"), model.variants)
        }

        @Test
        fun `parseProviders - missing collections default to empty`() {
            val result = KiloCliDataParser.parseProviders("""{"all":[],"default":{},"connected":[]}""")
            assertEquals(emptyList(), result.providers)
            assertEquals(emptyList(), result.connected)
            assertEquals(emptyMap(), result.defaults)
        }

        @Test
        fun `parseProviderSettingsProviders - preserves provider metadata and unknown fields`() {
            val raw = """{
                "all": [{
                    "id": "openai",
                    "name": "OpenAI",
                    "description": "Build with OpenAI models",
                    "source": "api",
                    "metadata": {
                        "noteKey": "settings.providers.note.openai",
                        "icon": "openai",
                        "priority": 3,
                        "extra": true
                    },
                    "unknown": "ok",
                    "models": {
                        "gpt-5": {
                            "name": "GPT-5",
                            "capabilities": {},
                            "mayTrainOnYourPrompts": true
                        }
                    }
                }],
                "default": {"code":"openai/gpt-5"},
                "connected": ["openai"]
            }"""

            val result = KiloCliDataParser.parseProviderSettingsProviders(raw)
            val provider = result.first.single()

            assertEquals("settings.providers.note.openai", provider.metadata?.noteKey)
            assertEquals("Build with OpenAI models", provider.description)
            assertEquals("openai", provider.metadata?.icon)
            assertEquals(3, provider.metadata?.priority)
            assertTrue(provider.models.getValue("gpt-5").mayTrainOnYourPrompts)
            assertEquals(listOf("openai"), result.second)
            assertEquals(mapOf("code" to "openai/gpt-5"), result.third)
        }

        @Test
        fun `parseProviderSettingsProviders - malformed metadata becomes null`() {
            val raw = """{
                "all": [{"id":"p","name":"P","source":"api","metadata":"bad","models":{}}],
                "default": {},
                "connected": []
            }"""

            val provider = KiloCliDataParser.parseProviderSettingsProviders(raw).first.single()

            assertNull(provider.metadata)
        }

        @Test
        fun `parseProviders - model boolean capabilities default to false`() {
            val raw = """{
                "all": [{
                    "id": "p", "name": "P", "source": "api", "env": [], "options": {},
                    "models": { "m": { "capabilities": {}, "options": {}, "headers": {} } }
                }],
                "default": {}, "connected": []
            }"""

            val model = KiloCliDataParser.parseProviders(raw).providers[0].models["m"]
            assertNotNull(model)
            assertEquals(false, model.attachment)
            assertEquals(false, model.reasoning)
            assertEquals(false, model.temperature)
            assertEquals(false, model.toolCall)
            assertFalse(model.mayTrainOnYourPrompts)
            assertNull(model.limit)
        }

        @Test
        fun `parseProviders - throws for malformed JSON`() {
            assertFailsWith<Exception> {
                KiloCliDataParser.parseProviders("not json")
            }
        }

        @Test
        fun `parseProviders - throws for non-object JSON`() {
            assertFailsWith<Exception> {
                KiloCliDataParser.parseProviders("""[1,2,3]""")
            }
        }

        @Test
        fun `parseProviderAuth - maps structured select options`() {
            val raw = """{
                "azure": [{
                    "type": "api",
                    "label": "API key",
                    "prompts": [{
                        "type": "select",
                        "key": "endpointType",
                        "message": "Select Azure endpoint configuration",
                        "options": [
                            {"label": "Resource name", "value": "resourceName", "hint": "Build the endpoint"},
                            {"label": "Full endpoint URL", "value": "baseURL"}
                        ]
                    }]
                }]
            }"""

            val prompt = KiloCliDataParser.parseProviderAuth(raw).getValue("azure").single().prompts.single()

            assertEquals("Select Azure endpoint configuration", prompt.label)
            assertEquals("Resource name", prompt.options[0].label)
            assertEquals("resourceName", prompt.options[0].value)
            assertEquals("Full endpoint URL", prompt.options[1].label)
            assertEquals("baseURL", prompt.options[1].value)
        }

        // ---- parseCommands ----

        @Test
        fun `parseCommands - maps name, description, source, and hints`() {
            val raw = """[
                {"name":"init","description":"guided AGENTS.md setup","agent":"reviewer","model":"anthropic/claude-sonnet-4-6","variant":"high","template":"static body","hints":["${'$'}ARGUMENTS"],"source":"command","subtask":true},
                {"name":"mcp-tool","template":"","hints":["${'$'}1","${'$'}2"],"source":"mcp"}
            ]"""

            val result = KiloCliDataParser.parseCommands(raw)

            assertEquals(2, result.size)
            assertEquals("init", result[0].name)
            assertEquals("guided AGENTS.md setup", result[0].description)
            assertEquals("reviewer", result[0].agent)
            assertEquals("anthropic/claude-sonnet-4-6", result[0].model)
            assertEquals("high", result[0].variant)
            assertEquals("command", result[0].source)
            assertEquals(listOf("\$ARGUMENTS"), result[0].hints)
            assertEquals(true, result[0].subtask)
            assertEquals("mcp", result[1].source)
            assertEquals(listOf("\$1", "\$2"), result[1].hints)
        }

        @Test
        fun `parseCommands - ignores lazy template object without crashing`() {
            // Regression: CLI serializes promise-backed templates as {} which used to
            // crash JetBrains startup before parsing was moved to this parser.
            val raw = """[
                {"name":"sample-one","description":"sample one","template":{},"hints":[],"source":"command"},
                {"name":"sample-two","description":"sample two","template":{},"hints":[]}
            ]"""

            val result = KiloCliDataParser.parseCommands(raw)

            assertEquals(2, result.size)
            assertEquals("sample-one", result[0].name)
            assertEquals("sample one", result[0].description)
            assertEquals("command", result[0].source)
            assertEquals(emptyList(), result[0].hints)
            assertEquals("sample-two", result[1].name)
        }

        @Test
        fun `parseCommands - ignores template when it is a string`() {
            val raw = """[{"name":"review","template":"do a review of ${'$'}ARGUMENTS","hints":["${'$'}ARGUMENTS"]}]"""
            val result = KiloCliDataParser.parseCommands(raw)
            assertEquals(1, result.size)
            assertEquals("review", result[0].name)
            assertEquals(listOf("\$ARGUMENTS"), result[0].hints)
        }

        @Test
        fun `parseCommands - missing hints defaults to empty`() {
            val raw = """[{"name":"nohints","template":"x"}]"""
            val result = KiloCliDataParser.parseCommands(raw)
            assertEquals(emptyList<String>(), result[0].hints)
        }

        @Test
        fun `parseCommands - empty array`() {
            assertEquals(emptyList<CommandInfo>(), KiloCliDataParser.parseCommands("[]"))
        }

        // ---- parsePathState ----

        @Test
        fun `parsePathState - extracts state from valid path response`() {
            val raw = """{"home":"/home/user","state":"/home/user/.local/state/kilo","config":"/home/user/.config/kilo","worktree":"/project","directory":"/project"}"""
            assertEquals("/home/user/.local/state/kilo", KiloCliDataParser.parsePathState(raw))
            assertEquals("/home/user/.config/kilo", KiloCliDataParser.parsePathConfig(raw))
            assertEquals("/home/user", KiloCliDataParser.parsePathHome(raw))
        }

        @Test
        fun `parsePathState - returns null for missing state field`() {
            assertNull(KiloCliDataParser.parsePathState("""{"home":"/home/user"}"""))
        }

        @Test
        fun `parsePathState - returns null for malformed JSON`() {
            assertNull(KiloCliDataParser.parsePathState("not json"))
        }

        @Test
        fun `parsePathState - returns null for non-string state value`() {
            assertNull(KiloCliDataParser.parsePathState("""{"state":42}"""))
            assertNull(KiloCliDataParser.parsePathState("""{"state":null}"""))
            assertNull(KiloCliDataParser.parsePathState("""{"state":{}}"""))
        }
    }

    @Nested
    inner class McpAuth {

        // ---- parseMcpAuthResult ----

        @Test
        fun `parseMcpAuthResult - 200 with connected status`() {
            val result = KiloCliDataParser.parseMcpAuthResult(200, """{"status":"connected"}""")

            assertEquals("connected", result.status)
            assertNull(result.error)
        }

        @Test
        fun `parseMcpAuthResult - 200 with failed status and error`() {
            val result = KiloCliDataParser.parseMcpAuthResult(200, """{"status":"failed","error":"denied"}""")

            assertEquals("failed", result.status)
            assertEquals("denied", result.error)
        }

        @Test
        fun `parseMcpAuthResult - 400 maps to unsupported`() {
            val result = KiloCliDataParser.parseMcpAuthResult(400, """{"error":"UnsupportedOAuthError"}""")

            assertEquals("unsupported", result.status)
            assertEquals("UnsupportedOAuthError", result.error)
        }

        @Test
        fun `parseMcpAuthResult - 404 maps to not_found`() {
            val result = KiloCliDataParser.parseMcpAuthResult(404, """{"message":"no such server"}""")

            assertEquals("not_found", result.status)
            assertEquals("no such server", result.error)
        }

        @Test
        fun `parseMcpAuthResult - non-JSON body falls back to HTTP status`() {
            val result = KiloCliDataParser.parseMcpAuthResult(500, "not json")

            assertEquals("failed", result.status)
            assertEquals("HTTP 500", result.error)
        }

        /**
         * The CLI owns the "is this really a sign-in problem" decision and reports `needs_auth`
         * itself, so the parser must pass the status through untouched rather than re-deriving it
         * from the human-readable error text.
         */
        @Test
        fun `parseMcpStatus - needs_auth is taken from the CLI status`() {
            val result = KiloCliDataParser.parseMcpStatus(
                """{"anaconda":{"status":"needs_auth","error":"Unauthorized: authentication required"}}""",
            ).single()

            assertEquals("needs_auth", result.status)
            assertEquals("Unauthorized: authentication required", result.error)
        }

        @Test
        fun `parseMcpStatus - needs_auth without an error is preserved`() {
            val result = KiloCliDataParser.parseMcpStatus("""{"anaconda":{"status":"needs_auth"}}""").single()

            assertEquals("needs_auth", result.status)
            assertNull(result.error)
        }

        @Test
        fun `parseMcpStatus - needs_client_registration is preserved`() {
            val result = KiloCliDataParser.parseMcpStatus(
                """{"anaconda":{"status":"needs_client_registration","error":"no dynamic registration"}}""",
            ).single()

            assertEquals("needs_client_registration", result.status)
            assertEquals("no dynamic registration", result.error)
        }

        /**
         * Auth-shaped error text on a `failed` status must NOT be upgraded to `needs_auth` here.
         * The CLI already classifies those; re-doing it client-side would duplicate the rules and
         * drift from them.
         */
        @Test
        fun `parseMcpStatus - failed is never reclassified from its error text`() {
            val reasons = listOf(
                "Unauthorized: authentication required",
                "Browser authorization failed: Authorization cancelled",
                "Token exchange failed: invalid client",
                "Error POSTing to endpoint (HTTP 401): missing bearer token",
                "SSE error: Non-200 status code (403)",
                "OAuth discovery failed",
                "Server rejected the request: invalid_grant",
                "Connection closed",
                "spawn npx ENOENT",
            )

            for (reason in reasons) {
                val json = """{"anaconda":{"status":"failed","error":${JsonPrimitive(reason)}}}"""
                val result = KiloCliDataParser.parseMcpStatus(json).single()
                assertEquals("failed", result.status, "must stay failed for: $reason")
                assertEquals(reason, result.error, "the reason must survive parsing")
            }
        }

        // ---- parseMcpAuthEvent ----

        @Test
        fun `parseMcpAuthEvent - wrapped payload shape`() {
            val event = KiloCliDataParser.parseMcpAuthEvent(
                """{"directory":"/test","payload":{"type":"mcp.browser.open.failed","properties":{"mcpName":"linear","url":"https://auth.example.test/authorize"}}}"""
            )

            assertNotNull(event)
            assertEquals("linear", event.name)
            assertEquals("https://auth.example.test/authorize", event.url)
            assertFalse(event.external)
        }

        @Test
        fun `parseMcpAuthEvent - flat payload shape`() {
            val event = KiloCliDataParser.parseMcpAuthEvent(
                """{"properties":{"mcpName":"linear","url":"https://auth.example.test/authorize"}}"""
            )

            assertNotNull(event)
            assertEquals("linear", event.name)
            assertEquals("https://auth.example.test/authorize", event.url)
        }

        /** `mcp.auth.url` means the client owns opening the URL, which the DTO has to carry. */
        @Test
        fun `parseMcpAuthEvent - external marks the client-owned variant`() {
            val event = KiloCliDataParser.parseMcpAuthEvent(
                """{"payload":{"type":"mcp.auth.url","properties":{"mcpName":"linear","url":"https://auth.example.test/authorize"}}}""",
                external = true,
            )

            assertNotNull(event)
            assertTrue(event.external)
        }

        @Test
        fun `parseMcpAuthEvent - missing url returns null`() {
            val event = KiloCliDataParser.parseMcpAuthEvent(
                """{"properties":{"mcpName":"linear"}}"""
            )

            assertNull(event)
        }

        @Test
        fun `parseMcpAuthEvent - malformed JSON returns null`() {
            assertNull(KiloCliDataParser.parseMcpAuthEvent("not json"))
        }
    }

    // ================================================================
    // Group 3 — Request / body builders and local model state
    // ================================================================

    @Nested
    inner class RequestBuilders {

        // ---- buildPromptJson ----

        @Test
        fun `buildPromptJson - text only`() {
            val prompt = PromptDto(parts = listOf(PromptPartDto("text", "Hello")))
            val result = KiloCliDataParser.buildPromptJson(prompt)
            assertEquals("""{"parts":[{"type":"text","text":"Hello"}]}""", result)
        }

        @Test
        fun `buildPromptJson - with model override`() {
            val prompt = PromptDto(
                parts = listOf(PromptPartDto("text", "Hi")),
                providerID = "anthropic",
                modelID = "claude-4",
            )
            val result = KiloCliDataParser.buildPromptJson(prompt)
            assertTrue(result.contains(""""model":{"providerID":"anthropic","modelID":"claude-4"}"""))
        }

        @Test
        fun `buildPromptJson - with messageID`() {
            val prompt = PromptDto(
                parts = listOf(PromptPartDto("text", "Hi")),
                messageID = "msg_1",
            )
            val result = KiloCliDataParser.buildPromptJson(prompt)
            assertTrue(result.contains(""""messageID":"msg_1""""))
        }

        @Test
        fun `buildPromptJson - with noReply`() {
            val prompt = PromptDto(
                parts = listOf(PromptPartDto("text", "Hi")),
                noReply = true,
            )
            val result = KiloCliDataParser.buildPromptJson(prompt)
            assertEquals("""{"parts":[{"type":"text","text":"Hi"}],"noReply":true}""", result)
        }

        @Test
        fun `buildPromptJson - with editor context`() {
            val prompt = PromptDto(
                parts = listOf(PromptPartDto("text", "Hi")),
                editorContext = EditorContextDto(
                    activeFile = "src/App.kt",
                    visibleFiles = listOf("src/App.kt"),
                    openTabs = listOf("src/App.kt", "src/Other.kt"),
                ),
            )

            val result = KiloCliDataParser.buildPromptJson(prompt)

            assertEquals(
                """{"parts":[{"type":"text","text":"Hi"}],"editorContext":{"visibleFiles":["src/App.kt"],"openTabs":["src/App.kt","src/Other.kt"],"activeFile":"src/App.kt"}}""",
                result,
            )
        }

        @Test
        fun `buildProviderOAuthJson - numeric method index`() {
            val result = KiloCliDataParser.buildProviderOAuthJson("0", mapOf("deploymentType" to "github.com"))

            assertEquals("""{"method":0,"inputs":{"deploymentType":"github.com"}}""", result)
        }

        // ---- buildCustomProviderPatch ----

        @Test
        fun `buildCustomProviderPatch - no removed models by default`() {
            val input = CustomProviderSaveDto(
                directory = "/test",
                id = "my-openai",
                name = "My OpenAI",
                baseUrl = "https://api.example.com/v1",
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            )

            val result = KiloCliDataParser.buildCustomProviderPatch(input)

            assertEquals(
                """{"provider":{"my-openai":{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://api.example.com/v1"},"models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o","capabilities":{"reasoning":false}}}}}}""",
                result,
            )
        }

        @Test
        fun `buildCustomProviderPatch - deselected model becomes a null sentinel`() {
            val input = CustomProviderSaveDto(
                directory = "/test",
                id = "my-openai",
                name = "My OpenAI",
                baseUrl = "https://api.example.com/v1",
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            )

            val result = KiloCliDataParser.buildCustomProviderPatch(input, removedModelIds = setOf("gpt-3.5-turbo"))

            assertEquals(
                """{"provider":{"my-openai":{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://api.example.com/v1"},"models":{"gpt-3.5-turbo":null,"gpt-4o":{"id":"gpt-4o","name":"gpt-4o","capabilities":{"reasoning":false}}}}}}""",
                result,
            )
        }

        @Test
        fun `buildCustomProviderPatch - removed model never appears alongside a matching kept entry`() {
            val input = CustomProviderSaveDto(
                directory = "/test",
                id = "my-openai",
                name = "My OpenAI",
                baseUrl = "https://api.example.com/v1",
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            )

            // A removed ID that the caller mistakenly still lists among the kept models must not
            // null out the entry the user is keeping: the kept model always wins.
            val result = KiloCliDataParser.buildCustomProviderPatch(input, removedModelIds = setOf("gpt-4o"))

            assertEquals(
                """{"provider":{"my-openai":{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://api.example.com/v1"},"models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o","capabilities":{"reasoning":false}}}}}}""",
                result,
            )
        }

        @Test
        fun `buildCustomProviderPatch - all models removed still writes a models object with only null sentinels`() {
            val input = CustomProviderSaveDto(
                directory = "/test",
                id = "my-openai",
                name = "My OpenAI",
                baseUrl = "https://api.example.com/v1",
                models = emptyList(),
            )

            val result = KiloCliDataParser.buildCustomProviderPatch(input, removedModelIds = setOf("gpt-4o"))

            assertEquals(
                """{"provider":{"my-openai":{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://api.example.com/v1"},"models":{"gpt-4o":null}}}}""",
                result,
            )
        }

        // ---- buildCustomProviderModelRemovalPatch ----

        @Test
        fun `buildCustomProviderModelRemovalPatch - nulls only the given models`() {
            val result = KiloCliDataParser.buildCustomProviderModelRemovalPatch("my-openai", setOf("gpt-3.5-turbo"))

            assertEquals(
                """{"provider":{"my-openai":{"models":{"gpt-3.5-turbo":null}}}}""",
                result,
            )
        }

        @Test
        fun `buildCustomProviderModelRemovalPatch - leaves every other field untouched`() {
            // No name, npm, or options keys should appear: a scope's other fields must survive
            // this patch via the deep-merge, since this builder only ever targets "models".
            val result = KiloCliDataParser.buildCustomProviderModelRemovalPatch("my-openai", setOf("a", "b"))

            assertFalse(result.contains("\"name\""))
            assertFalse(result.contains("\"npm\""))
            assertFalse(result.contains("\"options\""))
            assertTrue(result.contains("\"a\":null"))
            assertTrue(result.contains("\"b\":null"))
        }

        @Test
        fun `buildPromptJson - with agent`() {
            val prompt = PromptDto(
                parts = listOf(PromptPartDto("text", "Hi")),
                agent = "ask",
            )
            val result = KiloCliDataParser.buildPromptJson(prompt)
            assertTrue(result.contains(""""agent":"ask""""))
        }

        @Test
        fun `buildPromptJson - with variant`() {
            val prompt = PromptDto(
                parts = listOf(PromptPartDto("text", "Hi")),
                variant = "medium",
            )
            val result = KiloCliDataParser.buildPromptJson(prompt)
            assertTrue(result.contains(""""variant":"medium""""))
        }

        @Test
        fun `buildPromptJson - escapes special characters`() {
            val prompt = PromptDto(parts = listOf(PromptPartDto("text", "line1\nline2\t\"quoted\"")))
            val result = KiloCliDataParser.buildPromptJson(prompt)
            assertTrue(result.contains("""line1\nline2\t\"quoted\""""))
        }

        @Test
        fun `buildPromptJson - mixed text and file parts`() {
            val prompt = PromptDto(
                parts = listOf(
                    PromptPartDto(type = "text", text = "see this"),
                    PromptPartDto(type = "file", mime = "image/png", url = "file:///tmp/a.png", filename = "a.png"),
                )
            )

            val result = KiloCliDataParser.buildPromptJson(prompt)

            assertEquals(
                """{"parts":[{"type":"text","text":"see this"},{"type":"file","mime":"image/png","url":"file:///tmp/a.png","filename":"a.png"}]}""",
                result,
            )
        }

        @Test
        fun `buildPromptJson - synthetic selection marker precedes its ranged file part`() {
            val prompt = PromptDto(
                parts = listOf(
                    PromptPartDto(type = "text", text = "Explain this selection"),
                    PromptPartDto(type = "text", text = "Note: the user selected lines 2-3", synthetic = true),
                    PromptPartDto(type = "file", mime = "text/plain", url = "file:///tmp/App.kt?start=2&end=3", filename = "App.kt"),
                ),
            )

            val result = KiloCliDataParser.buildPromptJson(prompt)

            assertEquals(
                """{"parts":[{"type":"text","text":"Explain this selection"},{"type":"text","text":"Note: the user selected lines 2-3","synthetic":true},{"type":"file","mime":"text/plain","url":"file:///tmp/App.kt?start=2&end=3","filename":"App.kt"}]}""",
                result,
            )
        }

        @Test
        fun `buildPromptJson - writes injected title as text metadata`() {
            val prompt = PromptDto(parts = listOf(PromptPartDto(type = "text", text = "update", injectedTitle = "Update from main")))

            val result = KiloCliDataParser.buildPromptJson(prompt)

            assertEquals(
                """{"parts":[{"type":"text","text":"update","metadata":{"kilo":{"injected":{"title":"Update from main"}}}}]}""",
                result,
            )
        }

        @Test
        fun `buildPromptJson - file only omits optional filename`() {
            val prompt = PromptDto(
                parts = listOf(PromptPartDto(type = "file", mime = "application/pdf", url = "file:///tmp/a.pdf"))
            )

            val result = KiloCliDataParser.buildPromptJson(prompt)

            assertEquals(
                """{"parts":[{"type":"file","mime":"application/pdf","url":"file:///tmp/a.pdf"}]}""",
                result,
            )
        }

        @Test
        fun `buildPromptJson - escapes file metadata`() {
            val prompt = PromptDto(
                parts = listOf(PromptPartDto(type = "file", mime = "text/plain", url = "file:///tmp/a%20b.txt", filename = "a \"b\".txt"))
            )

            val result = KiloCliDataParser.buildPromptJson(prompt)

            assertTrue(result.contains(""""filename":"a \"b\".txt""""), result)
        }

        @Test
        fun `buildPromptJson - file part includes source metadata`() {
            val prompt = PromptDto(parts = listOf(PromptPartDto(
                type = "file",
                mime = "text/plain",
                url = "file:///tmp/a.kt",
                filename = "a.kt",
                source = PartSourceDto(
                    type = "file",
                    path = "src/a.kt",
                    text = PartSourceTextDto("@src/a.kt", 4.0, 13.0),
                ),
            )))

            val result = KiloCliDataParser.buildPromptJson(prompt)

            assertEquals(
                """{"parts":[{"type":"file","mime":"text/plain","url":"file:///tmp/a.kt","filename":"a.kt","source":{"type":"file","text":{"value":"@src/a.kt","start":4.0,"end":13.0},"path":"src/a.kt"}}]}""",
                result,
            )
        }

        @Test
        fun `buildPromptJson - data file part includes source metadata`() {
            val prompt = PromptDto(parts = listOf(PromptPartDto(
                type = "file",
                mime = "text/plain",
                url = "data:text/plain;charset=utf-8,diff%20content",
                filename = "git-changes.txt",
                source = PartSourceDto(
                    type = "file",
                    text = PartSourceTextDto("@git-changes", 7.0, 19.0),
                    path = "git-changes",
                ),
            )))

            val result = KiloCliDataParser.buildPromptJson(prompt)

            assertEquals(
                """{"parts":[{"type":"file","mime":"text/plain","url":"data:text/plain;charset=utf-8,diff%20content","filename":"git-changes.txt","source":{"type":"file","text":{"value":"@git-changes","start":7.0,"end":19.0},"path":"git-changes"}}]}""",
                result,
            )
        }

        @Test
        fun `buildCommandJson - file part includes source metadata`() {
            val prompt = PromptDto(parts = listOf(PromptPartDto(
                type = "file",
                mime = "text/plain",
                url = "file:///tmp/a.kt",
                source = PartSourceDto(
                    type = "file",
                    path = "src/a.kt",
                    text = PartSourceTextDto("@src/a.kt", 0.0, 9.0),
                ),
            )))

            val result = KiloCliDataParser.buildCommandJson("review", "", prompt)

            assertTrue(result.contains(""""source":{"type":"file","text":{"value":"@src/a.kt","start":0.0,"end":9.0},"path":"src/a.kt"}"""), result)
        }

        @Test
        fun `buildCommandJson - includes agent variant model and arguments`() {
            val prompt = PromptDto(
                parts = emptyList(),
                agent = "code",
                variant = "high",
                providerID = "kilo",
                modelID = "gpt-5",
            )

            val result = KiloCliDataParser.buildCommandJson("review", "src/", prompt)

            assertEquals(
                """{"command":"review","arguments":"src/","agent":"code","variant":"high","model":"kilo/gpt-5"}""",
                result,
            )
        }

        @Test
        fun `buildCommandJson - preserves correlation and selected choices`() {
            val prompt = PromptDto(
                parts = emptyList(),
                messageID = "msg_initial",
                agent = "plan",
                variant = "high",
                providerID = "kilo",
                modelID = "gpt-5",
            )

            val result = KiloCliDataParser.buildCommandJson("review", "src/", prompt)

            assertEquals(
                """{"command":"review","arguments":"src/","messageID":"msg_initial","agent":"plan","variant":"high","model":"kilo/gpt-5"}""",
                result,
            )
        }

        // ---- buildSummarizeJson ----

        @Test
        fun `buildSummarizeJson - writes provider and model`() {
            val result = KiloCliDataParser.buildSummarizeJson(ModelSelectionDto("anthropic", "claude-4"))
            assertEquals("""{"providerID":"anthropic","modelID":"claude-4"}""", result)
        }

        // ---- buildRevertJson ----

        @Test
        fun `buildRevertJson - writes message only`() {
            val result = KiloCliDataParser.buildRevertJson("m1", null)
            assertEquals("""{"messageID":"m1"}""", result)
        }

        @Test
        fun `buildRevertJson - writes message and part`() {
            val result = KiloCliDataParser.buildRevertJson("m1", "p1")
            assertEquals("""{"messageID":"m1","partID":"p1"}""", result)
        }

        @Test
        fun `buildRevertJson - escapes ids`() {
            val result = KiloCliDataParser.buildRevertJson("m\"\\1", "p\"\\1")
            assertEquals("""{"messageID":"m\"\\1","partID":"p\"\\1"}""", result)
        }

        @Test
        fun `buildConfigPatch - top-level model set`() {
            val patch = ConfigPatchDto(values = linkedMapOf("model" to "anthropic/claude"))
            assertEquals("{\"model\":\"anthropic/claude\"}", KiloCliDataParser.buildConfigPatch(patch))
        }

        @Test
        fun `buildConfigPatch - top-level model clear emits null`() {
            val patch = ConfigPatchDto(values = linkedMapOf("model" to null))
            assertEquals("{\"model\":null}", KiloCliDataParser.buildConfigPatch(patch))
        }

        @Test
        fun `buildConfigPatch - small and subagent values`() {
            val patch = ConfigPatchDto(values = linkedMapOf("small_model" to "kilo/auto-small", "subagent_model" to null, "subagent_variant" to null))
            assertEquals("{\"small_model\":\"kilo/auto-small\",\"subagent_model\":null,\"subagent_variant\":null}", KiloCliDataParser.buildConfigPatch(patch))
        }

        @Test
        fun `buildConfigPatch - per-agent model set`() {
            val patch = ConfigPatchDto(agents = linkedMapOf("code" to AgentConfigPatchDto(model = "kilo/gpt-5")))
            assertEquals("{\"agent\":{\"code\":{\"model\":\"kilo/gpt-5\"}}}", KiloCliDataParser.buildConfigPatch(patch))
        }

        @Test
        fun `buildConfigPatch - per-agent model clear emits null`() {
            val patch = ConfigPatchDto(agents = linkedMapOf("code" to AgentConfigPatchDto(clear = listOf("model"))))
            assertEquals("{\"agent\":{\"code\":{\"model\":null}}}", KiloCliDataParser.buildConfigPatch(patch))
        }

        @Test
        fun `buildConfigPatch - per-agent description patch does not clear model`() {
            val patch = ConfigPatchDto(agents = linkedMapOf("code" to AgentConfigPatchDto(description = "New description")))
            assertEquals("{\"agent\":{\"code\":{\"description\":\"New description\"}}}", KiloCliDataParser.buildConfigPatch(patch))
        }

        @Test
        fun `buildConfigPatch - agent behavior top-level fields`() {
            val patch = ConfigPatchDto(
                values = linkedMapOf("default_agent" to "build"),
                instructions = listOf("AGENTS.md"),
                skills = SkillsPatchDto(paths = listOf(".kilo/skills"), urls = listOf("https://example.com/skill")),
            )

            assertEquals(
                "{\"default_agent\":\"build\",\"instructions\":[\"AGENTS.md\"],\"skills\":{\"paths\":[\".kilo/skills\"],\"urls\":[\"https://example.com/skill\"]}}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        fun `buildConfigPatch - context watcher and compaction fields`() {
            val patch = ConfigPatchDto(
                watcher = WatcherPatchDto(ignore = listOf("**/dist/**", "tmp/**")),
                compaction = CompactionPatchDto(auto = false, threshold_percent = 75.5, prune = false),
            )

            assertEquals(
                "{\"watcher\":{\"ignore\":[\"**/dist/**\",\"tmp/**\"]},\"compaction\":{\"auto\":false,\"threshold_percent\":75.5,\"prune\":false}}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        fun `buildConfigPatch - context threshold clear emits null`() {
            val patch = ConfigPatchDto(compaction = CompactionPatchDto(clear = listOf("threshold_percent")))

            assertEquals(
                "{\"compaction\":{\"threshold_percent\":null}}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        fun `buildConfigPatch - shared_agent_board set true`() {
            val patch = ConfigPatchDto(shared_agent_board = true)

            assertEquals(
                "{\"shared_agent_board\":true}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        fun `buildConfigPatch - shared_agent_board set false`() {
            val patch = ConfigPatchDto(shared_agent_board = false)

            assertEquals(
                "{\"shared_agent_board\":false}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        fun `buildConfigPatch - shared_agent_board omitted when null`() {
            assertEquals("{}", KiloCliDataParser.buildConfigPatch(ConfigPatchDto()))
        }

        @Test
        fun `buildConfigPatch - snapshot writes explicit booleans`() {
            assertEquals(
                "{\"snapshot\":true}",
                KiloCliDataParser.buildConfigPatch(ConfigPatchDto(snapshot = true)),
            )
            assertEquals(
                "{\"snapshot\":false}",
                KiloCliDataParser.buildConfigPatch(ConfigPatchDto(snapshot = false)),
            )
        }

        @Test
        fun `buildConfigPatch - retention writes nested policy`() {
            assertEquals(
                "{\"retention\":{\"enabled\":true,\"maxAgeDays\":30}}",
                KiloCliDataParser.buildConfigPatch(ConfigPatchDto(
                    retention = RetentionPatchDto(enabled = true, maxAgeDays = 30),
                )),
            )
        }

        @Test
        fun `buildConfigPatch - mcp upsert and delete`() {
            val patch = ConfigPatchDto(mcp = linkedMapOf(
                "local" to McpConfigDto(
                    type = "local",
                    command = listOf("node", "server.js"),
                    environment = mapOf("TOKEN" to "x"),
                    headers = mapOf("X-Test" to "1"),
                    enabled = false,
                    timeout = 12000L,
                ),
                "old" to null,
            ))

            assertEquals(
                "{\"mcp\":{\"local\":{\"type\":\"local\",\"command\":[\"node\",\"server.js\"],\"environment\":{\"TOKEN\":\"x\"},\"headers\":{\"X-Test\":\"1\"},\"enabled\":false,\"timeout\":12000},\"old\":null}}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        fun `buildConfigPatch - mcp oauth disabled writes false`() {
            val patch = ConfigPatchDto(mcp = linkedMapOf(
                "remote" to McpConfigDto(
                    type = "remote",
                    url = "https://mcp.example.test",
                    oauth = McpOAuthDto(enabled = false),
                ),
            ))

            assertEquals(
                "{\"mcp\":{\"remote\":{\"type\":\"remote\",\"url\":\"https://mcp.example.test\",\"oauth\":false}}}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        /**
         * Unset fields are emitted as explicit nulls, not omitted: the config schema deep-merges on
         * PATCH, so an omitted key would keep whatever the user just cleared.
         */
        fun `buildConfigPatch - mcp oauth custom client writes object`() {
            val patch = ConfigPatchDto(mcp = linkedMapOf(
                "remote" to McpConfigDto(
                    type = "remote",
                    url = "https://mcp.example.test",
                    oauth = McpOAuthDto(enabled = true, clientId = "abc", scope = "read"),
                ),
            ))

            assertEquals(
                "{\"mcp\":{\"remote\":{\"type\":\"remote\",\"url\":\"https://mcp.example.test\"," +
                    "\"oauth\":{\"clientId\":\"abc\",\"clientSecret\":null,\"scope\":\"read\"," +
                    "\"callbackPort\":null,\"redirectUri\":null}}}}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        fun `buildConfigPatch - mcp oauth clear writes null`() {
            val patch = ConfigPatchDto(mcp = linkedMapOf(
                "remote" to McpConfigDto(
                    type = "remote",
                    url = "https://mcp.example.test",
                    oauth = McpOAuthDto(clear = true),
                ),
            ))

            assertEquals(
                "{\"mcp\":{\"remote\":{\"type\":\"remote\",\"url\":\"https://mcp.example.test\",\"oauth\":null}}}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        fun `buildConfigPatch - mcp without oauth omits the key`() {
            val patch = ConfigPatchDto(mcp = linkedMapOf(
                "remote" to McpConfigDto(type = "remote", url = "https://mcp.example.test"),
            ))

            assertEquals(
                "{\"mcp\":{\"remote\":{\"type\":\"remote\",\"url\":\"https://mcp.example.test\"}}}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        fun `buildMcpOverlayPatch - sets a project MCP`() {
            val result = KiloCliDataParser.buildMcpOverlayPatch(
                "anaconda",
                "workspace",
                McpConfigDto(type = "remote", url = "https://anaconda.com/api/mcp"),
            )

            assertEquals(
                "{\"scope\":\"project\",\"set\":{\"mcp\":{\"anaconda\":{\"type\":\"remote\",\"url\":\"https://anaconda.com/api/mcp\"}}}}",
                result,
            )
        }

        @Test
        fun `buildMcpOverlayPatch - unsets a project MCP`() {
            assertEquals(
                "{\"scope\":\"project\",\"unset\":[[\"mcp\",\"anaconda\"]]}",
                KiloCliDataParser.buildMcpOverlayPatch("anaconda", "workspace", null),
            )
        }

        /**
         * The config schema deep-merges on PATCH, so an omitted key keeps its old value on disk. A
         * field the user cleared has to go out as an explicit null or the previous client
         * id/secret/scope survives and gets reused after a restart.
         */
        @Test
        fun `buildMcpOverlayPatch - cleared oauth fields are written as explicit nulls`() {
            val result = KiloCliDataParser.buildMcpOverlayPatch(
                "anaconda",
                "workspace",
                McpConfigDto(
                    type = "remote",
                    url = "https://anaconda.com/api/mcp",
                    oauth = McpOAuthDto(enabled = true, clientId = "abc"),
                ),
            )

            assertContains(result, "\"clientId\":\"abc\"")
            assertContains(result, "\"clientSecret\":null")
            assertContains(result, "\"scope\":null")
            assertContains(result, "\"callbackPort\":null")
            assertContains(result, "\"redirectUri\":null")
        }

        @Test
        fun `buildConfigPatch - full agent permission object`() {
            val patch = ConfigPatchDto(agents = linkedMapOf("custom" to AgentConfigPatchDto(
                model = "kilo/gpt-5",
                mode = "primary",
                hidden = false,
                disable = null,
                temperature = 0.2,
                top_p = 0.9,
                steps = 12,
                permission = linkedMapOf(
                    "bash" to PermissionRuleDto.Patterns(linkedMapOf("*" to "ask", "npm test" to "allow")),
                    "read" to PermissionRuleDto.Level(null),
                ),
            )))

            assertEquals(
                "{\"agent\":{\"custom\":{\"model\":\"kilo/gpt-5\",\"mode\":\"primary\",\"hidden\":false,\"temperature\":0.2,\"top_p\":0.9,\"steps\":12,\"permission\":{\"bash\":{\"*\":\"ask\",\"npm test\":\"allow\"},\"read\":null}}}}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        fun `buildConfigPatch - full top-level permission object with null deletes`() {
            val patch = ConfigPatchDto(
                permission = linkedMapOf(
                    "bash" to PermissionRuleDto.Patterns(linkedMapOf("*" to "ask", "npm test" to "allow")),
                    "read" to PermissionRuleDto.Level(null),
                ),
            )

            assertEquals(
                "{\"permission\":{\"bash\":{\"*\":\"ask\",\"npm test\":\"allow\"},\"read\":null}}",
                KiloCliDataParser.buildConfigPatch(patch),
            )
        }

        @Test
        fun `buildConfigPatch - empty patch`() {
            assertEquals("{}", KiloCliDataParser.buildConfigPatch(ConfigPatchDto()))
        }

        @Test
        fun `buildConfigPatch - escapes special characters`() {
            val patch = ConfigPatchDto(values = linkedMapOf("model" to "kilo/a\\b\"c"))
            assertEquals("{\"model\":\"kilo/a\\\\b\\\"c\"}", KiloCliDataParser.buildConfigPatch(patch))
        }

        // ---- buildPermissionReplyJson ----

        @Test
        fun `buildPermissionReplyJson - once reply`() {
            val result = KiloCliDataParser.buildPermissionReplyJson(PermissionReplyDto(reply = "once"))
            assertEquals("""{"reply":"once"}""", result)
        }

        @Test
        fun `buildPermissionReplyJson - always reply with message`() {
            val result = KiloCliDataParser.buildPermissionReplyJson(PermissionReplyDto(reply = "always", message = "approved"))
            assertTrue(result.contains(""""reply":"always""""))
            assertTrue(result.contains(""""message":"approved""""))
        }

        @Test
        fun `buildPermissionReplyJson - interactive reply serializes interactive true`() {
            // Wire contract the CLI server checks (permission/index.ts requires interactive
            // === true to accept a non-reject reply to a skill-shell batch); a serialization
            // regression here would silently break the entire approval flow.
            val result = KiloCliDataParser.buildPermissionReplyJson(PermissionReplyDto(reply = "once", interactive = true))
            assertEquals("""{"reply":"once","interactive":true}""", result)
        }

        @Test
        fun `buildPermissionReplyJson - non-interactive reply omits the interactive field`() {
            val result = KiloCliDataParser.buildPermissionReplyJson(PermissionReplyDto(reply = "once", interactive = false))
            assertFalse(result.contains("interactive"), "interactive must be omitted for a machine (non-interactive) reply, got: $result")
        }

        // ---- buildPermissionAlwaysRulesJson ----

        @Test
        fun `buildPermissionAlwaysRulesJson - approved list`() {
            val result = KiloCliDataParser.buildPermissionAlwaysRulesJson(
                PermissionAlwaysRulesDto(approvedAlways = listOf("src/**"), deniedAlways = emptyList())
            )
            assertTrue(result.contains(""""approvedAlways":["src/**"]"""))
            assertTrue(result.contains(""""deniedAlways":[]"""))
        }

        // ---- buildQuestionReplyJson ----

        @Test
        fun `buildQuestionReplyJson - single question single answer`() {
            val result = KiloCliDataParser.buildQuestionReplyJson(QuestionReplyDto(answers = listOf(listOf("A"))))
            assertEquals("""{"answers":[["A"]]}""", result)
        }

        @Test
        fun `buildQuestionReplyJson - multiple questions`() {
            val result = KiloCliDataParser.buildQuestionReplyJson(
                QuestionReplyDto(answers = listOf(listOf("A", "B"), listOf("Yes")))
            )
            assertEquals("""{"answers":[["A","B"],["Yes"]]}""", result)
        }

        // ---- parseModelState / buildModelStateJson ----

        @Test
        fun `parseModelState - parses favorites`() {
            val result = KiloCliDataParser.parseModelState(
                """{"favorite":[{"providerID":"kilo","modelID":"auto"},{"providerID":"openai","modelID":"gpt"}]}""",
            )
            assertEquals(listOf("kilo/auto", "openai/gpt"), result.favorite.map { "${it.providerID}/${it.modelID}" })
        }

        @Test
        fun `parseModelState - parses recent selections`() {
            val result = KiloCliDataParser.parseModelState(
                """{"recent":[{"providerID":"anthropic","modelID":"claude"},{"providerID":"openai","modelID":"gpt"}]}""",
            )
            assertEquals(listOf("anthropic/claude", "openai/gpt"), result.recent.map { "${it.providerID}/${it.modelID}" })
        }

        @Test
        fun `parseModelState - parses model selections and variants`() {
            val result = KiloCliDataParser.parseModelState(
                """{"model":{"code":{"providerID":"kilo","modelID":"auto"}},"variant":{"kilo/auto":"medium"}}""",
            )
            assertEquals("kilo", result.model["code"]?.providerID)
            assertEquals("auto", result.model["code"]?.modelID)
            assertEquals("medium", result.variant["kilo/auto"])
        }

        @Test
        fun `parseModelState - drops malformed favorites`() {
            val result = KiloCliDataParser.parseModelState(
                """{"favorite":[{"providerID":"kilo"},false,{"providerID":"openai","modelID":"gpt"}]}""",
            )
            assertEquals(listOf("openai/gpt"), result.favorite.map { "${it.providerID}/${it.modelID}" })
        }

        @Test
        fun `parseModelState - malformed inputs return empty favorites`() {
            for (raw in listOf("", "not-json", "[]", "42", "null")) {
                assertTrue(KiloCliDataParser.parseModelState(raw).favorite.isEmpty(), raw)
            }
        }

        @Test
        fun `parseModelState - drops malformed model selections and variants`() {
            val result = KiloCliDataParser.parseModelState(
                """{"model":{"bad":false,"ok":{"providerID":"kilo","modelID":"auto"}},"variant":{"":"low","kilo/auto":false,"openai/gpt":"high"}}""",
            )
            assertEquals(listOf("ok"), result.model.keys.toList())
            assertEquals(mapOf("openai/gpt" to "high"), result.variant)
        }

        @Test
        fun `buildModelStateJson - preserves unrelated keys and replaces favorites`() {
            val raw = """{"model":{"code":{"providerID":"kilo","modelID":"auto"}},"recent":[{"providerID":"old","modelID":"recent"}],"variant":{"kilo/auto":"fast"},"extra":true,"favorite":[]}"""
            val result = KiloCliDataParser.buildModelStateJson(raw, listOf(ModelSelectionDto("anthropic", "claude")))

            assertTrue(result.contains("\"model\""), result)
            assertTrue(result.contains("\"recent\""), result)
            assertTrue(result.contains("\"variant\""), result)
            assertTrue(result.contains("\"extra\""), result)
            assertEquals(listOf("anthropic/claude"), KiloCliDataParser.parseModelState(result).favorite.map { "${it.providerID}/${it.modelID}" })
        }

        @Test
        fun `buildModelStateJson - writes model selections and variants`() {
            val raw = """{"recent":[],"extra":true}"""
            val result = KiloCliDataParser.buildModelStateJson(
                raw,
                ModelStateDto(
                    model = mapOf("code" to ModelSelectionDto("kilo", "auto")),
                    variant = mapOf("kilo/auto" to "medium"),
                    recent = listOf(ModelSelectionDto("anthropic", "claude")),
                ),
            )

            val state = KiloCliDataParser.parseModelState(result)
            assertEquals("auto", state.model["code"]?.modelID)
            assertEquals("medium", state.variant["kilo/auto"])
            assertEquals(listOf("anthropic/claude"), state.recent.map { "${it.providerID}/${it.modelID}" })
            assertTrue(result.contains("\"extra\""), result)
        }
    }

    // ================================================================
    // parsePermissionRequest — rich metadata
    // ================================================================

    @Test
    fun `null managed permission is ordinary for live and recovered requests`() {
        val raw = """{"id":"p","sessionID":"s","permission":"bash","patterns":["git status"],"always":["git *"]}"""
        val explicit = raw.dropLast(1) + """, "managed":null}"""
        val event = globalEvent(""""type":"permission.asked","properties":$explicit""")
        val live = assertIs<ChatEventDto.PermissionAsked>(KiloCliDataParser.parseChatEvent("permission.asked", event))
        val ordinary = KiloCliDataParser.parsePermissionRequests("[$raw]").single()
        assertEquals(ordinary, live.request)
        assertEquals(ordinary, KiloCliDataParser.parsePermissionRequests("[$explicit]").single())
        assertNull(ordinary.managed)
        assertEquals("git *", ordinary.ruleDecisions.single().pattern)
    }

    @Test
    fun `live and recovered managed permissions keep revision zero and strip all rule sources`() {
        val raw = """{
            "id":"perm1", "sessionID":"ses_1", "permission":"bash", "managed":{"revision":0},
            "patterns":["git status"], "always":["git *"],
            "metadata":{"command":"git status", "rules":["git status"]}
        }"""
        val event = globalEvent(""""type":"permission.asked", "properties":$raw""")
        val live = assertIs<ChatEventDto.PermissionAsked>(KiloCliDataParser.parseChatEvent("permission.asked", event))
        val request = KiloCliDataParser.parsePermissionRequests("[$raw]").single()
        assertEquals(request, live.request)
        assertEquals(0L, request.managed?.revision)
        assertEquals("git status", request.command)
        assertEquals(listOf("git status"), request.patterns)
        assertTrue(request.always.isEmpty() && request.rules.isEmpty() && request.ruleDecisions.isEmpty())
        val incomplete = KiloCliDataParser.parsePermissionRequests("[${raw.replace("\"revision\":0", "")}]").single()
        assertNotNull(incomplete.managed)
        assertTrue(incomplete.ruleDecisions.isEmpty())
    }

    @Test
    fun `approval provenance drives rule persistence for live and recovered requests`() {
        val manual = """{
            "id":"perm1", "sessionID":"ses_1", "permission":"read", "managed":{"revision":9},
            "approval":{"provenance":"organization_manual","capabilities":{"always":true,"automatic":false},"revalidation":{"revision":9}},
            "patterns":["src/allowed.txt"], "always":["src/allowed.txt"],
            "metadata":{"rules":[{"pattern":"src/allowed.txt","decision":"pending"}]}
        }"""
        val manualEvent = globalEvent(""""type":"permission.asked", "properties":$manual""")
        val manualLive = assertIs<ChatEventDto.PermissionAsked>(
            KiloCliDataParser.parseChatEvent("permission.asked", manualEvent),
        )
        val manualRecovered = KiloCliDataParser.parsePermissionRequests("[$manual]").single()
        assertEquals(manualRecovered, manualLive.request)
        assertEquals("organization_manual", manualRecovered.approval?.provenance)
        assertEquals(true, manualRecovered.approval?.capabilities?.always)
        assertEquals(false, manualRecovered.approval?.capabilities?.automatic)
        assertEquals(9L, manualRecovered.approval?.revalidation?.revision)
        assertEquals(9L, manualRecovered.managed?.revision)
        assertEquals(listOf("src/allowed.txt"), manualRecovered.always)
        assertEquals("src/allowed.txt", manualRecovered.ruleDecisions.single().pattern)

        val policy = """{
            "id":"perm2", "sessionID":"ses_1", "permission":"bash",
            "approval":{"provenance":"organization_policy","capabilities":{"always":false,"automatic":false}},
            "patterns":["rm -rf *"], "always":["rm *"],
            "metadata":{"rules":["rm -rf *"]}
        }"""
        val stripped = KiloCliDataParser.parsePermissionRequests("[$policy]").single()
        assertEquals("organization_policy", stripped.approval?.provenance)
        assertEquals(false, stripped.approval?.capabilities?.always)
        assertEquals(false, stripped.approval?.capabilities?.automatic)
        assertNull(stripped.managed)
        assertTrue(stripped.always.isEmpty() && stripped.rules.isEmpty() && stripped.ruleDecisions.isEmpty())

        val local = """{
            "id":"perm3", "sessionID":"ses_1", "permission":"read_mcp_resource",
            "approval":{"provenance":"local","capabilities":{"always":true,"automatic":true},"revalidation":{"revision":3}},
            "patterns":["doc:public"], "always":["doc:public"],
            "metadata":{"rules":["doc:public"]}
        }"""
        val localRecovered = KiloCliDataParser.parsePermissionRequests("[$local]").single()
        assertEquals("local", localRecovered.approval?.provenance)
        assertEquals(true, localRecovered.approval?.capabilities?.always)
        assertEquals(true, localRecovered.approval?.capabilities?.automatic)
        assertEquals(3L, localRecovered.approval?.revalidation?.revision)
        assertNull(localRecovered.managed)
        assertEquals(listOf("doc:public"), localRecovered.always)
        assertEquals("doc:public", localRecovered.ruleDecisions.single().pattern)

        val unknown = """{
            "id":"perm4", "sessionID":"ses_1", "permission":"bash",
            "approval":{"provenance":"future","capabilities":{"always":true,"automatic":true}},
            "patterns":["rm -rf *"], "always":["rm *"],
            "metadata":{"rules":["rm -rf *"]}
        }"""
        val future = KiloCliDataParser.parsePermissionRequests("[$unknown]").single()
        assertEquals("future", future.approval?.provenance)
        assertTrue(future.always.isEmpty() && future.rules.isEmpty() && future.ruleDecisions.isEmpty())
    }

    @Test
    fun `malformed approval fails closed and strips rules`() {
        val missingCaps = """{
            "id":"perm1", "sessionID":"ses_1", "permission":"bash",
            "approval":{"provenance":"organization_manual"},
            "patterns":["git status"], "always":["git *"],
            "metadata":{"rules":["git status"]}
        }"""
        val first = KiloCliDataParser.parsePermissionRequests("[$missingCaps]").single()
        assertEquals("organization_manual", first.approval?.provenance)
        assertEquals(false, first.approval?.capabilities?.always)
        assertEquals(false, first.approval?.capabilities?.automatic)
        assertTrue(first.always.isEmpty() && first.rules.isEmpty() && first.ruleDecisions.isEmpty())

        val notObject = """{
            "id":"perm2", "sessionID":"ses_1", "permission":"bash",
            "approval":true,
            "patterns":["git status"], "always":["git *"],
            "metadata":{"rules":["git status"]}
        }"""
        val second = KiloCliDataParser.parsePermissionRequests("[$notObject]").single()
        assertNotNull(second.approval)
        assertEquals("", second.approval?.provenance)
        assertEquals(false, second.approval?.capabilities?.always)
        assertEquals(false, second.approval?.capabilities?.automatic)
        assertTrue(second.always.isEmpty() && second.ruleDecisions.isEmpty())

        val nested = """{
            "id":"perm3", "sessionID":"ses_1", "permission":"bash",
            "approval":{
                "provenance":{},
                "capabilities":{"always":{},"automatic":[]},
                "revalidation":{"revision":{}}
            },
            "patterns":["git status"], "always":["git *"],
            "metadata":{"rules":["git status"]}
        }"""
        val third = KiloCliDataParser.parsePermissionRequests("[$nested]").single()
        assertNotNull(third.approval)
        assertEquals("", third.approval?.provenance)
        assertEquals(false, third.approval?.capabilities?.always)
        assertEquals(false, third.approval?.capabilities?.automatic)
        assertNull(third.approval?.revalidation?.revision)
        assertTrue(third.always.isEmpty() && third.rules.isEmpty() && third.ruleDecisions.isEmpty())

        val nestedEvent = globalEvent(""""type":"permission.asked", "properties":$nested""")
        val asked = assertIs<ChatEventDto.PermissionAsked>(
            KiloCliDataParser.parseChatEvent("permission.asked", nestedEvent),
        )
        assertEquals("perm3", asked.request.id)
        assertEquals("", asked.request.approval?.provenance)
    }

    @Test
    fun `parsePermissionRequest - command metadata extracted`() {
        val data = globalEvent("""
            "type": "permission.asked",
            "properties": {
                "id": "perm_cmd",
                "sessionID": "ses_1",
                "permission": "bash",
                "patterns": [],
                "always": [],
                "metadata": {"command": "git status --short"}
            }
        """)

        val result = KiloCliDataParser.parseChatEvent("permission.asked", data)
        assertNotNull(result)
        val asked = result as? ChatEventDto.PermissionAsked ?: error("Expected PermissionAsked")
        assertEquals("git status --short", asked.request.command)
        assertEquals("git status --short", asked.request.metadata["command"])
    }

    @Test
    fun `parsePermissionRequest - skill shell commands and skill name extracted`() {
        val data = globalEvent("""
            "type": "permission.asked",
            "properties": {
                "id": "perm_skill",
                "sessionID": "ses_1",
                "permission": "bash",
                "patterns": ["git status"],
                "always": [],
                "metadata": {"skillShell": true, "skill": "git-status", "commands": ["git status", "printf hi"]}
            }
        """)

        val result = KiloCliDataParser.parseChatEvent("permission.asked", data)
        assertNotNull(result)
        val asked = result as? ChatEventDto.PermissionAsked ?: error("Expected PermissionAsked")
        // verbatim commands are parsed as a list for the prompt to display
        assertEquals(listOf("git status", "printf hi"), asked.request.skillCommands)
        // skillShell + skill name survive the flat metadata map for card attribution
        assertEquals("true", asked.request.metadata["skillShell"])
        assertEquals("git-status", asked.request.metadata["skill"])
    }

    @Test
    fun `parsePermissionRequest - parses rule decisions`() {
        val data = globalEvent("""
            "type": "permission.asked",
            "properties": {
                "id": "perm_rules",
                "sessionID": "ses_1",
                "permission": "bash",
                "patterns": ["git add ."],
                "always": ["git *", "git add *", "git add ."],
                "metadata": {
                    "rules": [
                        {"pattern": "git *", "decision": "approved", "defaultAction": "ask"},
                        {"pattern": "git add *", "action": "deny", "defaultDecision": "allow"},
                        "git add ."
                    ]
                }
            }
        """)

        val result = KiloCliDataParser.parseChatEvent("permission.asked", data)
        assertNotNull(result)
        val asked = result as? ChatEventDto.PermissionAsked ?: error("Expected PermissionAsked")
        assertEquals(listOf("git *", "git add *", "git add ."), asked.request.rules)
        assertEquals(asked.request.rules, asked.request.ruleDecisions.map { it.pattern })
        assertEquals("git *", asked.request.ruleDecisions[0].pattern)
        assertEquals("approved", asked.request.ruleDecisions[0].decision)
        assertEquals("pending", asked.request.ruleDecisions[0].defaultDecision)
        assertEquals("git add *", asked.request.ruleDecisions[1].pattern)
        assertEquals("denied", asked.request.ruleDecisions[1].decision)
        assertEquals("approved", asked.request.ruleDecisions[1].defaultDecision)
        assertEquals("git add .", asked.request.ruleDecisions[2].pattern)
        assertEquals("pending", asked.request.ruleDecisions[2].decision)
        assertEquals("pending", asked.request.ruleDecisions[2].defaultDecision)
    }

    @Test
    fun `parsePermissionRequest - uses always when metadata rules are absent`() {
        val data = globalEvent("""
            "type": "permission.asked",
            "properties": {
                "id": "perm_always",
                "sessionID": "ses_1",
                "permission": "bash",
                "patterns": ["git add ."],
                "always": ["git add *"],
                "metadata": {}
            }
        """)

        val result = KiloCliDataParser.parseChatEvent("permission.asked", data)
        assertNotNull(result)
        val asked = result as? ChatEventDto.PermissionAsked ?: error("Expected PermissionAsked")
        assertEquals(emptyList(), asked.request.rules)
        assertEquals(listOf("git add *"), asked.request.ruleDecisions.map { it.pattern })
        assertEquals(listOf("pending"), asked.request.ruleDecisions.map { it.decision })
    }

    @Test
    fun `parsePermissionRequest - uses always when metadata rules are empty`() {
        val data = globalEvent("""
            "type": "permission.asked",
            "properties": {
                "id": "perm_empty_rules",
                "sessionID": "ses_1",
                "permission": "bash",
                "patterns": ["git add ."],
                "always": ["git add *"],
                "metadata": {"rules": []}
            }
        """)

        val result = KiloCliDataParser.parseChatEvent("permission.asked", data)
        assertNotNull(result)
        val asked = result as? ChatEventDto.PermissionAsked ?: error("Expected PermissionAsked")
        assertEquals(emptyList(), asked.request.rules)
        assertEquals(listOf("git add *"), asked.request.ruleDecisions.map { it.pattern })
        assertEquals(listOf("pending"), asked.request.ruleDecisions.map { it.decision })
    }

    @Test
    fun `parsePermissionRequest - diff and filepath fallback`() {
        val data = globalEvent("""
            "type": "permission.asked",
            "properties": {
                "id": "perm_diff",
                "sessionID": "ses_1",
                "permission": "edit",
                "patterns": [],
                "always": [],
                "metadata": {"filepath": "src/App.kt", "diff": "@@ -1 +1 @@"}
            }
        """)

        val result = KiloCliDataParser.parseChatEvent("permission.asked", data)
        assertNotNull(result)
        val asked = result as? ChatEventDto.PermissionAsked ?: error("Expected PermissionAsked")
        assertEquals("src/App.kt", asked.request.filePath)
        assertEquals(1, asked.request.fileDiffs.size)
        assertEquals("src/App.kt", asked.request.fileDiffs[0].file)
        assertEquals("@@ -1 +1 @@", asked.request.fileDiffs[0].patch)
    }

    @Test
    fun `parsePermissionRequest - filediff object`() {
        val data = globalEvent("""
            "type": "permission.asked",
            "properties": {
                "id": "perm_filediff",
                "sessionID": "ses_1",
                "permission": "edit",
                "patterns": [],
                "always": [],
                "metadata": {
                    "filediff": {
                        "file": "src/A.kt",
                        "patch": "@@ -1 +1 @@",
                        "additions": 1,
                        "deletions": 1
                    }
                }
            }
        """)

        val result = KiloCliDataParser.parseChatEvent("permission.asked", data)
        assertNotNull(result)
        val asked = result as? ChatEventDto.PermissionAsked ?: error("Expected PermissionAsked")
        assertEquals(1, asked.request.fileDiffs.size)
        assertEquals("src/A.kt", asked.request.fileDiffs[0].file)
        assertEquals("@@ -1 +1 @@", asked.request.fileDiffs[0].patch)
        assertEquals(1, asked.request.fileDiffs[0].additions)
        assertEquals(1, asked.request.fileDiffs[0].deletions)
    }

    @Test
    fun `parsePermissionRequest - files array`() {
        val data = globalEvent("""
            "type": "permission.asked",
            "properties": {
                "id": "perm_files",
                "sessionID": "ses_1",
                "permission": "edit",
                "patterns": [],
                "always": [],
                "metadata": {
                    "files": [
                        {"relativePath": "src/A.kt", "patch": "@@", "additions": 2, "deletions": 0},
                        {"filePath": "src/B.kt", "patch": "@@", "additions": 0, "deletions": 3}
                    ]
                }
            }
        """)

        val result = KiloCliDataParser.parseChatEvent("permission.asked", data)
        assertNotNull(result)
        val asked = result as? ChatEventDto.PermissionAsked ?: error("Expected PermissionAsked")
        assertEquals(2, asked.request.fileDiffs.size)
        assertEquals("src/A.kt", asked.request.fileDiffs[0].file)
        assertEquals(2, asked.request.fileDiffs[0].additions)
        assertEquals("src/B.kt", asked.request.fileDiffs[1].file)
        assertEquals(3, asked.request.fileDiffs[1].deletions)
    }

    @Test
    fun `parsePermissionRequest - malformed files metadata returns empty diffs`() {
        val data = globalEvent("""
            "type": "permission.asked",
            "properties": {
                "id": "perm_bad",
                "sessionID": "ses_1",
                "permission": "edit",
                "patterns": [],
                "always": [],
                "metadata": {"files": "not-an-array"}
            }
        """)

        val result = KiloCliDataParser.parseChatEvent("permission.asked", data)
        assertNotNull(result)
        val asked = result as? ChatEventDto.PermissionAsked ?: error("Expected PermissionAsked")
        assertTrue(asked.request.fileDiffs.isEmpty())
    }

    @Test
    fun `parsePermissionRequest - old json without new fields uses defaults`() {
        val raw = """[
            {"id": "p1", "sessionID": "s1", "permission": "edit", "patterns": ["*.kt"], "always": [], "metadata": {}}
        ]"""
        val result = KiloCliDataParser.parsePermissionRequests(raw)
        assertEquals(1, result.size)
        assertNull(result[0].command)
        assertTrue(result[0].rules.isEmpty())
        assertTrue(result[0].fileDiffs.isEmpty())
        assertNull(result[0].filePath)
        assertNull(result[0].message)
    }

    @Test
    fun `sanitizeUserPromptText - removes read payload lines`() {
        val text = "before\nCalled the Read tool with the following input: {\"filePath\":\"/tmp/a.kt\"}\nafter"

        assertEquals("before\nafter", KiloCliDataParser.sanitizeUserPromptText(text))
    }

    @Test
    fun `sanitizeUserPromptText - handles read case variants and path key`() {
        val text = "before\nCalled the READ tool with the following input: {\"path\":\"/tmp/a.kt\"}\nafter"

        assertEquals("before\nafter", KiloCliDataParser.sanitizeUserPromptText(text))
    }

    @Test
    fun `sanitizeUserPromptText - preserves ordinary prose without path key`() {
        val text = "Called the Read tool with the following input: please inspect the file"

        assertEquals(text, KiloCliDataParser.sanitizeUserPromptText(text))
    }

    @Test
    fun `sanitizeUserPromptText - collapses only blanks introduced by payload removal`() {
        val text = "before\n\nCalled the Read tool with the following input: {\"filePath\":\"/tmp/a.kt\"}\n\nafter\n\n\nkeep"

        assertEquals("before\n\nafter\n\n\nkeep", KiloCliDataParser.sanitizeUserPromptText(text))
    }

    // ================================================================
    // parseBackgroundJobs
    // ================================================================

    @Nested
    inner class BackgroundJobs {
        @Test
        fun `parseBackgroundJobs - flattens metadata into typed fields`() {
            val raw = """
                [
                    {
                        "id": "job1",
                        "type": "task",
                        "status": "running",
                        "title": "Explore",
                        "started_at": 1700000000000,
                        "metadata": {
                            "sessionId": "ses_child1",
                            "parentSessionId": "ses_parent",
                            "background": true
                        }
                    }
                ]
            """.trimIndent()

            val job = KiloCliDataParser.parseBackgroundJobs(raw).single()

            assertEquals("job1", job.id)
            assertEquals("task", job.type)
            assertEquals("running", job.status)
            assertEquals("Explore", job.title)
            assertEquals(1700000000000L, job.startedAt)
            assertNull(job.completedAt)
            assertNull(job.error)
            assertEquals("ses_child1", job.sessionId)
            assertEquals("ses_parent", job.parentSessionId)
            assertTrue(job.background)
        }

        @Test
        fun `parseBackgroundJobs - defaults when metadata is absent`() {
            val raw = """[{"id": "job1", "type": "task", "status": "completed"}]"""

            val job = KiloCliDataParser.parseBackgroundJobs(raw).single()

            assertEquals(0L, job.startedAt)
            assertNull(job.completedAt)
            assertNull(job.sessionId)
            assertNull(job.parentSessionId)
            assertFalse(job.background)
        }

        @Test
        fun `parseBackgroundJobs - tolerates non-finite timestamps from the widened SDK types`() {
            val raw = """
                [
                    {
                        "id": "job1",
                        "type": "task",
                        "status": "error",
                        "started_at": "NaN",
                        "completed_at": "Infinity",
                        "error": "boom"
                    }
                ]
            """.trimIndent()

            val job = KiloCliDataParser.parseBackgroundJobs(raw).single()

            assertEquals(0L, job.startedAt)
            assertNull(job.completedAt)
            assertEquals("boom", job.error)
        }

        @Test
        fun `parseBackgroundJobs - drops a row missing a required field instead of failing the list`() {
            val raw = """
                [
                    {"id": "job1", "type": "task", "status": "running"},
                    {"id": "job2", "type": "task"}
                ]
            """.trimIndent()

            val jobs = KiloCliDataParser.parseBackgroundJobs(raw)

            assertEquals(listOf("job1"), jobs.map { it.id })
        }

        @Test
        fun `parseBackgroundJobs - malformed json returns an empty list`() {
            assertEquals(emptyList(), KiloCliDataParser.parseBackgroundJobs("not json"))
        }
    }

    // ================================================================
    // Helpers
    // ================================================================

    /** Wrap payload content in a GlobalEvent structure. */
    private fun globalEvent(payload: String): String =
        """{"directory":"/tmp","payload":{$payload}}"""

    private fun sessionLifecycle(type: String, id: String, dir: String, title: String): String = globalEvent("""
        "type": "$type",
        "properties": {
            "sessionID": "$id",
            "info": {
                "id": "$id",
                "projectID": "prj",
                "directory": "$dir",
                "title": "$title",
                "version": "1",
                "time": { "created": 1.0, "updated": 2.0 }
            }
        }
    """)

    private fun messageUpdated(id: String, role: String): String = globalEvent("""
        "type": "message.updated",
        "properties": {
            "sessionID": "s1",
            "info": { "id": "$id", "sessionID": "s1", "role": "$role", "time": { "created": 1.0 } }
        }
    """)

    private fun partUpdated(mid: String, pid: String, type: String, text: String): String = globalEvent("""
        "type": "message.part.updated",
        "properties": {
            "sessionID": "s1",
            "part": { "id": "$pid", "sessionID": "s1", "messageID": "$mid", "type": "$type", "text": ${escape(text)} }
        }
    """)

    private fun partDelta(mid: String, pid: String, delta: String): String = globalEvent("""
        "type": "message.part.delta",
        "properties": {
            "sessionID": "s1",
            "messageID": "$mid",
            "partID": "$pid",
            "field": "text",
            "delta": ${escape(delta)}
        }
    """)

    private fun escape(text: String) = buildString {
        append('"')
        for (ch in text) {
            when (ch) {
                '\\' -> append("\\\\")
                '"' -> append("\\\"")
                '\n' -> append("\\n")
                else -> append(ch)
            }
        }
        append('"')
    }
}
