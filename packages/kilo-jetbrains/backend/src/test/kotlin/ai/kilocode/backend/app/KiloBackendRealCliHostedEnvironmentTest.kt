package ai.kilocode.backend.app

import ai.kilocode.backend.cli.CliDownload
import ai.kilocode.backend.cli.CliServer
import ai.kilocode.backend.rpc.KiloHostedRpcApiImpl
import ai.kilocode.backend.rpc.KiloSessionRpcApiImpl
import ai.kilocode.backend.testing.TestLog
import ai.kilocode.rpc.dto.HostedAgentDto
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedIDs
import ai.kilocode.rpc.dto.HostedRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentSelectionDto
import ai.kilocode.rpc.dto.SessionVisibilityStatusDto
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assumptions.assumeTrue
import java.io.File
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URLDecoder
import java.nio.file.Files
import java.util.Base64
import java.util.Collections
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Local real-CLI end-to-end proof for the saved Cloud environment selection.
 *
 * A `bun dev serve` CLI from this checkout signs in against a loopback UTS issuer, then the plugin's
 * `KiloHostedRpcApiImpl` loads environment catalogs and creates environment-backed workspaces through
 * the CLI's Session Host routes. A loopback Cloud stand-in answers the tRPC profile, environment
 * catalog and workspace create procedures and records the exact requests. No network egress or
 * production credentials are used.
 *
 * Gated on `KILO_E2E_REAL_CLI` like the other real-CLI proofs.
 */
class KiloBackendRealCliHostedEnvironmentTest {

