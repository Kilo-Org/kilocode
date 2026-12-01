package ai.kilocode.backend.app

import ai.kilocode.backend.cli.KiloBackendCliManager
import ai.kilocode.backend.testing.TestLog
import ai.kilocode.rpc.dto.ManagedAccountWire
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Request
import org.junit.jupiter.api.Assumptions.assumeTrue
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private data class AccountStatus(val state: String, val displayName: String?, val reason: String?) {
    /** A cancelled managed attempt projects either signed_out or the typed failed/cancelled state. */
    fun ended(): Boolean = state == "signed_out" || (state == "failed" && reason == "cancelled")
}

/**
 * Host-side proof for the dormant UTS opt-in in the JetBrains plugin.
 *
 * The plugin is unmodified in its launcher and wire: the launcher spawns its own staged compiled CLI,
 * the spawned process inherits `KILO_CLI_TOKEN_ISSUER=uts` through the normal environment pass-through,
 * and sign-in, projection, cancel and sign-out go through the public host wire
 * (`/provider/kilo/oauth/authorize|callback`, `DELETE /provider/kilo/oauth`, `/kilo/auth-status`,
 * `/kilo/profile`, `/auth/kilo`).
 *
 * Gated on `KILO_E2E_UTS` because it needs the compiled repo CLI (`-Pkilo.cli.pinned=false`), an
 * isolated OS credential store (D-Bus Secret Service) and the shared loopback UTS stack. CI runs it as
 * a skip; the work VM runs it as the proof. It never prints or returns credential material.
 */
class JbUtsHostE2eTest {

    @Test
    fun `uts opt-in signs in through the plugin and revokes the local grant on sign-out`() = withProof { svc, probe, log ->
        assertEquals("signed_out", probe.status().state, "a fresh isolated store must start signed out")

        val device = svc.startLogin(null)
        note(
            "authorize issuerMatches=${device.verificationUrl.startsWith(ISSUER)} codePresent=${device.code != null} " +
                "attemptPresent=${device.attemptID != null} expiresIn=${device.expiresIn}",
        )
        assertTrue(
            device.verificationUrl.startsWith(ISSUER),
            "authorize must point at the CLI-owned UTS issuer",
        )
        assertNotNull(device.code, "the default host method is the RFC 8628 device flow and must carry a user code")
        assertTrue(USER_CODE.matches(device.code!!), "unexpected device user code shape")
        assertNotNull(device.attemptID, "a managed authorize must name its attempt")
        assertEquals("pending", probe.status().state, "an unapproved device code must project pending")

        probe.approve(device.code!!)
        val profile = svc.completeLogin(null, device.attemptID)
        assertNotNull(profile, "completion must return the signed-in profile; logs=${log.messages.takeLast(30)}")
        val email = profile.profile.email
        val name = profile.profile.name
        note("completed login email=$email name=$name")

        val signedIn = probe.status()
        assertEquals("signed_in", signedIn.state, "completion must project signed_in")
        assertEquals(name ?: email, signedIn.displayName, "the managed status display name must be the signed-in identity")

        val state = svc.appState.first { it is KiloAppState.Ready } as KiloAppState.Ready
        assertEquals(email, state.data.profile?.profile?.email, "the plugin app state must project the signed-in account")
        assertEquals(name, state.data.profile?.profile?.name, "the plugin app state must carry the display name")
        assertFalse(probe.wire.any { it.contains("kilo_rt_") }, "the host wire must never carry a refresh token")
        assertFalse(probe.wire.any { it.contains("eyJ") }, "the host wire must never carry an access token")
        assertFalse(probe.wire.any { it.contains("device_code") }, "the host wire must never carry the device secret")
        assertFalse(probe.wire.any { it.contains("refresh_token") }, "the host wire must never carry refresh material")
        scanForCredentials(log.messages + probe.transcript, "plugin/CLI logs")

        assertTrue(svc.logout(), "sign-out must report the credential removal")
        val after = probe.status()
        assertEquals("signed_out", after.state, "sign-out must project signed_out")
        assertNull(after.displayName, "a signed-out status must not keep the display name")
        assertTrue(svc.refreshAccountOrFailure(), "no profile may survive sign-out")
        assertEquals(0, probe.secretItems(), "the UTS grant must be removed from the OS credential store")
        note("signed out; credential-store items=${probe.secretItems()}")
    }

