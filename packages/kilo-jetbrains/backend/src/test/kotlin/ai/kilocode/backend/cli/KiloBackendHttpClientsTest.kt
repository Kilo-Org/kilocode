package ai.kilocode.backend.cli

import ai.kilocode.backend.cli.KiloBackendHttpClients
import ai.kilocode.backend.testing.MockCliServer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.ResponseBody.Companion.asResponseBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import okio.BufferedSource
import okio.ForwardingSource
import okio.buffer
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

class KiloBackendHttpClientsTest {

    @Test
    fun `cancelling a policy lookup cancels the in-flight HTTP call before the server answers`() = runBlocking {
        val server = MockCliServer()
        val gate = CountDownLatch(1)
        server.responseGate = gate
        val port = server.start()
        val http = KiloBackendHttpClients.api("test")
        try {
            val job = launch(Dispatchers.IO) { policy(http, port, "/test") }
            assertTrue(server.awaitRequestCount("/permission/policy", 1))
            val call = http.dispatcher.runningCalls().single()
            withTimeout(3_000) { job.cancelAndJoin() }
            assertTrue(call.isCanceled())
        } finally {
            gate.countDown()
            KiloBackendHttpClients.shutdown(http)
            server.close()
        }
    }

    @Test
    fun `cancelling a policy lookup interrupts a stalled response body`() = runBlocking {
        val server = ServerSocket(0, 1, InetAddress.getLoopbackAddress())
        val headers = CompletableDeferred<Unit>()
        val closed = CompletableDeferred<Unit>()
        val held = AtomicReference<java.net.Socket?>()
        thread(isDaemon = true) {
            runCatching {
                val socket = server.accept()
                held.set(socket)
                val input = socket.getInputStream().bufferedReader()
                while (true) {
                    val line = input.readLine() ?: break
                    if (line.isEmpty()) break
                }
                socket.getOutputStream().apply {
                    write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 64\r\n\r\n{\"status\":".toByteArray())
                    flush()
                }
                headers.complete(Unit)
                val eof = try {
                    socket.getInputStream().read()
                } catch (_: IOException) {
                    -1
                }
                if (eof == -1) closed.complete(Unit)
            }
        }
        val http = KiloBackendHttpClients.api("test")
        val reading = CompletableDeferred<Unit>()
        KiloBackendHttpClients.beforeBodyRead = { reading.complete(Unit) }
        val job = launch(Dispatchers.IO) { policy(http, server.localPort, "/test") }
        try {
            withTimeout(10_000) { headers.await() }
            withTimeout(10_000) { reading.await() }
            withTimeout(3_000) { job.cancelAndJoin() }
            assertTrue(job.isCancelled)
            withTimeout(10_000) { closed.await() }
        } finally {
            KiloBackendHttpClients.beforeBodyRead = null
            job.cancel()
            KiloBackendHttpClients.shutdown(http)
            held.get()?.close()
            server.close()
        }
        Unit
    }

    @Test
    fun `api client sends correct basic auth header`() {
        val pwd = "secret123"
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("ok"))
        server.start()

