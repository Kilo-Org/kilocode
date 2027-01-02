package ai.kilocode.backend.app

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Only the selected Cloud object's type and the explicit SSE name identify a hosted event. */
internal fun hostedEventType(payload: JsonObject, name: String?): String? {
    val type = (payload["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
    val event = name?.takeIf { it.isNotEmpty() && it == it.trim() }
    val close = "session.turn.close"
    if (type != null && event != null && event != "message" && event != type && (type == close || event == close)) {
        return null
    }
    return type ?: event
}