    @Test
    fun `host cancel ends the exact pending attempt and a late approval cannot republish`() = withProof { svc, probe, log ->
        val first = svc.startLogin(null)
        assertNotNull(first.code, "device flow must carry a user code")
        assertNotNull(first.attemptID, "a managed authorize must name its attempt so cancel can be exact")
        assertEquals("pending", probe.status().state)

        // Cancel with no active grant must still end the attempt.
        assertTrue(svc.cancelLogin(first.attemptID), "host cancel must reach the managed CLI")
        val cancelled = probe.status()
        assertTrue(cancelled.ended(), "cancel must end the pending attempt, got ${cancelled.state}/${cancelled.reason}")
        val approved = probe.approveAllowingRefusal(first.code!!)
        note("approval of the cancelled challenge accepted=$approved")
        val failure = runCatching { svc.completeLogin(null, first.attemptID) }
        note("stale completion -> ${failure.exceptionOrNull()?.let { "${it::class.java.simpleName}: ${it.message}" } ?: failure.getOrNull()?.profile?.email}")
        assertNull(failure.getOrNull(), "a cancelled attempt must not return a profile")
        assertNotNull(failure.exceptionOrNull(), "a cancelled attempt must fail typed, not be ignored")
        assertTrue(probe.status().ended(), "a late approval must not republish a session")
        assertEquals(0, probe.secretItems(), "a cancelled attempt must leave no credential-store grant")
        scanForCredentials(log.messages + probe.transcript, "plugin/CLI logs")
    }

    @Test
    fun `cancelling an older attempt leaves the newer pending attempt alone`() = withProof { svc, probe, log ->
        val older = svc.startLogin(null)
        assertNotNull(older.attemptID, "first managed authorize must name its attempt")
        assertEquals("pending", probe.status().state)
        assertTrue(svc.cancelLogin(older.attemptID), "host cancel must reach the managed CLI")
        assertTrue(probe.status().ended(), "cancelling the older attempt must end it")

        // A new attempt can now start; cancelling the superseded id again must not end it.
        val newer = svc.startLogin(null)
        assertNotNull(newer.attemptID, "second managed authorize must name its attempt")
        assertNotEquals(older.attemptID, newer.attemptID, "each managed attempt must be distinct")
        assertEquals("pending", probe.status().state, "the newer attempt must be pending")
        svc.cancelLogin(older.attemptID)
        assertEquals("pending", probe.status().state, "cancelling a superseded attempt must not end the newer one")
        probe.approve(newer.code!!)
        val profile = svc.completeLogin(null, newer.attemptID)
        assertNotNull(profile, "the newer attempt must still complete; logs=${log.messages.takeLast(30)}")
        assertEquals("signed_in", probe.status().state)
        assertTrue(svc.logout())
        assertEquals("signed_out", probe.status().state)
        assertEquals(0, probe.secretItems())
        scanForCredentials(log.messages + probe.transcript, "plugin/CLI logs")
    }

