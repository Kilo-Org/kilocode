package ai.kilocode.client.agentManager.mcp

import ai.kilocode.client.agentManager.AgentManagerLayout
import ai.kilocode.client.agentManager.AgentManagerPanelRegistry
import ai.kilocode.client.agentManager.hosted.HostedManagementService
import ai.kilocode.client.app.HostedScope
import ai.kilocode.client.agentManager.hosted.hostedPullRequest
import ai.kilocode.client.agentManager.hosted.hostedRepository
import ai.kilocode.client.agentManager.hosted.hostedRepositoryName
import ai.kilocode.client.agentManager.worktree.KiloWorktreeService
import ai.kilocode.client.app.KiloAgentBehaviorService
import ai.kilocode.client.app.KiloAppService
import ai.kilocode.client.app.KiloHostedService
import ai.kilocode.client.app.KiloSessionService
import ai.kilocode.client.app.KiloWorkspaceService
import ai.kilocode.client.app.hostedScope
import ai.kilocode.client.app.kiloRoot
import ai.kilocode.client.plugin.KiloPluginSettings
import ai.kilocode.client.session.controller.KILO_PROVIDER
import ai.kilocode.client.session.controller.resolveSessionAgent
import ai.kilocode.client.session.controller.resolveSessionDefaultModel
import ai.kilocode.client.session.controller.resolveSessionModel
import ai.kilocode.client.session.history.resolveGitRemoteUrl
import ai.kilocode.client.session.ui.model.ModelPicker
import ai.kilocode.client.session.ui.model.modelItems
import ai.kilocode.rpc.dto.AgentManagerMcpToolNames
import ai.kilocode.rpc.dto.BranchStatusDto
import ai.kilocode.rpc.dto.CommandDto
import ai.kilocode.rpc.dto.CreateWorktreeRequestDto
import ai.kilocode.rpc.dto.GhAvailability
import ai.kilocode.rpc.dto.GhChecksDto
import ai.kilocode.rpc.dto.HostedAgentDto
import ai.kilocode.rpc.dto.HostedCreateWorkspaceDto
import ai.kilocode.rpc.dto.HostedIDs
import ai.kilocode.rpc.dto.HostedMutationResultDto
import ai.kilocode.rpc.dto.HostedPullRequestSummaryDto
import ai.kilocode.rpc.dto.HostedRepositoryDto
import ai.kilocode.rpc.dto.HostedWorkspaceDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceEnvironmentSelectionDto
import ai.kilocode.rpc.dto.HostedWorkspaceProfileDto
import ai.kilocode.rpc.dto.HostedWorkspacePullRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceRefDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryPageDto
import ai.kilocode.rpc.dto.HostedWorkspaceRepositoryRequestDto
import ai.kilocode.rpc.dto.HostedWorkspaceSessionDto
import ai.kilocode.rpc.dto.KiloAppStatusDto
import ai.kilocode.rpc.dto.ModelSelectionDto
import ai.kilocode.rpc.dto.PromptDto
import ai.kilocode.rpc.dto.PromptPartDto
import ai.kilocode.rpc.dto.ProvidersDto
import ai.kilocode.rpc.dto.SessionDto
import ai.kilocode.rpc.dto.WorktreeDirtyDto
import ai.kilocode.rpc.dto.WorktreeDto
import ai.kilocode.rpc.dto.WorktreePrDto
import ai.kilocode.rpc.dto.WorktreeStatsDto
import com.intellij.ide.util.PropertiesComponent
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.project.ProjectManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import java.nio.file.Files
import java.nio.file.Path
import java.util.UUID

internal class KiloAgentManagerMcpHandler {
    suspend fun handle(tool: String, arguments: String, directory: String?): String {
        val args = parseArgs(arguments)
        val hint = directory ?: args.string("directory")
        val project = resolveProject(hint)
        val dir = resolveDirectory(project, hint)
        return when (tool) {
            AgentManagerMcpToolNames.WORKTREE_CREATE -> worktreeCreate(project, dir, args)
            AgentManagerMcpToolNames.CLOUD_CREATE -> cloudCreate(project, dir, args)
            AgentManagerMcpToolNames.CLOUD_OPTIONS -> cloudOptions(project, dir)
            AgentManagerMcpToolNames.PR_STATUS -> prStatus(project, dir, args)
            AgentManagerMcpToolNames.WORKFLOW_LIST -> workflowList(project, dir, args)
            AgentManagerMcpToolNames.WORKFLOW_RUN -> workflowRun(project, dir, args)
            else -> throw IllegalArgumentException("Unknown tool: $tool")
        }
    }

