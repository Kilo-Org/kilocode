package ai.kilocode.backend.provider

import ai.kilocode.backend.app.KiloBackendAppService
import ai.kilocode.backend.app.LoadError
import ai.kilocode.backend.cli.KiloBackendHttpClients
import ai.kilocode.backend.cli.KiloCliDataParser
import ai.kilocode.backend.cli.policy
import ai.kilocode.backend.rpc.KiloWorkspaceDtoMapper
import ai.kilocode.log.KiloLog
import ai.kilocode.rpc.dto.CustomModelFetchDto
import ai.kilocode.rpc.dto.CustomModelFetchResultDto
import ai.kilocode.rpc.dto.CustomProviderConfigDto
import ai.kilocode.rpc.dto.CustomProviderSaveDto
import ai.kilocode.rpc.dto.LoadErrorDto
import ai.kilocode.rpc.dto.ProviderActionResultDto
import ai.kilocode.rpc.dto.ProviderConnectDto
import ai.kilocode.rpc.dto.ProviderDisconnectDto
import ai.kilocode.rpc.dto.ProviderEnableDto
import ai.kilocode.rpc.dto.ProviderOAuthAuthorizeDto
import ai.kilocode.rpc.dto.ProviderOAuthCallbackDto
import ai.kilocode.rpc.dto.ProviderOAuthCancelDto
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import ai.kilocode.rpc.dto.ProviderOAuthReadyDto
import ai.kilocode.rpc.dto.ProviderSettingsDto
import com.intellij.util.EnvironmentUtil
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

