package ai.kilocode.backend.app

import ai.kilocode.backend.cli.KiloCliDataParser
import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.MessageDto
import ai.kilocode.rpc.dto.MessageErrorDto
import ai.kilocode.rpc.dto.MessageTimeDto
import ai.kilocode.rpc.dto.PartDto
import ai.kilocode.rpc.dto.PartTimeDto
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/**
 * Projects the native v2 `conversation.*` rows Cloud delivers on the hosted `/kilo/event` feed
 * into the same [ChatEventDto]s the renderer and the saved-history read already understand.
 *
 * History (`GET /session/:id/message`) returns `readKilo2Messages` output: `{info, parts}` whose
 * part ids are `kilo2PartId(messageID, absoluteContentIndex)`. The engine's live
 * `conversation.event` text/reasoning deltas name a *kind-relative* ordinal, so they cannot be
 * keyed to a part on their own. This projector translates that ordinal to the absolute part id
 * before emitting either a snapshot or an incremental update.
 *
 * Per-connection state only; one instance lives on each hosted stream attempt.
 */
internal class HostedConversationProjector {

    companion object {
        const val SOURCE = "conversation.source"
        const val MESSAGE = "conversation.message.updated"
        const val EVENT = "conversation.event"

        /** True for the Cloud native rows this projector owns; everything else stays local. */
        fun owns(type: String?): Boolean = type == SOURCE || type == MESSAGE || type == EVENT
    }

    private class LivePart(val type: String, val text: StringBuilder = StringBuilder(), var time: PartTimeDto? = null) {
        var dirty = false
    }

    private class LiveMessage {
        val parts = mutableListOf<LivePart>()
        val positions = mutableMapOf<Pair<String, Int>, Int>()
        var announced = false
        var completed = false
    }

    private val messages = mutableMapOf<String, LiveMessage>()

    fun project(type: String?, request: JsonObject, replay: Boolean = false): List<ChatEventDto> {
        // Hosted v2 rows arrive as `{payload: {type, properties}}` or `{type, properties}`.
        val payload = (request["payload"] as? JsonObject) ?: request
        val props = (payload["properties"] as? JsonObject) ?: return emptyList()
        return when (type) {
            SOURCE -> emptyList()
            MESSAGE -> message(props)
            EVENT -> event(props, replay)
            else -> emptyList()
        }
    }

    // The controller's fenced replay consumes materialized parts, not deltas.
    fun finishReplay(session: String): List<ChatEventDto.PartUpdated> = buildList {
        for ((id, message) in messages) {
            message.parts.forEachIndexed { index, part ->
                if (!part.dirty) return@forEachIndexed
                part.dirty = false
                add(textPart(session, id, index, part.type, part.text.toString(), time = part.time))
            }
        }
    }

    private fun message(props: JsonObject): List<ChatEventDto> {
        val session = props.str("sessionID") ?: return emptyList()
        val native = props["message"] as? JsonObject ?: return emptyList()
        val id = native.str("id") ?: return emptyList()
        val time = native["time"] as? JsonObject
        val created = time?.num("created") ?: 0.0
        val node = native.str("type") ?: return emptyList()
        val offset = if (node == "compaction") 1 else 0
        val events = mutableListOf<ChatEventDto>()
        val live = messages.getOrPut(id) { LiveMessage() }
        live.parts.clear()
        live.positions.clear()
        live.announced = true
        live.completed = time?.num("completed") != null || (node != "assistant" && node != "compaction")
        when (node) {
            "user", "synthetic" -> {
                val model = native["model"] as? JsonObject
                events += ChatEventDto.MessageUpdated(
                    session,
                    MessageDto(
                        id = id,
                        sessionID = session,
                        role = "user",
                        time = MessageTimeDto(created, time?.num("completed")),
                        agent = native.str("agent"),
                        providerID = model?.str("providerID"),
                        modelID = model?.str("id"),
                        parentID = props.str("parentID"),
                    ),
                )
                events += textPart(session, id, 0, "text", native.str("text").orEmpty(), synthetic = true.takeIf { node == "synthetic" })
                (native["files"] as? JsonArray)?.forEachIndexed { index, element ->
                    val file = element as? JsonObject ?: return@forEachIndexed
                    val mime = file.str("mime") ?: return@forEachIndexed
                    val source = file["source"] as? JsonObject
                    // Only inline data is displayable without a Cloud asset authorization.
                    val url = file.str("data")?.takeIf(String::isNotEmpty)?.let { "data:$mime;base64,$it" }
                        ?: source?.takeIf { it.str("type") == "uri" }?.str("uri")?.takeIf { it.startsWith("data:") }
                        ?: file.str("uri")?.takeIf { it.startsWith("data:") }
                        ?: return@forEachIndexed
                    events += ChatEventDto.PartUpdated(
                        session,
                        PartDto(partId(id, index + 1), session, id, "file", mime = mime, url = url, filename = file.str("name")),
                    )
                }
            }

            "assistant", "compaction" -> {
                val parent = props.str("parentID") ?: native.str("parentID")
                events += ChatEventDto.MessageUpdated(session, assistantInfo(session, id, native, created, parent))
                if (offset == 1) {
                    // The compaction marker occupies content slot 0, exactly as history projects it.
                    live.parts += LivePart("compaction")
                    events += ChatEventDto.PartUpdated(session, PartDto(partId(id, 0), session, id, "compaction", time = created.start()))
                }
                val content = native["content"] as? JsonArray ?: JsonArray(emptyList())
                val ordinals = mutableMapOf<String, Int>()
                content.forEachIndexed { index, element ->
                    val item = element as? JsonObject
                    val part = item?.let { part(session, id, partId(id, index + offset), it, created) }
                    // Keep one slot per native content entry so later kind-relative ordinals map to
                    // the same absolute index history uses, even for a type this client does not render.
                    if (!live.completed) {
                        val kind = item?.str("type") ?: "unknown"
                        if (kind == "text" || kind == "reasoning") {
                            val ordinal = ordinals.getOrDefault(kind, 0)
                            live.positions[kind to ordinal] = index + offset
                            ordinals[kind] = ordinal + 1
                        }
                        live.parts += LivePart(kind, StringBuilder(part?.text.orEmpty()), part?.time)
                    }
                    if (part != null) events += ChatEventDto.PartUpdated(session, part)
                }
                if (offset == 1) events.addAll(compactionSummary(session, id, native, created))
            }

            else -> return emptyList()
        }
        return events
    }