    @Test
    fun `managed account loads personal and organization environments and creates with the selected environment`() {
        assumeTrue(
            System.getenv("KILO_E2E_REAL_CLI") != null,
            "set KILO_E2E_REAL_CLI=1 to run the real-CLI hosted environment end-to-end proof",
        )

        val repo = repoRoot()
        val bun = findBun()
        val root = Files.createTempDirectory("kilo-e2e-env").toFile()
        val home = File(root, "home").apply { mkdirs() }
        val workspace = File(root, "workspace").apply { mkdirs() }
        val log = TestLog()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val password = "e2e-${UUID.randomUUID()}"
        val standIn = StandIn()
        val cli = CliProcess(password)
        var service: KiloBackendAppService? = null
        var leftover = emptyList<Long>()

        fun note(text: String) {
            println("[e2e-env] $text")
        }

        try {
            ProcessBuilder("git", "init", "-q", workspace.absolutePath).start().waitFor(30, TimeUnit.SECONDS)
            standIn.start()
            note("loopback stand-in origin=${standIn.origin}")

            val env = cliEnv(root, home, standIn.origin)
            seedManagedAccount(bun, repo, root, env)
            note("seeded file-backed managed account for ${Account.SUBJECT}")

            cli.start(repo, bun, env)
            note("cli port=${cli.port} pid=${cli.process.pid()}")

            val svc = KiloBackendAppService.create(scope, FixedCliServer(cli.port, password), log)
            service = svc
            runBlocking {
                svc.connect()
                val ready = awaitReady(svc, APP_READY_TIMEOUT_MS, log)
                val email = ready.data.profile?.profile?.email
                assertEquals(Account.EMAIL, email, "the app must read the loopback managed profile")
                assertNull(ready.data.profile?.currentOrgId)
                note("app ready: account=$email org=${ready.data.profile?.currentOrgId ?: "personal"}")

                val api = KiloHostedRpcApiImpl(svc)
                val profiles = api.workspaceProfiles(null)
                assertNull(profiles.error)
                assertEquals(listOf(Profile.ID, Profile.ID), profiles.items.map { it.id })
                assertEquals(Profile.ID, profiles.effectiveDefaultProfileID)
                note("profiles loaded: ${profiles.items.map { it.name }}")

                // ------------------------------------------------ (1) personal catalog ----
                val personalQuery = HostedWorkspaceEnvironmentRequestDto(Account.EMAIL, null, Account.PRIMARY)
                val personalPage = api.workspaceEnvironments(personalQuery)
                assertNull(personalPage.failure)
                assertEquals(listOf(Environment.ID, Environment.PREVIEW_ID), personalPage.environments.map { it.id })
                assertEquals("Build environment", personalPage.environments[0].name)
                assertEquals(4L, personalPage.environments[0].configurationRevision)
                assertEquals(listOf(Account.PRIMARY, "Kilo-Org/shared"), personalPage.environments[0].repositories.map { it.repoFullName })
                assertEquals("Preview environment", personalPage.environments[1].name)
                assertEquals(7L, personalPage.environments[1].configurationRevision)
                assertEquals(listOf(Account.PRIMARY), personalPage.environments[1].repositories.map { it.repoFullName })
                assertTrue(standIn.cloudCalls.any { it.procedure == "listHostedWorkspaceEnvironments" && it.scope == READ_SCOPE && it.org == null && it.input.toString().contains(Account.PRIMARY) })
                note("personal environment catalog loaded: ${personalPage.environments.map { it.name }}")

                // ------------------------------------- (2) personal create with selection ----
                val selection = HostedWorkspaceEnvironmentSelectionDto(Environment.ID, 4)
                val personalCreate = HostedCreateWorkspaceDto(
                    repository = HostedRepositoryDto("github", repo = Account.PRIMARY, branch = "main"),
                    profileID = Profile.ID,
                    prompt = "Build it",
                    agent = HostedAgentDto("code", "kilo/kilo-auto/free"),
                    operationKey = Operation.FIRST,
                    messageID = Message.FIRST,
                    environment = selection,
                    account = Account.EMAIL,
                    personal = true,
                )
                val created = api.createWorkspace(personalCreate)
                assertNull(created.failure)
                assertNotNull(created.workspace)
                assertNotNull(created.session)
                assertEquals(Message.FIRST, created.messageID)
                assertFalse(created.replayed)
                val personalCreateCall = standIn.cloudCalls.last { it.procedure == "createHostedWorkspace" }
                assertEquals(WRITE_SCOPE, personalCreateCall.scope)
                assertNull(personalCreateCall.org)
                assertEquals(selection.revision(), personalCreateCall.input["environment"])
                assertEquals("Build it", personalCreateCall.input["message"]?.jsonObject?.get("prompt")?.jsonPrimitive?.content)
                assertEquals(Message.FIRST, personalCreateCall.input["message"]?.jsonObject?.get("id")?.jsonPrimitive?.content)
                assertEquals(Profile.ID, personalCreateCall.input["profile"]?.jsonObject?.get("id")?.jsonPrimitive?.content)
                assertFalse(personalCreateCall.input.containsKey("additionalRepositoryIds"))
                assertFalse(personalCreateCall.input.containsKey("options"))
                val personalRead = standIn.cloudCalls.last { it.procedure == "listHostedWorkspaceEnvironments" && it.scope == READ_SCOPE }
                assertEquals(1, personalRead.input["page"]?.jsonPrimitive?.content?.toInt())
                assertEquals("main", personalRead.input["repository"]?.jsonObject?.get("branch")?.jsonPrimitive?.content)
                note("personal environment-backed workspace created: ${created.workspace?.ref}")

                // ---------------------------------------- (3) organization selection ----
                assertNotNull(svc.setOrganization(Account.ORG_A))
                val switched = awaitReady(svc, APP_READY_TIMEOUT_MS, log)
                assertEquals(Account.ORG_A, switched.data.profile?.currentOrgId)
                note("organization selected: ${switched.data.profile?.currentOrgId}")

                val orgQuery = HostedWorkspaceEnvironmentRequestDto(Account.EMAIL, Account.ORG_A, Account.PRIMARY)
                val orgPage = api.workspaceEnvironments(orgQuery)
                assertNull(orgPage.failure)
                assertEquals(personalPage.environments, orgPage.environments)
                val orgRead = standIn.cloudCalls.last { it.procedure == "listHostedWorkspaceEnvironments" }
                assertEquals(READ_SCOPE, orgRead.scope)
                assertEquals(Account.ORG_A, orgRead.org)
                assertEquals(Account.ORG_A, orgRead.input["kilocodeOrganizationId"]?.jsonPrimitive?.content)
                note("organization environment catalog loaded with organization header")

                val paged = api.workspaceEnvironments(orgQuery.copy(page = 2))
                assertNull(paged.failure)
                assertEquals(2, standIn.cloudCalls.last { it.procedure == "listHostedWorkspaceEnvironments" }.input["page"]?.jsonPrimitive?.content?.toInt())
                note("organization environment page passed through")

                // -------------------------------- (4) organization create with switched selection ----
                val preview = HostedWorkspaceEnvironmentSelectionDto(Environment.PREVIEW_ID, 7)
                val orgCreate = personalCreate.copy(
                    operationKey = Operation.SECOND,
                    messageID = Message.SECOND,
                    organizationID = Account.ORG_A,
                    personal = false,
                    environment = preview,
                )
                val orgCreated = api.createWorkspace(orgCreate)
                assertNull(orgCreated.failure)
                assertEquals(Message.SECOND, orgCreated.messageID)
                val orgCreateCall = standIn.cloudCalls.last { it.procedure == "createHostedWorkspace" }
                assertEquals(WRITE_SCOPE, orgCreateCall.scope)
                assertEquals(Account.ORG_A, orgCreateCall.org)
                assertEquals(preview.revision(), orgCreateCall.input["environment"])
                assertEquals(Account.ORG_A, orgCreateCall.input["options"]?.jsonObject?.get("kilocodeOrganizationId")?.jsonPrimitive?.content)
                assertNotNull(orgCreateCall.input["profile"]?.jsonObject?.get("id"))
                note("organization environment-backed workspace created with switched environment")

                // --------------------------------------- (5) stale selection fails visibly ----
                val createsBeforeFailure = standIn.cloudCalls.count { it.procedure == "createHostedWorkspace" }
                standIn.createFailure = "hosted_workspace_environment_stale"
                val stale = api.createWorkspace(orgCreate.copy(operationKey = Operation.THIRD, messageID = Message.THIRD))
                standIn.createFailure = null
                assertEquals("hosted_workspace_environment_stale", stale.failure?.code)
                assertEquals(false, stale.failure?.retryable)
                assertNull(stale.workspace)
                assertEquals(createsBeforeFailure + 1, standIn.cloudCalls.count { it.procedure == "createHostedWorkspace" })
                assertEquals(
                    preview.revision(),
                    standIn.cloudCalls.last { it.procedure == "createHostedWorkspace" }.input["environment"],
                    "a failed environment create must not downgrade to a no-environment request",
                )
                note("stale environment create failed visibly without downgrade")

                // -------------------------------------- (6) catalog failure and scope fence ----
                standIn.environmentFailure = "hosted_workspace_environment_catalog_unavailable"
                val failedCatalog = api.workspaceEnvironments(orgQuery)
                standIn.environmentFailure = null
                assertEquals("hosted_workspace_environment_catalog_unavailable", failedCatalog.failure?.code)
                assertEquals(true, failedCatalog.failure?.retryable)
                note("catalog failure mapped as retryable")

                val beforeFence = standIn.cloudCalls.size
                assertEquals("organization_mismatch", api.workspaceEnvironments(personalQuery).failure?.code)
                assertEquals(beforeFence, standIn.cloudCalls.size, "scope mismatch must be rejected before dispatch")

                val beforeConflict = standIn.cloudCalls.size
                val conflict = api.createWorkspace(
                    orgCreate.copy(
                        operationKey = Operation.FOURTH,
                        messageID = Message.FOURTH,
                        additionalRepositoryIDs = listOf(21L),
                        integrationID = Profile.ID,
                    ),
                )
                assertEquals("hosted_workspace_environment_repository_conflict", conflict.failure?.code)
                assertEquals(beforeConflict, standIn.cloudCalls.size, "environment and additional repositories must not be dispatched")
                note("scope fence and environment/repository conflict rejected before dispatch")
            }
        } finally {
            runCatching { service?.shutdownForUnload() }
            scope.cancel()
            leftover = cli.stop()
            standIn.stop()
            println("[e2e-env] === evidence ===")
            println("[e2e-env] cloud calls: ${standIn.cloudCalls.size}")
            standIn.cloudCalls.forEach { println("[e2e-env] cloud ${it.method} ${it.procedure} org=${it.org ?: "personal"} scope=${it.scope}") }
            println("[e2e-env] token mints: ${standIn.mints.toList()}")
            println("[e2e-env] === end evidence ===")
            root.deleteRecursively()
        }

        assertTrue(leftover.isNotEmpty(), "the CLI process tree was not recorded for teardown")
        val alive = leftover.filter { handle -> ProcessHandle.of(handle).map { it.isAlive }.orElse(false) }
        assertTrue(alive.isEmpty(), "the spawned CLI tree outlived the test: $alive")
        assertFalsePort(cli.port)
    }

