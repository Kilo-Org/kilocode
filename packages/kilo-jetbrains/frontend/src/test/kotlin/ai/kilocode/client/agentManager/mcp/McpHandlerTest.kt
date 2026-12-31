package ai.kilocode.client.agentManager.mcp

import ai.kilocode.client.agentManager.AgentManagerLayout
import ai.kilocode.client.agentManager.worktree.KiloWorktreeService
import ai.kilocode.client.app.KiloAgentBehaviorService
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloSessionService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.testing.FakeAgentBehaviorRpcApi
import ai.kilocode.client.testing.FakeAppRpcApi
import ai.kilocode.client.testing.FakeSessionRpcApi
import ai.kilocode.client.testing.FakeWorkspaceRpcApi
import ai.kilocode.client.testing.FakeWorktreeRpcApi
import ai.kilocode.client.testing.TestCoroutines
import ai.kilocode.client.util.edtWait
import ai.kilocode.client.testing.fakeRoot
import ai.kilocode.rpc.dto.AgentDto
import ai.kilocode.rpc.dto.AgentsDto
import ai.kilocode.rpc.dto.AgentManagerMcpToolNames
import ai.kilocode.rpc.dto.BranchStatusDto
import ai.kilocode.rpc.dto.CommandDto
import ai.kilocode.rpc.dto.ConfigDto
import ai.kilocode.rpc.dto.CreateWorktreeResultDto
import ai.kilocode.rpc.dto.GhAvailability
import ai.kilocode.rpc.dto.GhChecks
import ai.kilocode.rpc.dto.GhChecksDto
import ai.kilocode.rpc.dto.GhCommentsDto
import ai.kilocode.rpc.dto.GhMerge
import ai.kilocode.rpc.dto.GhReview
import ai.kilocode.rpc.dto.GhState
import ai.kilocode.rpc.dto.KiloAppStateDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.ModelDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.ModelStateDto
import ai.kilocode.rpc.dto.ModelsWorkspaceDto
import ai.kilocode.rpc.dto.ProviderDto
import ai.kilocode.rpc.dto.ProvidersDto
import ai.kilocode.rpc.dto.SessionDto
import ai.kilocode.rpc.dto.SessionTimeDto
import ai.kilocode.rpc.dto.WorktreeDirtyDto
import ai.kilocode.rpc.dto.WorktreeDirtyListDto
import ai.kilocode.rpc.dto.WorktreeDto
import ai.kilocode.rpc.dto.WorktreePrDto
import ai.kilocode.rpc.dto.WorktreePrListDto
import ai.kilocode.rpc.dto.WorktreeStatsDto
import ai.kilocode.rpc.dto.WorktreeStatsListDto
import com.intellij.ide.util.PropertiesComponent
import com.intellij.openapi.application.ApplicationManager
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.testFramework.replaceService
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class McpHandlerTest : BasePlatformTestCase() {
    private lateinit var coroutines: TestCoroutines
    private lateinit var appRpc: FakeAppRpcApi
    private lateinit var workspaceRpc: FakeWorkspaceRpcApi
    private lateinit var worktreeRpc: FakeWorktreeRpcApi
    private lateinit var behaviorRpc: FakeAgentBehaviorRpcApi
    private lateinit var sessionRpc: FakeSessionRpcApi
    private val handler = KiloAgentManagerMcpHandler()
    private val json = Json { ignoreUnknownKeys = true }
    private val base: String get() = project.basePath!!

    override fun setUp() {
        super.setUp()
        coroutines = TestCoroutines()
        workspaceRpc = fakeRoot(project, coroutines.scope, testRootDisposable, base)
        workspaceRpc.models = catalog()
        appRpc = FakeAppRpcApi().apply {
            models = ModelStateDto(variant = mapOf("kilo/gpt-5" to "high"))
        }
        val app = KiloAppService(coroutines.scope, appRpc)
        app._state.value = KiloAppStateDto(KiloAppStatusDto.READY, config = ConfigDto())
        app.refreshModelFavoritesAsync()
        coroutines.drain()
        ApplicationManager.getApplication().replaceService(KiloAppService::class.java, app, testRootDisposable)
        worktreeRpc = FakeWorktreeRpcApi()
        ApplicationManager.getApplication()
            .replaceService(KiloWorktreeService::class.java, KiloWorktreeService(coroutines.scope, worktreeRpc), testRootDisposable)
        behaviorRpc = FakeAgentBehaviorRpcApi().apply {
            commands = listOf(CommandDto("pr-address-reviews", "Address review comments"))
        }
        ApplicationManager.getApplication()
            .replaceService(KiloAgentBehaviorService::class.java, KiloAgentBehaviorService(coroutines.scope, behaviorRpc), testRootDisposable)
        sessionRpc = FakeSessionRpcApi()
        project.replaceService(KiloSessionService::class.java, KiloSessionService(project, coroutines.scope, sessionRpc), testRootDisposable)
        edtWait { PropertiesComponent.getInstance(project).unsetValue("kilo.agentManager.layout") }
        KiloPluginSettings.unsetAgent()
        KiloPluginSettings.unsetFetchWorktreeBase()
    }

    override fun tearDown() {
        try {
            coroutines.close()
            KiloPluginSettings.unsetAgent()
            KiloPluginSettings.unsetFetchWorktreeBase()
            edtWait { PropertiesComponent.getInstance(project).unsetValue("kilo.agentManager.layout") }
        } finally {
            super.tearDown()
        }
    }

    fun `test worktree creation uses dialog settings and sends starting prompt`() {
        val layout = edtWait {
            PropertiesComponent.getInstance(project).unsetValue("kilo.agentManager.layout")
            AgentManagerLayout(PropertiesComponent.getInstance(project)).create("Planning")
        }
        val main = WorktreeDto(id = base, name = "repo", branch = "main", path = base, main = true)
        worktreeRpc.listed += main
        worktreeRpc.branchesList += listOf("main", "feature/x")
        worktreeRpc.currentBranch = "main"
        val created = WorktreeDto(id = "/worktrees/feature-x", name = "feature-x", branch = "feature/x", path = "/worktrees/feature-x")
        worktreeRpc.createResult = { CreateWorktreeResultDto(worktree = created) }

        val output = call(
            AgentManagerMcpToolNames.WORKTREE_CREATE,
            """{"mode":"new","branch":"feature/x","baseBranch":"main","fetchBase":true,"section":"Planning","prompt":"Fix the review","agent":"build","model":"kilo/gpt-5","variant":"high"}""",
        )
        val body = json.parseToJsonElement(output).jsonObject
        assertEquals(created.path, body["worktree"]!!.jsonObject["path"]!!.jsonPrimitive.content)
        assertEquals(layout.key, body["section"]!!.jsonPrimitive.content)
        val request = worktreeRpc.creates.single()
        assertEquals("feature/x", request.branch)
        assertEquals("main", request.baseBranch)
        assertEquals(true, request.fetchBase)
        assertFalse(request.existingBranch)
        val prompt = sessionRpc.prompts.single()
        assertEquals(created.path, prompt.second)
        val dto = prompt.third
        assertEquals("build", dto.agent)
        assertEquals("kilo", dto.providerID)
        assertEquals("gpt-5", dto.modelID)
        assertEquals("high", dto.variant)
        assertEquals("Fix the review", dto.parts.single().text)
        assertEquals(
            layout.key,
            edtWait { AgentManagerLayout(PropertiesComponent.getInstance(project)).parent(created.id) },
        )
    }

    fun `test worktree creation supports a starting workflow`() {
        val main = WorktreeDto(id = base, name = "repo", branch = "main", path = base, main = true)
        worktreeRpc.listed += main
        worktreeRpc.branchesList += listOf("main")
        worktreeRpc.currentBranch = "main"
        val created = WorktreeDto(id = "/worktrees/fix", name = "fix", branch = "fix", path = "/worktrees/fix")
        worktreeRpc.createResult = { CreateWorktreeResultDto(worktree = created) }

        val output = call(
            AgentManagerMcpToolNames.WORKTREE_CREATE,
            """{"mode":"new","branch":"fix","workflow":"pr-address-reviews","arguments":"42","model":"kilo/gpt-5","variant":"low"}""",
        )
        assertContains(output, "\"workflow\":\"pr-address-reviews\"")
        val command = sessionRpc.commands.single()
        assertEquals("pr-address-reviews", command.command)
        assertEquals("42", command.arguments)
        assertEquals(created.path, command.directory)
        assertEquals("kilo", command.prompt.providerID)
        assertEquals("low", command.prompt.variant)
    }

    fun `test worktree creation rejects an unknown section before creating`() {
        val main = WorktreeDto(id = base, name = "repo", branch = "main", path = base, main = true)
        worktreeRpc.listed += main
        val error = runCatching {
            call(
                AgentManagerMcpToolNames.WORKTREE_CREATE,
                """{"mode":"new","branch":"fix","section":"Missing"}""",
            )
        }.exceptionOrNull()
        assertNotNull(error)
        assertContains(error?.message.orEmpty(), "Unknown Agent Manager section")
        assertTrue(worktreeRpc.creates.isEmpty())
    }

    fun `test workflow list and run use session directory and selection`() {
        val list = call(AgentManagerMcpToolNames.WORKFLOW_LIST, """{"session_id":"ses_1"}""")
        assertContains(list, "pr-address-reviews")
        assertEquals(base, behaviorRpc.commandCalls.last())

        val output = call(
            AgentManagerMcpToolNames.WORKFLOW_RUN,
            """{"session_id":"ses_1","workflow":"pr-address-reviews","arguments":"42","model":"kilo/gpt-5","variant":"high"}""",
        )
        assertContains(output, "\"workflow\":\"pr-address-reviews\"")
        val command = sessionRpc.commands.single()
        assertEquals("ses_1", command.id)
        assertEquals(base, command.directory)
        assertEquals("pr-address-reviews", command.command)
        assertEquals("42", command.arguments)
        assertEquals("build", command.prompt.agent)
        assertEquals("kilo", command.prompt.providerID)
        assertEquals("gpt-5", command.prompt.modelID)
        assertEquals("high", command.prompt.variant)
    }

    fun `test workflow run rejects unknown workflow names`() {
        val error = runCatching {
            call(AgentManagerMcpToolNames.WORKFLOW_RUN, """{"session_id":"ses_1","workflow":"does-not-exist"}""")
        }.exceptionOrNull()
        assertNotNull(error)
        assertContains(error?.message.orEmpty(), "Unknown workflow")
        assertTrue(sessionRpc.commands.isEmpty())
    }

    fun `test pr status returns UI fields and refreshes when requested`() {
        val main = WorktreeDto(id = base, name = "repo", branch = "main", path = base, main = true)
        val featurePath = "/worktrees/feature-x"
        val feature = WorktreeDto(id = featurePath, name = "feature-x", branch = "feature/x", path = featurePath)
        worktreeRpc.listed += listOf(main, feature)
        val pr = WorktreePrDto(
            path = featurePath,
            number = 42,
            state = GhState.OPEN,
            url = "https://github.com/kilo-org/kilocode/pull/42",
            title = "Feature X",
            review = GhReview.CHANGES_REQUESTED,
            checks = GhChecksDto(GhChecks.FAILED, total = 3, passed = 1, failed = 1, pending = 1),
            comments = GhCommentsDto(total = 4, unresolved = 2),
            merge = GhMerge.CONFLICTING,
        )
        worktreeRpc.prResult = WorktreePrListDto(GhAvailability.OK, listOf(pr))
        worktreeRpc.statsResult = WorktreeStatsListDto(
            listOf(WorktreeStatsDto(featurePath, additions = 12, deletions = 3, ahead = 2, behind = 1, files = 4, base = "origin/main")),
        )
        worktreeRpc.dirtyResult = WorktreeDirtyListDto(
            listOf(WorktreeDirtyDto(featurePath, additions = 5, deletions = 0, files = 1, untracked = 1, unpushed = 2)),
        )
        worktreeRpc.branchResult = BranchStatusDto(branch = "feature/x", worktree = true, availability = GhAvailability.OK, pr = pr)

        val output = call(AgentManagerMcpToolNames.PR_STATUS, """{"target":"feature/x","refresh":true,"includeCloud":false}""")
        val body = json.parseToJsonElement(output).jsonObject
        val worktrees = body["worktrees"]!!.jsonObject
        assertEquals("OK", worktrees["availability"]!!.jsonPrimitive.content)
        val rows = worktrees["items"]!!.jsonArray
        assertEquals(2, rows.size)
        val row = rows.first { it.jsonObject["worktree"]!!.jsonObject["path"]!!.jsonPrimitive.content == featurePath }.jsonObject
        val prJson = row["pr"]!!.jsonObject
        assertEquals(42, prJson["number"]!!.jsonPrimitive.content.toInt())
        assertEquals("OPEN", prJson["state"]!!.jsonPrimitive.content)
        assertEquals("CHANGES_REQUESTED", prJson["review"]!!.jsonPrimitive.content)
        assertEquals("FAILED", prJson["checks"]!!.jsonObject["state"]!!.jsonPrimitive.content)
        assertEquals(2, prJson["comments"]!!.jsonObject["unresolved"]!!.jsonPrimitive.content.toInt())
        assertEquals("CONFLICTING", prJson["merge"]!!.jsonPrimitive.content)
        assertEquals(12, row["stats"]!!.jsonObject["additions"]!!.jsonPrimitive.content.toInt())
        assertEquals(1, row["dirty"]!!.jsonObject["untracked"]!!.jsonPrimitive.content.toInt())
        val target = body["target"]!!.jsonObject
        assertEquals("worktree", target["kind"]!!.jsonPrimitive.content)
        assertEquals("feature/x", target["branchStatus"]!!.jsonObject["branch"]!!.jsonPrimitive.content)
        assertEquals(0L, worktreeRpc.prAges.single())
        assertEquals(listOf(base, featurePath), worktreeRpc.prFresh.single())
    }

    private fun call(tool: String, args: String): String {
        val result = kotlinx.coroutines.CompletableDeferred<Result<String>>()
        coroutines.scope.launch {
            result.complete(runCatching { handler.handle(tool, args, base) })
        }
        assertTrue("handler timed out", coroutines.pumpUntil { result.isCompleted })
        return result.getCompleted().getOrThrow()
    }

    private fun catalog(): ModelsWorkspaceDto {
        val providers = ProvidersDto(
            providers = listOf(
                ProviderDto("openai", "OpenAI", models = mapOf(
                    "local" to ModelDto("local", "Local BYOK", byok = true, attachment = true),
                )),
                ProviderDto("kilo", "Kilo", models = mapOf(
                    "gpt-5" to ModelDto("gpt-5", "GPT-5", variants = listOf("low", "high"), attachment = true),
                )),
            ),
            connected = listOf("openai"),
            defaults = emptyMap(),
        )
        val agents = listOf(AgentDto("build", mode = "primary"), AgentDto("plan", mode = "primary"))
        return ModelsWorkspaceDto(providers, AgentsDto(agents, agents, "build"))
    }
}