    private suspend fun worktreeCreate(project: Project, dir: String, args: JsonObject): String {
        val mode = args.string("mode")?.lowercase() ?: "new"
        val worktrees = service<KiloWorktreeService>()
        val sections = sections(project)
        val workspace = service<KiloWorkspaceService>()
        val requestedSection = args.string("section")
        val sectionKey = resolveSection(sections, requestedSection)
        val created = when (mode) {
            "new" -> {
                val list = worktrees.list(dir)
                val branches = worktrees.listBranches(dir)
                val known = (list.worktrees.map { it.branch } + branches.branches).filterNot { it == "(detached)" }.toSet()
                val branch = args.string("branch") ?: ai.kilocode.client.agentManager.worktree.WorktreeNames.generate(known)
                val base = args.string("baseBranch")
                    ?: list.worktrees.firstOrNull { it.main }?.branch?.takeIf { it != "(detached)" }
                    ?: branches.current
                val fetch = args.bool("fetchBase") ?: KiloPluginSettings.getFetchWorktreeBase()
                worktrees.create(dir, CreateWorktreeRequestDto(branch = branch, baseBranch = base, existingBranch = false, fetchBase = fetch))
            }
            "branch" -> {
                val branch = args.string("branch") ?: throw IllegalArgumentException("branch is required for mode=branch")
                worktrees.create(dir, CreateWorktreeRequestDto(branch = branch, existingBranch = true))
            }
            "pr" -> {
                val url = args.string("prUrl") ?: throw IllegalArgumentException("prUrl is required for mode=pr")
                worktrees.importPr(dir, url)
            }
            else -> throw IllegalArgumentException("Unknown worktree mode '$mode'. Use new, branch, or pr.")
        }
        created.error?.let { throw IllegalStateException(it) }
        val wt = created.worktree ?: throw IllegalStateException("Worktree creation returned no worktree")
        val session = project.service<KiloSessionService>().create(wt.path)
        val action = startingAction(args, defaultDirectory = wt.path)
        val prompt = if (action == null) null else runStartingAction(project, wt.path, session, action, args, hosted = false)
        placeRow(project, wt.id, sectionKey)
        refreshPanel(project)
        return buildJsonObject {
            put("worktree", worktreeJson(wt))
            put("session", sessionJson(session))
            put("section", sectionKey)
            if (prompt != null) put("starting", prompt)
            if (requestedSection != null) put("requestedSection", requestedSection)
        }.toString()
    }

    private suspend fun cloudCreate(project: Project, dir: String, args: JsonObject): String {
        val app = service<KiloAppService>()
        val hosted = project.service<KiloHostedService>()
        val state = app.state.value
        val scope = state.hostedScope() ?: throw IllegalStateException(
            if (state.profileSignedOut) "Kilo account is signed out; sign in to create a cloud workspace."
            else "Kilo account or organization scope is not ready; sign in to create a cloud workspace.",
        )
        val sections = sections(project)
        val requestedSection = args.string("section")
        val sectionKey = resolveSection(sections, requestedSection)
        val remote = args.string("repository")
            ?: hosted.state.value.repositoryUrl
            ?: resolveGitRemoteUrl(dir)
            ?: throw IllegalStateException("Could not resolve the repository origin; pass repository (owner/repo or URL).")
        val branch = args.string("branch")
        val picked = pick(dir, args, hosted = true)
        val starting = startingAction(args, defaultDirectory = dir)
        val workflow = starting as? StartingAction.Workflow
        val blankPrompt = workflow != null
        val profiles = hosted.profiles()
        val profileError = profiles.error
        if (profileError != null) throw IllegalStateException(profileError.message)
        val profile = resolveProfile(profiles.items, args.string("profile"), scope, profiles)
            ?: throw IllegalStateException("No cloud workspace profile is available for the active scope.")
        val envArg = args.string("environment")
        val repoArgs = args.strings("additionalRepositories")
        if (envArg != null && repoArgs.isNotEmpty()) {
            throw IllegalArgumentException("environment and additionalRepositories are mutually exclusive")
        }
        val primary = hostedRepository(remote, null)
        val primaryRepo = primary.repo
        val org = scope.organizationID
        var environment: HostedWorkspaceEnvironmentSelectionDto? = null
        var additionalIds: List<Long> = emptyList()
        var integrationID: String? = null
        if (envArg != null) {
            if (primaryRepo.isNullOrBlank()) throw IllegalStateException("Environments require a GitHub primary repository")
            val page = hosted.environments(HostedWorkspaceEnvironmentRequestDto(scope.account, org, primaryRepo))
            page.failure?.let { throw IllegalStateException(it.message) }
            val env = page.environments.firstOrNull { it.id == envArg || it.name.equals(envArg, ignoreCase = true) }
                ?: throw IllegalArgumentException(
                    "Unknown environment '$envArg'. Available environments: " +
                        page.environments.joinToString { "${it.name} (${it.id})" }.ifEmpty { "none" },
                )
            environment = HostedWorkspaceEnvironmentSelectionDto(env.id, env.configurationRevision)
        }
        if (repoArgs.isNotEmpty()) {
            if (org == null) throw IllegalStateException("Additional repositories require an organization scope")
            if (primaryRepo.isNullOrBlank()) throw IllegalStateException("Additional repositories require a GitHub primary repository")
            val page = hosted.repositories(HostedWorkspaceRepositoryRequestDto(scope.account, org, primaryRepo))
            page.failure?.let { throw IllegalStateException(it.message) }
            val all = collectRepositories(hosted, scope, org, primaryRepo, page)
            integrationID = all.second
            val matched = repoArgs.map { value ->
                all.first.firstOrNull { it.id.toString() == value || it.fullName.equals(value, ignoreCase = true) }
                    ?: throw IllegalArgumentException(
                        "Unknown additional repository '$value'. Available repositories: " +
                            all.first.joinToString { it.fullName }.ifEmpty { "none" },
                    )
            }
            additionalIds = matched.map { it.id }
        }
        val promptText = if (blankPrompt) "" else (starting as? StartingAction.Prompt)?.text.orEmpty()
        val message = hostedMessageID()
        val request = HostedCreateWorkspaceDto(
            organizationID = org,
            repository = hostedRepository(remote, branch),
            profileID = profile.id,
            prompt = promptText,
            agent = HostedAgentDto(picked.agent, "${picked.provider}/${picked.model}", picked.variant),
            operationKey = UUID.randomUUID().toString(),
            messageID = message,
            additionalRepositoryIDs = additionalIds,
            integrationID = integrationID,
            environment = environment,
            account = scope.account,
            personal = org == null,
        )
        val result = hosted.create(request)
        result.failure?.let { throw IllegalStateException(it.message.ifBlank { it.code }) }
        val workspace = result.workspace ?: throw IllegalStateException("Cloud workspace creation returned no workspace")
        val ref = workspace.ref
        val createdSession = result.session
        hosted.refresh(dir)
        placeRow(project, ref.key, sectionKey)
        withContext(Dispatchers.Main) {
            if (createdSession != null) {
                project.service<HostedManagementService>().select(ref, createdSession.id)
            }
        }
        refreshPanel(project)
        var promptResult: JsonObject? = null
        if (workflow != null) {
            val session = createdSession ?: throw IllegalStateException("Cloud workspace creation returned no session for the starting workflow")
            promptResult = runHostedWorkflow(project, dir, ref, session, workflow, args, picked)
        } else if (starting != null) {
            promptResult = actionJson(starting, picked)
        }
        return buildJsonObject {
            put("workspace", workspaceJson(workspace))
            if (createdSession != null) put("session", hostedSessionJson(createdSession, ref))
            put("section", sectionKey)
            if (promptResult != null) put("starting", promptResult)
            if (requestedSection != null) put("requestedSection", requestedSection)
        }.toString()
    }