    @Test
    fun `hosted session visibility consumes Core policy decisions across scope changes and expiry`() {
        assumeTrue(
            System.getenv("KILO_E2E_REAL_CLI") != null,
            "set KILO_E2E_REAL_CLI=1 to run the real-CLI hosted visibility end-to-end proof",
        )

        val repo = repoRoot()
        val bun = findBun()
        val root = Files.createTempDirectory("kilo-e2e-visibility").toFile()
        val home = File(root, "home").apply { mkdirs() }
        val workspace = File(root, "workspace").apply { mkdirs() }
        val log = TestLog()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val password = "e2e-${UUID.randomUUID()}"
        val standIn = StandIn()
        val cli = CliProcess(password)
        var service: KiloBackendAppService? = null
        var leftover = emptyList<Long>()

        fun note(text: String) {
            println("[e2e-visibility] $text")
        }

        try {
            ProcessBuilder("git", "init", "-q", workspace.absolutePath).start().waitFor(30, TimeUnit.SECONDS)
            standIn.start()
            note("loopback stand-in origin=${standIn.origin}")

            val env = cliEnv(root, home, standIn.origin)
            seedManagedAccount(bun, repo, root, env)
            cli.start(repo, bun, env)

            val svc = KiloBackendAppService.create(scope, FixedCliServer(cli.port, password), log)
            service = svc
            val api = KiloSessionRpcApiImpl(appOverride = svc, log = log)
            val orgSession = HostedIDs.session("kilo-cloud", Environment.WORKSPACE, Environment.SESSION)
            val personalSession = HostedIDs.session("kilo-cloud", Environment.WORKSPACE, Environment.PERSONAL_SESSION)

            runBlocking {
                svc.connect()
                awaitReady(svc, APP_READY_TIMEOUT_MS, log)
                assertNotNull(svc.setOrganization(Account.ORG_A))
                awaitReady(svc, APP_READY_TIMEOUT_MS, log)

                standIn.setPolicy("permissive")
                val now = System.currentTimeMillis()
                val permitted = api.visibility(orgSession, "/hosted")
                assertEquals(SessionVisibilityStatusDto.VISIBLE, permitted.status)
                assertNotNull(permitted.expiresAt)
                assertTrue(permitted.expiresAt!! > now && permitted.expiresAt!! <= now + 61_000)
                assertTrue(standIn.hostedSessionReads.any { it == "/kilo/session/${Environment.SESSION} org=${Account.ORG_A}" })
                note("permitted organization-hosted visibility=${permitted.status} expiresAt=${permitted.expiresAt}")

                svc.hosted.retain(orgSession, Account.ORG_A)
                val messages = svc.hosted.messages(orgSession, Account.ORG_A)
                val assistant = messages.firstOrNull { it.info.role == "assistant" }
                assertNotNull(assistant, "hosted transcript must expose the assistant message: $messages")
                assertEquals(1.25, assistant.info.cost)
                assertEquals(300L, assistant.info.tokens?.input)
                assertEquals(200L, assistant.info.tokens?.cacheRead)
                note("hosted history assistant cost=${assistant.info.cost} tokens=${assistant.info.tokens?.input}/${assistant.info.tokens?.cacheRead}")

                standIn.setPolicy("hidden")
                reloadPolicy(cli.port, password, workspace)
                val restricted = api.visibility(orgSession, "/hosted")
                assertEquals(SessionVisibilityStatusDto.RESTRICTED, restricted.status)
                assertNull(restricted.expiresAt)
                assertEquals(1.25, svc.hosted.messages(orgSession, Account.ORG_A).first { it.info.role == "assistant" }.info.cost)
                note("restricted organization-hosted visibility=${restricted.status} raw payload unchanged")

                standIn.setPolicy("permissive")
                reloadPolicy(cli.port, password, workspace)
                assertEquals(SessionVisibilityStatusDto.VISIBLE, api.visibility(orgSession, "/hosted").status)

                assertNotNull(svc.setOrganization(null))
                awaitReady(svc, APP_READY_TIMEOUT_MS, log)
                val personalNow = System.currentTimeMillis()
                val personal = api.visibility(personalSession, "/hosted")
                assertEquals(SessionVisibilityStatusDto.VISIBLE, personal.status)
                assertNotNull(personal.expiresAt)
                assertTrue(personal.expiresAt!! > personalNow && personal.expiresAt!! <= personalNow + 61_000)
                assertEquals(SessionVisibilityStatusDto.UNAVAILABLE, api.visibility(orgSession, "/hosted").status)
                note("personal scope: personal=${personal.status} org=${api.visibility(orgSession, "/hosted").status}")

                assertNotNull(svc.setOrganization(Account.ORG_B))
                awaitReady(svc, APP_READY_TIMEOUT_MS, log)
                assertEquals(SessionVisibilityStatusDto.UNAVAILABLE, api.visibility(orgSession, "/hosted").status)
                assertEquals(SessionVisibilityStatusDto.VISIBLE, api.visibility(personalSession, "/hosted").status)
                note("second organization scope re-evaluated hosted visibility")

                assertNotNull(svc.setOrganization(Account.ORG_A))
                awaitReady(svc, APP_READY_TIMEOUT_MS, log)
                standIn.setPolicy("hidden")
                reloadPolicy(cli.port, password, workspace)
                assertEquals(SessionVisibilityStatusDto.RESTRICTED, api.visibility(orgSession, "/hosted").status)
                standIn.setPolicy("permissive")
                reloadPolicy(cli.port, password, workspace)
                assertEquals(SessionVisibilityStatusDto.VISIBLE, api.visibility(orgSession, "/hosted").status)
                note("switching back to the first organization re-evaluated hosted visibility")

                standIn.setPolicy("brief")
                reloadPolicy(cli.port, password, workspace)
                val briefNow = System.currentTimeMillis()
                val brief = api.visibility(orgSession, "/hosted")
                assertEquals(SessionVisibilityStatusDto.VISIBLE, brief.status)
                assertNotNull(brief.expiresAt)
                assertTrue(brief.expiresAt!! > briefNow && brief.expiresAt!! <= briefNow + 4_000)
                standIn.setPolicy("fail")
                Thread.sleep((brief.expiresAt!! - System.currentTimeMillis() + 1_500).coerceAtLeast(0))
                assertEquals(SessionVisibilityStatusDto.UNAVAILABLE, api.visibility(orgSession, "/hosted").status)
                standIn.setPolicy("permissive")
                reloadPolicy(cli.port, password, workspace)
                assertEquals(SessionVisibilityStatusDto.VISIBLE, api.visibility(orgSession, "/hosted").status)
                note("brief policy expired into unavailable and recovered on the next lookup")
            }
        } finally {
            runCatching { service?.shutdownForUnload() }
            scope.cancel()
            leftover = cli.stop()
            standIn.stop()
            println("[e2e-visibility] === evidence ===")
            println("[e2e-visibility] hosted reads: ${standIn.hostedSessionReads.toList()}")
            println("[e2e-visibility] token mints: ${standIn.mints.toList()}")
            println("[e2e-visibility] === end evidence ===")
            root.deleteRecursively()
        }

        assertTrue(leftover.isNotEmpty(), "the CLI process tree was not recorded for teardown")
        val alive = leftover.filter { handle -> ProcessHandle.of(handle).map { it.isAlive }.orElse(false) }
        assertTrue(alive.isEmpty(), "the spawned CLI tree outlived the test: $alive")
        assertFalsePort(cli.port)
    }