        val client = KiloBackendHttpClients.api(pwd)
        try {
            val request = okhttp3.Request.Builder()
                .url(server.url("/test"))
                .build()
            client.newCall(request).execute().use { response ->
                assertEquals(200, response.code)
            }

            val recorded = server.takeRequest()
            val expected = "Basic ${Base64.getEncoder().encodeToString("kilo:$pwd".toByteArray())}"
            assertEquals(expected, recorded.getHeader("Authorization"))
        } finally {
            KiloBackendHttpClients.shutdown(client)
            server.shutdown()
        }
    }

    @Test
    fun `api client has no call or read timeout`() {
        val client = KiloBackendHttpClients.api("test")
        try {
            assertEquals(0, client.callTimeoutMillis)
            assertEquals(0, client.readTimeoutMillis)
        } finally {
            KiloBackendHttpClients.shutdown(client)
        }
    }

    @Test
    fun `api client has connect timeout`() {
        val client = KiloBackendHttpClients.api("test")
        try {
            assertTrue(client.connectTimeoutMillis > 0)
        } finally {
            KiloBackendHttpClients.shutdown(client)
        }
    }

    @Test
    fun `health client has short timeout`() {
        val client = KiloBackendHttpClients.health("test")
        try {
            assertEquals(3000, client.callTimeoutMillis)
            assertEquals(3000, client.connectTimeoutMillis)
        } finally {
            KiloBackendHttpClients.shutdown(client)
        }
    }

    @Test
    fun `health client sends correct basic auth header`() {
        val pwd = "healthpwd"
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("ok"))
        server.start()

        val client = KiloBackendHttpClients.health(pwd)
        try {
            val request = okhttp3.Request.Builder()
                .url(server.url("/global/health"))
                .build()
            client.newCall(request).execute().use { response ->
                assertEquals(200, response.code)
            }

            val recorded = server.takeRequest()
            val expected = "Basic ${Base64.getEncoder().encodeToString("kilo:$pwd".toByteArray())}"
            assertEquals(expected, recorded.getHeader("Authorization"))
        } finally {
            KiloBackendHttpClients.shutdown(client)
            server.shutdown()
        }
    }

    @Test
    fun `shutdown evicts connection pool`() {
        val client = KiloBackendHttpClients.api("test")
        KiloBackendHttpClients.shutdown(client)
        assertEquals(0, client.connectionPool.connectionCount())
    }

    @Test
    fun `cli download client keeps release download timeouts`() {
        val client = KiloBackendHttpClients.cliDownload()
        try {
            assertEquals(30_000, client.connectTimeoutMillis)
            assertEquals(120_000, client.readTimeoutMillis)
            assertEquals(120_000, client.writeTimeoutMillis)
            assertEquals(0, client.callTimeoutMillis)
        } finally {
            KiloBackendHttpClients.shutdown(client)
        }
    }

    @Test
    fun `model fetch client has bounded 15 second timeouts`() {
        val client = KiloBackendHttpClients.modelFetch()
        try {
            assertEquals(15_000, client.connectTimeoutMillis)
            assertEquals(15_000, client.readTimeoutMillis)
            assertEquals(15_000, client.callTimeoutMillis)
        } finally {
            KiloBackendHttpClients.shutdown(client)
        }
    }

    @Test
    fun `a consumed body releases the call it was tracked with`() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("{\"ok\":true}"))
        server.start()
        val client = KiloBackendHttpClients.api("secret")
        try {
            val response = client.newCall(Request.Builder().url(server.url("/data")).build()).execute()
            assertTrue(
                KiloBackendHttpClients.trackedCalls(client) > 0,
                "an executed call must be tracked until its body is read",
            )
            assertEquals("{\"ok\":true}", response.body!!.string())
            assertEquals(
                0,
                KiloBackendHttpClients.trackedCalls(client),
                "a body read through string() must release its call and body from the registry",
            )
        } finally {
            KiloBackendHttpClients.shutdown(client)
            server.shutdown()
        }
    }

    @Test
    fun `a peeked body still returns its full payload`() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("{\"ok\":true}"))
        server.start()
        val client = KiloBackendHttpClients.api("secret")
        try {
            val response = client.newCall(Request.Builder().url(server.url("/data")).build()).execute()
            assertEquals("{\"ok\":true}", response.peekBody(1024).string())
            assertEquals(
                "{\"ok\":true}",
                response.body!!.string(),
                "a second source() must read through the buffer peekBody() already filled",
            )
            assertEquals(0, KiloBackendHttpClients.trackedCalls(client))
        } finally {
            KiloBackendHttpClients.shutdown(client)
            server.shutdown()
        }
    }

    @Test
    fun `a source read to EOF stays tracked until it closes`() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("payload"))
            server.start(InetAddress.getByName("127.0.0.1"), 0)
            val client = KiloBackendHttpClients.api("test")
            try {
                val request = Request.Builder().url(server.url("/data")).build()
                client.newCall(request).execute().use { response ->
                    val body = response.body!!
                    val source = body.source()
                    assertEquals("payload", source.readUtf8())
                    assertTrue(source.exhausted())
                    assertEquals(1, KiloBackendHttpClients.trackedCalls(client), "EOF is not close")
                    source.close()
                    assertFalse(body.source().isOpen)
                    assertEquals(0, KiloBackendHttpClients.trackedCalls(client))
                    source.close()
                    body.close()
                    assertEquals(0, KiloBackendHttpClients.trackedCalls(client))
                }
            } finally {
                KiloBackendHttpClients.shutdown(client)
            }
        }
    }

    @Test
    fun `shutdown denies new access to a body peeked past EOF`() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("payload"))
            server.start(InetAddress.getByName("127.0.0.1"), 0)
            val client = KiloBackendHttpClients.api("test")
            try {
                val request = Request.Builder().url(server.url("/data")).build()
                client.newCall(request).execute().use { response ->
                    assertEquals("payload", response.peekBody(1024).string())
                    KiloBackendHttpClients.shutdown(client)
                    val source = response.body!!.source()
                    assertFalse(source.isOpen, "an oversized peek must not make a body escape shutdown")
                    assertFails { source.readUtf8() }
                }
            } finally {
                KiloBackendHttpClients.shutdown(client)
            }
        }
    }

    @Test
    fun `a source requested after close is not open`() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("0123456789abcdef"))
        server.start()
        val client = KiloBackendHttpClients.api("secret")
        try {
            val body = client.newCall(Request.Builder().url(server.url("/data")).build()).execute().body!!
            body.close()
            val source = body.source()
            assertFalse(source.isOpen, "a source installed after close must be closed too")
            assertFails { source.readUtf8() }
        } finally {
            KiloBackendHttpClients.shutdown(client)
            server.shutdown()
        }
    }

    @Test
    fun `a source obtained while or after close is closed`() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("0123456789abcdef"))
        server.start()
        val client = KiloBackendHttpClients.api("secret")
        try {
            val body = client.newCall(Request.Builder().url(server.url("/data")).build()).execute().body!!
            val obtained = mutableListOf<BufferedSource>()
            val closer = thread(isDaemon = true) { body.close() }
            repeat(50) { obtained += body.source() }
            closer.join(5_000)
            obtained += body.source()
            assertTrue(
                obtained.all { !it.isOpen },
                "no source obtained during or after close may stay open",
            )
            obtained.forEach { assertFails { it.readUtf8() } }
        } finally {
            KiloBackendHttpClients.shutdown(client)
            server.shutdown()
        }
    }

    @Test
    fun `a source requested after close is the same closed buffer`() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("0123456789abcdef"))
        server.start()
        val client = KiloBackendHttpClients.api("secret")
        try {
            val body = client.newCall(Request.Builder().url(server.url("/data")).build()).execute().body!!
            val first = body.source()
            assertEquals("01", first.readUtf8(2))
            body.close()
            val second = body.source()
            assertSame(first, second, "close() and source() must share one buffer, not install a fresh open one")
            assertFalse(second.isOpen)
            assertFails { second.readUtf8() }
        } finally {
            KiloBackendHttpClients.shutdown(client)
            server.shutdown()
        }
    }

    @Test
    fun `shutdown denies new access to a partially read body`() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("0123456789abcdef"))
            server.start(InetAddress.getByName("127.0.0.1"), 0)
            val client = KiloBackendHttpClients.api("test")
            try {
                val request = Request.Builder().url(server.url("/data")).build()
                client.newCall(request).execute().use { response ->
                    val body = response.body!!
                    val source = body.source()
                    assertEquals("01", source.readUtf8(2))
                    KiloBackendHttpClients.shutdown(client)
                    assertFalse(body.source().isOpen)
                    assertFails { body.source().readUtf8() }
                    body.close()
                    assertFalse(source.isOpen, "caller close still cleans up the original source")
                }
            } finally {
                KiloBackendHttpClients.shutdown(client)
            }
        }
    }

    @Test
    fun `shutdown does not clear a buffer while string is decoding it`() = runBlocking {
        val payload = "{\"ok\":true}"
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody(payload))
            server.start(InetAddress.getByName("127.0.0.1"), 0)
            val client = KiloBackendHttpClients.api("test")
            val eof = CompletableDeferred<Unit>()
            val release = CountDownLatch(1)
            val finished = CompletableDeferred<Result<String>>()
            val gated = client.newBuilder().addInterceptor { chain ->
                val response = chain.proceed(chain.request())
                val body = response.body!!
                val stream = object : ForwardingSource(body.source()) {
                    override fun read(sink: Buffer, byteCount: Long): Long {
                        val count = super.read(sink, byteCount)
                        if (count == -1L) {
                            // The caller's buffer is full, but readString has not decoded it yet.
                            eof.complete(Unit)
                            check(release.await(5, TimeUnit.SECONDS)) { "reader was not released at EOF" }
                        }
                        return count
                    }
                }.buffer()
                response.newBuilder().body(stream.asResponseBody(body.contentType(), body.contentLength())).build()
            }.build()
            val request = Request.Builder().url(server.url("/data")).build()
            thread(isDaemon = true) {
                finished.complete(runCatching { gated.newCall(request).execute().use { it.body!!.string() } })
            }
            try {
                withTimeout(5_000) { eof.await() }
                KiloBackendHttpClients.shutdown(client)
                release.countDown()
                assertEquals(payload, withTimeout(5_000) { finished.await() }.getOrThrow())
            } finally {
                release.countDown()
                KiloBackendHttpClients.shutdown(client)
            }
        }
    }

    @Test
    fun `shutdown cancels an in-flight blocking call`() = runBlocking {
        val server = ServerSocket(0, 1, InetAddress.getLoopbackAddress())
        val accepted = CompletableDeferred<Unit>()
        val held = AtomicReference<java.net.Socket?>()
        thread(isDaemon = true) {
            runCatching {
                val socket = server.accept()
                held.set(socket)
                accepted.complete(Unit)
            }
        }
        val client = OkHttpClient.Builder()
            .callTimeout(30, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()
        val request = Request.Builder().url("http://127.0.0.1:${server.localPort}/blocked").build()
        val finished = CompletableDeferred<Throwable?>()
        thread(isDaemon = true) {
            finished.complete(runCatching { client.newCall(request).execute().close() }.exceptionOrNull())
        }
        try {
            withTimeout(5_000) { accepted.await() }
            KiloBackendHttpClients.shutdown(client)
            // Without cancellation the call would wait out the 30s read timeout.
            val error = withTimeout(5_000) { finished.await() }
            assertNotNull(error, "a cancelled in-flight call must fail instead of waiting for its read timeout")
        } finally {
            KiloBackendHttpClients.shutdown(client)
            held.get()?.close()
            server.close()
        }
        Unit
    }

    @Test
    fun `shutdown cancels a response body stalled after its headers`() = runBlocking {
        val server = ServerSocket(0, 1, InetAddress.getLoopbackAddress())
        val headers = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        val held = AtomicReference<java.net.Socket?>()
        thread(isDaemon = true) {
            runCatching {
                val socket = server.accept()
                held.set(socket)
                val input = socket.getInputStream().bufferedReader()
                while (true) {
                    val line = input.readLine() ?: break
                    if (line.isEmpty()) break
                }
                socket.getOutputStream().apply {
                    write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 64\r\n\r\n".toByteArray())
                    flush()
                }
                headers.complete(Unit)
                release.await(60, TimeUnit.SECONDS)
            }
        }
        val client = KiloBackendHttpClients.appLoad("test", 30_000)
        val request = Request.Builder().url("http://127.0.0.1:${server.localPort}/held").build()
        val reading = CompletableDeferred<Unit>()
        val finished = CompletableDeferred<Throwable?>()
        thread(isDaemon = true) {
            val error = runCatching {
                client.newCall(request).execute().use { response ->
                    val source = response.body!!.source()
                    reading.complete(Unit)
                    source.readUtf8()
                }
            }.exceptionOrNull()
            finished.complete(error)
        }
        try {
            withTimeout(5_000) { headers.await() }
            withTimeout(5_000) { reading.await() }
            KiloBackendHttpClients.shutdown(client)
            // cancelAll no longer covers this call: headers arrived and execute returned.
            val error = withTimeout(5_000) { finished.await() }
            assertIs<IOException>(error, "shutdown must interrupt the network read, not close its buffer")
        } finally {
            release.countDown()
            KiloBackendHttpClients.shutdown(client)
            held.get()?.close()
            server.close()
        }
        Unit
    }

    @Test
    fun `shutdown refuses a call that registers after the drain`() = runBlocking {
        val client = KiloBackendHttpClients.health("test")
        val entered = CompletableDeferred<Unit>()
        val proceed = CompletableDeferred<Unit>()
        KiloBackendHttpClients.beforeRegister = {
            entered.complete(Unit)
            runBlocking { proceed.await() }
        }
        val finished = CompletableDeferred<Throwable?>()
        try {
            thread(isDaemon = true) {
                val request = Request.Builder().url("http://127.0.0.1:1/never").build()
                finished.complete(runCatching { client.newCall(request).execute().close() }.exceptionOrNull())
            }
            withTimeout(5_000) { entered.await() }
            KiloBackendHttpClients.shutdown(client)
            proceed.complete(Unit)
            val error = withTimeout(5_000) { finished.await() }
            assertNotNull(error)
            assertEquals("shut down", error.message)
        } finally {
            KiloBackendHttpClients.beforeRegister = null
            proceed.complete(Unit)
            KiloBackendHttpClients.shutdown(client)
        }
        Unit
    }

    @Test
    fun `execute after disposal is refused`() {
        val client = KiloBackendHttpClients.health("test")
        KiloBackendHttpClients.shutdown(client)
        val request = Request.Builder().url("http://127.0.0.1:1/never").build()
        val error = runCatching { client.newCall(request).execute().close() }.exceptionOrNull()
        assertNotNull(error)
        assertEquals("shut down", error.message)
    }

    @Test
    fun `bounded client applies per request timeout and preserves auth`() {
        val pwd = "boundedpwd"
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("ok"))
        server.start()

        val client = KiloBackendHttpClients.api(pwd)
        val bounded = KiloBackendHttpClients.bounded(client, 7)
        try {
            assertEquals(7_000, bounded.callTimeoutMillis)
            assertEquals(7_000, bounded.readTimeoutMillis)
            assertEquals(client.connectTimeoutMillis, bounded.connectTimeoutMillis)

            val request = okhttp3.Request.Builder().url(server.url("/global/config")).build()
            bounded.newCall(request).execute().use { response ->
                assertEquals(200, response.code)
            }
            val recorded = server.takeRequest()
            val expected = "Basic ${Base64.getEncoder().encodeToString("kilo:$pwd".toByteArray())}"
            assertEquals(expected, recorded.getHeader("Authorization"))
        } finally {
            KiloBackendHttpClients.shutdown(client)
            server.shutdown()
        }
    }
}
