package ai.kilocode.backend.provider

import ai.kilocode.backend.app.KiloAppState
import ai.kilocode.backend.app.KiloBackendAppService
import ai.kilocode.backend.testing.FakeCliServer
import ai.kilocode.backend.testing.MockCliServer
import ai.kilocode.backend.testing.TestLog
import ai.kilocode.rpc.dto.CustomModelDto
import ai.kilocode.rpc.dto.CustomModelFetchDto
import ai.kilocode.rpc.dto.CustomProviderSaveDto
import ai.kilocode.rpc.dto.PolicyDto
import ai.kilocode.rpc.dto.ProviderConnectDto
import ai.kilocode.rpc.dto.ProviderDisconnectDto
import ai.kilocode.rpc.dto.ProviderEnableDto
import ai.kilocode.rpc.dto.ProviderOAuthAuthorizeDto
import ai.kilocode.rpc.dto.ProviderOAuthCallbackDto
import ai.kilocode.rpc.dto.ProviderOAuthCancelDto
import kotlinx.coroutines.async
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import java.util.concurrent.CountDownLatch
import kotlin.system.measureTimeMillis
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class KiloBackendProviderSettingsManagerTest {

    private val mock = MockCliServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @AfterTest
    fun tearDown() {
        scope.cancel()
        mock.close()
    }

    @Test
    fun `state keeps the allowed organization policy from a single status request`() = runBlocking {
        val manager = manager()
        mock.policy = """{"status":"active","organization":"org","revision":7,"unrestricted":false,
            "client_configuration":{"disable_auto_approve":true,"disable_telemetry":true}}"""
        mock.resetCounts()

        assertEquals(
            PolicyDto("active", "org", 7L, unrestricted = false, disableAutoApprove = true, disableTelemetry = true),
            manager.state("/repo").policy,
        )
        assertEquals(1, mock.requestCount("/permission/policy"))
        assertEquals(1, mock.requestCount("/provider"))

        mock.policy = """{"status":"disabled","organization":"org","revision":8,"unrestricted":true}"""
        mock.resetCounts()
        assertEquals(PolicyDto("disabled", "org", 8L), manager.state("/repo").policy)
        assertEquals(1, mock.requestCount("/permission/policy"))
        assertEquals(1, mock.requestCount("/provider"))
    }

    @Test
    fun `restricted state keeps connected providers and skips credential endpoints`() = runBlocking {
        mock.policy = """{"status":"active","organization":"org","revision":7,"unrestricted":false,
            "client_configuration":{"disable_client_byok":true}}"""
        mock.providers = """{"all":[{"id":"kilo","name":"Kilo Gateway","source":"custom","models":{}},{"id":"openai","name":"OpenAI","source":"custom","models":{}}],"default":{},"connected":["kilo"]}"""
        val manager = manager()
        mock.resetCounts()

        val state = manager.state("/repo")

        assertFalse(state.policy.credentials)
        assertEquals(listOf("kilo"), state.connected)
        assertEquals(listOf("kilo", "openai"), state.providers.map { it.id })
        assertEquals(1, mock.requestCount("/provider"))
        assertEquals(0, mock.requestCount("/provider/auth"))
        assertEquals(0, mock.requestCount("/global/config"))
        assertEquals(0, mock.requestCount("/config"))
    }

    @Test
    fun `restrictions rechecked before local credential writes requests and deletion`() = runBlocking {
        val manager = manager()
        assertTrue(manager.state("/repo").policy.credentials)
        mock.policy = """{"status":"active","organization":"org","revision":1,"unrestricted":true,
            "client_configuration":{"disable_client_byok":true}}"""
        mock.resetCounts()
        assertFalse(manager.connect(ProviderConnectDto("/repo", "test", "local")).state.policy.credentials)
        assertFalse(manager.disconnect(ProviderDisconnectDto("/repo", "test")).state.policy.credentials)
        assertEquals("policy", manager.authorize(ProviderOAuthAuthorizeDto("/repo", "test", "auto")).error)
        val fetch = manager.fetch(CustomModelFetchDto("http://127.0.0.1:1", "/repo", apiKey = "local"))
        assertEquals("policy", fetch.error)
        assertTrue(fetch.policy?.disableClientByok == true)
        assertEquals(0, mock.requestCount("/auth/test"))
        assertEquals(0, mock.requestCount("/provider/test/oauth/authorize"))
        assertNull(mock.lastConfigPatchBody)
        assertNull(mock.lastAuthDeletePath)
        mock.policy = "not a policy"
        assertFalse(manager.state("/repo").policy.available)
        mock.policy = """{"status":"disabled","organization":"org","revision":2,"unrestricted":true}"""
        assertTrue(manager.state("/repo").policy.credentials)
    }

    @Test
    fun `custom fetch and save retain the unavailable policy and preserve validation errors`() = runBlocking {
        val app = app()
        val manager = KiloBackendProviderSettingsManager(app)
        val url = "http://127.0.0.1:${app.port}/v1"
        val input = CustomProviderSaveDto("/repo", "test", "Test", url, apiKey = "local", models = listOf(CustomModelDto("model")))
        mock.policy = """{"status":"unavailable","organization":"org","reason":"update-required"}"""
        val policy = PolicyDto("unavailable", "org", reason = "update-required", unrestricted = false)

        val fetch = manager.fetch(CustomModelFetchDto(url, "/repo", apiKey = "local"))
        assertEquals("policy", fetch.error)
        assertEquals(policy, fetch.policy)
        assertEquals(0, mock.requestCount("/v1/models"))

        assertEquals(policy, manager.saveCustom(input).state.policy)
        val invalid = manager.saveCustom(input.copy(baseUrl = "invalid"))
        assertEquals("Base URL must start with http:// or https://.", invalid.error)
        assertEquals(policy, invalid.state.policy)
        assertNull(mock.lastConfigPatchBody)
        assertNull(mock.lastAuthPutBody)
    }

    @Test
    fun `policy change after authorize refuses callback and permits exact cancellation`() = runBlocking {
        val manager = manager()
        mock.authorizeResponse = """{"method":"auto","attemptID":"attempt+1"}"""
        val ready = manager.authorize(ProviderOAuthAuthorizeDto("/repo", "openai", "0"))
        val attempt = requireNotNull(ready.attemptID)
        mock.policy = """{"status":"active","organization":"org","revision":2,"unrestricted":true,
            "client_configuration":{"disable_client_byok":true}}"""
        mock.resetCounts()

        val result = manager.callback(ProviderOAuthCallbackDto("/repo", "openai", "0", attemptID = attempt))

        assertEquals("policy", result.error)
        assertTrue(result.state.policy.disableClientByok)
        assertEquals(0, mock.requestCount("/provider/openai/oauth/callback"))
        assertEquals(0, mock.requestCount("/global/dispose"))
        assertTrue(manager.cancelOAuth(ProviderOAuthCancelDto("/repo", attempt)))
        assertEquals("/provider/kilo/oauth?attemptID=attempt%2B1", mock.lastCancelPath)
    }

    @Test
    fun `a failed oauth call never echoes the response body`() = runBlocking {
        mock.authorizeStatus = 400
        mock.authorizeResponse = """{"error":"invalid_grant","access_token":"eyJleak"}"""
        val manager = manager()

        val failure = assertFailsWith<IllegalStateException> {
            manager.authorize(ProviderOAuthAuthorizeDto("/test", "openai", "auto"))
        }

        assertContains(failure.message.orEmpty(), "HTTP 400")
        assertFalse(
            failure.message.orEmpty().contains("eyJ"),
            "the provider body must never reach the message",
        )
    }

    @Test
    fun `disconnecting available catalog provider returns error without mutation`() = runBlocking {
        mock.providers = """{
            "all":[{"id":"cloudflare-ai-gateway","name":"Cloudflare AI Gateway","source":"custom","models":{}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        mock.providerAuth = """{"cloudflare-ai-gateway":[{"type":"api","label":"API key"}]}"""
        val manager = manager()

        mock.resetCounts()
        val result = manager.disconnect(ProviderDisconnectDto("/test", "cloudflare-ai-gateway"))

        assertEquals("Provider is not connected.", result.error)
        assertNull(mock.lastConfigPatchBody)
        assertNull(mock.lastAuthDeletePath)
        assertEquals(0, mock.requestCount("/global/dispose"))
    }

    @Test
    fun `connecting provider stores credentials and reloads connected state`() = runBlocking {
        mock.providers = """{
            "all":[{"id":"openai","name":"OpenAI","source":"custom","models":{}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        mock.providersAfterAuthPut = """{
            "all":[{"id":"openai","name":"OpenAI","source":"custom","models":{}}],
            "default":{},
            "connected":["openai"],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.connect(ProviderConnectDto("/test", "openai", "sk-test", mapOf("baseURL" to "https://api.openai.com/v1")))

        assertNull(result.error)
        assertContains(mock.lastAuthPutBody.orEmpty(), "\"key\":\"sk-test\"")
        assertContains(mock.lastAuthPutBody.orEmpty(), "\"baseURL\":\"https://api.openai.com/v1\"")
        assertEquals(listOf("openai"), result.state.connected)
        assertEquals(1, mock.requestCount("/global/dispose"))
    }

    @Test
    fun `connecting kilo gateway returns error without auth write or dispose`() = runBlocking {
        mock.providers = """{
            "all":[{"id":"kilo","name":"Kilo Gateway","source":"custom","models":{}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.connect(ProviderConnectDto("/test", "kilo", "sk-test"))

        assertEquals(
            "Kilo Gateway cannot be connected from provider settings.",
            result.error,
            "connecting the gateway from provider settings must be refused with the dedicated message",
        )
        assertNull(mock.lastAuthPutBody, "no provider credential may be written for the reserved gateway id")
        assertEquals(0, mock.requestCount("/auth/kilo"), "no auth request may be sent for the reserved gateway id")
        assertEquals(0, mock.requestCount("/global/dispose"), "a refused connect must not dispose the CLI runtime")
    }

    @Test
    fun `saving kilo gateway as custom provider is refused without config or auth writes`() = runBlocking {
        val manager = manager()

        mock.resetCounts()
        val result = manager.saveCustom(
            CustomProviderSaveDto(
                "/test",
                "kilo",
                "Kilo Gateway",
                "https://api.example.com/v1",
                apiKey = "sk-test",
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            ),
        )

        assertEquals(
            "Kilo Gateway cannot be saved as a custom provider.",
            result.error,
            "saving the reserved gateway id as a custom provider must be refused with the dedicated message",
        )
        assertNull(mock.lastConfigPatchBody, "the global config must not be patched for the reserved gateway id")
        assertNull(mock.lastWorkspaceConfigPatchBody, "the workspace config must not be patched for the reserved gateway id")
        assertNull(mock.lastAuthPutBody, "no provider credential may be written for the reserved gateway id")
        assertNull(mock.lastAuthDeletePath, "no stored credential may be deleted for the reserved gateway id")
        assertEquals(0, mock.requestCount("/global/dispose"), "a refused save must not dispose the CLI runtime")
    }

    @Test
    fun `disconnecting openai compatible custom provider deletes config and auth`() = runBlocking {
        mock.config = """{
            "model":"test/model",
            "provider":{
                "local-openai":{"name":"Local OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://localhost:11434"}}
            }
        }""".trimIndent()
        mock.providers = """{
            "all":[{"id":"local-openai","name":"Local OpenAI","source":"config","models":{}}],
            "default":{},
            "connected":["local-openai"],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.disconnect(ProviderDisconnectDto("/test", "local-openai"))

        assertNull(result.error)
        assertContains(mock.lastConfigPatchBody.orEmpty(), "\"local-openai\":null")
        assertNull(mock.lastWorkspaceConfigPatchBody)
        assertEquals("/auth/local-openai", mock.lastAuthDeletePath)
        assertEquals(1, mock.requestCount("/global/dispose"))
    }

    @Test
    fun `state marks provider config scopes`() = runBlocking {
        mock.config = """{
            "provider":{
                "global-openai":{"name":"Global OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://global.test"}},
                "overridden-openai":{"name":"Global Override","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://global.test"}}
            },
            "disabled_providers":["global-disabled","shared-disabled"],
            "enabled_providers":["global-enabled","shared-enabled"]
        }""".trimIndent()
        mock.workspaceConfig = """{
            "provider":{
                "global-openai":{"name":"Global OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://global.test"}},
                "overridden-openai":{"name":"Workspace Override","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://workspace.test"}},
                "workspace-openai":{"name":"Workspace OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://workspace.test"}}
            },
            "disabled_providers":["workspace-disabled","shared-disabled"],
            "enabled_providers":["workspace-enabled","shared-enabled"]
        }""".trimIndent()
        val manager = manager()

        val state = manager.state("/test")

        assertEquals("global", state.config["global-openai"]?.scope)
        assertEquals("workspace", state.config["overridden-openai"]?.scope)
        assertEquals("workspace", state.config["workspace-openai"]?.scope)
        assertEquals(listOf("global"), state.disabledScopes["global-disabled"])
        assertEquals(listOf("workspace"), state.disabledScopes["workspace-disabled"])
        assertEquals(
            listOf("global", "workspace"),
            state.disabledScopes["shared-disabled"],
            "a provider disabled in both config files must report both scopes, or the UI only shows one and enable misses the other",
        )
        assertEquals(listOf("global"), state.enabledScopes["global-enabled"])
        assertEquals(listOf("workspace"), state.enabledScopes["workspace-enabled"])
        assertEquals(
            listOf("global", "workspace"),
            state.enabledScopes["shared-enabled"],
            "a provider enabled in both config files must report both scopes, matching the disabled map",
        )
    }

    @Test
    fun `disconnecting workspace openai compatible custom provider patches workspace config`() = runBlocking {
        mock.workspaceConfig = """{
            "provider":{
                "local-openai":{"name":"Local OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://localhost:11434"}}
            }
        }""".trimIndent()
        mock.providers = """{
            "all":[{"id":"local-openai","name":"Local OpenAI","source":"config","models":{}}],
            "default":{},
            "connected":["local-openai"],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.disconnect(ProviderDisconnectDto("/test project", "local-openai"))

        assertNull(result.error)
        assertNull(mock.lastConfigPatchBody)
        assertEquals("/config?directory=%2Ftest+project", mock.lastWorkspaceConfigPatchPath)
        assertContains(mock.lastWorkspaceConfigPatchBody.orEmpty(), "\"local-openai\":null")
        assertEquals("/auth/local-openai", mock.lastAuthDeletePath)
        assertEquals(1, mock.requestCount("/global/dispose"))
    }

    @Test
    fun `disconnecting workspace configured provider patches workspace disabled providers`() = runBlocking {
        mock.config = """{"disabled_providers":["global-disabled"]}"""
        mock.workspaceConfig = """{
            "provider":{"anthropic":{"name":"Anthropic","npm":"@ai-sdk/anthropic"}},
            "disabled_providers":["global-disabled","workspace-disabled"]
        }""".trimIndent()
        mock.providers = """{
            "all":[{"id":"anthropic","name":"Anthropic","source":"config","models":{}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.disconnect(ProviderDisconnectDto("/test", "anthropic"))

        assertNull(result.error)
        assertNull(mock.lastConfigPatchBody)
        assertContains(mock.lastWorkspaceConfigPatchBody.orEmpty(), "\"anthropic\"")
        assertContains(mock.lastWorkspaceConfigPatchBody.orEmpty(), "\"workspace-disabled\"")
        // The patch replaces the whole array, so it must carry every id the workspace file lists,
        // including one that is also disabled globally: dropping it here would rewrite the
        // user's workspace config for an unrelated provider.
        assertContains(
            mock.lastWorkspaceConfigPatchBody.orEmpty(),
            "\"global-disabled\"",
            message = "the workspace patch must keep the other disabled ids the workspace file lists",
        )
        assertEquals(1, mock.requestCount("/global/dispose"))
    }

    @Test
    fun `enabling workspace disabled provider patches workspace disabled providers`() = runBlocking {
        mock.config = """{"disabled_providers":["global-disabled"]}"""
        mock.workspaceConfig = """{"disabled_providers":["global-disabled","workspace-disabled","anthropic"]}"""
        mock.providers = """{
            "all":[{"id":"anthropic","name":"Anthropic","source":"config","models":{}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.enable(ProviderEnableDto("/test", "anthropic"))

        assertNull(result.error)
        assertNull(mock.lastConfigPatchBody)
        assertContains(mock.lastWorkspaceConfigPatchBody.orEmpty(), "\"workspace-disabled\"")
        assertFalse(mock.lastWorkspaceConfigPatchBody.orEmpty().contains("\"anthropic\""))
        assertContains(
            mock.lastWorkspaceConfigPatchBody.orEmpty(),
            "\"global-disabled\"",
            message = "enabling one provider must not drop the other disabled ids the workspace file lists",
        )
        assertEquals(1, mock.requestCount("/global/dispose"))
    }

    @Test
    fun `enabling provider disabled in both scopes clears it from both config files`() = runBlocking {
        mock.config = """{"disabled_providers":["anthropic","global-disabled"]}"""
        mock.workspaceConfig = """{"disabled_providers":["anthropic","workspace-disabled"]}"""
        mock.providers = """{
            "all":[{"id":"anthropic","name":"Anthropic","source":"config","models":{}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.enable(ProviderEnableDto("/test", "anthropic"))

        assertNull(result.error)
        assertContains(mock.lastConfigPatchBody.orEmpty(), "\"global-disabled\"")
        assertFalse(
            mock.lastConfigPatchBody.orEmpty().contains("\"anthropic\""),
            "the global config patch must drop the enabled provider, not keep it disabled there",
        )
        assertContains(mock.lastWorkspaceConfigPatchBody.orEmpty(), "\"workspace-disabled\"")
        assertFalse(
            mock.lastWorkspaceConfigPatchBody.orEmpty().contains("\"anthropic\""),
            "the workspace config patch must drop the enabled provider, not keep it disabled there",
        )
        assertEquals(1, mock.requestCount("/global/dispose"))
        val state = manager.state("/test")
        assertFalse(
            state.disabled.contains("anthropic"),
            "merged disabled list still contains anthropic after enable, so the provider stays hidden",
        )
    }

    @Test
    fun `state attributes a globally disabled provider to the global scope when the project config does not list it`() = runBlocking {
        // The resolved `/config` repeats the global list verbatim when the project file does not
        // override it, so attributing a disabled id to the workspace would show a project-scope
        // override that no file contains.
        mock.config = """{"disabled_providers":["global-only"]}"""
        mock.workspaceConfig = "{}"
        val manager = manager()

        mock.resetCounts()
        val state = manager.state("/test")

        assertEquals(
            listOf("global"),
            state.disabledScopes["global-only"],
            "a provider disabled only in the global file must not be reported as workspace-scoped",
        )
        assertTrue(state.disabled.contains("global-only"), "the merged disabled list must still contain the provider")
        assertEquals(1, mock.requestCount("/config/overlay"), "the per-scope maps must come from the overlay")
        assertEquals(
            1,
            mock.requestCount("/config"),
            "the resolved config supplies the provider settings and the merged lists even when the overlay answers",
        )
    }

    @Test
    fun `state attributes a shared disable to both scopes when the project config lists it`() = runBlocking {
        mock.config = """{"disabled_providers":["anthropic"]}"""
        mock.workspaceConfig = """{"disabled_providers":["anthropic"]}"""
        mock.providers = """{
            "all":[{"id":"anthropic","name":"Anthropic","source":"config","models":{}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        val state = manager.state("/test")

        assertEquals(
            listOf("global", "workspace"),
            state.disabledScopes["anthropic"],
            "the project file lists the id itself, so enable must clear it from both files",
        )

        mock.resetCounts()
        val result = manager.enable(ProviderEnableDto("/test", "anthropic"))

        assertNull(result.error)
        assertFalse(
            mock.lastConfigPatchBody.orEmpty().contains("\"anthropic\""),
            "the global config patch must drop the enabled provider",
        )
        assertFalse(
            mock.lastWorkspaceConfigPatchBody.orEmpty().contains("\"anthropic\""),
            "the workspace config patch must drop the enabled provider",
        )
        assertFalse(
            result.state.disabled.contains("anthropic"),
            "merged disabled list still contains anthropic after enable, so the provider stays hidden",
        )
        assertEquals(1, mock.requestCount("/global/dispose"))
    }

    @Test
    fun `state falls back to the resolved workspace config when the overlay is unavailable`() = runBlocking {
        // The resolved body carries inherited global values, so the shared id must stay global-only
        // there: the workspace file's own content is unknown when the overlay fails.
        mock.config = """{"disabled_providers":["anthropic"]}"""
        mock.workspaceConfig = """{"disabled_providers":["anthropic","workspace-only"]}"""
        mock.configOverlayStatus = 503
        val manager = manager()

        mock.resetCounts()
        val state = manager.state("/test")

        assertEquals(
            listOf("global"),
            state.disabledScopes["anthropic"],
            "an inherited global id must not gain a false workspace attribution from the resolved config",
        )
        assertEquals(listOf("workspace"), state.disabledScopes["workspace-only"])
        assertTrue(state.disabled.contains("anthropic"), "the state must still load the merged disabled list")
        assertEquals(1, mock.requestCount("/config/overlay"))
        assertEquals(
            1,
            mock.requestCount("/config"),
            "the resolved config supplies the provider settings and the merged lists, and is also the overlay fallback",
        )
        val error = state.errors.single { it.resource == "config_overlay" }
        assertContains(error.detail.orEmpty(), "503")
    }

    @Test
    fun `state keeps the resolved provider entry when the project file only overrides part of it`() = runBlocking {
        // A project file usually overrides one field of a provider it inherits; the raw project
        // entry alone lacks npm/options, which the settings UI and disconnect read.
        mock.config = "{}"
        mock.workspaceConfig = """{
            "provider":{
                "my-openai":{
                    "name":"My OpenAI",
                    "npm":"@ai-sdk/openai-compatible",
                    "options":{"baseURL":"http://localhost:11434"},
                    "models":{"m0":{"id":"m0","name":"m0"}}
                }
            }
        }""".trimIndent()
        mock.configOverlayProject = """{"provider":{"my-openai":{"models":{"m1":{"id":"m1","name":"m1"}}}}}"""
        val manager = manager()

        mock.resetCounts()
        val state = manager.state("/test")

        assertEquals(
            "@ai-sdk/openai-compatible",
            state.config["my-openai"]?.npm,
            "the resolved entry must supply npm, not the raw partial project entry",
        )
        assertEquals(
            "http://localhost:11434",
            state.config["my-openai"]?.options?.get("baseURL"),
            "the resolved entry must supply the provider options",
        )
        assertEquals(1, mock.requestCount("/config"), "the resolved config must be read once")
        assertEquals(1, mock.requestCount("/config/overlay"), "the overlay must be read once")
    }

    @Test
    fun `enable reports a provider that stays disabled in another config source`() = runBlocking {
        // Every scope the manager can edit is cleared, but the resolved config still lists the id
        // (here because the overlay is unavailable and the resolved body carries it), so claiming
        // success would leave the provider hidden with no explanation.
        mock.config = """{"disabled_providers":["anthropic"]}"""
        mock.workspaceConfig = """{"disabled_providers":["anthropic","workspace-only"]}"""
        mock.configOverlayStatus = 503
        val manager = manager()

        mock.resetCounts()
        val result = manager.enable(ProviderEnableDto("/test", "anthropic"))

        assertEquals(
            "Provider is still disabled in another configuration source.",
            result.error,
            "a provider the manager cannot re-enable must be reported instead of a false success",
        )
        assertTrue(
            result.state.disabled.contains("anthropic"),
            "the returned state must still report the provider as disabled",
        )
    }

    @Test
    fun `saving custom provider without models returns error and does not patch config`() = runBlocking {
        val manager = manager()

        mock.resetCounts()
        val result = manager.saveCustom(
            CustomProviderSaveDto("/test", "my-openai", "My OpenAI", "https://api.example.com/v1"),
        )

        assertEquals("At least one model ID is required.", result.error)
        assertNull(mock.lastConfigPatchBody)
        assertEquals(0, mock.requestCount("/global/dispose"))
    }

    @Test
    fun `saving custom provider with a model patches config and reloads provider`() = runBlocking {
        mock.providers = """{
            "all":[{"id":"my-openai","name":"My OpenAI","source":"config","models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"}}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.saveCustom(
            CustomProviderSaveDto(
                "/test",
                "my-openai",
                "My OpenAI",
                "https://api.example.com/v1",
                apiKey = "sk-test",
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            ),
        )

        assertNull(result.error)
        assertContains(mock.lastConfigPatchBody.orEmpty(), "\"my-openai\"")
        assertContains(mock.lastConfigPatchBody.orEmpty(), "\"@ai-sdk/openai-compatible\"")
        assertContains(mock.lastConfigPatchBody.orEmpty(), "\"gpt-4o\"")
        assertContains(mock.lastAuthPutBody.orEmpty(), "\"key\":\"sk-test\"")
        assertTrue(result.state.providers.any { it.id == "my-openai" })
        assertEquals(1, mock.requestCount("/global/dispose"))
    }

    @Test
    fun `saving custom provider with blank env var clears existing env from config`() = runBlocking {
        // The config schema only allows nulling a whole provider entry, not a single field inside
        // one, so clearing "env" requires deleting and recreating the entry. This exercises that
        // two-step flow through MockCliServer's own JSON-merge-patch simulation of the real config
        // endpoint, rather than asserting on a single "env":null patch body the real CLI would 400 on.
        mock.config = """{
            "provider":{
                "my-openai":{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://localhost:11434"},"env":["OLD_VAR"]}
            }
        }""".trimIndent()
        mock.providers = """{
            "all":[{"id":"my-openai","name":"My OpenAI","source":"config","models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"}}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.saveCustom(
            CustomProviderSaveDto(
                "/test",
                "my-openai",
                "My OpenAI",
                "https://api.example.com/v1",
                apiKey = "sk-test",
                envVar = null,
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            ),
        )

        assertNull(result.error)
        assertContains(mock.lastConfigPatchBody.orEmpty(), "\"my-openai\"")
        assertFalse(mock.lastConfigPatchBody.orEmpty().contains("\"env\""))
        assertContains(mock.lastAuthPutBody.orEmpty(), "\"key\":\"sk-test\"")
        val state = manager.state("/test")
        assertEquals(emptyList<String>(), state.config["my-openai"]?.env.orEmpty())
    }

    @Test
    fun `clearing an env var keeps hand-authored headers on the provider entry`() = runBlocking {
        // Deleting the entry to clear "env" also drops every other key on it. The dialog has no
        // headers field, so headers only ever come from a hand-edited kilo.json and must survive
        // the recreate patch instead of being silently wiped by an unrelated env var change.
        mock.config = """{
            "provider":{
                "my-openai":{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://localhost:11434"},"env":["OLD_VAR"],"headers":{"X-Custom":"abc-123"}}
            }
        }""".trimIndent()
        mock.providers = """{
            "all":[{"id":"my-openai","name":"My OpenAI","source":"config","models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"}}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.saveCustom(
            CustomProviderSaveDto(
                "/test",
                "my-openai",
                "My OpenAI",
                "https://api.example.com/v1",
                apiKey = "sk-test",
                envVar = null,
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            ),
        )

        assertNull(result.error)
        val state = manager.state("/test")
        assertEquals(emptyList<String>(), state.config["my-openai"]?.env.orEmpty())
        assertEquals(mapOf("X-Custom" to "abc-123"), state.config["my-openai"]?.headers)
    }

    @Test
    fun `saving custom provider with a deselected model removes only that model from the reloaded config`() = runBlocking {
        // Regression test: the JetBrains plugin could add models to a custom OpenAI-compatible
        // provider but never remove them. The save only ever sent the surviving models, and the
        // config PATCH endpoint deep-merges provider objects, so a deselected model key silently
        // stuck around in kilo.json and reappeared after every restart.
        mock.config = """{
            "provider":{
                "my-openai":{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://localhost:11434"},"headers":{"X-Custom":"abc-123"},"models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"},"gpt-3.5-turbo":{"id":"gpt-3.5-turbo","name":"gpt-3.5-turbo"}}}
            }
        }""".trimIndent()
        mock.providers = """{
            "all":[{"id":"my-openai","name":"My OpenAI","source":"config","models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"}}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.saveCustom(
            CustomProviderSaveDto(
                "/test",
                "my-openai",
                "My OpenAI",
                "https://api.example.com/v1",
                apiKey = "sk-test",
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            ),
        )

        assertNull(result.error)
        assertContains(mock.lastConfigPatchBody.orEmpty(), "\"gpt-3.5-turbo\":null")
        val state = manager.state("/test")
        assertEquals(setOf("gpt-4o"), state.config["my-openai"]?.models?.keys)
        // The provider entry itself was patched in place (not deleted+recreated), so unrelated
        // hand-authored fields survive the model removal.
        assertEquals(mapOf("X-Custom" to "abc-123"), state.config["my-openai"]?.headers)
    }

    @Test
    fun `saving custom provider can remove one model and add another in the same save`() = runBlocking {
        mock.config = """{
            "provider":{
                "my-openai":{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://localhost:11434"},"models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"},"gpt-3.5-turbo":{"id":"gpt-3.5-turbo","name":"gpt-3.5-turbo"}}}
            }
        }""".trimIndent()
        mock.providers = """{
            "all":[{"id":"my-openai","name":"My OpenAI","source":"config","models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"}}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.saveCustom(
            CustomProviderSaveDto(
                "/test",
                "my-openai",
                "My OpenAI",
                "https://api.example.com/v1",
                apiKey = "sk-test",
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o"), CustomModelDto("gpt-4o-mini", "gpt-4o-mini")),
            ),
        )

        assertNull(result.error)
        val state = manager.state("/test")
        assertEquals(setOf("gpt-4o", "gpt-4o-mini"), state.config["my-openai"]?.models?.keys)
    }

    @Test
    fun `saving a workspace-scoped custom provider removes a deselected model from the workspace config`() = runBlocking {
        mock.workspaceConfig = """{
            "provider":{
                "my-openai":{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://localhost:11434"},"models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"},"gpt-3.5-turbo":{"id":"gpt-3.5-turbo","name":"gpt-3.5-turbo"}}}
            }
        }""".trimIndent()
        mock.providers = """{
            "all":[{"id":"my-openai","name":"My OpenAI","source":"config","models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"}}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.saveCustom(
            CustomProviderSaveDto(
                "/test project",
                "my-openai",
                "My OpenAI",
                "https://api.example.com/v1",
                apiKey = "sk-test",
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            ),
        )

        assertNull(result.error)
        // The removal patch must target the same scope the provider was originally saved in;
        // writing it to /global/config would silently fail to remove the workspace-scoped model.
        assertNull(mock.lastConfigPatchBody)
        assertEquals("/config?directory=%2Ftest+project", mock.lastWorkspaceConfigPatchPath)
        assertContains(mock.lastWorkspaceConfigPatchBody.orEmpty(), "\"gpt-3.5-turbo\":null")
        val state = manager.state("/test project")
        assertEquals(setOf("gpt-4o"), state.config["my-openai"]?.models?.keys)
    }

    @Test
    fun `saving custom provider duplicated identically in both scopes also nulls the removed model in the other scope`() = runBlocking {
        // Regression test for a duplicate-provider edge case: if the same custom provider id is
        // hand-authored identically into both the global and workspace config files, the merged
        // view treats it as "global" scoped (the two entries match). Removing a model must still
        // null it out of the workspace's independent copy too, or that stale duplicate resurrects
        // the model in the merged config the next time settings load.
        val duplicated = """{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://localhost:11434"},"models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"},"gpt-3.5-turbo":{"id":"gpt-3.5-turbo","name":"gpt-3.5-turbo"}}}"""
        mock.config = """{"provider":{"my-openai":$duplicated}}"""
        mock.workspaceConfig = """{"provider":{"my-openai":$duplicated}}"""
        mock.providers = """{
            "all":[{"id":"my-openai","name":"My OpenAI","source":"config","models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"}}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.saveCustom(
            CustomProviderSaveDto(
                "/test",
                "my-openai",
                "My OpenAI",
                "https://api.example.com/v1",
                apiKey = "sk-test",
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            ),
        )

        assertNull(result.error)
        assertContains(mock.lastConfigPatchBody.orEmpty(), "\"gpt-3.5-turbo\":null")
        assertContains(mock.lastWorkspaceConfigPatchBody.orEmpty(), "\"gpt-3.5-turbo\":null")
        val state = manager.state("/test")
        assertEquals(setOf("gpt-4o"), state.config["my-openai"]?.models?.keys)
    }

    @Test
    fun `clearing an env var still nulls a removed model in a duplicated other-scope entry`() = runBlocking {
        // The env-var clear forces the primary (global) scope through delete-then-recreate, which
        // only touches that one scope. A model removed on the same save must still be nulled out
        // of an independent duplicate entry in the other (workspace) scope, or that untouched
        // duplicate resurrects the model once the two scopes' entries diverge (recreate drops the
        // env from global) and scopedConfig picks the workspace duplicate as effective again.
        val duplicated = """{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://localhost:11434"},"env":["OLD_VAR"],"models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"},"gpt-3.5-turbo":{"id":"gpt-3.5-turbo","name":"gpt-3.5-turbo"}}}"""
        mock.config = """{"provider":{"my-openai":$duplicated}}"""
        mock.workspaceConfig = """{"provider":{"my-openai":$duplicated}}"""
        mock.providers = """{
            "all":[{"id":"my-openai","name":"My OpenAI","source":"config","models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"}}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.saveCustom(
            CustomProviderSaveDto(
                "/test",
                "my-openai",
                "My OpenAI",
                "https://api.example.com/v1",
                apiKey = "sk-test",
                envVar = null,
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            ),
        )

        assertNull(result.error)
        assertContains(mock.lastWorkspaceConfigPatchBody.orEmpty(), "\"gpt-3.5-turbo\":null")
        val state = manager.state("/test")
        assertEquals(setOf("gpt-4o"), state.config["my-openai"]?.models?.keys)
    }

    @Test
    fun `saving custom provider without an existing env var does not delete the entry first`() = runBlocking {
        // Deleting first is only needed to clear a previously-set env var. Doing it unconditionally
        // would risk wiping fields the save patch doesn't set (e.g. a hand-authored
        // whitelist/blacklist) on every ordinary save, and would leave the provider entry missing
        // if the recreate patch failed, so this must stay a no-op when there is nothing to clear.
        mock.config = """{
            "provider":{
                "my-openai":{"name":"My OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://localhost:11434"}}
            }
        }""".trimIndent()
        mock.providers = """{
            "all":[{"id":"my-openai","name":"My OpenAI","source":"config","models":{"gpt-4o":{"id":"gpt-4o","name":"gpt-4o"}}}],
            "default":{},
            "connected":[],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.saveCustom(
            CustomProviderSaveDto(
                "/test",
                "my-openai",
                "My OpenAI",
                "https://api.example.com/v1",
                apiKey = "sk-test",
                envVar = null,
                models = listOf(CustomModelDto("gpt-4o", "gpt-4o")),
            ),
        )

        assertNull(result.error)
        assertContains(mock.lastAuthPutBody.orEmpty(), "\"key\":\"sk-test\"")
        // Exactly one GET (the pre-check) + one PATCH (the recreate) + one GET (the trailing
        // reload) hit /global/config; a fourth request would mean a delete patch also fired.
        assertEquals(3, mock.requestCount("/global/config"))
    }

    @Test
    fun `disconnecting env backed openai compatible custom provider deletes config and auth`() = runBlocking {
        mock.config = """{
            "provider":{
                "local-openai":{"name":"Local OpenAI","npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://localhost:11434"},"env":["API_KEY"]}
            }
        }""".trimIndent()
        mock.providers = """{
            "all":[{"id":"local-openai","name":"Local OpenAI","source":"env","key":"sk-env","models":{}}],
            "default":{},
            "connected":["local-openai"],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.disconnect(ProviderDisconnectDto("/test", "local-openai"))

        assertNull(result.error)
        assertContains(mock.lastConfigPatchBody.orEmpty(), "\"local-openai\":null")
        assertEquals("/auth/local-openai", mock.lastAuthDeletePath)
    }

    @Test
    fun `disconnecting env only catalog provider still returns configured by environment error`() = runBlocking {
        mock.providers = """{
            "all":[{"id":"anthropic","name":"Anthropic","source":"env","key":"sk-env","models":{}}],
            "default":{},
            "connected":["anthropic"],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.disconnect(ProviderDisconnectDto("/test", "anthropic"))

        assertEquals("Provider is configured by environment variables.", result.error)
        assertNull(mock.lastConfigPatchBody)
    }

    @Test
    fun `fetch uses env var value for authorization when no key is typed`() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("""{"data":[{"id":"gpt-4o"}]}"""))
        server.start()
        val manager = manager()

        try {
            val result = manager.fetch(
                CustomModelFetchDto(baseUrl = server.url("/v1").toString(), directory = "/test", env = "API_KEY"),
                env = mapOf("API_KEY" to "sk-env"),
            )

            assertEquals(listOf("gpt-4o"), result.models)
            assertNull(result.error)
            assertFalse(result.envMissing)
            assertEquals("Bearer sk-env", server.takeRequest().getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `fetch falls back to stored provider key when key and env are absent`() = runBlocking {
        mock.providers = """{
            "all":[{"id":"my-openai","name":"My OpenAI","source":"api","key":"sk-stored","models":{}}],
            "default":{},
            "connected":["my-openai"],
            "failed":[]
        }""".trimIndent()
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("""{"data":[{"id":"gpt-4o"}]}"""))
        server.start()
        val manager = manager()

        try {
            val result = manager.fetch(
                CustomModelFetchDto(baseUrl = server.url("/v1").toString(), directory = "/test", providerId = "my-openai"),
                env = emptyMap(),
            )

            assertEquals(listOf("gpt-4o"), result.models)
            assertEquals("Bearer sk-stored", server.takeRequest().getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `fetch marks env missing and sends request without authorization when env var is unset`() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("""{"data":[{"id":"local-model"}]}"""))
        server.start()
        val manager = manager()

        try {
            val result = manager.fetch(
                CustomModelFetchDto(baseUrl = server.url("/v1").toString(), directory = "/test", env = "MISSING_KEY"),
                env = emptyMap(),
            )

            assertEquals(listOf("local-model"), result.models)
            assertTrue(result.envMissing)
            assertNull(server.takeRequest().getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `fetch forwards custom headers to the models request`() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("""{"data":[]}"""))
        server.start()
        val manager = manager()

        try {
            manager.fetch(
                CustomModelFetchDto(
                    baseUrl = server.url("/v1").toString(),
                    directory = "/test",
                    headers = mapOf("X-Custom" to "abc-123"),
                ),
                env = emptyMap(),
            )

            assertEquals("abc-123", server.takeRequest().getHeader("X-Custom"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `fetch prefers typed api key over env var and stored key`() = runBlocking {
        mock.providers = """{
            "all":[{"id":"my-openai","name":"My OpenAI","source":"api","key":"sk-stored","models":{}}],
            "default":{},
            "connected":["my-openai"],
            "failed":[]
        }""".trimIndent()
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("""{"data":[]}"""))
        server.start()
        val manager = manager()

        try {
            manager.fetch(
                CustomModelFetchDto(
                    baseUrl = server.url("/v1").toString(),
                    directory = "/test",
                    providerId = "my-openai",
                    apiKey = "sk-typed",
                    env = "API_KEY",
                ),
                env = mapOf("API_KEY" to "sk-env"),
            )

            assertEquals("Bearer sk-typed", server.takeRequest().getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `disconnecting kilo gateway returns error without logout`() = runBlocking {
        mock.providers = """{
            "all":[{"id":"kilo","name":"Kilo Gateway","source":"custom","models":{}}],
            "default":{},
            "connected":["kilo"],
            "failed":[]
        }""".trimIndent()
        val manager = manager()

        mock.resetCounts()
        val result = manager.disconnect(ProviderDisconnectDto("/test", "kilo"))

        assertEquals("Kilo Gateway cannot be disconnected from provider settings.", result.error)
        assertFalse(result.profileCleared)
        assertNull(mock.lastAuthDeletePath)
        assertEquals(0, mock.requestCount("/auth/kilo"))
        assertEquals(0, mock.requestCount("/global/dispose"))
    }

    @Test
    fun `state waits through dispose triggered reload`() = runBlocking {
        mock.providers = """{
            "all":[{"id":"openai","name":"OpenAI","source":"custom","models":{}}],
            "default":{},
            "connected":["openai"],
            "failed":[]
        }""".trimIndent()
        val app = app()
        val manager = KiloBackendProviderSettingsManager(app)
        assertTrue(mock.awaitSseConnection())
        val gate = CountDownLatch(1)
        mock.responseGate = gate

        try {
            mock.pushEvent("global.disposed", "{}")
            withTimeout(5_000) {
                app.appState.first { it is KiloAppState.Loading }
            }

            val state = async { manager.state("/test") }
            delay(200)
            assertFalse(state.isCompleted)

            gate.countDown()
            val result = withTimeout(10_000) { state.await() }
            assertEquals(listOf("openai"), result.connected)
            assertEquals(1, result.providers.size)
        } finally {
            mock.responseGate = null
            gate.countDown()
        }
    }

    @Test
    fun `awaitReady returns immediately when ready`() = runBlocking {
        val app = app()

        val elapsed = measureTimeMillis {
            app.awaitReady()
        }

        assertTrue(elapsed < 500, "awaitReady should not wait when already ready, elapsed=${elapsed}ms")
    }

    @Test
    fun `awaitReady fails fast when disconnected`() = runBlocking {
        val app = KiloBackendAppService.create(scope, FakeCliServer(mock), TestLog())

        val elapsed = measureTimeMillis {
            assertFailsWith<IllegalStateException> {
                app.awaitReady()
            }
        }

        assertTrue(elapsed < 500, "awaitReady should fail fast when disconnected, elapsed=${elapsed}ms")
    }

    private suspend fun manager(): KiloBackendProviderSettingsManager {
        return KiloBackendProviderSettingsManager(app())
    }

    private suspend fun app(): KiloBackendAppService {
        val app = KiloBackendAppService.create(scope, FakeCliServer(mock), TestLog())
        app.connect()
        withTimeout(10_000) {
            app.appState.first { it is KiloAppState.Ready }
        }
        return app
    }
}