    @Test
    fun `delayed approval past the legacy bound still signs in`() = withProof { svc, probe, log ->
        assumeTrue(System.getenv("KILO_E2E_DELAYED") != null, "delayed-approval arm only")
        val device = svc.startLogin(null)
        assertNotNull(device.code, "device flow must carry a user code")
        assertNotNull(device.attemptID, "a managed authorize must name its attempt")
        assertEquals("pending", probe.status().state)
        // The legacy bound was 15s; the real callback must keep waiting.
        Thread.sleep(18_000)
        assertEquals("pending", probe.status().state, "the attempt must still be pending after the old bound")
        probe.approve(device.code!!)
        val profile = svc.completeLogin(null, device.attemptID)
        assertNotNull(profile, "approval after the legacy bound must still complete; logs=${log.messages.takeLast(30)}")
        assertEquals("signed_in", probe.status().state)
        assertTrue(svc.logout())
        assertEquals("signed_out", probe.status().state)
        assertEquals(0, probe.secretItems())
        scanForCredentials(log.messages + probe.transcript, "plugin/CLI logs")
    }

    @Test
    fun `an actual rate limit surfaces a bounded retry`() = withProof { svc, probe, log ->
        assumeTrue(System.getenv("KILO_E2E_EXPECT_429") != null, "429 arm only")
        val failure = runCatching { svc.startLogin(null) }
        val error = failure.exceptionOrNull()
        assertNotNull(error, "with the device cap filled, authorize must be refused")
        val seconds = ManagedAccountWire.rateLimitedSeconds(error.message)
        note("rate limited seconds=${seconds ?: "missing"}")
        assertNotNull(seconds, "the 429 must carry a bounded Retry-After: ${error.message}")
        assertTrue(seconds in 0..3600, "Retry-After must be bounded")
        scanForCredentials(log.messages + probe.transcript, "plugin/CLI logs")
    }

    // ---------------------------------------------------------------- harness ----

    private fun withProof(body: suspend (KiloBackendAppService, Probe, TestLog) -> Unit) {
        assumeTrue(
            System.getenv("KILO_E2E_UTS") != null,
            "set KILO_E2E_UTS=1 (with the shared UTS stack) to run the JetBrains UTS host proof",
        )
        assertTrue(
            System.getenv("KILO_CLI_TOKEN_ISSUER") == "uts",
            "the proof must run the spawned CLI with KILO_CLI_TOKEN_ISSUER=uts so the opt-in travels through the launcher",
        )
        val log = TestLog()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val manager = KiloBackendCliManager(log = log)
        val service = KiloBackendAppService.create(scope, manager, log)
        try {
            runBlocking {
                service.connect()
                service.awaitReady(TIMEOUT_MS)
                val ready = service.appState.value as KiloAppState.Ready
                note("app ready on CLI port=${service.port} profile=${ready.data.profile?.profile?.email ?: "none"}")
                note("spawned cli ${manager.process()?.let { spawnedBinary(it.pid()) } ?: "pid unknown"}")
                val probe = Probe(service)
                if (probe.status().state == "signed_in") {
                    assertTrue(service.logout(), "the proof must start from a signed-out account")
                    note("reset a leftover signed-in account")
                }
                body(service, probe, log)
            }
        } finally {
            runCatching { service.dispose() }
            scope.cancel()
        }
    }