    private suspend fun cloudOptions(project: Project, dir: String): String {
        val app = service<KiloAppService>()
        val hosted = project.service<KiloHostedService>()
        val state = app.state.value
        val scope = state.hostedScope()
        val hostedState = hosted.state.value
        val remote = hostedState.repositoryUrl ?: resolveGitRemoteUrl(dir)
        val branch = service<KiloWorktreeService>().list(dir).let { list ->
            list.worktrees.firstOrNull { it.main }?.branch ?: service<KiloWorktreeService>().listBranches(dir).current
        }
        val profileList = if (scope != null) try { hosted.profiles() } catch (e: Exception) { null } else null
        val primaryRepo = remote?.let { hostedRepository(it, null).repo }
        val envs = if (scope != null && !primaryRepo.isNullOrBlank()) {
            try { hosted.environments(HostedWorkspaceEnvironmentRequestDto(scope.account, scope.organizationID, primaryRepo)) } catch (e: Exception) { null }
        } else null
        val repos = if (scope != null && scope.organizationID != null && !primaryRepo.isNullOrBlank()) {
            try {
                val org = scope.organizationID
                val first = hosted.repositories(HostedWorkspaceRepositoryRequestDto(scope.account, org, primaryRepo))
                collectRepositories(hosted, scope, org, primaryRepo, first)
            } catch (e: Exception) { null }
        } else null
        return buildJsonObject {
            put("repositoryUrl", remote)
            put("branch", branch)
            put("connected", scope != null)
            put("signedOut", state.profileSignedOut || hostedState.signedOut)
            put("cloudEnabled", hostedState.enabled)
            put("cloudError", hostedState.error)
            if (scope != null) {
                putJsonObject("scope") {
                    put("account", scope.account)
                    put("organizationID", scope.organizationID)
                    put("personal", scope.organizationID == null)
                }
            }
            if (profileList != null) {
                profileList.error?.let { failure ->
                    putJsonObject("profilesError") {
                        put("code", failure.code)
                        put("message", failure.message)
                    }
                }
                putJsonArray("profiles") {
                    for (profile in profileList.items) add(profileJson(profile))
                }
                put("defaultProfileID", defaultProfileID(profileList.items, scope, profileList))
            }
            envs?.let { page ->
                page.failure?.let { failure ->
                    putJsonObject("environmentsError") {
                        put("code", failure.code)
                        put("message", failure.message)
                    }
                }
                putJsonArray("environments") {
                    for (env in page.environments) {
                        add(
                            buildJsonObject {
                                put("id", env.id)
                                put("name", env.name)
                                put("description", env.description)
                                put("configurationRevision", env.configurationRevision)
                            },
                        )
                    }
                }
            }
            repos?.let { pair ->
                putJsonArray("additionalRepositories") {
                    for (repo in pair.first) {
                        add(
                            buildJsonObject {
                                put("id", repo.id)
                                put("fullName", repo.fullName)
                                put("private", repo.isPrivate)
                            },
                        )
                    }
                }
                put("integrationID", pair.second)
            }
        }.toString()
    }