    private fun reloadPolicy(port: Int, password: String, workspace: File) {
        val credentials = "kilo:$password".toByteArray().let { Base64.getEncoder().encodeToString(it) }
        val connection = java.net.URI("http://127.0.0.1:$port/instance/reload")
            .toURL().openConnection() as java.net.HttpURLConnection
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.connectTimeout = 5_000
        connection.readTimeout = 10_000
        connection.setRequestProperty("Authorization", "Basic $credentials")
        connection.setRequestProperty("Content-Type", "application/json")
        connection.setRequestProperty("x-kilo-directory", workspace.absolutePath)
        connection.outputStream.use { it.write("{}".toByteArray()) }
        val code = connection.responseCode
        connection.disconnect()
        assertEquals(200, code, "instance reload must succeed before visibility is re-read")
    }

    private suspend fun awaitReady(service: KiloBackendAppService, timeoutMs: Long, log: TestLog): KiloAppState.Ready {
        val state = withTimeoutOrNull(timeoutMs) {
            service.appState.first {
                it is KiloAppState.Ready || it is KiloAppState.Error || it is KiloAppState.MigrationRequired
            }
        }
        assertNotNull(state, "app state never settled; current=${service.appState.value}; logs=${log.messages.takeLast(40)}")
        return assertIs<KiloAppState.Ready>(state, "app startup did not reach Ready: $state; logs=${log.messages.takeLast(40)}")
    }

    private fun assertFalsePort(port: Int) {
        if (port == 0) return
        val open = runCatching { Socket().use { it.connect(InetSocketAddress("127.0.0.1", port), 500) } }.isSuccess
        assertTrue(!open, "the CLI still accepts connections on $port after teardown")
    }

    private fun repoRoot(): File {
        System.getenv("KILO_E2E_REPO_ROOT")?.takeIf { it.isNotBlank() }?.let { return File(it) }
        var dir: File? = File(System.getProperty("user.dir")).absoluteFile
        while (dir != null) {
            if (File(dir, "package.json").isFile && File(dir, "packages/opencode/src/index.ts").isFile) return dir
            dir = dir.parentFile
        }
        throw AssertionError("could not locate the repository root from ${System.getProperty("user.dir")}; set KILO_E2E_REPO_ROOT")
    }

    private fun findBun(): File {
        System.getenv("KILO_E2E_BUN")?.takeIf { it.isNotBlank() }?.let { return File(it) }
        val name = if (System.getProperty("os.name").orEmpty().startsWith("Windows")) "bun.exe" else "bun"
        return System.getenv("PATH").orEmpty().split(File.pathSeparator)
            .filter { it.isNotBlank() }
            .map { File(it, name) }
            .firstOrNull { it.isFile && it.canExecute() }
            ?: throw AssertionError("bun was not found on PATH; set KILO_E2E_BUN to the bun executable")
    }

    private fun cliEnv(root: File, home: File, origin: String): Map<String, String> {
        val env = HashMap(System.getenv())
        listOf(
            "KILO_AUTH_CONTENT", "KILO_API_KEY", "KILO_ORG_ID", "KILO_ORGANIZATION_ID", "KILO_ORGANIZATION_SCOPE",
            "KILO_CONFIG", "KILO_CONFIG_CONTENT", "KILO_PARENT_PID",
        ).forEach(env::remove)
        env["HOME"] = home.absolutePath
        env["XDG_DATA_HOME"] = File(root, "data").apply { mkdirs() }.absolutePath
        env["XDG_CONFIG_HOME"] = File(root, "config").apply { mkdirs() }.absolutePath
        env["XDG_CACHE_HOME"] = File(root, "cache").apply { mkdirs() }.absolutePath
        env["XDG_STATE_HOME"] = File(root, "state").apply { mkdirs() }.absolutePath
        env["KILO_TEST_HOME"] = home.absolutePath
        env["KILO_DB"] = File(root, "kilo.sqlite").absolutePath
        env["KILO_CLI_UTS_ENVIRONMENT"] = "development"
        env["KILO_CLI_UTS_DEV_ISSUER"] = origin
        env["KILO_CLI_UTS_DEV_PROFILE"] = "$origin/api/profile"
        env["KILO_API_URL"] = origin
        env["CLOUD_AGENT_NEXT_BASE_URL"] = origin
        env["KILO_WEB_APP_URL"] = origin
        env["KILO_ACCOUNT_BACKEND"] = "file"
        env["KILO_DISABLE_AUTOUPDATE"] = "1"
        env["KILO_DISABLE_MODELS_FETCH"] = "1"
        env["KILO_DISABLE_SESSION_INGEST"] = "1"
        env["KILO_DISABLE_PRESENCE"] = "1"
        env["KILO_DISABLE_CODEBASE_INDEXING"] = "vscode-no-workspace"
        env["KILO_DISABLE_DEFAULT_PLUGINS"] = "true"
        env["KILO_EXPERIMENTAL_DISABLE_FILEWATCHER"] = "true"
        env["KILO_TELEMETRY_LEVEL"] = "off"
        return env
    }