    private fun assistantInfo(session: String, id: String, native: JsonObject, created: Double, parent: String?): MessageDto {
        val model = native["model"] as? JsonObject
        val error = native["error"] as? JsonObject
        return MessageDto(
            id = id,
            sessionID = session,
            role = "assistant",
            time = MessageTimeDto(created, (native["time"] as? JsonObject)?.num("completed")),
            agent = native.str("agent"),
            providerID = model?.str("providerID"),
            modelID = model?.str("id"),
            parentID = parent,
            cost = native.num("cost"),
            tokens = KiloCliDataParser.parseTokens(native["tokens"] as? JsonObject ?: JsonObject(emptyMap())),
            finish = native.str("finish"),
            error = error?.let {
                MessageErrorDto(
                    type = if (it.str("type") == "aborted") MessageErrorDto.ABORTED else "UnknownError",
                    message = it.str("message"),
                )
            },
        )
    }

    private fun compactionSummary(session: String, id: String, native: JsonObject, created: Double): List<ChatEventDto> {
        val summary = native.str("summary")
        val completed = (native["time"] as? JsonObject)?.num("completed")
        if (completed == null || native["error"] != null || summary.isNullOrBlank()) return emptyList()
        return listOf(
            ChatEventDto.PartUpdated(session, PartDto("${partId(id, 0)}_summary", session, id, "text", text = summary, time = created.start())),
        )
    }

    /**
     * `conversation.event` carries the engine's live stream. Fold it into the message's content
     * array using the producer's kind-relative ordinal rule, then emit the part at its absolute
     * index so it matches the id a later history/replay projection produces.
     */
    private fun event(props: JsonObject, replay: Boolean): List<ChatEventDto> {
        val session = props.str("sessionID") ?: return emptyList()
        val event = props["event"] as? JsonObject ?: return emptyList()
        val type = event.str("type") ?: return emptyList()
        val data = event["data"] as? JsonObject ?: return emptyList()
        val messageID = data.str("assistantMessageID") ?: return emptyList()
        val ordinal = (data["ordinal"] as? JsonPrimitive)?.intOrNull?.takeIf { it >= 0 } ?: return emptyList()
        val kind = when {
            type.startsWith("session.text.") -> "text"
            type.startsWith("session.reasoning.") -> "reasoning"
            else -> return emptyList()
        }
        val incremental = type.endsWith(".delta")
        val delta = if (incremental) data.str("delta")?.takeIf(String::isNotEmpty) ?: return emptyList() else null
        val live = messages.getOrPut(messageID) { LiveMessage() }
        if (live.completed) return emptyList()
        val key = kind to ordinal
        val index = live.positions[key]
        val position = index ?: live.parts.size.also { live.positions[key] = it }
        val part = live.parts.getOrNull(position) ?: LivePart(kind).also { live.parts.add(it) }
        if (kind == "reasoning") {
            val start = part.time?.start ?: event.num("created") ?: 0.0
            part.time = PartTimeDto(start, if (type.endsWith(".ended")) event.num("created") ?: start else part.time?.end)
        }
        val events = mutableListOf<ChatEventDto>()
        // The controller drops a PartUpdated until the message exists, so announce a minimal
        // assistant message first. A later real `conversation.message.updated` replaces the info
        // while preserving the parts already streamed.
        if (!live.announced) {
            live.announced = true
            events += ChatEventDto.MessageUpdated(
                session,
                MessageDto(
                    id = messageID,
                    sessionID = session,
                    role = "assistant",
                    time = MessageTimeDto(0.0),
                    parentID = data.str("parentID") ?: event.str("parentID") ?: props.str("parentID"),
                ),
            )
        }
        if (delta != null) {
            part.text.append(delta)
            if (replay) {
                // Reserve the insertion position of a new part before its text is flushed at the fence.
                if (index == null) events += textPart(session, messageID, position, kind, "", time = part.time)
                part.dirty = true
                return events
            }
            // The model creates a plain text part for a bare delta; seed a typed reasoning part first.
            if (index == null && kind == "reasoning") events += textPart(session, messageID, position, kind, "", time = part.time)
            events += ChatEventDto.PartDelta(session, messageID, partId(messageID, position), "text", delta)
            return events
        }
        data.str("text")?.let { part.text.clear().append(it) }
        part.dirty = false
        events += textPart(session, messageID, position, kind, part.text.toString(), time = part.time)
        return events
    }