    private suspend fun prStatus(project: Project, dir: String, args: JsonObject): String {
        val refresh = args.bool("refresh") ?: false
        val includeWorktrees = args.bool("includeWorktrees") ?: true
        val includeCloud = args.bool("includeCloud") ?: true
        val targetArg = args.string("target")
        val worktrees = service<KiloWorktreeService>()
        val hosted = project.service<KiloHostedService>()
        val management = project.service<HostedManagementService>()
        val list = worktrees.list(dir)
        val stats = worktrees.stats(dir)
        val dirty = worktrees.dirty(dir)
        val paths = list.worktrees.map { it.path }
        val prs = if (includeWorktrees || targetArg != null) {
            worktrees.prStatus(
                directory = dir,
                maxAge = if (refresh) 0L else null,
                fresh = if (refresh) paths else emptyList(),
                excluded = emptyList(),
            )
        } else null
        val prByPath = prs?.items?.associateBy { normalizePath(it.path) }.orEmpty()
        val statsByPath = stats.items.associateBy { normalizePath(it.path) }
        val dirtyByPath = dirty.items.associateBy { normalizePath(it.path) }
        val hostedState = hosted.state.value
        val visibleCloud = management.visible(hostedState.items)
        val cloudTarget = targetArg?.let { target ->
            HostedWorkspaceRefDto.parse(target)
                ?: visibleCloud.firstOrNull {
                    it.ref.key == target || it.name.equals(target, ignoreCase = true) || it.branch.equals(target, ignoreCase = true)
                }?.ref
                ?: if (HostedIDs.isSession(target)) HostedIDs.parseSession(target)?.let { (provider, workspace, _) -> HostedWorkspaceRefDto(provider, workspace) } else null
        }
        val cloudPrs: Map<String, Result<HostedWorkspacePullRequestDto>> = if (includeCloud && hostedState.enabled) {
            val refs = buildList {
                addAll(visibleCloud.map { it.ref })
                if (cloudTarget != null && none { it == cloudTarget }) add(cloudTarget)
            }.distinctBy { it.key }
            refs.associate { ref ->
                ref.key to runCatching { if (refresh) hosted.refreshPullRequest(ref) else hosted.pullRequest(ref) }
            }
        } else emptyMap()
        val target = targetArg?.let { target ->
            resolveTarget(project, dir, target, list.worktrees, prByPath, statsByPath, dirtyByPath, cloudTarget, cloudPrs, worktrees, refresh)
        }
        return buildJsonObject {
            put("directory", dir)
            if (target != null) put("target", target)
            if (includeWorktrees) {
                putJsonObject("worktrees") {
                    put("availability", (prs?.availability ?: GhAvailability.OK).name)
                    put("statsUnavailable", stats.unavailable)
                    put("dirtyUnavailable", dirty.unavailable)
                    putJsonArray("items") {
                        for (wt in list.worktrees) {
                            val key = normalizePath(wt.path)
                            add(
                                buildJsonObject {
                                    put("worktree", worktreeJson(wt))
                                    prByPath[key]?.let { put("pr", prJson(it)) }
                                    statsByPath[key]?.let { put("stats", statsJson(it)) }
                                    dirtyByPath[key]?.let { put("dirty", dirtyJson(it)) }
                                },
                            )
                        }
                    }
                }
            }
            if (includeCloud) {
                putJsonObject("cloud") {
                    put("enabled", hostedState.enabled)
                    put("signedOut", hostedState.signedOut)
                    put("loading", hostedState.loading)
                    hostedState.error?.let { put("error", it) }
                    putJsonArray("items") {
                        for (workspace in visibleCloud) {
                            val result = cloudPrs[workspace.ref.key]
                            add(
                                buildJsonObject {
                                    put("workspace", workspaceJson(workspace))
                                    if (result != null) {
                                        result.onSuccess { pull ->
                                            put("pullRequest", hostedPrJson(pull))
                                            hostedPullRequest(pull)?.let { put("pr", prJson(it.copy(path = workspace.ref.key))) }
                                        }.onFailure { err ->
                                            put("pullRequestError", err.message ?: "pull request lookup failed")
                                        }
                                    }
                                },
                            )
                        }
                    }
                }
            }
        }.toString()
    }

    private suspend fun resolveTarget(
        project: Project,
        dir: String,
        target: String,
        worktrees: List<WorktreeDto>,
        prByPath: Map<String, WorktreePrDto>,
        statsByPath: Map<String, WorktreeStatsDto>,
        dirtyByPath: Map<String, WorktreeDirtyDto>,
        cloudTarget: HostedWorkspaceRefDto?,
        cloudPrs: Map<String, Result<HostedWorkspacePullRequestDto>>,
        service: KiloWorktreeService,
        refresh: Boolean,
    ): JsonObject {
        if (cloudTarget != null) {
            val fetched = cloudPrs[cloudTarget.key]
                ?: runCatching { if (refresh) project.service<KiloHostedService>().refreshPullRequest(cloudTarget) else project.service<KiloHostedService>().pullRequest(cloudTarget) }
            val hostedResult = fetched.getOrNull()
            val workspace = project.service<KiloHostedService>().state.value.items.firstOrNull { it.ref.key == cloudTarget.key }
            return buildJsonObject {
                put("kind", "cloud")
                put("ref", cloudTarget.key)
                if (workspace != null) put("workspace", workspaceJson(workspace))
                if (hostedResult != null) {
                    val pr = hostedPullRequest(hostedResult)
                    if (pr != null) put("pr", prJson(pr.copy(path = cloudTarget.key)))
                    put("pullRequest", hostedPrJson(hostedResult))
                } else {
                    put("pullRequestError", fetched.exceptionOrNull()?.message ?: "pull request lookup failed")
                }
            }
        }
        val normalized = normalizePath(target)
        val exact = worktrees.firstOrNull { normalizePath(it.path) == normalized }
        val byBranch = worktrees.firstOrNull { it.branch == target }
        val wt = exact ?: byBranch
        if (wt != null) {
            val key = normalizePath(wt.path)
            val branchStatus = runCatching {
                service.branchStatus(wt.path, github = true, maxAge = if (refresh) 0L else null)
            }.getOrNull()
            return buildJsonObject {
                put("kind", "worktree")
                put("worktree", worktreeJson(wt))
                prByPath[key]?.let { put("pr", prJson(it)) }
                statsByPath[key]?.let { put("stats", statsJson(it)) }
                dirtyByPath[key]?.let { put("dirty", dirtyJson(it)) }
                if (branchStatus != null) put("branchStatus", branchJson(branchStatus))
            }
        }
        if (Files.isDirectory(Path.of(target))) {
            val branchStatus = runCatching {
                service.branchStatus(target, github = true, maxAge = if (refresh) 0L else null)
            }.getOrThrow()
            return buildJsonObject {
                put("kind", "directory")
                put("directory", normalizePath(target))
                put("branchStatus", branchJson(branchStatus))
            }
        }
        throw IllegalArgumentException(
            "Unknown PR status target '$target'. Pass a worktree path, branch, directory, or hosted workspace key.",
        )
    }

    private suspend fun workflowList(project: Project, dir: String, args: JsonObject): String {
        val working = sessionDirectory(project, args.string("session_id"), dir)
        val commandDir = if (HostedIDs.isWorkspace(working)) dir else working
        val commands = service<KiloAgentBehaviorService>().commands(commandDir)
        return buildJsonObject {
            put("directory", working)
            putJsonArray("workflows") {
                for (command in commands) add(commandJson(command))
            }
        }.toString()
    }

