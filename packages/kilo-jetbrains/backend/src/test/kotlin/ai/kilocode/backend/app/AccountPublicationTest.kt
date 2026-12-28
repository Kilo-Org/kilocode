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
    fun `an overlapping removed account requires exact outcome and not a global version`() {
        for (beganDuringRemoval in listOf(false, true)) {
            val account = AccountPublication()
            val early = if (beganDuringRemoval) null else account.startLogin()
            val removal = account.beginSignOut()
            val login = early ?: account.startLogin()
            assertFalse(account.canPublish(account.revision))
            account.finishSignOut(removal, true, CliAccountVersion.SignedOut)
            assertTrue(removal.settled.isCompleted)
            assertTrue(account.removalSince(login))
            account.observeVersion(newer)
            assertEquals(beganDuringRemoval, account.claim(login) != null, "unversioned legacy request order")
            assertNotNull(account.claim(login, exactOutcome = true))
        }
    }

    @Test
    fun `only an explicit account change fences held profile reads`() {
        val account = AccountPublication()
        assertFalse(account.matchesProfile(original), "unknown never matches an explicit version")
        assertTrue(account.matchesProfile(null), "an old CLI profile can publish under the host fence")
        account.observeVersion(original)
        account.observeProfile(signedIn = true, definitivelySignedOut = false)
        val held = account.revision
        account.observeVersion(null)
        account.observeVersion(original)
        assertTrue(account.canPublish(held))
        assertTrue(account.matchesProfile(original))
        account.observeVersion(newer)
        assertEquals(Phase.SIGNED_IN, account.phase)
        assertFalse(account.canPublish(held))
        assertFalse(account.matchesProfile(original))
        assertTrue(account.matchesProfile(newer))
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
