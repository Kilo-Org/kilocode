package ai.kilocode.backend.mcp

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class KiloAgentManagerMcpServerTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val client = HttpClient.newHttpClient()
    private val tool = KiloMcpTool(
        name = "echo",
        title = "Echo",
        description = "Echo a value",
        inputSchema = buildJsonObject {
            put("type", "object")
            put("additionalProperties", false)
        },
    )
    private val failTool = KiloMcpTool(
        name = "fail",
        title = "Fail",
        description = "Fail a call",
        inputSchema = buildJsonObject {
            put("type", "object")
            put("additionalProperties", false)
        },
    )

    private fun withServer(block: (KiloAgentManagerMcpServer) -> Unit) {
        val server = KiloAgentManagerMcpServer(
            secret = "test-token",
            tools = listOf(tool, failTool),
            invoke = { name, args ->
                if (name == "fail") error("kaboom")
                buildJsonObject { put("tool", name); put("value", args["value"]?.jsonPrimitive?.content) }.toString()
            },
        )
        try {
            block(server)
        } finally {
            server.close()
        }
    }

    private fun post(
        server: KiloAgentManagerMcpServer,
        body: String,
        token: String? = server.token,
    ): HttpResponse<String> {
        val builder = HttpRequest.newBuilder(URI.create(server.url))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .POST(HttpRequest.BodyPublishers.ofString(body))
        if (token != null) builder.header("Authorization", "Bearer $token")
        return client.send(builder.build(), HttpResponse.BodyHandlers.ofString())
    }

    @Test
    fun `rejects requests without the bearer token`() = withServer { server ->
        val response = post(server, """{"jsonrpc":"2.0","id":1,"method":"ping"}""", token = null)
        assertEquals(401, response.statusCode())
        val wrong = post(server, """{"jsonrpc":"2.0","id":1,"method":"ping"}""", token = "wrong")
        assertEquals(401, wrong.statusCode())
    }

    @Test
    fun `initializes, lists tools, and calls a tool over streamable HTTP`() = withServer { server ->
        val init = post(
            server,
            """{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}""",
        )
        assertEquals(200, init.statusCode())
        val initBody = json.parseToJsonElement(init.body()).jsonObject
        val result = initBody["result"]!!.jsonObject
        assertEquals("2025-06-18", result["protocolVersion"]!!.jsonPrimitive.content)
        assertEquals("kilo-jetbrains-agent-manager", result["serverInfo"]!!.jsonObject["name"]!!.jsonPrimitive.content)
        assertTrue(result["capabilities"]!!.jsonObject.containsKey("tools"))

        val notification = post(server, """{"jsonrpc":"2.0","method":"notifications/initialized"}""")
        assertEquals(202, notification.statusCode())

        val list = post(server, """{"jsonrpc":"2.0","id":2,"method":"tools/list"}""")
        assertEquals(200, list.statusCode())
        val tools = json.parseToJsonElement(list.body()).jsonObject["result"]!!.jsonObject["tools"]!!
        assertEquals(2, (tools as kotlinx.serialization.json.JsonArray).size)
        assertEquals(listOf("echo", "fail"), tools.map { it.jsonObject["name"]!!.jsonPrimitive.content })

        val call = post(
            server,
            """{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"echo","arguments":{"value":"hello"}}}""",
        )
        assertEquals(200, call.statusCode())
        val content = json.parseToJsonElement(call.body()).jsonObject["result"]!!.jsonObject
        assertFalse(content["isError"]?.jsonPrimitive?.content?.toBoolean() ?: false)
        val text = content["content"]!!.let { it as kotlinx.serialization.json.JsonArray }[0].jsonObject["text"]!!.jsonPrimitive.content
        assertEquals("""{"tool":"echo","value":"hello"}""", text)
    }

    @Test
    fun `reports tool execution errors as isError results`() = withServer { server ->
        val call = post(
            server,
            """{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"fail","arguments":{}}}""",
        )
        assertEquals(200, call.statusCode())
        val result = json.parseToJsonElement(call.body()).jsonObject["result"]!!.jsonObject
        assertTrue(result["isError"]?.jsonPrimitive?.content?.toBoolean() ?: false)
        val text = (result["content"] as kotlinx.serialization.json.JsonArray)[0].jsonObject["text"]!!.jsonPrimitive.content
        assertTrue(text.contains("kaboom"))
        val missing = post(
            server,
            """{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"missing","arguments":{}}}""",
        )
        val error = json.parseToJsonElement(missing.body()).jsonObject["error"]!!.jsonObject
        assertEquals("-32602", error["code"]!!.jsonPrimitive.content)
    }

    @Test
    fun `close shuts down request executor threads`() {
        val before = Thread.getAllStackTraces().keys.filter { it.name.startsWith("kilo-agent-manager-mcp-") }.toSet()
        val server = KiloAgentManagerMcpServer(
            secret = "executor-token",
            tools = listOf(tool),
            invoke = { _, _ -> "{}" },
        )
        try {
            val response = post(server, """{"jsonrpc":"2.0","id":1,"method":"ping"}""")
            assertEquals(200, response.statusCode())
            val added = Thread.getAllStackTraces().keys.filter { it.name.startsWith("kilo-agent-manager-mcp-") && it !in before }
            assertTrue(added.isNotEmpty())
            server.close()
            val deadline = System.currentTimeMillis() + 5_000
            while (System.currentTimeMillis() < deadline && added.any { it.isAlive }) Thread.sleep(20)
            assertTrue(added.none { it.isAlive }, "MCP executor threads are still alive: ${added.filter { it.isAlive }.map { it.name }}")
        } finally {
            server.close()
        }
    }

    @Test
    fun `rejects GET for SSE and unknown methods`() = withServer { server ->
        val get = client.send(
            HttpRequest.newBuilder(URI.create(server.url)).header("Authorization", "Bearer ${server.token}").GET().build(),
            HttpResponse.BodyHandlers.ofString(),
        )
        assertEquals(405, get.statusCode())

        val unknown = post(server, """{"jsonrpc":"2.0","id":1,"method":"nope"}""")
        assertEquals(200, unknown.statusCode())
        val body = json.parseToJsonElement(unknown.body()).jsonObject
        assertEquals("-32601", body["error"]!!.jsonObject["code"]!!.jsonPrimitive.content)
    }
}