    private fun seedManagedAccount(bun: File, repo: File, root: File, env: Map<String, String>) {
        val path = repo.absolutePath.replace("\\", "/")
        val script = File(root, "seed-account.ts")
        script.writeText(
            """
            import { generateKeyPairSync } from "node:crypto"
            import { accountLocation } from "$path/packages/opencode/src/kilocode/account/local.ts"
            import { fileCredentials } from "$path/packages/opencode/src/kilocode/account/file.ts"
            import { withAccountStore } from "$path/packages/opencode/src/kilocode/account/store.ts"
            const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey
              .export({ type: "pkcs8", format: "der" }).toString("base64url")
            const location = accountLocation()
            const factory = fileCredentials(location.dir)
            await withAccountStore(location.dir, location.env, async (store) => {
              store.verify("${Account.SUBJECT}")
              await store.write({
                phase: "active",
                grant: {
                  sub: "${Account.SUBJECT}",
                  sid: "${Account.SID}",
                  key,
                  refresh: "${Account.REFRESH}",
                },
              })
            }, undefined, async () => ({ name: "file", factory }))
            """.trimIndent(),
        )
        val process = ProcessBuilder(bun.absolutePath, script.absolutePath)
            .directory(repo)
            .redirectErrorStream(true)
            .apply { environment().clear(); environment().putAll(env) }
            .start()
        val output = StringBuilder()
        val reader = Thread({
            runCatching {
                process.inputStream.bufferedReader().useLines { lines ->
                    lines.forEach { line -> synchronized(output) { output.appendLine(line) } }
                }
            }
        }, "kilo-e2e-env-seed-output").apply { isDaemon = true; start() }
        val finished = process.waitFor(60, TimeUnit.SECONDS)
        if (!finished) {
            process.destroyForcibly()
            process.waitFor(5, TimeUnit.SECONDS)
            reader.join(5000)
            throw AssertionError("the account seed timed out: ${synchronized(output) { output.toString() }.takeLast(2000)}")
        }
        reader.join(5000)
        assertEquals(0, process.exitValue(), "account seed failed: ${synchronized(output) { output.toString() }}")
    }

    private class FixedCliServer(private val port: Int, private val password: String) : CliServer {
        override var forceExtract = false

        override fun process(): Process? = null

        override suspend fun init(onProgress: (CliDownload) -> Unit, onResolved: () -> Unit): CliServer.State {
            onResolved()
            return CliServer.State.Ready(port, password)
        }

        override fun exited(proc: Process) {}

        override fun stop() {}

        override fun dispose() {}
    }

    private class CliProcess(private val password: String) {
        private val output: MutableList<String> = Collections.synchronizedList(mutableListOf())
        lateinit var process: Process
            private set
        var port: Int = 0
            private set
        private var pids: List<Long> = emptyList()
        private var reader: Thread? = null

        fun start(repo: File, bun: File, env: Map<String, String>) {
            fun startWith(values: Map<String, String>) {
                val builder = ProcessBuilder(bun.absolutePath, "dev", "serve", "--port", "0")
                    .directory(repo)
                    .redirectErrorStream(true)
                builder.environment().clear()
                builder.environment().putAll(values)
                val started = builder.start()
                process = started
                pids = buildList {
                    add(started.pid())
                    started.descendants().forEach { add(it.pid()) }
                }
                reader = Thread({
                    runCatching {
                        started.inputStream.bufferedReader().forEachLine { line ->
                            output.add(line)
                            println("[cli] $line")
                        }
                    }
                }, "kilo-e2e-env-cli-output").apply { isDaemon = true; start() }

                val announcement = awaitOutput(CLI_READY_TIMEOUT_MS) { it.contains("kilo server listening on http://") }
                    ?: throw AssertionError(
                        "the CLI never announced its port within ${CLI_READY_TIMEOUT_MS}ms; " +
                            "alive=${started.isAlive} output=${output.takeLast(60)}",
                    )
                port = LISTENING.find(announcement)?.groupValues?.get(1)?.toInt()
                    ?: throw AssertionError("could not parse the CLI port from '$announcement'")
                assertTrue(started.isAlive, "the CLI exited right after announcing port $port; output=${output.takeLast(40)}")
            }
            startWith(env + ("KILO_SERVER_PASSWORD" to password))
        }

        private fun awaitOutput(timeoutMs: Long, predicate: (String) -> Boolean): String? {
            val end = System.currentTimeMillis() + timeoutMs
            while (System.currentTimeMillis() < end) {
                val hit = synchronized(output) { output.firstOrNull(predicate) }
                if (hit != null) return hit
                if (!process.isAlive) {
                    reader?.join(2000)
                    return synchronized(output) { output.firstOrNull(predicate) }
                }
                Thread.sleep(100)
            }
            return null
        }

        fun stop(): List<Long> {
            if (pids.isEmpty() && !this::process.isInitialized) return emptyList()
            val tree = LinkedHashSet<Long>()
            ProcessHandle.of(process.pid()).ifPresent { root ->
                tree.add(root.pid())
                root.descendants().forEach { tree.add(it.pid()) }
            }
            if (tree.isEmpty()) tree.addAll(pids)
            tree.forEach { pid -> ProcessHandle.of(pid).ifPresent { runCatching { it.destroy() } } }
            if (!process.waitFor(8, TimeUnit.SECONDS)) {
                tree.forEach { pid -> ProcessHandle.of(pid).ifPresent { runCatching { it.destroyForcibly() } } }
                process.waitFor(8, TimeUnit.SECONDS)
            }
            return tree.toList()
        }
    }

    private class StandIn {
        private data class Claim(val scope: String, val org: String?)
        data class CloudCall(
            val method: String,
            val procedure: String,
            val org: String?,
            val scope: String,
            val input: JsonObject,
        )

        private var server: HttpServer? = null
        private val pool = Executors.newCachedThreadPool { runnable ->
            Thread(runnable, "kilo-e2e-env-standin").apply { isDaemon = true }
        }
        private val tokens = ConcurrentHashMap<String, Claim>()
        private val streams = ConcurrentHashMap.newKeySet<HttpExchange>()
        @Volatile private var stopped = false
        val cloudCalls = CopyOnWriteArrayList<CloudCall>()
        val mints = CopyOnWriteArrayList<String>()
        val hostedSessionReads = CopyOnWriteArrayList<String>()
        @Volatile var environmentFailure: String? = null
        @Volatile var createFailure: String? = null
        @Volatile var policyMode: String = "permissive"
        @Volatile var policyGeneration: Int = 0
        var origin: String = ""