    private inner class Probe(private val svc: KiloBackendAppService) {
        val wire: MutableList<String> = mutableListOf()
        val transcript: MutableList<String> = mutableListOf()

        /** Raw host-facing status read, exactly the endpoint the UI's status source uses. */
        fun status(): AccountStatus {
            val call = svc.http!!.newCall(
                Request.Builder().url("http://127.0.0.1:${svc.port}/kilo/auth-status").get().build(),
            )
            call.execute().use { response ->
                assertEquals(200, response.code, "GET /kilo/auth-status must answer 200")
                val text = response.body?.string().orEmpty()
                wire += text
                transcript += text
                val uts = Json.parseToJsonElement(text).jsonObject["uts"]?.jsonObject
                assertNotNull(uts, "status must carry the managed uts projection")
                val state = uts["state"]?.jsonPrimitive?.contentOrNull
                assertNotNull(state, "status uts projection must carry a state")
                return AccountStatus(
                    state,
                    uts["displayName"]?.jsonPrimitive?.contentOrNull,
                    uts["reason"]?.jsonPrimitive?.contentOrNull,
                )
            }
        }

        fun approve(userCode: String) {
            assertTrue(approveProcess(userCode), "the shared UTS stack did not approve the device challenge")
        }

        fun approveAllowingRefusal(userCode: String): Boolean = approveProcess(userCode)

        private fun approveProcess(userCode: String): Boolean {
            val helper = System.getenv("KILO_E2E_APPROVE")?.takeIf { it.isNotBlank() }
                ?: error("set KILO_E2E_APPROVE to the shared stack's RFC 8628 approval helper")
            val process = ProcessBuilder(helper, userCode).redirectErrorStream(true).start()
            val output = process.inputStream.bufferedReader().readText()
            val done = process.waitFor(APPROVE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            if (!done) process.destroyForcibly()
            transcript += output
            note("approve helper done=$done exit=${runCatching { process.exitValue() }.getOrNull()} out=${output.trim()}")
            return done && process.exitValue() == 0
        }

        /** Number of UTS credential items in the session Secret Service, read without values. */
        fun secretItems(): Int {
            val process = ProcessBuilder(
                "gdbus", "call", "--session",
                "--dest", "org.freedesktop.secrets",
                "--object-path", "/org/freedesktop/secrets",
                "--method", "org.freedesktop.Secret.Service.SearchItems",
                "{'service': '$SECRET_SERVICE'}",
            ).redirectErrorStream(true).start()
            val out = process.inputStream.bufferedReader().readText()
            process.waitFor(10, TimeUnit.SECONDS)
            transcript += out
            val match = SECRET_ITEMS.find(out) ?: error("unexpected Secret Service reply")
            val unlocked = match.groupValues[2]
            return if (unlocked.isBlank()) 0 else unlocked.split(",").size
        }
    }

    /** The executable the launcher actually spawned, with its SHA256, so a stale resolver cannot pass. */
    private fun spawnedBinary(pid: Long): String {
        val exe = runCatching { File("/proc/$pid/exe").canonicalPath }.getOrNull() ?: return "pid=$pid exe unknown"
        val sha = runCatching {
            val process = ProcessBuilder("sha256sum", exe).redirectErrorStream(true).start()
            val text = process.inputStream.bufferedReader().readText().substringBefore(' ')
            process.waitFor(60, TimeUnit.SECONDS)
            if (process.exitValue() == 0) text else null
        }.getOrNull()
        return "pid=$pid exe=$exe sha256=${sha ?: "unknown"}"
    }

    private suspend fun KiloBackendAppService.refreshAccountOrFailure(): Boolean =
        runCatching { refreshAccount() }.let { it.isFailure || it.getOrNull() == null }

    private fun note(text: String) {
        println("[jb-uts] $text")
        val out = System.getenv("KILO_E2E_OUT")?.takeIf { it.isNotBlank() } ?: return
        File(out).appendText("[jb-uts] $text\n")
    }

    private fun scanForCredentials(text: List<String>, source: String) {
        val joined = text.joinToString("\n")
        assertFalse(joined.contains("kilo_rt_"), "$source leaked a refresh token")
        assertFalse(joined.contains("eyJ"), "$source leaked an access token")
        assertFalse(joined.contains("device_code\":"), "$source leaked the device secret")
        assertFalse(joined.contains("refresh_token\":"), "$source leaked refresh material")
        assertFalse(joined.contains("PRIVATE KEY"), "$source leaked a private key")
        assertFalse(joined.contains("DPoP"), "$source leaked a DPoP proof")
    }

    private companion object {
        const val TIMEOUT_MS = 240_000L
        const val APPROVE_TIMEOUT_SECONDS = 60L
        const val SECRET_SERVICE = "ai.kilo.cli.uts"
        val ISSUER: String = System.getenv("KILO_E2E_ISSUER") ?: "http://localhost:8800/"
        val USER_CODE = Regex("^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$")
        val SECRET_ITEMS = Regex("""\((@ao )?\[([^\]]*)\]""")
    }
}
