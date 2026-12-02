package ai.kilocode.backend.cli

import com.intellij.openapi.application.ApplicationManager
import com.intellij.util.net.JdkProxyProvider
import com.intellij.util.net.ssl.CertificateManager
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.Credentials
import okhttp3.Dispatcher
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.ForwardingSource
import okio.buffer
import java.net.InetSocketAddress
import java.net.Proxy
import java.io.IOException
import java.util.Base64
import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.TimeUnit
import java.net.Authenticator as JdkAuthenticator

/**
 * Factory for the OkHttp clients used by the plugin.
 *
 * Localhost clients ([api], [appLoad], [health]) talk only to the spawned CLI on
 * `127.0.0.1`, bundle Basic Auth via an interceptor, and deliberately stay off the
 * IntelliJ proxy stack so loopback traffic is never routed through a proxy.
 *
 * External clients ([cliDownload], [modelFetch]) reach the public internet (GitHub
 * releases, user-supplied provider URLs) and are wired to the IDE's configured
 * certificate store and proxy via [externalBuilder] so they work on corporate
 * networks that MITM TLS or require an authenticated proxy.
 */
object KiloBackendHttpClients {

    private const val CONNECT_TIMEOUT_MS = 10_000L
    private const val HEALTH_TIMEOUT_MS = 3_000L
    private const val CONCURRENCY = 256

    // Weak keys: a client that is dropped without [shutdown] must not stay pinned by
    // this map with its pooled connections. An entry survives while its caller holds
    // the client, which is exactly when [shutdown] can still reach it.
    private val registries: MutableMap<OkHttpClient, CallRegistry> =
        Collections.synchronizedMap(WeakHashMap())

    // Test seam: holds a call before admission so a shutdown can interleave.
    @Volatile internal var beforeRegister: (() -> Unit)? = null

    /**
     * Tracks calls until their response body closes. [Dispatcher.cancelAll] forgets a
     * synchronous call as soon as [Call.execute] returns, and [ConnectionPool.evictAll]
     * skips the active connection, so a generated client stalled while reading the body
     * would otherwise outlive shutdown until its own timeout.
     */
    private class CallRegistry : Interceptor {
        private val lock = Any()
        private var closed = false
        private val calls = mutableListOf<Call>()
        private val bodies = mutableListOf<ResponseBody>()

        override fun intercept(chain: Interceptor.Chain): Response {
            KiloBackendHttpClients.beforeRegister?.invoke()
            val call = chain.call()
            synchronized(lock) {
                if (closed) throw IOException("shut down")
                calls += call
            }
            val response = try {
                chain.proceed(chain.request())
            } catch (error: Throwable) {
                untrack(call, null)
                throw error
            }
            val body = response.body ?: run {
                untrack(call, null)
                return response
            }
            val tracked = TrackedBody(call, body)
            // Register under the registry lock, but close outside it: close() takes
            // sourceLock and then the registry lock again, so the reverse order here
            // would deadlock against a concurrent close().
            val registered = synchronized(lock) {
                if (closed) false else {
                    bodies += tracked
                    true
                }
            }
            if (!registered) {
                runCatching { tracked.close() }
                throw IOException("shut down")
            }
            return response.newBuilder().body(tracked).build()
        }

        /**
         * One tracked response body. [source] is built once and [closed] is the single
         * state that close() and source() both check, so a source() racing close() can
         * never install a readable buffer. [shutdown] closes this wrapper, not only the
         * delegate, so buffered bytes are unreadable once the client is shut down.
         */
        private inner class TrackedBody(
            private val call: Call,
            private val delegate: ResponseBody,
        ) : ResponseBody() {
            private val sourceLock = Any()
            private var source: BufferedSource? = null
            private var closed = false

            override fun contentType() = delegate.contentType()
            override fun contentLength() = delegate.contentLength()

            // One buffer per body, like a plain ResponseBody: peekBody() and a later
            // string() must read through the same buffer, or bytes held there are lost.
            override fun source(): BufferedSource = synchronized(sourceLock) {
                source ?: trackingSource().also {
                    if (closed) runCatching { it.close() }
                    source = it
                }
            }

            override fun close() {
                synchronized(sourceLock) {
                    if (closed) return
                    closed = true
                    val current = source ?: trackingSource().also { source = it }
                    runCatching { current.close() }
                }
                try {
                    delegate.close()
                } finally {
                    untrack(call, this)
                }
            }

            /**
             * Body readers close and exhaust the delegated source, not this wrapper, so a
             * body read through [ResponseBody.string] would otherwise stay tracked together
             * with the call that holds its client. Release on close or end of stream.
             */
            private fun trackingSource(): BufferedSource =
                object : ForwardingSource(delegate.source()) {
                    override fun read(sink: Buffer, byteCount: Long): Long {
                        val read = super.read(sink, byteCount)
                        if (read == -1L) untrack(call, this@TrackedBody)
                        return read
                    }

                    override fun close() {
                        try {
                            super.close()
                        } finally {
                            untrack(call, this@TrackedBody)
                        }
                    }
                }.buffer()
        }

        fun trackedCount(): Int = synchronized(lock) { calls.size + bodies.size }

        private fun untrack(call: Call, body: ResponseBody?) = synchronized(lock) {
            calls.remove(call)
            if (body != null) bodies.remove(body)
        }

        /** Atomically refuses new calls and hands their ownership to the caller. */
        fun closeAdmission(): Pair<List<Call>, List<ResponseBody>> = synchronized(lock) {
            closed = true
            val ownedCalls = calls.toList()
            val ownedBodies = bodies.toList()
            calls.clear()
            bodies.clear()
            ownedCalls to ownedBodies
        }
    }

