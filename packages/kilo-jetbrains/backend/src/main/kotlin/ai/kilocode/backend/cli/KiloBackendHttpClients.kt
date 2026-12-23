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
import okio.Source
import okio.Timeout
import okio.buffer
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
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

    // An idle client that is dropped without shutdown need not remain in the registry.
    private val registries: MutableMap<OkHttpClient, CallRegistry> =
        Collections.synchronizedMap(WeakHashMap())

    // Test seam: holds a call before admission so a shutdown can interleave.
    @Volatile internal var beforeRegister: (() -> Unit)? = null
    @Volatile internal var beforeBodyRead: (() -> Unit)? = null

    /**
     * Tracks calls until their response body closes. [Dispatcher.cancelAll] forgets a
     * synchronous call as soon as [Call.execute] returns, and [ConnectionPool.evictAll]
     * skips the active connection, so a generated client stalled while reading the body
     * would otherwise outlive shutdown until its own timeout.
     */
    private class CallRegistry : Interceptor {
        private val lock = Any()
        // A null registry closes admission and access to bodies without touching
        // any buffer that a reader may still be using.
        @Volatile private var calls: MutableSet<Call>? = mutableSetOf()

        override fun intercept(chain: Interceptor.Chain): Response {
            KiloBackendHttpClients.beforeRegister?.invoke()
            val call = chain.call()
            synchronized(lock) {
                val active = calls ?: throw IOException("shut down")
                active += call
            }
            val response = try {
                chain.proceed(chain.request())
            } catch (error: Throwable) {
                untrack(call)
                throw error
            }
            val body = response.body ?: run {
                untrack(call)
                return response
            }
            if (calls == null) {
                runCatching { body.close() }
                throw IOException("shut down")
            }
            return response.newBuilder().body(TrackedBody(call, body)).build()
        }

        /** EOF does not close the body: peekBody() can reach it without consuming the buffer. */
        private inner class TrackedBody(
            private val call: Call,
            private val delegate: ResponseBody,
        ) : ResponseBody() {
            private val sourceLock = Any()
            private var stream: BufferedSource? = null
            private var denied: BufferedSource? = null
            private var closed = false

            override fun contentType() = delegate.contentType()
            override fun contentLength() = delegate.contentLength()

            // One buffer per body, like a plain ResponseBody: peekBody() and a later
            // string() must read through the same buffer, or bytes held there are lost.
            override fun source(): BufferedSource = synchronized(sourceLock) {
                denied ?: if (calls == null && !closed) {
                    ClosedSource.buffer().also {
                        it.close()
                        denied = it
                    }
                } else stream()
            }

            override fun close() {
                synchronized(sourceLock) {
                    if (closed) return
                    // Use the real stream for caller-driven cleanup even after shutdown.
                    runCatching { stream().close() }.onFailure { if (it !is IOException) throw it }
                }
            }

            private fun stream(): BufferedSource = stream ?:
                object : ForwardingSource(delegate.source()) {
                    private var readStarted = false

                    override fun read(sink: Buffer, byteCount: Long): Long {
                        if (!readStarted) {
                            readStarted = true
                            KiloBackendHttpClients.beforeBodyRead?.invoke()
                        }
                        return super.read(sink, byteCount)
                    }

                    override fun close() {
                        synchronized(sourceLock) {
                            if (closed) return
                            closed = true
                        }
                        try {
                            super.close()
                        } finally {
                            untrack(call)
                        }
                    }
                }.buffer().also { stream = it }
        }

        fun trackedCount(): Int = synchronized(lock) { calls?.size ?: 0 }

        private fun untrack(call: Call) = synchronized(lock) { calls?.remove(call) }

        /** Atomically refuses new calls and transfers ownership of the set. */
        fun closeAdmission(): Set<Call> = synchronized(lock) {
            val active = calls ?: return emptySet()
            calls = null
            active
        }
    }

    private object ClosedSource : Source {
        override fun read(sink: Buffer, byteCount: Long): Long = error("closed")
        override fun timeout(): Timeout = Timeout.NONE
        override fun close() = Unit
    }

    private fun tracked(builder: OkHttpClient.Builder): OkHttpClient {
        val registry = CallRegistry()
        val client = builder.addInterceptor(registry).build()
        registries[client] = registry
        return client
    }

    /** Test seam: calls the client is still holding for shutdown. */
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

    /** Close admission and body access, cancel tracked calls, and shut down dispatcher and pool. */
    fun shutdown(client: OkHttpClient) {
        registries.remove(client)?.closeAdmission()?.forEach { runCatching { it.cancel() } }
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