        fun setPolicy(mode: String) {
            policyMode = mode
            policyGeneration++
        }

        fun start() {
            stopped = false
            val created = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
            created.executor = pool
            created.createContext("/", ::handle)
            created.start()
            server = created
            origin = "http://127.0.0.1:${created.address.port}"
        }

        fun stop() {
            stopped = true
            streams.forEach { runCatching { it.close() } }
            streams.clear()
            server?.stop(0)
            server = null
            pool.shutdownNow()
        }

        private fun handle(exchange: HttpExchange) {
            try {
                val method = exchange.requestMethod
                val path = exchange.requestURI.path
                val query = exchange.requestURI.rawQuery.orEmpty()
                val body = exchange.requestBody.readBytes().decodeToString()
                val auth = exchange.requestHeaders.getFirst("authorization")
                val bearer = auth?.takeIf { it.startsWith("Bearer ") }?.removePrefix("Bearer ")
                val claim = bearer?.let(tokens::get)
                val orgHeader = header(exchange, "x-kilocode-organizationid")
                route(exchange, method, path, query, body, bearer, claim, orgHeader)
            } catch (err: Throwable) {
                println("[stand-in] ERR ${exchange.requestMethod} ${exchange.requestURI.path}: ${err::class.java.simpleName}: ${err.message}")
                runCatching { json(exchange, 500, """{"error":"stand_in_error"}""") }
            } finally {
                runCatching { exchange.close() }
            }
        }