    private suspend fun workflowRun(project: Project, dir: String, args: JsonObject): String {
        val name = args.string("workflow")?.removePrefix("/") ?: throw IllegalArgumentException("workflow is required")
        val arguments = args.string("arguments") ?: ""
        val sessionId = args.string("session_id")
        val hostedHint = sessionId?.let { HostedIDs.isSession(it) } == true || HostedIDs.isWorkspace(dir)
        val working = sessionDirectory(project, sessionId, dir)
        val commandDir = if (HostedIDs.isWorkspace(working)) dir else working
        val commands = service<KiloAgentBehaviorService>().commands(commandDir)
        if (commands.isNotEmpty() && commands.none { it.name == name }) {
            throw IllegalArgumentException(
                "Unknown workflow '$name'. Available workflows: " +
                    commands.joinToString { it.name }.ifEmpty { "none" },
            )
        }
        val sessions = project.service<KiloSessionService>()
        val created = if (sessionId == null) sessions.create(working) else null
        val id = sessionId ?: created!!.id
        val sessionDto = created ?: sessions.get(id, working)
        val picked = pick(working, args, hosted = hostedHint || HostedIDs.isSession(id))
        val dto = PromptDto(
            parts = emptyList(),
            messageID = if (hostedHint) hostedMessageID() else null,
            providerID = picked.provider,
            modelID = picked.model,
            agent = picked.agent,
            variant = if (hostedHint) null else picked.variant,
        )
        sessions.command(id, working, name, arguments, dto)
        return buildJsonObject {
            put("session", sessionJson(sessionDto))
            put("directory", working)
            put("workflow", name)
            put("arguments", arguments)
            putJsonObject("selection") {
                put("agent", picked.agent)
                put("provider", picked.provider)
                put("model", picked.model)
                put("variant", picked.variant)
            }
        }.toString()
    }

    private suspend fun runStartingAction(
        project: Project,
        dir: String,
        session: SessionDto,
        action: StartingAction,
        args: JsonObject,
        hosted: Boolean,
    ): JsonObject {
        val picked = pick(dir, args, hosted = hosted)
        val dto = when (action) {
            is StartingAction.Prompt -> PromptDto(
                parts = listOf(PromptPartDto(type = "text", text = action.text)),
                messageID = if (hosted) hostedMessageID() else null,
                providerID = picked.provider,
                modelID = picked.model,
                agent = picked.agent,
                variant = if (hosted) null else picked.variant,
            )
            is StartingAction.Workflow -> PromptDto(
                parts = emptyList(),
                messageID = if (hosted) hostedMessageID() else null,
                providerID = picked.provider,
                modelID = picked.model,
                agent = picked.agent,
                variant = if (hosted) null else picked.variant,
            )
        }
        val sessions = project.service<KiloSessionService>()
        when (action) {
            is StartingAction.Prompt -> sessions.prompt(session.id, dir, dto)
            is StartingAction.Workflow -> {
                val commands = service<KiloAgentBehaviorService>().commands(dir)
                if (commands.isNotEmpty() && commands.none { it.name == action.name }) {
                    throw IllegalArgumentException(
                        "Unknown workflow '${action.name}'. Available workflows: " +
                            commands.joinToString { it.name }.ifEmpty { "none" },
                    )
                }
                sessions.command(session.id, dir, action.name, action.arguments, dto)
            }
        }
        return actionJson(action, picked)
    }

    private suspend fun runHostedWorkflow(
        project: Project,
        dir: String,
        ref: HostedWorkspaceRefDto,
        session: HostedWorkspaceSessionDto,
        action: StartingAction,
        args: JsonObject,
        picked: Pick,
    ): JsonObject {
        val sessions = project.service<KiloSessionService>()
        val workflow = when (action) {
            is StartingAction.Workflow -> action
            is StartingAction.Prompt -> throw IllegalStateException("Expected a workflow")
        }
        val commands = service<KiloAgentBehaviorService>().commands(dir)
        if (commands.isNotEmpty() && commands.none { it.name == workflow.name }) {
            throw IllegalArgumentException(
                "Unknown workflow '${workflow.name}'. Available workflows: " +
                    commands.joinToString { it.name }.ifEmpty { "none" },
            )
        }
        val sessionId = if (HostedIDs.isSession(session.id)) session.id else HostedIDs.session(ref.providerID, ref.workspaceID, session.id)
        val dto = PromptDto(
            parts = emptyList(),
            messageID = hostedMessageID(),
            providerID = picked.provider,
            modelID = picked.model,
            agent = picked.agent,
            variant = null,
        )
        sessions.command(sessionId, ref.key, workflow.name, workflow.arguments, dto)
        return actionJson(workflow, picked)
    }

    private sealed interface StartingAction {
        data class Prompt(val text: String) : StartingAction
        data class Workflow(val name: String, val arguments: String) : StartingAction
    }

    private suspend fun startingAction(args: JsonObject, defaultDirectory: String): StartingAction? {
        val workflow = args.string("workflow")?.removePrefix("/")
        val prompt = args.string("prompt")?.trim()
        val arguments = args.string("arguments") ?: ""
        if (workflow != null) return StartingAction.Workflow(workflow, arguments)
        if (prompt.isNullOrEmpty()) return null
        if (prompt.startsWith("/") && !prompt.startsWith("//")) {
            val name = prompt.substring(1).substringBefore(' ').trim()
            if (name.isNotEmpty()) {
                val commands = runCatching { service<KiloAgentBehaviorService>().commands(defaultDirectory) }.getOrDefault(emptyList())
                if (commands.any { it.name == name }) {
                    return StartingAction.Workflow(name, prompt.substringAfter(' ', "").trim())
                }
            }
        }
        return StartingAction.Prompt(prompt)
    }

