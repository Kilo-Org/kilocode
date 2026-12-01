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
import okio.BufferedSource
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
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

    private val registries = ConcurrentHashMap<OkHttpClient, CallRegistry>()

    /**
     * Tracks calls until their response body closes. [Dispatcher.cancelAll] forgets a
     * synchronous call as soon as [Call.execute] returns, and [ConnectionPool.evictAll]
     * skips the active connection, so a generated client stalled while reading the body
     * would otherwise outlive shutdown until its own timeout.
     */
    private class CallRegistry : Interceptor {
        private val calls = ConcurrentLinkedQueue<Call>()
        private val bodies = ConcurrentLinkedQueue<ResponseBody>()

        override fun intercept(chain: Interceptor.Chain): Response {
            val call = chain.call()
            calls.add(call)
            val response = try {
                chain.proceed(chain.request())
            } catch (error: Throwable) {
                calls.remove(call)
                throw error
            }
            val body = response.body ?: run {
                calls.remove(call)
                return response
            }
            bodies.add(body)
            return response.newBuilder().body(object : ResponseBody() {
                override fun contentType() = body.contentType()
                override fun contentLength() = body.contentLength()
                override fun source(): BufferedSource = body.source()
                override fun close() {
                    try {
                        body.close()
                    } finally {
                        calls.remove(call)
                        bodies.remove(body)
                    }
                }
            }).build()
        }

        fun cancelAll() {
            // Iterate by polling: a set snapshot can race the body-close removal.
            while (true) {
                val call = calls.poll() ?: break
                runCatching { call.cancel() }
            }
            while (true) {
                val body = bodies.poll() ?: break
                runCatching { body.close() }
            }
        }
    }

    private fun tracked(builder: OkHttpClient.Builder): OkHttpClient {
        val registry = CallRegistry()
        val client = builder.addInterceptor(registry).build()
        registries[client] = registry
        return client
    }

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

    /** Cancel tracked in-flight calls and bodies, then shut down dispatcher and pool. */
    fun shutdown(client: OkHttpClient) {
        // Disposing the connection must not wait for a blocking generated-client
        // call that cancellation cannot interrupt; cancelAll closes its socket.
        // The registry also closes response bodies whose headers already arrived.
        registries.remove(client)?.cancelAll()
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