        private fun route(
            exchange: HttpExchange,
            method: String,
            path: String,
            query: String,
            body: String,
            bearer: String?,
            claim: Claim?,
            orgHeader: String?,
        ) {
            if (method == "GET" && path == "/api/users/notifications") {
                return json(exchange, 200, """{"notifications":[]}""")
            }
            if (method == "GET" && path == "/api/profile/balance") {
                return json(exchange, 200, """{"balance":100,"isDepleted":false}""")
            }
            if (method == "GET" && path == "/api/profile") {
                if (claim?.scope != PROFILE_SCOPE || claim.org != null) return json(exchange, 401, """{"error":"unauthorized"}""")
                val orgs = """[{"id":"${Account.ORG_A}","name":"Org A","role":"member","managed":true},""" +
                    """{"id":"${Account.ORG_B}","name":"Org B","role":"member","managed":true}]"""
                if (query.split("&").any { it == "client_context=v1" }) {
                    return json(
                        exchange, 200,
                        """{"user":{"id":"${Account.SUBJECT}","email":"${Account.EMAIL}","name":"Managed E2E"},""" +
                            """"organizations":$orgs,"hasPersonalAccount":true,"clientContext":{"status":"available",""" +
                            """"organizations":[{"id":"${Account.ORG_A}","managed":true},{"id":"${Account.ORG_B}","managed":true}],""" +
                            """"lockedOrganizationId":null}}""",
                    )
                }
                return json(
                    exchange, 200,
                    """{"user":{"id":"${Account.SUBJECT}","email":"${Account.EMAIL}","name":"Managed E2E"},""" +
                        """"organizations":$orgs,"hasPersonalAccount":true}""",
                )
            }
            if (method == "GET" && path.startsWith("/api/organizations/") && path.endsWith("/policy/permission")) {
                val organization = path.removePrefix("/api/organizations/").removeSuffix("/policy/permission")
                if (claim?.scope != POLICY_SCOPE || claim.org != organization) return json(exchange, 403, """{"error":"forbidden"}""")
                val mode = policyMode
                if (mode == "fail") return json(exchange, 503, """{"error":"policy_unavailable"}""")
                val body = if (mode == "hidden") {
                    """{"client_configuration":{"hide_session_dollar_values":true}}"""
                } else {
                    "{}"
                }
                val maxAge = if (mode == "brief") 3 else 60
                return json(
                    exchange, 200,
                    """{"schema_version":2,"organization_id":"$organization","revision":${policyGeneration + 1},""" +
                        """"max_age_seconds":$maxAge,"managed":true,"policy":$body}""",
                    mapOf("etag" to "\"managed-e2e-$policyGeneration-$mode\""),
                )
            }
            if (method == "POST" && path == "/introspect") {
                val form = form(body)
                if (form["token"] != Account.REFRESH) return json(exchange, 200, """{"active":false}""")
                return json(
                    exchange, 200,
                    """{"active":true,"iss":"${origin}","sub":"${Account.SUBJECT}","sid":"${Account.SID}",""" +
                        """"client_id":"kilo-cli","token_type":"refresh_token","scope":"$PROFILE_SCOPE $READ_SCOPE $WRITE_SCOPE",""" +
                        """"exp":${epoch()}}""",
                )
            }
            if (method == "POST" && path == "/revoke") return json(exchange, 200, """{}""")
            if (method == "POST" && path == "/token") {
                val form = form(body)
                val scope = form["scope"].orEmpty()
                val organization = form["org"]?.takeIf { it.isNotBlank() }
                val audience = if (scope.startsWith("cloud-agent-next:")) "cloud-agent-next" else "kilo-api"
                val valid = form["refresh_token"] == Account.REFRESH && form["resource"] == "urn:kilo:service:$audience" &&
                    scope in setOf(PROFILE_SCOPE, POLICY_SCOPE, READ_SCOPE, WRITE_SCOPE)
                if (!valid) return json(exchange, 400, """{"error":"invalid_target"}""")
                val access = mint(scope, organization, audience)
                mints.add("$scope:${organization ?: "personal"}")
                return json(
                    exchange, 200,
                    """{"access_token":"$access","expires_in":600,"token_type":"Bearer","scope":"$scope",""" +
                        """"issued_tokens":[{"access_token":"$access","expires_in":600,"token_type":"Bearer",""" +
                        """"scope":"$scope","audience":"$audience"}]}""",
                )
            }
            if (path == "/kilo/session/${Environment.SESSION}" || path == "/kilo/session/${Environment.SESSION}/message" ||
                path == "/kilo/session/${Environment.PERSONAL_SESSION}" || path == "/kilo/session/${Environment.PERSONAL_SESSION}/message"
            ) {
                if (method != "GET") return json(exchange, 405, """{"error":"method_not_allowed"}""")
                if (claim == null) return json(exchange, 401, """{"error":"unauthorized"}""")
                if (claim.org != orgHeader) return json(exchange, 403, """{"error":"organization_mismatch"}""")
                if (claim.scope != READ_SCOPE) return json(exchange, 403, """{"error":"forbidden"}""")
                val native = if (path.contains(Environment.PERSONAL_SESSION)) Environment.PERSONAL_SESSION else Environment.SESSION
                val tenant = if (native == Environment.SESSION) Account.ORG_A else null
                hostedSessionReads.add("$path org=${claim.org ?: "personal"}")
                if (claim.org != tenant) return json(exchange, 404, """{"error":"KILO_SESSION_NOT_FOUND"}""")
                if (path.endsWith("/message")) return json(exchange, 200, TRANSCRIPT_COST)
                return json(exchange, 200, sessionInfo(native))
            }
            if (method == "GET" && path == "/kilo/session/status") {
                if (claim == null) return json(exchange, 401, """{"error":"unauthorized"}""")
                return json(exchange, 200, """{"${Environment.SESSION}":{"type":"idle"}}""")
            }
            if (method == "GET" && (path == "/kilo/event" || path == "/kilo/cloud-agent/event")) {
                return stream(exchange, path)
            }
            if (!path.startsWith("/trpc/")) return json(exchange, 404, """{"error":"not_found"}""")
            if (claim == null) return json(exchange, 401, """{"error":"unauthorized"}""")
            if (claim.org != orgHeader) return json(exchange, 403, """{"error":{"message":"organization_mismatch","data":{"code":"organization_mismatch"}}}""")
            if (method == "GET" && claim.scope != READ_SCOPE) return json(exchange, 403, """{"error":"forbidden"}""")
            if (method == "POST" && claim.scope != WRITE_SCOPE) return json(exchange, 403, """{"error":"forbidden"}""")
            val procedure = path.removePrefix("/trpc/")
            val text = if (method == "GET") queryParam(query, "input").orEmpty().ifBlank { "{}" } else body.ifBlank { "{}" }
            val input = Json.parseToJsonElement(text).jsonObject
            cloudCalls.add(CloudCall(method, procedure, claim.org, claim.scope, input))
            when (procedure) {
                "listHostedWorkspaceProfiles" -> json(
                    exchange, 200,
                    """{"result":{"data":{"personalProfiles":[{"id":"${Profile.ID}","name":"Personal profile","description":null,""" +
                        """"ownerType":"user","isPersonalDefault":true,"isOrganizationDefault":false}],""" +
                        """"organizationProfiles":[{"id":"${Profile.ID}","name":"Org profile","description":null,""" +
                        """"ownerType":"organization","isPersonalDefault":false,"isOrganizationDefault":true}],""" +
                        """"personalDefaultProfileId":"${Profile.ID}","organizationDefaultProfileId":"${Profile.ID}",""" +
                        """"effectiveDefaultProfileId":"${Profile.ID}"}}}""",
                )
                "listHostedWorkspaceEnvironments" -> {
                    val failure = environmentFailure
                    if (failure != null) {
                        val status = if (failure == "hosted_workspace_environment_catalog_unavailable") 503 else 400
                        return json(exchange, status, """{"error":{"message":"$failure","data":{"code":"$failure"}}}""")
                    }
                    json(
                        exchange, 200,
                        """{"result":{"data":{"hostedEnvironmentsVersion":1,"environments":[$ENVIRONMENT_JSON,$PREVIEW_ENVIRONMENT_JSON]}}}""",
                    )
                }
                "createHostedWorkspace" -> {
                    val failure = createFailure
                    if (failure != null) {
                        return json(exchange, 409, """{"error":{"message":"$failure","data":{"code":"$failure"}}}""")
                    }
                    val messageID = input["message"]?.jsonObject?.get("id")?.jsonPrimitive?.content
                    json(
                        exchange, 200,
                        """{"result":{"data":{"workspaceId":"${Environment.WORKSPACE}","cloudAgentSessionId":"cloud-e2e",""" +
                            """"kiloSessionId":"${Environment.SESSION}",""" +
                            (if (messageID == null) "" else """"messageId":"$messageID",""") +
                            """"replayed":false}}}""",
                    )
                }
                "listHostedWorkspaces" -> json(
                    exchange, 200,
                    """{"result":{"data":{"items":[${workspaceSummary()}],"nextCursor":null}}}""",
                )
                "getHostedWorkspace" -> json(exchange, 200, """{"result":{"data":${workspaceSummary()}}}""")
                else -> json(exchange, 404, """{"error":"not_found"}""")
            }
        }

        private fun workspaceSummary(): String =
            """{"workspaceId":"${Environment.WORKSPACE}","userId":"user_e2e","organizationId":"${Account.ORG_A}",""" +
                """"name":"Hosted E2E","repositoryProvider":"github","gitUrl":"https://example.invalid/e2e",""" +
                """"gitBranch":"main","profileId":null,"deletionState":"active","created":100,""" +
                """"updated":200,"lastActivity":200,"nextSessionCursor":null,"sessions":[""" +
                """{"kiloSessionId":"${Environment.SESSION}","cloudAgentSessionId":"ca_${Environment.SESSION}",""" +
                """"workspaceId":"${Environment.WORKSPACE}","userId":"user_e2e","organizationId":"${Account.ORG_A}",""" +
                """"title":"Hosted E2E","gitUrl":null,"gitBranch":null,"profileId":null,""" +
                """"createdOnPlatform":"kilo-cli","created":100,"updated":200}]}"""

        private fun sessionInfo(id: String): String =
            """{"id":"$id","slug":"$id","projectID":"cloud-agent",""" +
                """"directory":"/cloud-agent/sessions/$id","title":"Hosted E2E","version":"cloud-agent",""" +
                """"time":{"created":100,"updated":200}}"""