    private fun actionJson(action: StartingAction, picked: Pick): JsonObject = buildJsonObject {
        when (action) {
            is StartingAction.Prompt -> {
                put("kind", "prompt")
                put("text", action.text)
            }
            is StartingAction.Workflow -> {
                put("kind", "workflow")
                put("workflow", action.name)
                put("arguments", action.arguments)
            }
        }
        putJsonObject("selection") {
            put("agent", picked.agent)
            put("provider", picked.provider)
            put("model", picked.model)
            put("variant", picked.variant)
        }
    }

    private data class Pick(
        val agent: String,
        val provider: String,
        val model: String,
        val variant: String?,
    )

    private suspend fun pick(directory: String, args: JsonObject, hosted: Boolean): Pick {
        val app = service<KiloAppService>()
        val models = service<KiloWorkspaceService>().models(directory)
        val agents = models.agents
        val requestedAgent = args.string("agent")
        if (requestedAgent != null && agents != null && agents.agents.isNotEmpty() && agents.agents.none { it.name == requestedAgent }) {
            throw IllegalArgumentException(
                "Unknown agent '$requestedAgent'. Available agents: ${agents.agents.joinToString { it.name }}",
            )
        }
        val agent = resolveSessionAgent(agents, requestedAgent ?: KiloPluginSettings.getAgent())
            ?: agents?.default
            ?: requestedAgent
            ?: "code"
        val providers = if (hosted) filterKilo(models.providers) else models.providers
        val items = modelItems(providers)
        if (items.isEmpty()) {
            throw IllegalStateException(
                if (hosted) "No Kilo Cloud models are available; check the Kilo connection in settings."
                else "No models are available; connect a provider in Kilo settings.",
            )
        }
        val state = app.models.value
        val config = app.state.value.config
        val ready = app.state.value.status == KiloAppStatusDto.READY
        val requestedModel = args.string("model")
        val item = if (requestedModel != null) {
            findModel(items, requestedModel) ?: throw IllegalArgumentException(
                "Unknown model '$requestedModel'. Use provider/model; available: " +
                    items.take(16).joinToString { it.key },
            )
        } else {
            val first = items.firstOrNull { it.provider == KILO_PROVIDER } ?: items.first()
            val fallback = ModelSelectionDto(first.provider, first.id)
            val default = resolveSessionDefaultModel(providers, agent, state, config, ready, fallback)
            val selection = resolveSessionModel(providers, agent, state, config, default)
            selection?.let { chosen ->
                items.firstOrNull { it.provider == chosen.providerID && it.id == chosen.modelID }
            } ?: first
        }
        val requestedVariant = args.string("variant")
        if (requestedVariant != null && item.variants.isNotEmpty() && requestedVariant !in item.variants) {
            throw IllegalArgumentException(
                "Unknown variant '$requestedVariant' for ${item.key}. Available variants: ${item.variants.joinToString()}",
            )
        }
        val variant = requestedVariant
            ?: state.variant[item.key]?.takeIf { it in item.variants }
            ?: item.variants.firstOrNull()
        return Pick(agent, item.provider, item.id, variant)
    }

    private fun filterKilo(providers: ProvidersDto?): ProvidersDto? {
        if (providers == null) return null
        val kilo = providers.providers.filter { it.id == KILO_PROVIDER }
        val connected = providers.connected.filter { it == KILO_PROVIDER }.ifEmpty { listOf(KILO_PROVIDER) }
        return ProvidersDto(kilo, connected, providers.defaults.filterKeys { it == KILO_PROVIDER })
    }

    private fun findModel(items: List<ModelPicker.Item>, value: String): ModelPicker.Item? {
        if ('/' in value) {
            val provider = value.substringBefore('/')
            val id = value.substringAfter('/')
            return items.firstOrNull { it.provider == provider && it.id == id }
        }
        return items.firstOrNull { it.provider == KILO_PROVIDER && it.id == value }
            ?: items.firstOrNull { it.id == value }
    }

    private suspend fun sessionDirectory(project: Project, sessionId: String?, fallback: String): String {
        if (sessionId == null) return fallback
        if (HostedIDs.isWorkspace(sessionId)) return sessionId
        return project.service<KiloSessionService>().getDirectory(sessionId, fallback)
    }

    private fun resolveProfile(
        profiles: List<HostedWorkspaceProfileDto>,
        requested: String?,
        scope: HostedScope,
        list: ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto,
    ): HostedWorkspaceProfileDto? {
        if (requested != null) {
            return profiles.firstOrNull { it.id == requested || it.name.equals(requested, ignoreCase = true) }
                ?: throw IllegalArgumentException(
                    "Unknown cloud profile '$requested'. Available profiles: " +
                        profiles.joinToString { "${it.name} (${it.id})" }.ifEmpty { "none" },
                )
        }
        val defaultID = defaultProfileID(profiles, scope, list)
        return profiles.firstOrNull { it.id == defaultID }
            ?: profiles.firstOrNull {
                if (scope.organizationID != null) it.isOrganizationDefault else it.isPersonalDefault
            }
            ?: profiles.firstOrNull { it.isDefault }
    }

    private fun defaultProfileID(
        profiles: List<HostedWorkspaceProfileDto>,
        scope: HostedScope?,
        list: ai.kilocode.rpc.dto.HostedWorkspaceProfileListDto,
    ): String? {
        val scopedDefault = if (scope?.organizationID != null && scope.organizationID.isNotBlank()) {
            list.organizationDefaultProfileID
        } else {
            list.personalDefaultProfileID
        }
        return scopedDefault
            ?: list.effectiveDefaultProfileID
            ?: profiles.firstOrNull { if (scope?.organizationID != null) it.isOrganizationDefault else it.isPersonalDefault }?.id
            ?: profiles.firstOrNull { it.isDefault }?.id
    }

