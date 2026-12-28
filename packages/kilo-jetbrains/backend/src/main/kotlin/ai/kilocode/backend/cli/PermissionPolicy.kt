package ai.kilocode.backend.cli

import ai.kilocode.backend.app.await
import ai.kilocode.jetbrains.api.model.PermissionManagedStateAnyOf1ClientConfiguration
import ai.kilocode.log.KiloLog
import ai.kilocode.rpc.dto.PolicyDto
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException

// The generated union only decodes the unavailable branch. Consume the public projection,
// never the underlying organization policy or the shared RPC DTO's serializer.
@Serializable
private data class Status(
    val status: String,
    val organization: String? = null,
    val revision: Long? = null,
    val unrestricted: Boolean? = null,
    val reason: String? = null,
    @SerialName("client_configuration") val client: PermissionManagedStateAnyOf1ClientConfiguration? = null,
)

private const val TIMEOUT = 10L
private val json = Json { ignoreUnknownKeys = true }
private val log = KiloLog.create(Status::class.java)
internal val unavailable = PolicyDto(status = "unavailable", unrestricted = false, reason = "unavailable")

private fun Status.dto(): PolicyDto = when (status) {
    "personal" -> PolicyDto()
    "active", "disabled" -> {
        val flags = client.takeIf { status == "active" }
        if (organization.isNullOrBlank() || (revision ?: -1) < 0 || unrestricted == null) {
            unavailable.copy(reason = "invalid")
        } else PolicyDto(
            status = status,
            organization = organization,
            revision = revision,
            unrestricted = unrestricted,
            disableAutoApprove = flags?.disableAutoApprove == true,
            disableTelemetry = flags?.disableTelemetry == true,
            disableClientByok = flags?.disableClientByok == true,
        )
    }
    else -> unavailable.copy(organization = organization, reason = reason ?: unavailable.reason)
}

internal suspend fun policy(
    http: OkHttpClient,
    port: Int,
    directory: String? = null,
): PolicyDto = withContext(Dispatchers.IO) {
    val url = "http://127.0.0.1:$port/permission/policy".toHttpUrl().newBuilder()
    if (directory != null) url.addQueryParameter("directory", directory)
    val request = Request.Builder().url(url.build()).build()
    val call = KiloBackendHttpClients.bounded(http, TIMEOUT).newCall(request)
    try {
        coroutineScope {
            // Keep cancellation connected while consuming the response body as well as headers.
            val guard = launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    awaitCancellation()
                } finally {
                    call.cancel()
                }
            }
            try {
                call.await().use { response ->
                    if (!response.isSuccessful) {
                        log.warn("Permission status failed: HTTP ${response.code}")
                        unavailable
                    } else {
                        json.decodeFromString<Status>(response.body.string()).dto()
                    }
                }
            } finally {
                guard.cancel()
            }
        }
    } catch (e: IOException) {
        currentCoroutineContext().ensureActive()
        log.warn("Permission status unavailable: ${e::class.simpleName}")
        unavailable
    } catch (e: SerializationException) {
        // Decoding errors can contain the response body.
        log.warn("Invalid permission status: ${e::class.simpleName}")
        unavailable.copy(reason = "invalid")
    }
}