    private fun tracked(builder: OkHttpClient.Builder): OkHttpClient {
        val registry = CallRegistry()
        val client = builder.addInterceptor(registry).build()
        registries[client] = registry
        return client
    }

    /** Test seam: calls and bodies the client is still holding for shutdown. */
    internal fun trackedCalls(client: OkHttpClient): Int =
        registries[client]?.trackedCount() ?: 0

    /** API client — no call/read timeout (SSE and long-running ops). */
    fun api(password: String): OkHttpClient = tracked(
        OkHttpClient.Builder()
            .addInterceptor(auth(password))
            // Discovery holds one SSE request per Cloud workspace, exceeding OkHttp's five per host.
            .dispatcher(Dispatcher().apply {
                maxRequests = CONCURRENCY
                maxRequestsPerHost = CONCURRENCY
            })
            .connectTimeout(CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .callTimeout(0, TimeUnit.MILLISECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS),
    )

    /** App-load client — bounded timeout for required startup REST calls. */
    fun appLoad(password: String, timeoutMs: Long): OkHttpClient {
        val timeout = timeoutMs.coerceAtLeast(1L)
        return tracked(
            OkHttpClient.Builder()
                .addInterceptor(auth(password))
                .connectTimeout(CONNECT_TIMEOUT_MS.coerceAtMost(timeout), TimeUnit.MILLISECONDS)
                .callTimeout(timeout, TimeUnit.MILLISECONDS)
                .readTimeout(timeout, TimeUnit.MILLISECONDS)
                .connectionPool(ConnectionPool(2, 30, TimeUnit.SECONDS)),
        )
    }

    /** Health client — short timeout, dedicated connection pool. */
    fun health(password: String): OkHttpClient = tracked(
        OkHttpClient.Builder()
            .addInterceptor(auth(password))
            .connectTimeout(HEALTH_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .callTimeout(HEALTH_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .connectionPool(ConnectionPool(1, 30, TimeUnit.SECONDS)),
    )

    /** CLI download client — platform TLS/proxy settings for GitHub release traffic. */
    fun cliDownload(): OkHttpClient = externalBuilder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .build()

    /** Model fetch client — platform TLS/proxy settings for user-supplied provider URLs. */
    fun modelFetch(): OkHttpClient = externalBuilder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .callTimeout(15, TimeUnit.SECONDS)
        .build()

    /** Derive a per-request bounded client from an existing one, preserving auth/interceptors. */
    fun bounded(client: OkHttpClient, timeoutSeconds: Long): OkHttpClient {
        val timeout = timeoutSeconds.coerceAtLeast(1L)
        return client.newBuilder()
            .callTimeout(timeout, TimeUnit.SECONDS)
            .readTimeout(timeout, TimeUnit.SECONDS)
            .build()
    }

    /**
     * Builder for outbound internet requests wired to the IDE certificate store and proxy.
     *
     * When no IntelliJ application is available (unit tests, early bootstrap) the platform
     * services cannot be resolved, so a bare builder is returned unchanged.
     */
    fun externalBuilder(): OkHttpClient.Builder {
        val builder = OkHttpClient.Builder()
        ApplicationManager.getApplication() ?: return builder
        val cert = CertificateManager.getInstance()
        val proxy = JdkProxyProvider.getInstance()
        return builder
            .sslSocketFactory(cert.sslContext.socketFactory, cert.trustManager)
            .proxySelector(proxy.proxySelector)
            .proxyAuthenticator(proxyAuth(proxy.authenticator))
    }

    /** Refuse new calls, cancel tracked calls and bodies, then shut down dispatcher and pool. */
    fun shutdown(client: OkHttpClient) {
        // Admission is closed atomically with taking ownership: a call registered
        // after the drain, or execute() after disposal, is refused instead of
        // escaping with a body that shutdown can no longer close.
        registries.remove(client)?.closeAdmission()?.let { (calls, bodies) ->
            calls.forEach { runCatching { it.cancel() } }
            bodies.forEach { runCatching { it.close() } }
        }
        client.dispatcher.cancelAll()
        client.dispatcher.executorService.shutdown()
        client.connectionPool.evictAll()
    }

    private fun auth(password: String): Interceptor {
        val header = "Basic ${Base64.getEncoder().encodeToString("kilo:$password".toByteArray())}"
        return Interceptor { chain ->
            chain.proceed(
                chain.request().newBuilder()
                    .header("Authorization", header)
                    .build()
            )
        }
    }

    /** Answer proxy 407 challenges using the IDE's proxy credentials, without touching global auth state. */
    private fun proxyAuth(auth: JdkAuthenticator): okhttp3.Authenticator = okhttp3.Authenticator { route, response ->
        if (response.code != 407) return@Authenticator null
        val addr = (route?.proxy ?: Proxy.NO_PROXY).address() as? InetSocketAddress ?: return@Authenticator null
        val url = response.request.url
        response.challenges().firstNotNullOfOrNull { challenge ->
            if (!"Basic".equals(challenge.scheme, ignoreCase = true)) return@firstNotNullOfOrNull null
            val pwd = auth.requestPasswordAuthenticationInstance(
                addr.hostString,
                addr.address,
                addr.port,
                url.scheme,
                challenge.realm,
                challenge.scheme,
                url.toUrl(),
                JdkAuthenticator.RequestorType.PROXY,
            ) ?: return@firstNotNullOfOrNull null
            response.request.newBuilder()
                .header("Proxy-Authorization", Credentials.basic(pwd.userName, String(pwd.password), challenge.charset))
                .build()
        }
    }
}