    private suspend fun collectRepositories(
        hosted: KiloHostedService,
        scope: HostedScope,
        org: String,
        primary: String,
        first: HostedWorkspaceRepositoryPageDto,
    ): Pair<List<ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto>, String?> {
        val all = mutableListOf<ai.kilocode.rpc.dto.HostedWorkspaceRepositoryDto>()
        all.addAll(first.repositories)
        var next = first.nextPage
        var integration = first.integrationID
        var guard = 0
        while (next != null && guard++ < 20) {
            val page = hosted.repositories(HostedWorkspaceRepositoryRequestDto(scope.account, org, primary, integration, next))
            all.addAll(page.repositories)
            if (integration == null) integration = page.integrationID
            next = page.nextPage
        }
        return all to integration
    }

    private suspend fun sections(project: Project): List<AgentManagerLayout.Section> = withContext(Dispatchers.Main) {
        val panel = project.service<AgentManagerPanelRegistry>().panel
        if (panel != null) panel.automationSections()
        else AgentManagerLayout(PropertiesComponent.getInstance(project)).sections()
    }

    private fun resolveSection(sections: List<AgentManagerLayout.Section>, value: String?): String? {
        if (value.isNullOrBlank()) return null
        val match = sections.firstOrNull { it.key == value }
            ?: sections.firstOrNull { it.title.equals(value.trim(), ignoreCase = true) }
            ?: throw IllegalArgumentException(
                "Unknown Agent Manager section '$value'. Available sections: " +
                    sections.joinToString { "${it.title} (${it.key})" }.ifEmpty { "none" },
            )
        return match.key
    }

    private suspend fun placeRow(project: Project, key: String, sectionKey: String?) = withContext(Dispatchers.Main) {
        val panel = project.service<AgentManagerPanelRegistry>().panel
        if (panel != null) {
            panel.automationPlace(key, sectionKey)
            return@withContext
        }
        val layout = AgentManagerLayout(PropertiesComponent.getInstance(project))
        if (sectionKey == null) layout.insert(key, null)
        else if (layout.section(sectionKey) != null) layout.insert(key, sectionKey)
    }

    private suspend fun refreshPanel(project: Project) = withContext(Dispatchers.Main) {
        project.service<AgentManagerPanelRegistry>().panel?.refresh()
    }

    private suspend fun resolveProject(hint: String?): Project {
        val open = ProjectManager.getInstance().openProjects.filterNot { it.isDisposed }
        if (open.isEmpty()) throw IllegalStateException("No open project; open the repository in JetBrains IDE first")
        if (!hint.isNullOrBlank()) {
            val normalized = normalizePath(hint)
            for (project in open) {
                val root = try { project.kiloRoot() } catch (e: Exception) { null } ?: project.basePath.orEmpty()
                if (normalizePath(root) == normalized) return project
                if (normalizePath(project.basePath.orEmpty()) == normalized) return project
            }
        }
        return open.firstOrNull { it.basePath != null } ?: open.first()
    }

    private suspend fun resolveDirectory(project: Project, hint: String?): String {
        if (!hint.isNullOrBlank()) {
            val path = normalizePath(hint)
            if (Files.isDirectory(Path.of(path))) {
                val root = runCatching { project.kiloRoot() }.getOrNull()
                if (root != null && normalizePath(root) == path) return root
                return path
            }
        }
        return runCatching { project.kiloRoot() }.getOrNull() ?: project.basePath ?: throw IllegalStateException("Project has no directory")
    }

    private fun normalizePath(value: String): String = runCatching {
        Path.of(value).toAbsolutePath().normalize().toString()
    }.getOrNull() ?: value

    private fun normalize(value: String): String = Path.of(value).toAbsolutePath().normalize().toString()

    private fun parseArgs(arguments: String): JsonObject {
        if (arguments.isBlank()) return JsonObject(emptyMap())
        val element = runCatching { JSON.parseToJsonElement(arguments) }.getOrElse {
            throw IllegalArgumentException("Invalid tool arguments: ${it.message}")
        }
        return element as? JsonObject ?: throw IllegalArgumentException("Tool arguments must be a JSON object")
    }

    private fun hostedMessageID(): String = "msg_${UUID.randomUUID().toString().replace("-", "").take(24)}"

    private fun JsonObject.string(name: String): String? =
        (this[name] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }

    private fun JsonObject.bool(name: String): Boolean? =
        (this[name] as? JsonPrimitive)?.booleanOrNull

    private fun JsonObject.strings(name: String): List<String> =
        (this[name] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }.orEmpty()

    private fun worktreeJson(w: WorktreeDto): JsonObject = buildJsonObject {
        put("id", w.id)
        put("name", w.name)
        put("branch", w.branch)
        put("path", w.path)
        put("main", w.main)
        put("locked", w.locked)
        w.lockReason?.let { put("lockReason", it) }
        put("prunable", w.prunable)
        w.parentBranch?.let { put("parentBranch", it) }
        w.remote?.let { put("remote", it) }
        put("parentBranchRecorded", w.parentBranchRecorded)
    }

    private fun sessionJson(s: SessionDto): JsonObject = buildJsonObject {
        put("id", s.id)
        put("projectID", s.projectID)
        put("directory", s.directory)
        put("title", s.title)
        s.parentID?.let { put("parentID", it) }
        put("created", s.time.created)
        put("updated", s.time.updated)
    }

