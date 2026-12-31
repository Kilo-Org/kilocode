package ai.kilocode.backend.mcp

import ai.kilocode.log.KiloLog
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import java.net.InetAddress
import java.net.InetSocketAddress
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory
import java.util.concurrent.atomic.AtomicInteger

internal data class KiloMcpTool(
    val name: String,
    val title: String,
    val description: String,
    val inputSchema: JsonObject,
)

internal interface KiloMcpServerHandle : AutoCloseable {
    val url: String
    val token: String
}

/**
 * Minimal MCP Streamable HTTP server over loopback.
 *
 * Supports the JSON-RPC subset agents need: `initialize`, `ping`, `tools/list`, and `tools/call`,
 * with Bearer token authentication. GET/DELETE answer 405 so clients do not keep an empty SSE
 * stream open.
 */
internal class KiloAgentManagerMcpServer(
    private val secret: String,
    private val tools: List<KiloMcpTool>,
    private val invoke: suspend (String, JsonObject) -> String,
    private val log: KiloLog = KiloLog.create(KiloAgentManagerMcpServer::class.java),
) : KiloMcpServerHandle {
    private val json = Json { ignoreUnknownKeys = true }
    private val http: HttpServer = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
    private val threads = AtomicInteger()
    private val executor = Executors.newFixedThreadPool(WORKERS, ThreadFactory { task ->
        Thread(task, "kilo-agent-manager-mcp-${threads.incrementAndGet()}").apply { isDaemon = true }
    })

    override val url: String
        get() = "http://127.0.0.1:${http.address.port}/mcp"

    override val token: String get() = secret

    init {
        http.executor = executor
        http.createContext("/mcp", ::handle)
        http.start()
    }

    override fun close() {
        http.stop(0)
        executor.shutdownNow()
    }

    private fun handle(exchange: HttpExchange) {
        try {
            if (!authorized(exchange)) {
                exchange.responseHeaders.add("WWW-Authenticate", "Bearer realm=\"kilo-jetbrains\"")
                respond(exchange, 401, """{"error":"unauthorized"}""")
                return
            }
            when (exchange.requestMethod.uppercase()) {
                "GET", "DELETE" -> {
                    exchange.responseHeaders.add("Allow", "POST")
                    respond(exchange, 405, "")
                }
                "POST" -> handlePost(exchange)
                else -> {
                    exchange.responseHeaders.add("Allow", "POST")
                    respond(exchange, 405, "")
                }
            }
        } catch (err: Throwable) {
            log.warn("Agent Manager MCP request failed", err)
            runCatching { respond(exchange, 500, """{"error":"internal"}""") }
        } finally {
            exchange.close()
        }
    }

    private fun authorized(exchange: HttpExchange): Boolean {
        val header = exchange.requestHeaders.getFirst("Authorization") ?: return false
        val expected = "Bearer $secret"
        return MessageDigest.isEqual(header.toByteArray(), expected.toByteArray())
    }

    private fun handlePost(exchange: HttpExchange) {
        val raw = exchange.requestBody.readNBytes(MAX_BODY + 1)
        if (raw.size > MAX_BODY) {
            respond(exchange, 413, """{"error":"request too large"}""")
            return
        }
        val root = runCatching { json.parseToJsonElement(raw.decodeToString()) as? JsonObject }.getOrNull()
        if (root == null) {
            respond(exchange, 400, errorResponse(JsonNull, -32700, "Parse error"))
            return
        }
        if (root["jsonrpc"]?.jsonPrimitive?.contentOrNull != "2.0" || root["method"]?.jsonPrimitive?.contentOrNull == null) {
            respond(exchange, 200, errorResponse(root["id"] ?: JsonNull, -32600, "Invalid Request"))
            return
        }
        val id = root["id"]
        val method = root["method"]!!.jsonPrimitive.content
        val params = root["params"] as? JsonObject ?: JsonObject(emptyMap())
        if (id == null || id is JsonNull) {
            handleNotification(method)
            respond(exchange, 202, "")
            return
        }
        val response = dispatch(id, method, params)
        respond(exchange, 200, response)
    }

    private fun handleNotification(method: String) {
        if (method != "notifications/initialized" && method != "notifications/cancelled") {
            log.info("Agent Manager MCP notification $method")
        }
    }

    private fun dispatch(id: JsonElement, method: String, params: JsonObject): String = when (method) {
        "initialize" -> {
            val requested = params["protocolVersion"]?.jsonPrimitive?.contentOrNull
            val version = requested?.takeIf { it in PROTOCOLS } ?: PROTOCOLS.first()
            resultResponse(
                id,
                buildJsonObject {
                    put("protocolVersion", version)
                    putJsonObject("capabilities") {
                        putJsonObject("tools") { put("listChanged", false) }
                    }
                    putJsonObject("serverInfo") {
                        put("name", "kilo-jetbrains-agent-manager")
                        put("version", "1.0.0")
                    }
                    put(
                        "instructions",
                        "Controls the JetBrains Kilo Agent Manager: create worktrees and cloud workspaces with " +
                            "all dialog settings, read PR status as shown in the UI, and list or run workflows in " +
                            "sessions. Pass directory to select a repository; it defaults to the active project.",
                    )
                },
            )
        }
        "ping" -> resultResponse(id, JsonObject(emptyMap()))
        "tools/list" -> resultResponse(
            id,
            buildJsonObject {
                putJsonArray("tools") {
                    for (tool in tools) {
                        add(
                            buildJsonObject {
                                put("name", tool.name)
                                put("title", tool.title)
                                put("description", tool.description)
                                put("inputSchema", tool.inputSchema)
                            },
                        )
                    }
                }
            },
        )
        "tools/call" -> callTool(id, params)
        else -> errorResponse(id, -32601, "Method not found: $method")
    }

    private fun callTool(id: JsonElement, params: JsonObject): String {
        val name = params["name"]?.jsonPrimitive?.contentOrNull
        if (name == null) return errorResponse(id, -32602, "Missing tool name")
        if (tools.none { it.name == name }) return errorResponse(id, -32602, "Unknown tool: $name")
        val args = params["arguments"] as? JsonObject ?: JsonObject(emptyMap())
        return try {
            val payload = runBlocking { invoke(name, args) }
            resultResponse(
                id,
                buildJsonObject {
                    putJsonArray("content") {
                        add(
                            buildJsonObject {
                                put("type", "text")
                                put("text", payload)
                            },
                        )
                    }
                },
            )
        } catch (err: Throwable) {
            log.warn("Agent Manager MCP tool $name failed: ${err.message}", err)
            resultResponse(
                id,
                buildJsonObject {
                    put("isError", true)
                    putJsonArray("content") {
                        add(
                            buildJsonObject {
                                put("type", "text")
                                put("text", "Error: ${err.message ?: err::class.simpleName ?: "tool failed"}")
                            },
                        )
                    }
                },
            )
        }
    }

    private fun resultResponse(id: JsonElement, result: JsonElement): String =
        buildJsonObject {
            put("jsonrpc", "2.0")
            put("id", id)
            put("result", result)
        }.toString()

    private fun errorResponse(id: JsonElement, code: Int, message: String): String =
        buildJsonObject {
            put("jsonrpc", "2.0")
            put("id", id)
            putJsonObject("error") {
                put("code", code)
                put("message", message)
            }
        }.toString()

    private fun respond(exchange: HttpExchange, status: Int, body: String) {
        val bytes = body.toByteArray()
        if (body.isNotEmpty()) {
            exchange.responseHeaders.add("Content-Type", "application/json; charset=utf-8")
        }
        exchange.responseHeaders.add("Cache-Control", "no-store")
        if (bytes.isEmpty()) {
            exchange.sendResponseHeaders(status, -1)
            return
        }
        exchange.sendResponseHeaders(status, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }

    private companion object {
        const val WORKERS = 4
        const val MAX_BODY = 4 * 1024 * 1024
        val PROTOCOLS = listOf("2025-06-18", "2025-11-25", "2025-03-26", "2024-11-05", "2024-10-07")
    }
}
