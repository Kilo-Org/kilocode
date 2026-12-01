package ai.kilocode.backend.app

import ai.kilocode.backend.app.AccountPublication.Phase
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class AccountPublicationTest {
    private val original = CliAccountVersion.Active("original")
    private val newer = CliAccountVersion.Active("newer")

    @Test
    fun `account phase and event decide which reads can publish`() {
        data class Row(
            val phase: Phase,
            val event: (AccountPublication) -> Unit,
            val next: Phase,
            val heldCanPublish: Boolean,
        )
        val rows = listOf(
            Row(Phase.SIGNED_IN, {}, Phase.SIGNED_IN, true),
            Row(Phase.SIGNED_IN, { it.beginSignOut() }, Phase.SIGNING_OUT, false),
            Row(Phase.SIGNING_OUT, { it.finishSignOut(it.signOut!!, false, null) }, Phase.SIGNED_IN, false),
            Row(Phase.SIGNING_OUT, { it.finishSignOut(it.signOut!!, true, CliAccountVersion.SignedOut) }, Phase.SIGNED_OUT, false),
            Row(Phase.SIGNED_IN, { it.observeProfile(false, true) }, Phase.SIGNED_OUT, false),
            Row(Phase.SIGNED_IN, { it.observeProfile(false, false) }, Phase.SIGNED_IN, true),
            Row(Phase.SIGNED_OUT, { assertNotNull(it.claim(it.startLogin())) }, Phase.SIGNED_IN, false),
            Row(Phase.SIGNED_IN, { assertNotNull(it.claim(it.startLogin())) }, Phase.SIGNED_IN, false),
            Row(Phase.SIGNED_IN, { it.reset() }, Phase.UNKNOWN, false),
        )
        for ((phase, event, next, allowed) in rows) {
            val account = AccountPublication()
            account.observeProfile(phase != Phase.SIGNED_OUT, phase == Phase.SIGNED_OUT)
            if (phase == Phase.SIGNING_OUT) account.beginSignOut()
            assertEquals(phase, account.phase)
            val held = account.revision
            event(account)
            assertEquals(next, account.phase)
            assertEquals(allowed, account.canPublish(held), "$phase → $next")
            assertEquals(next != Phase.SIGNING_OUT, account.canPublish(account.revision))
        }
    }

    @Test
    fun `overlapping login claims require a distinct observed version or newer request order`() {
        data class Row(
            val before: CliAccountVersion?,
            val observed: CliAccountVersion.Active?,
            val startedAfterRemove: Boolean,
            val claims: Boolean,
        )
        val rows = listOf(
            Row(original, original, false, false),
            Row(original, newer, false, true),
            Row(original, null, false, false),
            Row(null, newer, false, false),
            Row(null, null, false, false),
            Row(null, null, true, true),
        )
        for ((before, observed, beganAfterRemove, claims) in rows) {
            val account = AccountPublication()
            account.observeVersion(before)
            val early = if (beganAfterRemove) null else account.startLogin()
            val removal = account.beginSignOut()
            val login = early ?: account.startLogin()
            assertFalse(account.canPublish(account.revision))
            account.finishSignOut(removal, true, null)
            assertTrue(removal.settled.isCompleted)
            assertEquals(claims, account.claim(login, observed) != null, "before=$before observed=$observed newerRequest=$beganAfterRemove")
        }
    }

    @Test
    fun `only explicit terminal status carries a known CLI version`() {
        data class Row(val uts: String?, val phase: Phase, val version: CliAccountVersion? = null)
        val rows = listOf(
            Row(null, Phase.UNKNOWN),
            Row("""{"state":"signed_in"}""", Phase.SIGNED_IN),
            Row("""{"state":"signed_in","version":"original"}""", Phase.SIGNED_IN, original),
            Row("""{"state":"signed_in","version":5}""", Phase.SIGNED_IN),
            Row("""{"state":"signed_out"}""", Phase.SIGNED_OUT),
            Row("""{"state":"signed_out","version":null}""", Phase.SIGNED_OUT, CliAccountVersion.SignedOut),
            Row("""{"state":"failed","reason":"inactive","version":null}""", Phase.SIGNED_OUT, CliAccountVersion.SignedOut),
            Row("""{"state":"pending","version":null}""", Phase.UNKNOWN),
            Row("""{"state":"failed","reason":"revocation_pending","version":null}""", Phase.UNKNOWN),
        )
        for ((uts, phase, version) in rows) {
            val wire = if (uts == null) """{"authenticated":false}""" else """{"authenticated":false,"uts":$uts}"""
            val status = assertNotNull(parseManagedAuthStatus(wire))
            assertEquals(phase, status.phase, wire)
            assertEquals(version, status.version, wire)
        }
    }
}