    private fun hostedSessionJson(s: HostedWorkspaceSessionDto, ref: HostedWorkspaceRefDto): JsonObject = buildJsonObject {
        put("id", s.id)
        put("sessionID", s.id)
        put("nativeSessionID", s.nativeSessionID)
        s.title?.let { put("title", it) }
        put("createdOnPlatform", s.createdOnPlatform)
        put("created", s.created)
        put("updated", s.updated)
    }

    private fun workspaceJson(w: HostedWorkspaceDto): JsonObject = buildJsonObject {
        put("key", w.ref.key)
        put("providerID", w.ref.providerID)
        put("workspaceID", w.ref.workspaceID)
        put("name", w.name)
        put("repositoryUrl", w.repositoryUrl)
        put("branch", w.branch)
        put("profileID", w.profileID)
        put("deletionState", w.deletionState)
        put("computeStatus", w.computeStatus)
        put("computeDetail", w.computeDetail)
        put("created", w.created)
        put("updated", w.updated)
        put("lastActivity", w.lastActivity)
        put("activeSessionCount", w.activeSessionCount)
        putJsonArray("sessions") { for (s in w.sessions) add(hostedSessionJson(s, w.ref)) }
    }

    private fun profileJson(p: HostedWorkspaceProfileDto): JsonObject = buildJsonObject {
        put("id", p.id)
        put("name", p.name)
        p.description?.let { put("description", it) }
        p.ownerType?.let { put("ownerType", it) }
        put("isPersonalDefault", p.isPersonalDefault)
        put("isOrganizationDefault", p.isOrganizationDefault)
        put("isDefault", p.isDefault)
    }

    private fun prJson(p: WorktreePrDto): JsonObject = buildJsonObject {
        put("path", p.path)
        put("number", p.number)
        put("state", p.state.name)
        put("url", p.url)
        put("title", p.title)
        put("review", p.review.name)
        put("checks", checksJson(p.checks))
        putJsonObject("comments") {
            put("total", p.comments.total)
            put("unresolved", p.comments.unresolved)
        }
        put("merge", p.merge.name)
    }

    private fun checksJson(c: GhChecksDto): JsonObject = buildJsonObject {
        put("state", c.state.name)
        put("total", c.total)
        put("passed", c.passed)
        put("failed", c.failed)
        put("pending", c.pending)
    }

    private fun statsJson(s: WorktreeStatsDto): JsonObject = buildJsonObject {
        put("path", s.path)
        put("additions", s.additions)
        put("deletions", s.deletions)
        put("ahead", s.ahead)
        put("behind", s.behind)
        put("files", s.files)
        put("base", s.base)
        put("unavailable", s.unavailable)
        put("reason", s.reason)
        put("incomplete", s.incomplete)
    }

    private fun dirtyJson(d: WorktreeDirtyDto): JsonObject = buildJsonObject {
        put("path", d.path)
        put("additions", d.additions)
        put("deletions", d.deletions)
        put("files", d.files)
        put("untracked", d.untracked)
        put("unpushed", d.unpushed)
        put("unavailable", d.unavailable)
        put("reason", d.reason)
        put("incomplete", d.incomplete)
    }

    private fun branchJson(b: BranchStatusDto): JsonObject = buildJsonObject {
        put("branch", b.branch)
        put("worktree", b.worktree)
        put("availability", b.availability.name)
        b.pr?.let { put("pr", prJson(it)) }
    }

    private fun hostedPrJson(result: HostedWorkspacePullRequestDto): JsonObject = buildJsonObject {
        put("ref", result.ref.key)
        put("state", result.state)
        result.refresh?.let { refresh ->
            putJsonObject("refresh") {
                put("status", refresh.status)
                refresh.retryAt?.let { put("retryAt", it) }
            }
        }
        result.pullRequest?.let { pr -> put("pullRequest", hostedPrSummaryJson(pr)) }
    }

    private fun hostedPrSummaryJson(pr: HostedPullRequestSummaryDto): JsonObject = buildJsonObject {
        put("url", pr.url)
        put("number", pr.number)
        put("state", pr.state)
        put("title", pr.title)
        pr.headSha?.let { put("headSha", it) }
        put("lastSyncedAt", pr.lastSyncedAt)
        putJsonObject("review") {
            put("decision", pr.review.decision)
            put("available", pr.review.available)
            put("pending", pr.review.pending)
        }
        putJsonObject("checks") {
            put("total", pr.checks.total)
            put("passed", pr.checks.passed)
            put("failed", pr.checks.failed)
            put("pending", pr.checks.pending)
            put("skipped", pr.checks.skipped)
            put("unknown", pr.checks.unknown)
            put("complete", pr.checks.complete)
            put("available", pr.checks.available)
        }
        putJsonObject("conversations") {
            put("unresolved", pr.conversations.unresolved)
            put("complete", pr.conversations.complete)
        }
        putJsonObject("mergeability") {
            put("mergeable", pr.mergeability.mergeable)
            put("state", pr.mergeability.state)
            put("complete", pr.mergeability.complete)
        }
        put("partial", pr.partial)
        putJsonArray("unavailable") { for (item in pr.unavailable) add(JsonPrimitive(item)) }
    }

    private fun commandJson(c: CommandDto): JsonObject = buildJsonObject {
        put("name", c.name)
        c.description?.let { put("description", it) }
        c.agent?.let { put("agent", it) }
        c.model?.let { put("model", it) }
        c.variant?.let { put("variant", it) }
        c.source?.let { put("source", it) }
        putJsonArray("hints") { for (hint in c.hints) add(JsonPrimitive(hint)) }
        c.subtask?.let { put("subtask", it) }
    }

    private companion object {
        val JSON = Json { ignoreUnknownKeys = true }
    }
}