internal class KiloBackendProviderSettingsManager(
    private val app: KiloBackendAppService,
) {
    companion object {
        private val LOG = KiloLog.create(KiloBackendProviderSettingsManager::class.java)
        private val JSON = "application/json".toMediaType()
        private val FETCH by lazy { KiloBackendHttpClients.modelFetch() }
        private const val CALL_TIMEOUT_SECONDS = 15L
        private const val OAUTH_CALL_TIMEOUT_SECONDS = 60L
        private const val GATEWAY_PROVIDER_ID = "kilo"
    }

    suspend fun state(directory: String): ProviderSettingsDto {
        val start = System.currentTimeMillis()
        LOG.debug { "provider settings state: start dir=$directory" }
        app.awaitReady()
        val policy = status(directory)
        val errors = mutableListOf<LoadErrorDto>()
        val providers = load("providers", errors) {
            KiloCliDataParser.parseProviderSettingsProviders(get("/provider?directory=${enc(directory)}"))
        }
        if (!policy.credentials) {
            return ProviderSettingsDto(
                providers = providers?.first ?: emptyList(),
                connected = providers?.second ?: emptyList(),
                defaults = providers?.third ?: emptyMap(),
                errors = errors,
                policy = policy,
            )
        }
        val auth = load("provider_auth", errors) {
            KiloCliDataParser.parseProviderAuth(get("/provider/auth?directory=${enc(directory)}"))
        } ?: emptyMap()
        val empty = ParsedConfig(emptyMap(), emptyList(), emptyList())
        val global = load("global_config", errors) {
            parsed(get("/global/config"))
        } ?: empty
        // The resolved `/config` body carries every global value the project file does not override
        // and includes other config sources, so it is the only body that describes the effective
        // provider settings (npm, baseURL, env) the UI and `disconnect` rely on.
        val resolved = load("workspace_config", errors) {
            parsed(get("/config?directory=${enc(directory)}"))
        } ?: empty
        // The resolved body also repeats every global list entry, so it cannot tell a workspace-scope
        // entry from an inherited one. The overlay reports each file's raw content; it is used only
        // for the scope maps, never for the config or the merged id lists.
        val project = load("config_overlay", errors) {
            KiloCliDataParser.parseConfigOverlayProject(get("/config/overlay?directory=${enc(directory)}&scope=project"))?.let { parsed(it) }
        }
        val cfg = scopedConfig(global.config, resolved.config)
        val disabled = (global.disabled + resolved.disabled).distinct().sorted()
        val enabled = (global.enabled + resolved.enabled).distinct().sorted()
        val disabledScopes = scopedIds(global.disabled, project?.disabled ?: resolved.disabled, merged = project == null)
        val enabledScopes = scopedIds(global.enabled, project?.enabled ?: resolved.enabled, merged = project == null)
        val result = ProviderSettingsDto(
            providers = providers?.first ?: emptyList(),
            connected = providers?.second ?: emptyList(),
            defaults = providers?.third ?: emptyMap(),
            auth = auth,
            config = cfg,
            disabled = disabled,
            enabled = enabled,
            disabledScopes = disabledScopes,
            enabledScopes = enabledScopes,
            errors = errors,
            policy = policy,
        )
        result.providers.forEach { provider ->
            val configured = provider.id in result.connected || provider.key != null || provider.source == "config" || provider.id in result.config
            LOG.debug {
                "provider settings provider: id=${provider.id} source=${provider.source} connected=${provider.id in result.connected} configured=$configured disabled=${provider.id in result.disabled} enabled=${provider.id in result.enabled} hasKey=${provider.key != null} auth=${result.auth[provider.id].orEmpty().map { it.type }.distinct().joinToString(",")} config=${provider.id in result.config} models=${provider.models.size} description=${provider.description?.isNotBlank() == true} noteKey=${provider.metadata?.noteKey} icon=${provider.metadata?.icon} priority=${provider.metadata?.priority}"
            }
        }
        LOG.debug { "provider settings state: completed dir=$directory providers=${result.providers.size} connected=${result.connected.size} auth=${result.auth.size} errors=${result.errors.size} durationMs=${System.currentTimeMillis() - start}" }
        return result
    }

    private suspend fun status(directory: String) = policy(checkNotNull(app.http), app.port, directory)

    // Recheck at action time. A custom /models request can carry a key without going through Core.
    private suspend fun restricted(directory: String): ProviderSettingsDto? {
        val policy = status(directory)
        if (policy.credentials) return null
        val errors = mutableListOf<LoadErrorDto>()
        val providers = load("providers", errors) {
            KiloCliDataParser.parseProviderSettingsProviders(get("/provider?directory=${enc(directory)}"))
        }
        return ProviderSettingsDto(
            providers = providers?.first ?: emptyList(),
            connected = providers?.second ?: emptyList(),
            defaults = providers?.third ?: emptyMap(),
            errors = errors,
            policy = policy,
        )
    }

    private suspend fun mutate(directory: String, update: suspend () -> Unit): ProviderActionResultDto {
        restricted(directory)?.let { return ProviderActionResultDto(it) }
        update()
        dispose()
        return ProviderActionResultDto(state(directory))
    }

    suspend fun connect(input: ProviderConnectDto): ProviderActionResultDto {
        if (input.providerId == GATEWAY_PROVIDER_ID) {
            val error = "Kilo Gateway cannot be connected from provider settings."
            return ProviderActionResultDto(state(input.directory), error = error)
        }
        return mutate(input.directory) {
            val body = KiloCliDataParser.buildProviderAuthJson(input.key, input.metadata)
            put("/auth/${enc(input.providerId)}", body)
        }
    }

    suspend fun authorize(input: ProviderOAuthAuthorizeDto): ProviderOAuthReadyDto {
        if (input.providerId != GATEWAY_PROVIDER_ID && restricted(input.directory) != null) {
            return ProviderOAuthReadyDto(error = "policy")
        }
        val body = KiloCliDataParser.buildProviderOAuthJson(input.method, input.inputs)
        val raw = post("/provider/${enc(input.providerId)}/oauth/authorize?directory=${enc(input.directory)}", body, OAUTH_CALL_TIMEOUT_SECONDS)
        val parsed = KiloCliDataParser.parseOAuthReady(raw)
        val attempt = KiloCliDataParser.parseOAuthAttempt(raw)
        return ProviderOAuthReadyDto(parsed.first, parsed.second, parsed.third, attemptID = attempt)
    }

    suspend fun callback(input: ProviderOAuthCallbackDto): ProviderActionResultDto {
        if (input.providerId != GATEWAY_PROVIDER_ID) {
            restricted(input.directory)?.let { return ProviderActionResultDto(it, error = "policy") }
        }
        val body = KiloCliDataParser.buildProviderOAuthJson(input.method, code = input.code, attemptID = input.attemptID)
        post("/provider/${enc(input.providerId)}/oauth/callback?directory=${enc(input.directory)}", body, OAUTH_CALL_TIMEOUT_SECONDS)
        dispose()
        return ProviderActionResultDto(state(input.directory))
    }

    /**
     * Cancels one exact managed attempt. Legacy flows carry no attempt id and cancel nothing, so
     * an older CLI keeps its current behaviour.
     */
    suspend fun cancelOAuth(input: ProviderOAuthCancelDto): Boolean {
        val attempt = input.attemptID.takeIf { it.isNotBlank() } ?: return false
        return runCatching {
            delete("/provider/kilo/oauth?attemptID=${enc(attempt)}")
        }.getOrDefault(false)
    }

    suspend fun disconnect(input: ProviderDisconnectDto): ProviderActionResultDto {
        val current = state(input.directory)
        if (!current.policy.credentials) return ProviderActionResultDto(current)
        val provider = current.providers.firstOrNull { it.id == input.providerId }
        val cfg = current.config[input.providerId]
        if (input.providerId == GATEWAY_PROVIDER_ID) {
            return ProviderActionResultDto(current, error = "Kilo Gateway cannot be disconnected from provider settings.")
        }
        if (provider?.source == "env" && cfg == null) {
            return ProviderActionResultDto(current, error = "Provider is configured by environment variables.")
        }
        val configured = input.providerId in current.connected || provider?.key != null || provider?.source == "config" || cfg != null
        if (!configured) {
            return ProviderActionResultDto(current, error = "Provider is not connected.")
        }
        if (cfg?.npm == "@ai-sdk/openai-compatible") {
            patch(input.directory, cfg.scope, KiloCliDataParser.buildCustomProviderDeletePatch(input.providerId))
            deleteAuth(input.providerId)
            dispose()
            return ProviderActionResultDto(state(input.directory))
        }
        if (cfg != null || provider?.source == "config") {
            val scope = cfg?.scope ?: "global"
            val ids = disabledFor(current, scope) + input.providerId
            patch(input.directory, scope, KiloCliDataParser.buildDisabledProviderPatch(ids))
            dispose()
            return ProviderActionResultDto(state(input.directory))
        }
        deleteAuth(input.providerId)
        dispose()
        return ProviderActionResultDto(state(input.directory))
    }

    suspend fun enable(input: ProviderEnableDto): ProviderActionResultDto {
        val current = state(input.directory)
        if (!current.policy.credentials) return ProviderActionResultDto(current)
        val scopes = current.disabledScopes[input.providerId]?.takeIf { it.isNotEmpty() } ?: listOf("global")
        scopes.distinct().forEach { scope ->
            patch(input.directory, scope, KiloCliDataParser.buildDisabledProviderPatch(disabledFor(current, scope).filter { it != input.providerId }))
        }
        dispose()
        // Clearing every scope the manager knows about can still leave the id disabled in a source
        // it cannot edit (managed or org config), so report that instead of claiming success.
        val next = state(input.directory)
        val error = "Provider is still disabled in another configuration source.".takeIf { input.providerId in next.disabled }
        return ProviderActionResultDto(next, error = error)
    }

    suspend fun saveCustom(input: CustomProviderSaveDto): ProviderActionResultDto {
        val err = validate(input)
        if (err != null) return ProviderActionResultDto(state(input.directory), error = err)
        return mutate(input.directory) { save(input) }
    }

    private suspend fun save(input: CustomProviderSaveDto) {
        // Read the provider's raw entry from both scopes directly, rather than the single merged
        // "scope" exposed on ProviderSettingsDto, because a provider id can have an independent,
        // hand-authored entry in both the global and workspace config files at once. The primary
        // patch below only targets the scope the dialog is effectively editing; a model removed
        // from it must also be nulled out of any other scope that independently lists it, or that
        // scope's stale copy resurrects the model in the merged config next time settings load.
        val globalCfg = parsed(get("/global/config")).config[input.id]
        val localCfg = parsed(get("/config?directory=${enc(input.directory)}")).config[input.id]
        val existing = scopedConfig(
            globalCfg?.let { mapOf(input.id to it) } ?: emptyMap(),
            localCfg?.let { mapOf(input.id to it) } ?: emptyMap(),
        )[input.id]
        val scope = existing?.scope ?: "global"
        // The config schema only allows nulling a whole provider entry (to delete it), not an
        // individual field inside one (except for "models", which is deletion-aware — see
        // buildCustomProviderPatch), so a previously-set env var can only be cleared by deleting
        // the entry before the patch below recreates it. Only do this when there is an existing env
        // var to clear: deleting drops any fields the recreate patch doesn't set (e.g. a
        // hand-authored whitelist/blacklist), and a failure between the two patches would otherwise
        // leave the entry missing until the next successful save.
        val stale = existing?.takeIf { input.envVar.isNullOrBlank() && it.env.isNotEmpty() }
        if (stale != null) patch(input.directory, scope, KiloCliDataParser.buildCustomProviderDeletePatch(input.id))
        // The dialog never edits headers, so the delete above would otherwise drop hand-authored
        // ones: carry them into the recreate patch when the save itself doesn't set any.
        val save = if (stale != null && input.headers.isEmpty()) input.copy(headers = stale.headers) else input
        // Diff the submitted models against the persisted ones regardless of `stale`: this set
        // also drives the other-scope cleanup below, which must still run even when the primary
        // scope took the delete-then-recreate path (that recreate only touches the *edited*
        // scope; an independent duplicate in the other scope is untouched by it either way).
        val kept = input.models.mapTo(mutableSetOf()) { it.id }
        val removedModelIds: Set<String> = (existing?.models?.keys ?: emptySet()) - kept
        // A delete-then-recreate patch already drops every existing model, so no removal
        // sentinels are needed on top of it for the primary scope. Otherwise, the sentinels are
        // what explicitly null the deselected IDs instead of letting them silently survive the
        // deep-merge PATCH (and reappear after a restart).
        val primaryRemovedModelIds = if (stale != null) emptySet() else removedModelIds
        patch(input.directory, scope, KiloCliDataParser.buildCustomProviderPatch(save, primaryRemovedModelIds))
        // The provider id also has a raw entry in the other scope: null out any of the removed
        // models it still lists so it can't resurrect them once it's no longer the effective copy.
        if (removedModelIds.isNotEmpty()) {
            val otherScope = if (scope == "workspace") "global" else "workspace"
            val otherCfg = if (scope == "workspace") globalCfg else localCfg
            val otherRemoved: Set<String> = otherCfg?.models?.keys?.intersect(removedModelIds) ?: emptySet()
            if (otherRemoved.isNotEmpty()) {
                val body = KiloCliDataParser.buildCustomProviderModelRemovalPatch(input.id, otherRemoved)
                patch(input.directory, otherScope, body)
            }
        }
        if (input.envVar.isNullOrBlank()) {
            val key = input.apiKey?.takeIf { it.isNotBlank() }
            if (key != null) put("/auth/${enc(input.id)}", KiloCliDataParser.buildProviderAuthJson(key, emptyMap()))
        } else {
            deleteAuth(input.id)
        }
    }

    suspend fun fetch(input: CustomModelFetchDto, env: Map<String, String> = EnvironmentUtil.getEnvironmentMap()): CustomModelFetchResultDto {
        restricted(input.directory)?.let { return CustomModelFetchResultDto(error = "policy", policy = it.policy) }
        val name = input.env?.trim()?.takeIf { it.isNotBlank() }
        val resolved = name?.let { env[it]?.takeIf(String::isNotBlank) }
        val stored = if (input.apiKey.isNullOrBlank() && resolved == null) storedKey(input) else null
        val key = input.apiKey?.takeIf { it.isNotBlank() } ?: resolved ?: stored
        val envMissing = name != null && resolved == null
        val url = input.baseUrl.trim().trimEnd('/') + "/models"
        LOG.debug { "custom provider model fetch: env=$name resolved=${resolved != null} stored=${stored != null}" }
        return try {
            val request = Request.Builder().url(url).get().apply {
                key?.let { header("Authorization", "Bearer $it") }
                input.headers.forEach { (headerKey, value) -> header(headerKey, value) }
            }.build()
            val raw = withContext(Dispatchers.IO) {
                FETCH.newCall(request).execute().use { response ->
                    val body = response.body?.string().orEmpty()
                    if (!response.isSuccessful) throw IllegalStateException("HTTP ${response.code}: $body")
                    body
                }
            }
            CustomModelFetchResultDto(KiloCliDataParser.parseModelIds(raw), envMissing = envMissing)
        } catch (e: Exception) {
            LOG.warn("Custom provider model fetch failed: ${e.message}", e)
            CustomModelFetchResultDto(error = e.message, envMissing = envMissing)
        }
    }

    private suspend fun storedKey(input: CustomModelFetchDto): String? {
        val id = input.providerId?.trim()?.takeIf { it.isNotBlank() } ?: return null
        return state(input.directory).providers.firstOrNull { it.id == id }?.key?.takeIf(String::isNotBlank)
    }

    private suspend fun <T> load(resource: String, errors: MutableList<LoadErrorDto>, block: suspend () -> T): T? {
        val start = System.currentTimeMillis()
        LOG.debug { "provider settings $resource: start" }
        return try {
            val result = block()
            LOG.debug { "provider settings $resource: completed durationMs=${System.currentTimeMillis() - start}" }
            result
        } catch (e: Exception) {
            LOG.warn("Provider settings $resource fetch failed durationMs=${System.currentTimeMillis() - start}: ${e.message}", e)
            errors.add(KiloWorkspaceDtoMapper.error(LoadError(resource = resource, detail = e.message)))
            null
        }
    }

    private suspend fun get(path: String) = request(Request.Builder().url(url(path)).get().build())
    private suspend fun post(path: String, body: String, timeoutSeconds: Long = CALL_TIMEOUT_SECONDS) = request(Request.Builder().url(url(path)).post(body.toRequestBody(JSON)).build(), timeoutSeconds)
    private suspend fun put(path: String, body: String) = request(Request.Builder().url(url(path)).put(body.toRequestBody(JSON)).build())
    private suspend fun delete(path: String): Boolean {
        val http = app.http?.let { KiloBackendHttpClients.bounded(it, CALL_TIMEOUT_SECONDS) }
            ?: throw IllegalStateException("Kilo HTTP client is unavailable")
        return withContext(Dispatchers.IO) {
            http.newCall(Request.Builder().url(url(path)).delete().build()).execute().use { it.isSuccessful }
        }
    }
    private suspend fun patch(directory: String, scope: String, body: String) {
        val path = if (scope == "workspace") "/config?directory=${enc(directory)}" else "/global/config"
        request(Request.Builder().url(url(path)).patch(body.toRequestBody(JSON)).build())
    }

    private fun parsed(raw: String): ParsedConfig {
        val result = KiloCliDataParser.parseProviderConfig(raw)
        return ParsedConfig(result.first, result.second.first, result.second.second)
    }

    private fun scopedConfig(global: Map<String, CustomProviderConfigDto>, local: Map<String, CustomProviderConfigDto>): Map<String, CustomProviderConfigDto> {
        val ids = (global.keys + local.keys).distinct()
        return ids.mapNotNull { id ->
            val localCfg = local[id]
            val globalCfg = global[id]
            val cfg = localCfg ?: globalCfg ?: return@mapNotNull null
            val scope = if (localCfg != null && (globalCfg == null || localCfg.withoutScope() != globalCfg.withoutScope())) "workspace" else "global"
            id to cfg.copy(scope = scope)
        }.toMap()
    }

    /**
     * Maps every listed id to the scopes whose config file lists it.
     *
     * `merged` says that [local] is not the project file's own list but the resolved config,
     * which repeats whatever the global file sets. In that case an id that is already global
     * must not also be attributed to the workspace, or the UI would claim a workspace override
     * that does not exist and `enable` would rewrite the workspace file for nothing.
     */
    private fun scopedIds(global: List<String>, local: List<String>, merged: Boolean = false): Map<String, List<String>> {
        val globals = global.toSet()
        val locals = local.toSet()
        return (global + local).distinct().associateWith { id ->
            buildList {
                if (id in globals) add("global")
                if (id in locals && (!merged || id !in globals)) add("workspace")
            }
        }
    }

    private fun disabledFor(state: ProviderSettingsDto, scope: String): List<String> =
        state.disabledScopes.entries.filter { scope in it.value }.map { it.key }

    private fun CustomProviderConfigDto.withoutScope() = copy(scope = "global")

    private suspend fun deleteAuth(id: String) {
        runCatching { request(Request.Builder().url(url("/auth/${enc(id)}")).delete().build()) }
            .onFailure { LOG.warn("Provider auth delete failed for $id: ${it.message}", it) }
    }

    private suspend fun dispose() {
        runCatching { request(Request.Builder().url(url("/global/dispose")).post("{}".toRequestBody(JSON)).build()) }
            .onFailure { LOG.debug { "Provider settings dispose skipped: ${it.message}" } }
    }

    private suspend fun request(request: Request, timeoutSeconds: Long = CALL_TIMEOUT_SECONDS): String {
        val start = System.currentTimeMillis()
        LOG.debug { "provider settings http: start ${request.method} ${request.url.encodedPath}" }
        val http = app.http?.let { KiloBackendHttpClients.bounded(it, timeoutSeconds) }
            ?: throw IllegalStateException("Kilo HTTP client is unavailable")
        return withContext(Dispatchers.IO) {
            try {
                http.newCall(request.newBuilder().header("Accept", "application/json").build()).execute().use { response ->
                    val body = response.body?.string().orEmpty()
                    LOG.debug { "provider settings http: completed ${request.method} ${request.url.encodedPath} code=${response.code} bytes=${body.length} durationMs=${System.currentTimeMillis() - start}" }
                    if (!response.isSuccessful) {
                        // Never carry the response body: a provider OAuth failure can embed codes
                        // and tokens. Surface the status and, when typed, one bounded reason token.
                        throw IllegalStateException("HTTP ${response.code}" + failureReason(body)?.let { " ($it)" }.orEmpty())
                    }
                    body
                }
            } catch (e: Exception) {
                LOG.debug { "provider settings http: failed ${request.method} ${request.url.encodedPath} durationMs=${System.currentTimeMillis() - start}: ${e.message}" }
                throw e
            }
        }
    }

    private fun url(path: String) = "http://127.0.0.1:${app.port}$path"
    private fun enc(value: String) = URLEncoder.encode(value, StandardCharsets.UTF_8)

    /** One bounded typed reason from an error body; never the body itself. */
    private fun failureReason(body: String): String? = runCatching {
        val obj = Json.parseToJsonElement(body).jsonObject
        (obj["error"]?.jsonPrimitive?.contentOrNull
            ?: obj["reason"]?.jsonPrimitive?.contentOrNull
            ?: obj["data"]?.jsonObject?.get("reason")?.jsonPrimitive?.contentOrNull)
            ?.takeIf { Regex("^[a-z_]{1,40}$").matches(it) }
    }.getOrNull()


    private fun validate(input: CustomProviderSaveDto): String? {
        if (input.id.trim() == GATEWAY_PROVIDER_ID) return "Kilo Gateway cannot be saved as a custom provider."
        val env = input.envVar
        if (!Regex("^[a-zA-Z0-9_-]+$").matches(input.id.trim())) return "Provider ID can only contain letters, numbers, underscores, and hyphens."
        if (!input.baseUrl.startsWith("http://") && !input.baseUrl.startsWith("https://")) return "Base URL must start with http:// or https://."
        if (!env.isNullOrBlank() && !Regex("^[A-Za-z_][A-Za-z0-9_]*$").matches(env)) return "Environment variable name is invalid."
        if (input.headers.keys.any { it.isBlank() }) return "Header names cannot be empty."
        if (input.models.isEmpty()) return "At least one model ID is required."
        if (input.models.any { it.id.isBlank() }) return "Model IDs cannot be empty."
        return null
    }

    private data class ParsedConfig(
        val config: Map<String, CustomProviderConfigDto>,
        val disabled: List<String>,
        val enabled: List<String>,
    )
}
