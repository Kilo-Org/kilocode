package ai.kilocode.client.agentManager.mcp

import ai.kilocode.client.agentManager.AgentManagerLayout
import ai.kilocode.client.agentManager.worktree.KiloWorktreeService
import ai.kilocode.client.app.KiloAgentBehaviorService
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloHostedService
import ai.kilocode.client.app.KiloSessionService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.testing.FakeAgentBehaviorRpcApi
import ai.kilocode.client.testing.FakeAppRpcApi
import ai.kilocode.client.testing.FakeSessionRpcApi
import ai.kilocode.client.testing.FakeWorkspaceRpcApi
import ai.kilocode.client.testing.FakeWorktreeRpcApi
import ai.kilocode.client.testing.TestCoroutines
import ai.kilocode.client.testing.TestLog
import ai.kilocode.client.util.edtWait
import ai.kilocode.client.testing.fakeRoot
import ai.kilocode.rpc.KiloHostedRpcApi
import ai.kilocode.rpc.dto.HostedAgentDto
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedFailureDto
import ai.kilocode.rpc.dto.HostedIDs
import ai.kilocode.rpc.dto.HostedMutationResultDto
import ai.kilocode.rpc.dto.HostedProfileDefaultDto
import ai.kilocode.rpc.dto.HostedProviderDto
import ai.kilocode.rpc.dto.HostedPullRequestChecksDto
import ai.kilocode.rpc.dto.HostedPullRequestConversationsDto
import ai.kilocode.rpc.dto.HostedPullRequestMergeabilityDto
import ai.kilocode.rpc.dto.HostedPullRequestReviewDto
import ai.kilocode.rpc.dto.HostedPullRequestSummaryDto
import ai.kilocode.rpc.dto.HostedStartSessionDto
import ai.kilocode.rpc.dto.HostedSystemEventDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangesRefreshDto
import ai.kilocode.rpc.dto.HostedWorkspaceChangeFileResultDto
import ai.kilocode.rpc.dto.HostedWorkspaceDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceListDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDiffFileResultDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceRefDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceSessionDto
import ai.kilocode.rpc.dto.HostedWorkspaceStatusDto
import ai.kilocode.rpc.dto.HostedDeleteResultDto
import ai.kilocode.rpc.dto.ProfileDto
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
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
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
    private lateinit var app: KiloAppService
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
        app = KiloAppService(coroutines.scope, appRpc)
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
        KiloPluginSettings.unsetGithub()
    }

    override fun tearDown() {
        try {
            coroutines.close()
            KiloPluginSettings.unsetAgent()
            KiloPluginSettings.unsetFetchWorktreeBase()
            KiloPluginSettings.unsetGithub()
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

    fun `test worktree creation supports origin-only and non-main branches`() {
        val main = WorktreeDto(id = base, name = "repo", branch = "main", path = base, main = true)
        worktreeRpc.listed += main
        worktreeRpc.branchesList += listOf("main", "release/next", "origin-only", "origin-existing")
        worktreeRpc.currentBranch = "main"
        val created = WorktreeDto(
            id = "/worktrees/mcp-origin",
            name = "mcp-origin",
            branch = "mcp-origin",
            path = "/worktrees/mcp-origin",
            parentBranch = "origin-only",
            remote = "origin",
            parentBranchRecorded = true,
        )
        worktreeRpc.createResult = { CreateWorktreeResultDto(worktree = created) }

        val output = call(
            AgentManagerMcpToolNames.WORKTREE_CREATE,
            """{"mode":"new","branch":"mcp-origin","baseBranch":"origin-only","fetchBase":false}""",
        )

        assertContains(output, "\"parentBranch\":\"origin-only\"")
        val fromOrigin = worktreeRpc.creates[0]
        assertEquals("mcp-origin", fromOrigin.branch)
        assertEquals("origin-only", fromOrigin.baseBranch)
        assertEquals(false, fromOrigin.fetchBase)
        assertFalse(fromOrigin.existingBranch)

        call(
            AgentManagerMcpToolNames.WORKTREE_CREATE,
            """{"mode":"branch","branch":"origin-existing"}""",
        )
        val imported = worktreeRpc.creates[1]
        assertEquals("origin-existing", imported.branch)
        assertTrue(imported.existingBranch)

        call(
            AgentManagerMcpToolNames.WORKTREE_CREATE,
            """{"mode":"new","branch":"mcp-release","baseBranch":"release/next","fetchBase":false}""",
        )
        val fromRelease = worktreeRpc.creates[2]
        assertEquals("mcp-release", fromRelease.branch)
        assertEquals("release/next", fromRelease.baseBranch)
        assertFalse(fromRelease.existingBranch)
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

    fun `test unknown directory hints are rejected instead of falling back to the project`() {
        val missing = "/definitely/not/a/directory/kilo-mcp-test"
        val error = runCatching { call(AgentManagerMcpToolNames.PR_STATUS, """{"target":"main"}""", directory = missing) }.exceptionOrNull()
        assertNotNull(error)
        assertContains(error?.message.orEmpty(), "does not exist")
        assertTrue(worktreeRpc.prCalls.isEmpty())
    }

    fun `test worktree starting workflow and selection are validated before creating`() {
        val main = WorktreeDto(id = base, name = "repo", branch = "main", path = base, main = true)
        worktreeRpc.listed += main
        worktreeRpc.branchesList += listOf("main")

        val unknown = runCatching {
            call(
                AgentManagerMcpToolNames.WORKTREE_CREATE,
                """{"mode":"new","branch":"fix","workflow":"does-not-exist"}""",
            )
        }.exceptionOrNull()
        assertNotNull(unknown)
        assertContains(unknown?.message.orEmpty(), "Unknown workflow")
        val badModel = runCatching {
            call(
                AgentManagerMcpToolNames.WORKTREE_CREATE,
                """{"mode":"new","branch":"fix","prompt":"Hello","model":"kilo/missing"}""",
            )
        }.exceptionOrNull()
        assertNotNull(badModel)
        assertContains(badModel?.message.orEmpty(), "Unknown model")
        assertTrue(worktreeRpc.creates.isEmpty())
        assertTrue(sessionRpc.creates == 0)
    }

    fun `test pr status gates github and keeps local targets ahead of cloud names`() {
        val main = WorktreeDto(id = base, name = "repo", branch = "main", path = base, main = true)
        val feature = WorktreeDto(id = "/worktrees/feature-x", name = "feature-x", branch = "feature/x", path = "/worktrees/feature-x")
        worktreeRpc.listed += listOf(main, feature)
        worktreeRpc.prResult = WorktreePrListDto(
            GhAvailability.OK,
            listOf(
                WorktreePrDto(
                    path = feature.path,
                    number = 5,
                    state = GhState.OPEN,
                    url = "https://github.com/Kilo-Org/kilocode/pull/5",
                    title = "Local",
                    review = GhReview.APPROVED,
                    checks = GhChecksDto(GhChecks.PASSED, total = 1, passed = 1),
                    comments = GhCommentsDto(),
                    merge = GhMerge.CLEAN,
                ),
            ),
        )
        KiloPluginSettings.setGithub(false)
        val off = call(AgentManagerMcpToolNames.PR_STATUS, """{"target":"main","refresh":true,"includeCloud":false}""")
        assertContains(off, "\"kind\":\"worktree\"")
        assertTrue(worktreeRpc.prCalls.isEmpty())
        assertEquals(base to false, worktreeRpc.branchCalls.single())

        KiloPluginSettings.setGithub(true)
        val hostedRpc = FakeHostedRpc().apply {
            workspaceList = listOf(cloudWorkspace(branch = "feature/x", name = "feature/x"))
        }
        setupCloud(hostedRpc)
        val local = call(
            AgentManagerMcpToolNames.PR_STATUS,
            """{"target":"feature/x","refresh":true,"includeCloud":true}""",
        )
        val body = json.parseToJsonElement(local).jsonObject
        assertEquals("worktree", body["target"]!!.jsonObject["kind"]!!.jsonPrimitive.content)
        assertEquals(5, body["target"]!!.jsonObject["pr"]!!.jsonObject["number"]!!.jsonPrimitive.content.toInt())
        assertEquals(1, worktreeRpc.prCalls.size)
        val beforeCloudOff = hostedRpc.prCalls.size
        call(AgentManagerMcpToolNames.PR_STATUS, """{"target":"feature/x","refresh":true,"includeCloud":false}""")
        assertEquals(beforeCloudOff, hostedRpc.prCalls.size)
        assertEquals(2, worktreeRpc.prCalls.size)
    }

    fun `test pr status returns hosted cloud PR evidence like the UI`() {
        val hostedRpc = FakeHostedRpc().apply {
            workspaceList = listOf(cloudWorkspace())
            prResult = { ref -> HostedWorkspacePullRequestDto(ref, "ready", hostedSummary()) }
        }
        setupCloud(hostedRpc)
        val key = cloudWorkspace().ref.key
        val output = call(
            AgentManagerMcpToolNames.PR_STATUS,
            """{"target":"$key","refresh":false,"includeWorktrees":false}""",
        )
        val body = json.parseToJsonElement(output).jsonObject
        val target = body["target"]!!.jsonObject
        assertEquals("cloud", target["kind"]!!.jsonPrimitive.content)
        val pr = target["pr"]!!.jsonObject
        assertEquals(7, pr["number"]!!.jsonPrimitive.content.toInt())
        assertEquals("OPEN", pr["state"]!!.jsonPrimitive.content)
        assertEquals("APPROVED", pr["review"]!!.jsonPrimitive.content)
        assertEquals("PASSED", pr["checks"]!!.jsonObject["state"]!!.jsonPrimitive.content)
        assertEquals(1, pr["comments"]!!.jsonObject["unresolved"]!!.jsonPrimitive.content.toInt())
        assertEquals("CLEAN", pr["merge"]!!.jsonPrimitive.content)
        assertTrue(hostedRpc.prCalls.any { it.key == key })
    }

    fun `test cloud create validates and sends all dialog settings`() {
        val hostedRpc = FakeHostedRpc()
        val hosted = setupCloud(hostedRpc)
        val profile = HostedWorkspaceProfileDto("prof-1", "Org profile", isOrganizationDefault = true)
        hostedRpc.profiles = HostedWorkspaceProfileListDto(
            items = listOf(profile),
            organizationDefaultProfileID = profile.id,
            effectiveDefaultProfileID = profile.id,
        )
        hostedRpc.environmentHandler = { request ->
            when (request.page) {
                null -> HostedWorkspaceEnvironmentPageDto(
                    environments = listOf(env("env-1", "Build", 4)),
                    nextPage = 2,
                )
                else -> HostedWorkspaceEnvironmentPageDto(
                    environments = listOf(env("env-2", "Preview", 7)),
                )
            }
        }
        hostedRpc.workspaceList = listOf(cloudWorkspace())
        hostedRpc.createResult = { request ->
            val workspace = cloudWorkspace(branch = request.repository.branch ?: "main")
            HostedMutationResultDto(
                workspace = workspace,
                session = HostedWorkspaceSessionDto(
                    HostedIDs.session(workspace.ref.providerID, workspace.ref.workspaceID, "ses_1"),
                    "ses_1",
                    title = "Root",
                ),
            )
        }
        worktreeRpc.currentBranch = "feature/cloud"
        val layout = edtWait { AgentManagerLayout(PropertiesComponent.getInstance(project)).create("Cloud") }
        hosted.refresh(base)
        coroutines.drain()

        val output = call(
            AgentManagerMcpToolNames.CLOUD_CREATE,
            """{"environment":"Preview","section":"Cloud","prompt":"Start cloud task","model":"kilo/gpt-5","variant":"high","repository":"https://github.com/Kilo-Org/kilocode"}""",
        )
        val body = json.parseToJsonElement(output).jsonObject
        assertEquals(layout.key, body["section"]!!.jsonPrimitive.content)
        assertEquals("prompt", body["starting"]!!.jsonObject["kind"]!!.jsonPrimitive.content)
        assertEquals("Start cloud task", body["starting"]!!.jsonObject["text"]!!.jsonPrimitive.content)
        val request = hostedRpc.creates.single()
        assertEquals("Start cloud task", request.prompt)
        assertEquals("feature/cloud", request.repository.branch)
        assertEquals("kilo/gpt-5", request.agent.model)
        assertEquals("high", request.agent.variant)
        assertEquals("prof-1", request.profileID)
        assertEquals("org_1", request.organizationID)
        assertEquals("dev@example.com", request.account)
        assertFalse(request.personal)
        assertEquals("env-2", request.environment?.id)
        assertEquals(7L, request.environment?.configurationRevision)
        assertTrue(Regex("msg_[0-9a-f]{12}[0-9A-Za-z]{14}").matches(request.messageID))
        assertEquals(listOf(null, 2), hostedRpc.environmentRequests.map { it.page })
        val wsKey = cloudWorkspace().ref.key
        assertEquals(layout.key, edtWait { AgentManagerLayout(PropertiesComponent.getInstance(project)).parent(wsKey) })
    }

    fun `test cloud options paginates and deduplicates catalogs`() {
        val hostedRpc = FakeHostedRpc()
        setupCloud(hostedRpc)
        val profile = HostedWorkspaceProfileDto("prof-1", "Org profile", isOrganizationDefault = true)
        hostedRpc.profiles = HostedWorkspaceProfileListDto(
            items = listOf(profile),
            organizationDefaultProfileID = profile.id,
            effectiveDefaultProfileID = profile.id,
        )
        hostedRpc.environmentHandler = { request ->
            when (request.page) {
                null -> HostedWorkspaceEnvironmentPageDto(listOf(env("env-1", "Build", 4)), nextPage = 2)
                else -> HostedWorkspaceEnvironmentPageDto(listOf(env("env-2", "Preview", 7)))
            }
        }
        hostedRpc.repositoryHandler = { request ->
            when (request.page) {
                null -> HostedWorkspaceRepositoryPageDto(
                    repositories = listOf(
                        HostedWorkspaceRepositoryDto(1, "Kilo-Org/kilocode", false),
                        HostedWorkspaceRepositoryDto(2, "Kilo-Org/extra", false),
                    ),
                    integrationID = "int-1",
                    nextPage = 2,
                )
                else -> HostedWorkspaceRepositoryPageDto(
                    repositories = listOf(
                        HostedWorkspaceRepositoryDto(2, "Kilo-Org/extra", false),
                        HostedWorkspaceRepositoryDto(3, "Kilo-Org/second", false),
                    ),
                    integrationID = "int-1",
                )
            }
        }
        worktreeRpc.currentBranch = "feature/options"
        val output = call(AgentManagerMcpToolNames.CLOUD_OPTIONS, """{"directory":"$base"}""")
        val body = json.parseToJsonElement(output).jsonObject
        assertEquals("feature/options", body["branch"]!!.jsonPrimitive.content)
        assertEquals(
            listOf("Build", "Preview"),
            body["environments"]!!.jsonArray.map { it.jsonObject["name"]!!.jsonPrimitive.content },
        )
        assertEquals(
            listOf("Kilo-Org/extra", "Kilo-Org/second"),
            body["additionalRepositories"]!!.jsonArray.map { it.jsonObject["fullName"]!!.jsonPrimitive.content },
        )
        assertEquals("int-1", body["integrationID"]!!.jsonPrimitive.content)
        assertEquals(listOf(null, 2), hostedRpc.environmentRequests.map { it.page })
        assertEquals(listOf(null, 2), hostedRpc.repositoryRequests.map { it.page })
        assertEquals(listOf(null, "int-1"), hostedRpc.repositoryRequests.map { it.integrationID })
    }

    fun `test cloud catalog failures and invalid pagination are rejected before creating`() {
        val hostedRpc = FakeHostedRpc()
        setupCloud(hostedRpc)
        hostedRpc.profiles = HostedWorkspaceProfileListDto(
            items = listOf(HostedWorkspaceProfileDto("prof-1", "Org profile", isOrganizationDefault = true)),
            organizationDefaultProfileID = "prof-1",
            effectiveDefaultProfileID = "prof-1",
        )
        hostedRpc.environmentHandler = { request ->
            if (request.page == null) HostedWorkspaceEnvironmentPageDto(listOf(env("env-1", "Build", 4)), nextPage = 1)
            else HostedWorkspaceEnvironmentPageDto()
        }
        val envError = runCatching {
            call(AgentManagerMcpToolNames.CLOUD_CREATE, """{"environment":"Build"}""")
        }.exceptionOrNull()
        assertNotNull(envError)
        assertContains(envError?.message.orEmpty(), "invalid page")
        assertTrue(hostedRpc.creates.isEmpty())

        hostedRpc.environmentHandler = { HostedWorkspaceEnvironmentPageDto(failure = HostedFailureDto("denied", "No environments")) }
        val envFailure = runCatching {
            call(AgentManagerMcpToolNames.CLOUD_CREATE, """{"environment":"Build"}""")
        }.exceptionOrNull()
        assertNotNull(envFailure)
        assertContains(envFailure?.message.orEmpty(), "No environments")
        assertTrue(hostedRpc.creates.isEmpty())

        hostedRpc.environmentHandler = { request ->
            if (request.page == null) HostedWorkspaceEnvironmentPageDto(listOf(env("env-1", "Build", 4)), nextPage = 2)
            else HostedWorkspaceEnvironmentPageDto(listOf(env("env-1", "Build", 7)))
        }
        val duplicate = runCatching {
            call(AgentManagerMcpToolNames.CLOUD_CREATE, """{"environment":"Build"}""")
        }.exceptionOrNull()
        assertNotNull(duplicate)
        assertContains(duplicate?.message.orEmpty(), "duplicate environment")
        assertTrue(hostedRpc.creates.isEmpty())

        hostedRpc.repositoryHandler = { HostedWorkspaceRepositoryPageDto(integrationID = null) }
        val repoFailure = runCatching {
            call(AgentManagerMcpToolNames.CLOUD_CREATE, """{"additionalRepositories":["Kilo-Org/extra"]}""")
        }.exceptionOrNull()
        assertNotNull(repoFailure)
        assertContains(repoFailure?.message.orEmpty(), "unavailable")
        assertTrue(hostedRpc.creates.isEmpty())
    }

    fun `test cloud additional repositories and override are validated before creating`() {
        val hostedRpc = FakeHostedRpc()
        setupCloud(hostedRpc)
        hostedRpc.profiles = HostedWorkspaceProfileListDto(
            items = listOf(HostedWorkspaceProfileDto("prof-1", "Org profile", isOrganizationDefault = true)),
            organizationDefaultProfileID = "prof-1",
            effectiveDefaultProfileID = "prof-1",
        )
        val repos = listOf(
            HostedWorkspaceRepositoryDto(1, "Kilo-Org/kilocode", false),
            HostedWorkspaceRepositoryDto(2, "Kilo-Org/extra", false),
            HostedWorkspaceRepositoryDto(3, "Kilo-Org/two", false),
            HostedWorkspaceRepositoryDto(4, "Kilo-Org/three", false),
            HostedWorkspaceRepositoryDto(5, "Kilo-Org/four", false),
            HostedWorkspaceRepositoryDto(6, "Kilo-Org/five", false),
            HostedWorkspaceRepositoryDto(7, "Kilo-Org/six", false),
        )
        hostedRpc.repositoryHandler = { HostedWorkspaceRepositoryPageDto(repos, integrationID = "int-1") }
        hostedRpc.createResult = {
            HostedMutationResultDto(workspace = cloudWorkspace(), session = HostedWorkspaceSessionDto(HostedIDs.session("cloud", "ws_1", "ses_1"), "ses_1"))
        }
        val created = call(
            AgentManagerMcpToolNames.CLOUD_CREATE,
            """{"additionalRepositories":["Kilo-Org/extra","Kilo-Org/extra"]}""",
        )
        assertContains(created, "hosted:cloud:ws_1")
        assertEquals(listOf(2L), hostedRpc.creates.single().additionalRepositoryIDs)
        assertEquals("int-1", hostedRpc.creates.single().integrationID)

        val primary = runCatching {
            call(AgentManagerMcpToolNames.CLOUD_CREATE, """{"additionalRepositories":["Kilo-Org/kilocode"]}""")
        }.exceptionOrNull()
        assertNotNull(primary)
        assertContains(primary?.message.orEmpty(), "primary repository")

        val tooMany = runCatching {
            call(
                AgentManagerMcpToolNames.CLOUD_CREATE,
                """{"additionalRepositories":["Kilo-Org/extra","Kilo-Org/two","Kilo-Org/three","Kilo-Org/four","Kilo-Org/five","Kilo-Org/six"]}""",
            )
        }.exceptionOrNull()
        assertNotNull(tooMany)
        assertContains(tooMany?.message.orEmpty(), "At most 5")

        val override = runCatching {
            call(AgentManagerMcpToolNames.CLOUD_CREATE, """{"repository":"Kilo-Org/other"}""")
        }.exceptionOrNull()
        assertNotNull(override)
        assertContains(override?.message.orEmpty(), "repository must match")

        val badWorkflow = runCatching {
            call(AgentManagerMcpToolNames.CLOUD_CREATE, """{"workflow":"does-not-exist"}""")
        }.exceptionOrNull()
        assertNotNull(badWorkflow)
        assertContains(badWorkflow?.message.orEmpty(), "Unknown workflow")
        assertEquals(1, hostedRpc.creates.size)
    }

    fun `test repository override rejects a different non-github repository`() {
        val hostedRpc = FakeHostedRpc()
        setupCloud(hostedRpc, repository = "https://user:secret@gitlab.com/group/project.git?token=abc")
        val mismatch = runCatching {
            call(AgentManagerMcpToolNames.CLOUD_CREATE, """{"repository":"https://gitlab.com/group/other.git"}""")
        }.exceptionOrNull()
        assertNotNull(mismatch)
        val message = mismatch?.message.orEmpty()
        assertContains(message, "repository must match")
        assertContains(message, "gitlab.com")
        assertFalse(message.contains("secret"))
        assertFalse(message.contains("token=abc"))
        assertTrue(hostedRpc.creates.isEmpty())
    }

    fun `test repository override accepts equivalent non-github remotes`() {
        val hostedRpc = FakeHostedRpc()
        setupCloud(hostedRpc, repository = "git@gitlab.com:group/project.git")
        hostedRpc.profiles = HostedWorkspaceProfileListDto(
            items = listOf(HostedWorkspaceProfileDto("prof-1", "Org profile", isOrganizationDefault = true)),
            organizationDefaultProfileID = "prof-1",
            effectiveDefaultProfileID = "prof-1",
        )
        hostedRpc.createResult = {
            HostedMutationResultDto(
                workspace = cloudWorkspace(),
                session = HostedWorkspaceSessionDto(HostedIDs.session("cloud", "ws_1", "ses_1"), "ses_1"),
            )
        }
        val output = call(
            AgentManagerMcpToolNames.CLOUD_CREATE,
            """{"repository":"https://gitlab.com/group/project.git","model":"kilo/gpt-5"}""",
        )
        assertContains(output, "hosted:cloud:ws_1")
        val request = hostedRpc.creates.single()
        assertEquals("gitlab", request.repository.type)
        assertEquals("ssh://git@gitlab.com/group/project", request.repository.url)
    }

    fun `test hosted workflow run resolves models from the project directory`() {
        val hostedRpc = FakeHostedRpc()
        setupCloud(hostedRpc)
        val id = HostedIDs.session("cloud", "ws_1", "ses_1")
        val output = call(
            AgentManagerMcpToolNames.WORKFLOW_RUN,
            """{"session_id":"$id","workflow":"pr-address-reviews","model":"kilo/gpt-5"}""",
        )
        assertContains(output, "\"workflow\":\"pr-address-reviews\"")
        val command = sessionRpc.commands.single()
        assertEquals(id, command.id)
        assertEquals(base, workspaceRpc.modelsDirs.last())
        assertEquals("kilo", command.prompt.providerID)
        assertEquals("gpt-5", command.prompt.modelID)
        assertTrue(command.prompt.variant == null)
        assertTrue(command.prompt.messageID!!.matches(Regex("msg_[0-9a-f]{12}[0-9A-Za-z]{14}")))
    }

    private fun setupCloud(rpc: FakeHostedRpc, repository: String = "https://github.com/Kilo-Org/kilocode"): KiloHostedService {
        app._state.value = app._state.value.copy(
            profile = ProfileDto(email = "dev@example.com", currentOrgId = "org_1"),
        )
        val hosted = KiloHostedService(
            coroutines.scope,
            rpc,
            app,
            gate = { true },
            log = TestLog(),
            repo = { repository },
        )
        project.replaceService(KiloHostedService::class.java, hosted, testRootDisposable)
        hosted.refresh(base)
        coroutines.drain()
        return hosted
    }

    private fun cloudWorkspace(branch: String = "mcp-cloud", name: String = "Cloud workspace") =
        HostedWorkspaceDto(
            ref = HostedWorkspaceRefDto("cloud", "ws_1"),
            name = name,
            repositoryUrl = "https://github.com/Kilo-Org/kilocode",
            branch = branch,
            profileID = "prof-1",
        )

    private fun env(id: String, name: String, revision: Long) = HostedWorkspaceEnvironmentDto(id, name, null, revision)

    private fun hostedSummary() = HostedPullRequestSummaryDto(
        url = "https://github.com/Kilo-Org/kilocode/pull/7",
        number = 7,
        state = "open",
        title = "Cloud PR",
        headSha = "abc",
        lastSyncedAt = "2026-01-01T00:00:00Z",
        review = HostedPullRequestReviewDto("approved", available = true, pending = false),
        checks = HostedPullRequestChecksDto(total = 2, passed = 2, failed = 0, pending = 0, skipped = 0, unknown = 0, complete = true, available = true),
        conversations = HostedPullRequestConversationsDto(unresolved = 1, complete = true),
        mergeability = HostedPullRequestMergeabilityDto(mergeable = true, state = "clean", complete = true),
        partial = false,
        unavailable = emptyList(),
    )

    private inner class FakeHostedRpc : KiloHostedRpcApi {
        var profiles = HostedWorkspaceProfileListDto()
        val profileRequests = mutableListOf<String?>()
        var environmentHandler: (HostedWorkspaceEnvironmentRequestDto) -> HostedWorkspaceEnvironmentPageDto = {
            HostedWorkspaceEnvironmentPageDto()
        }
        var repositoryHandler: (HostedWorkspaceRepositoryRequestDto) -> HostedWorkspaceRepositoryPageDto = {
            HostedWorkspaceRepositoryPageDto()
        }
        val environmentRequests = mutableListOf<HostedWorkspaceEnvironmentRequestDto>()
        val repositoryRequests = mutableListOf<HostedWorkspaceRepositoryRequestDto>()
        val creates = mutableListOf<HostedCreateWorkspaceDto>()
        val prCalls = mutableListOf<HostedWorkspaceRefDto>()
        val refreshPrCalls = mutableListOf<HostedWorkspaceRefDto>()
        var workspaceList: List<HostedWorkspaceDto> = emptyList()
        var createResult: (HostedCreateWorkspaceDto) -> HostedMutationResultDto = { HostedMutationResultDto() }
        var prResult: (HostedWorkspaceRefDto) -> HostedWorkspacePullRequestDto = {
            HostedWorkspacePullRequestDto(it, "no_pr", null)
        }

        override suspend fun providers(): List<HostedProviderDto> = emptyList()
        override suspend fun workspaces(repositoryUrl: String?, cursor: String?, organizationID: String?) =
            HostedWorkspaceListDto(workspaceList)
        override suspend fun workspace(ref: HostedWorkspaceRefDto, sessionCursor: String?, organizationID: String?) =
            workspaceList.firstOrNull { it.ref == ref } ?: HostedWorkspaceDto(ref = ref)
        override suspend fun workspaceStatus(ref: HostedWorkspaceRefDto, organizationID: String?) =
            HostedWorkspaceStatusDto(ref, "active", "active", "sandbox_ready", 0.0)
        override suspend fun workspacePullRequest(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspacePullRequestDto {
            prCalls += ref
            return prResult(ref)
        }
        override suspend fun refreshWorkspacePullRequest(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspacePullRequestDto {
            refreshPrCalls += ref
            return prResult(ref)
        }
        override suspend fun workspaceChanges(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspaceChangesDto =
            error("unused")
        override suspend fun refreshWorkspaceChanges(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspaceChangesRefreshDto =
            error("unused")
        override suspend fun workspaceChangeFile(
            ref: HostedWorkspaceRefDto,
            path: String,
            scope: String?,
            expectedRevision: Long,
            organizationID: String?,
        ): HostedWorkspaceChangeFileResultDto = error("unused")
        override suspend fun workspacePullRequestDiff(ref: HostedWorkspaceRefDto, organizationID: String?): HostedWorkspacePullRequestDiffDto =
            error("unused")
        override suspend fun workspacePullRequestDiffFile(
            ref: HostedWorkspaceRefDto,
            path: String,
            expectedHeadSha: String,
            organizationID: String?,
        ): HostedWorkspacePullRequestDiffFileResultDto = error("unused")
        override suspend fun workspaceProfiles(organizationID: String?): HostedWorkspaceProfileListDto {
            profileRequests += organizationID
            return profiles
        }
        override suspend fun workspaceRepositories(request: HostedWorkspaceRepositoryRequestDto): HostedWorkspaceRepositoryPageDto {
            repositoryRequests += request
            return repositoryHandler(request)
        }
        override suspend fun workspaceEnvironments(request: HostedWorkspaceEnvironmentRequestDto): HostedWorkspaceEnvironmentPageDto {
            environmentRequests += request
            return environmentHandler(request)
        }
        override suspend fun setPersonalDefaultProfile(profileID: String): HostedProfileDefaultDto = HostedProfileDefaultDto(success = true)
        override suspend fun createWorkspace(request: HostedCreateWorkspaceDto): HostedMutationResultDto {
            creates += request
            return createResult(request)
        }
        override suspend fun startWorkspaceSession(ref: HostedWorkspaceRefDto, request: HostedStartSessionDto): HostedMutationResultDto =
            HostedMutationResultDto()
        override suspend fun deleteWorkspace(ref: HostedWorkspaceRefDto, organizationID: String?): HostedDeleteResultDto =
            HostedDeleteResultDto(ref, success = true)
        override suspend fun systemEvents(ref: HostedWorkspaceRefDto, sessionID: String, organizationID: String?): Flow<HostedSystemEventDto> =
            emptyFlow()
    }

    private fun call(tool: String, args: String, directory: String = base): String {
        val result = kotlinx.coroutines.CompletableDeferred<Result<String>>()
        coroutines.scope.launch {
            result.complete(runCatching { handler.handle(tool, args, directory) })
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