    private fun textPart(
        session: String, messageID: String, position: Int, type: String, text: String,
        synthetic: Boolean? = null, time: PartTimeDto? = null,
    ) = ChatEventDto.PartUpdated(session, PartDto(partId(messageID, position), session, messageID, type, text = text, synthetic = synthetic, time = time))

    private fun part(session: String, messageID: String, id: String, item: JsonObject, created: Double): PartDto? {
        val time = item["time"] as? JsonObject
        val startAt = time?.num("created") ?: created
        val end = time?.num("completed")
        return when (item.str("type")) {
            "text" -> PartDto(id, session, messageID, "text", text = item.str("text").orEmpty(), time = PartTimeDto(startAt, end))
            "reasoning" -> PartDto(id, session, messageID, "reasoning", text = item.str("text").orEmpty(), time = PartTimeDto(startAt, end))
            "tool" -> tool(session, messageID, id, item, startAt)
            else -> null
        }
    }

    private fun tool(session: String, messageID: String, id: String, item: JsonObject, startAt: Double): PartDto? {
        val call = item.str("id") ?: return null
        val name = item.str("name") ?: return null
        val state = item["state"] as? JsonObject ?: return null
        val time = item["time"] as? JsonObject
        val start = time?.num("ran") ?: startAt
        val end = time?.num("completed") ?: start
        val status = when (state.str("status")) {
            "streaming" -> "pending"
            "running" -> "running"
            "completed" -> "completed"
            "error" -> "error"
            else -> return null
        }
        val output = (state["content"] as? JsonArray)?.mapNotNull { (it as? JsonObject)?.str("text") }?.joinToString("\n")
        val error = state["error"] as? JsonObject
        val input = (state["input"] as? JsonObject).orEmpty()
        val metadata = (state["metadata"] as? JsonObject).orEmpty()
        return KiloCliDataParser.parsePart(buildJsonObject {
            put("id", id)
            put("sessionID", session)
            put("messageID", messageID)
            put("type", "tool")
            put("tool", when (name) {
                "shell" -> "bash"
                "subagent" -> "task"
                else -> name
            })
            put("callID", call)
            putJsonObject("state") {
                put("status", status)
                putJsonObject("input") {
                    input.forEach { (key, value) -> put(key, value) }
                    if (name == "subagent") (input["agent"] as? JsonPrimitive)?.takeIf { it.isString }?.let { put("subagent_type", it) }
                }
                putJsonObject("metadata") {
                    metadata.forEach { (key, value) -> put(key, value) }
                    if (name == "subagent") (metadata["sessionID"] as? JsonPrimitive)?.takeIf { it.isString }?.let { put("sessionId", it) }
                }
                if (status == "completed") {
                    put("title", name)
                    put("output", output.orEmpty())
                }
                if (status == "error") put("error", error?.str("message") ?: "Tool failed")
                if (status != "pending") putJsonObject("time") {
                    put("start", start)
                    if (status != "running") put("end", end)
                }
            }
        })
    }

    /** Producer display id; must match `kilo2PartId` so history and live agree. */
    private fun partId(messageID: String, position: Int): String = "${messageID}_${position.toString().padStart(6, '0')}"

    private fun Double.start(): PartTimeDto? = takeIf { it != 0.0 }?.let { PartTimeDto(start = it) }

    private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

    private fun JsonObject.num(key: String): Double? = (this[key] as? JsonPrimitive)?.doubleOrNull
}