        private fun mint(scope: String, organization: String?, audience: String): String {
            val header = base64("""{"alg":"none","typ":"JWT"}""")
            val payload = buildString {
                append("""{"iss":"$origin","env":"development","sub":"${Account.SUBJECT}","sid":"${Account.SID}",""")
                append(""""client_id":"kilo-cli","aud":"$audience","scope":"$scope","exp":${epoch()}""")
                if (organization != null) append(""","org":"$organization"""")
                append("}")
            }
            val access = "$header.${base64(payload)}.sig"
            tokens[access] = Claim(scope, organization)
            return access
        }

        private fun base64(value: String): String =
            Base64.getUrlEncoder().withoutPadding().encodeToString(value.toByteArray())

        private fun epoch(): Long = System.currentTimeMillis() / 1000 + 600

        private fun form(body: String): Map<String, String> =
            body.split("&").filter { it.isNotEmpty() }.associate { part ->
                val index = part.indexOf('=')
                val key = if (index < 0) part else part.substring(0, index)
                val value = if (index < 0) "" else part.substring(index + 1)
                URLDecoder.decode(key, Charsets.UTF_8) to URLDecoder.decode(value, Charsets.UTF_8)
            }

        private fun queryParam(query: String, name: String): String? =
            form(query).entries.firstOrNull { it.key == name }?.value

        private fun header(exchange: HttpExchange, name: String): String? =
            exchange.requestHeaders.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value?.firstOrNull()

        private fun stream(exchange: HttpExchange, path: String) {
            exchange.responseHeaders.add("content-type", "text/event-stream")
            exchange.responseHeaders.add("cache-control", "no-cache, no-transform")
            exchange.sendResponseHeaders(200, 0)
            streams.add(exchange)
            try {
                val out = exchange.responseBody
                out.write(": $path open\n\n".toByteArray())
                if (path == "/kilo/event") out.write("data: ${Environment.FENCE}\n\n".toByteArray())
                out.flush()
                while (!stopped) {
                    Thread.sleep(200)
                    out.write(": $path keep-alive\n\n".toByteArray())
                    out.flush()
                }
            } catch (err: java.io.IOException) {
                if (!stopped) hostedSessionReads.add("sse closed: ${err.javaClass.simpleName}")
            } catch (err: InterruptedException) {
                Thread.currentThread().interrupt()
            } finally {
                streams.remove(exchange)
                runCatching { exchange.close() }
            }
        }

        private fun json(exchange: HttpExchange, status: Int, body: String, headers: Map<String, String> = emptyMap()) {
            headers.forEach { exchange.responseHeaders.add(it.key, it.value) }
            exchange.responseHeaders.add("content-type", "application/json")
            val bytes = body.toByteArray()
            exchange.sendResponseHeaders(status, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
    }

    private companion object {
        const val PROFILE_SCOPE = "kilo-api:profile.read"
        const val POLICY_SCOPE = "kilo-api:permission-policy.read"
        const val READ_SCOPE = "cloud-agent-next:sessions.read"
        const val WRITE_SCOPE = "cloud-agent-next:sessions.write"
        const val CLI_READY_TIMEOUT_MS = 240_000L
        const val APP_READY_TIMEOUT_MS = 120_000L
        val LISTENING = """kilo server listening on http://[\d.]+:(\d+)""".toRegex()
        const val ENVIRONMENT_JSON =
            """{"id":"${Environment.ID}","name":"Build environment","description":null,"configurationRevision":4,""" +
                """"repositories":[{"platform":"github","repoFullName":"${Account.PRIMARY}"},""" +
                """{"platform":"github","repoFullName":"Kilo-Org/shared"}]}"""
        const val PREVIEW_ENVIRONMENT_JSON =
            """{"id":"${Environment.PREVIEW_ID}","name":"Preview environment","description":null,"configurationRevision":7,""" +
                """"repositories":[{"platform":"github","repoFullName":"${Account.PRIMARY}"}]}"""
        const val TRANSCRIPT_COST =
            """[{"info":{"id":"msg_visibility_1","sessionID":"${Environment.SESSION}","role":"assistant",""" +
                """"time":{"created":1000,"completed":2000},"agent":"code",""" +
                """"model":{"providerID":"kilo","modelID":"kilo/standin"},"cost":1.25,""" +
                """"tokens":{"input":300,"output":100,"reasoning":20,"cache":{"read":200,"write":50}}},"parts":[""" +
                """{"id":"prt_visibility_1","sessionID":"${Environment.SESSION}","messageID":"msg_visibility_1",""" +
                """"type":"text","text":"hosted history cost"}]}]"""
    }

    private object Account {
        const val SUBJECT = "managed-hosted-environment-e2e"
        const val SID = "66666666-6666-4666-8666-666666666666"
        val REFRESH: String = run {
            val encoder = Base64.getUrlEncoder().withoutPadding()
            val id = SID.replace("-", "").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
            "kilo_rt_" + encoder.encodeToString(id) + encoder.encodeToString(ByteArray(32) { (it + 1).toByte() })
        }
        const val EMAIL = "managed-e2e@example.invalid"
        const val PRIMARY = "Kilo-Org/kilocode"
        const val ORG_A = "11111111-1111-4111-8111-111111111111"
        const val ORG_B = "22222222-2222-4222-8222-222222222222"
    }

    private object Profile {
        const val ID = "33333333-3333-4333-8333-333333333333"
    }

    private object Operation {
        const val FIRST = "44444444-4444-4444-8444-444444444441"
        const val SECOND = "44444444-4444-4444-8444-444444444442"
        const val THIRD = "44444444-4444-4444-8444-444444444443"
        const val FOURTH = "44444444-4444-4444-8444-444444444444"
    }

    private object Message {
        const val FIRST = "99999999-9999-4999-8999-999999999991"
        const val SECOND = "99999999-9999-4999-8999-999999999992"
        const val THIRD = "99999999-9999-4999-8999-999999999993"
        const val FOURTH = "99999999-9999-4999-8999-999999999994"
    }

    private object Environment {
        const val ID = "77777777-7777-4777-8777-777777777777"
        const val PREVIEW_ID = "99999999-9999-4999-8999-999999999991"
        const val WORKSPACE = "worktree_55555555-5555-4555-8555-555555555555"
        const val SESSION = "ses_00000000000000000000000001"
        const val PERSONAL_SESSION = "ses_00000000000000000000000002"
        const val FENCE =
            """{"payload":{"type":"kilo.native.fence","properties":{"fence":3,"generation":2,"snapshotComplete":true}}}"""
    }

    private fun HostedWorkspaceEnvironmentSelectionDto.revision(): JsonObject = Json.parseToJsonElement(
        """{"id":"$id","configurationRevision":$configurationRevision}""",
    ).jsonObject
}
