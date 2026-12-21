package ai.kilocode.backend.app

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class HostedEventTypeTest {
    @Test
    fun hostedTypes() {
        val close = "session.turn.close"
        fun kind(data: String, name: String? = null) = hostedEventType(Json.parseToJsonElement(data).jsonObject, name)

        val typed = """{"type":"session.turn.close"}"""
        assertEquals(close, kind(typed))
        assertEquals(close, kind("{}", close))
        assertEquals(close, kind(typed, "message"))
        assertEquals(close, kind(typed, ""))
        assertNull(kind("""{"properties":{"type":"session.turn.close"}}"""))
        assertNull(kind("{}", ""))
        assertNull(kind("{}", " $close"))
        assertNull(kind("{}", "$close "))
        assertNull(kind("""{"type":42}"""))
        assertEquals(close, kind("""{"type":42}""", close))
        assertEquals(close, kind("""{"type":" "}""", close))
        assertNull(kind(typed, "session.updated"))
        assertNull(kind("""{"type":"session.updated"}""", close))
        assertEquals("session.updated", kind("""{"type":"session.updated"}""", "message"))
    }
}
