package ai.kilocode.backend.app

import ai.kilocode.rpc.dto.ChatEventDto
import ai.kilocode.rpc.dto.MessageDto
import ai.kilocode.rpc.dto.MessageErrorDto
import ai.kilocode.rpc.dto.MessageTimeDto
import ai.kilocode.rpc.dto.PartDto
import ai.kilocode.rpc.dto.PartTimeDto
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive

/**
 * Projects the native v2 `conversation.*` rows Cloud delivers on the hosted `/kilo/event` feed
 * into the same [ChatEventDto]s the renderer and the saved-history read already understand.
 *
 * History (`GET /session/:id/message`) returns `readKilo2Messages` output: `{info, parts}` whose
 * part ids are `kilo2PartId(messageID, absoluteContentIndex)`. The engine's live
 * `conversation.event` text/reasoning deltas name a *kind-relative* ordinal, so they cannot be
 * keyed to a part on their own. This projector mirrors the producer's own fold
 * (`conversation-events.ts`: `indices = content indices of this kind`, `index = indices[ordinal]`)
 * and emits a full-text [ChatEventDto.PartUpdated] at the absolute part id, so streaming and a
 * later replay reconcile on `(messageID, partID)` without duplicating or reordering parts.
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

    private class LivePart(val type: String, var text: String)

    private class LiveMessage(val parts: MutableList<LivePart> = mutableListOf(), var announced: Boolean = false)

    private val messages = mutableMapOf<String, LiveMessage>()

    fun project(type: String?, request: JsonObject): List<ChatEventDto> {
        // Hosted v2 rows arrive as `{payload: {type, properties}}` or `{type, properties}`.
        val payload = (request["payload"] as? JsonObject) ?: request
        val props = (payload["properties"] as? JsonObject) ?: return emptyList()
        return when (type) {
            SOURCE -> emptyList()
            MESSAGE -> message(props)
            EVENT -> event(props)
            else -> emptyList()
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
        live.announced = true
        when (node) {
            "user", "synthetic" -> {
                val model = native["model"] as? JsonObject
                live.parts += LivePart("text", native.str("text").orEmpty())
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
                events += textPart(session, id, 0, "text", live.parts[0].text, synthetic = node == "synthetic")
            }

            "assistant", "compaction" -> {
                events += ChatEventDto.MessageUpdated(session, assistantInfo(session, id, native, created))
                if (offset == 1) {
                    // The compaction marker occupies content slot 0, exactly as history projects it.
                    live.parts += LivePart("compaction", "")
                    events += ChatEventDto.PartUpdated(session, PartDto(partId(id, 0), session, id, "compaction", time = created.start()))
                }
                val content = native["content"] as? JsonArray ?: JsonArray(emptyList())
                content.forEachIndexed { index, element ->
                    val item = element as? JsonObject ?: return@forEachIndexed
                    val part = part(session, id, partId(id, index + offset), item, created)
                    // Keep one slot per native content entry so later kind-relative ordinals map to
                    // the same absolute index history uses, even for a type this client does not render.
                    live.parts += LivePart(part?.type ?: (item.str("type") ?: "unknown"), part?.text.orEmpty())
                    if (part != null) events += ChatEventDto.PartUpdated(session, part)
                }
                if (offset == 1) events.addAll(compactionSummary(session, id, native, created))
            }

            else -> return emptyList()
        }
        return events
    }

    private fun assistantInfo(session: String, id: String, native: JsonObject, created: Double): MessageDto {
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
            cost = native.num("cost"),
            finish = native.str("finish"),
            error = error?.let { MessageErrorDto(type = it.str("type") ?: "UnknownError", message = it.str("message")) },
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
    private fun event(props: JsonObject): List<ChatEventDto> {
        val session = props.str("sessionID") ?: return emptyList()
        val event = props["event"] as? JsonObject ?: return emptyList()
        val type = event.str("type") ?: return emptyList()
        val data = event["data"] as? JsonObject ?: return emptyList()
        val messageID = data.str("assistantMessageID") ?: return emptyList()
        val ordinal = data.num("ordinal")?.toInt() ?: return emptyList()
        val kind = when {
            type.startsWith("session.text.") -> "text"
            type.startsWith("session.reasoning.") -> "reasoning"
            else -> return emptyList()
        }
        val live = messages.getOrPut(messageID) { LiveMessage() }
        val indices = live.parts.withIndex().filter { it.value.type == kind }.map { it.index }
        val index = indices.getOrNull(ordinal)
        val part = if (index == null) {
            LivePart(kind, "").also { live.parts += it }
        } else {
            live.parts[index]
        }
        val delta = data.str("delta")
        val next = if (type.endsWith(".delta") && delta != null) part.text + delta else data.str("text").orEmpty()
        part.text = next
        if (next.isEmpty()) return emptyList()
        val absolute = live.parts.indexOf(part)
        val events = mutableListOf<ChatEventDto>()
        // The controller drops a PartUpdated until the message exists, so announce a minimal
        // assistant message first. A later real `conversation.message.updated` replaces the info
        // while preserving the parts already streamed.
        if (!live.announced) {
            live.announced = true
            events += ChatEventDto.MessageUpdated(session, MessageDto(messageID, session, "assistant", MessageTimeDto(0.0)))
        }
        events += textPart(session, messageID, absolute, kind, next)
        return events
    }

    private fun textPart(session: String, messageID: String, position: Int, type: String, text: String, synthetic: Boolean? = null): ChatEventDto.PartUpdated =
        ChatEventDto.PartUpdated(session, PartDto(partId(messageID, position), session, messageID, type, text = text, synthetic = synthetic))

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
        val end = (item["time"] as? JsonObject)?.num("completed") ?: startAt
        val status = when (state.str("status")) {
            "streaming" -> "pending"
            "running" -> "running"
            "completed" -> "completed"
            else -> "error"
        }
        val output = (state["content"] as? JsonArray)?.mapNotNull { (it as? JsonObject)?.str("text") }?.joinToString("\n")
        val error = state["error"] as? JsonObject
        return PartDto(
            id = id,
            sessionID = session,
            messageID = messageID,
            type = "tool",
            tool = when (name) {
                "shell" -> "bash"
                "subagent" -> "task"
                else -> name
            },
            callID = call,
            state = status,
            title = if (status == "completed") name else null,
            input = (state["input"] as? JsonObject).scalars(),
            metadata = (state["metadata"] as? JsonObject).scalars(),
            output = if (status == "completed") output else null,
            error = if (status == "error") error?.str("message") ?: "Tool failed" else null,
            time = PartTimeDto(startAt, if (status == "pending") null else end),
        )
    }

    /** Producer display id; must match `kilo2PartId` so history and live agree. */
    private fun partId(messageID: String, position: Int): String = "${messageID}_${position.toString().padStart(6, '0')}"

    private fun Double.start(): PartTimeDto? = takeIf { it != 0.0 }?.let { PartTimeDto(start = it) }

    private fun JsonObject?.scalars(): Map<String, String> =
        this?.entries?.mapNotNull { (key, value) -> value.scalar()?.let { key to it } }?.toMap().orEmpty()

    private fun JsonElement.scalar(): String? = runCatching {
        val prim = jsonPrimitive
        prim.contentOrNull ?: prim.booleanOrNull?.toString() ?: prim.doubleOrNull?.toString()
    }.getOrNull()

    private fun JsonObject.str(key: String): String? = this[key]?.let { runCatching { it.jsonPrimitive }.getOrNull() }?.contentOrNull

    private fun JsonObject.num(key: String): Double? = this[key]?.let { runCatching { it.jsonPrimitive }.getOrNull() }?.doubleOrNull
}
