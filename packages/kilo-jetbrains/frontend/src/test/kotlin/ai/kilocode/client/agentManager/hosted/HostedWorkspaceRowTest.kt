package ai.kilocode.client.agentManager.hosted

import ai.kilocode.client.agentManager.AgentManagerBadgeState
import ai.kilocode.client.agentManager.AgentManagerCommand
import ai.kilocode.client.agentManager.AgentManagerElement
import ai.kilocode.client.agentManager.AgentManagerWorkspaceRow
import ai.kilocode.client.agentManager.LocalWorkspaceRowData
import ai.kilocode.client.testing.FakeAgentManagerFacade
import ai.kilocode.client.session.SessionActivityKind
import ai.kilocode.client.agentManager.worktree.WorktreeIcons
import ai.kilocode.client.session.SpinnerIcon
import ai.kilocode.client.ui.active.ActiveBadgeCell
import ai.kilocode.client.ui.active.ActiveConfig
import ai.kilocode.client.ui.active.ActiveItem
import ai.kilocode.client.ui.list.ActiveListRenderer
import ai.kilocode.client.ui.active.activeLayout
import ai.kilocode.client.ui.PrIcons
import ai.kilocode.client.ui.style
import ai.kilocode.client.util.edtWait
import ai.kilocode.rpc.dto.GhChecks
import ai.kilocode.rpc.dto.GhChecksDto
import ai.kilocode.rpc.dto.GhCommentsDto
import ai.kilocode.rpc.dto.GhMerge
import ai.kilocode.rpc.dto.GhReview
import ai.kilocode.rpc.dto.GhState
import ai.kilocode.rpc.dto.HostedWorkspaceDto
import ai.kilocode.rpc.dto.HostedWorkspaceRefDto
import ai.kilocode.rpc.dto.HostedWorkspaceSessionDto
import ai.kilocode.rpc.dto.HostedWorkspaceStatusDto
import ai.kilocode.rpc.dto.WorktreePrDto
import ai.kilocode.rpc.dto.WorktreeDto
import com.intellij.openapi.components.service
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.CollectionListModel
import com.intellij.ui.components.JBList
import java.awt.Component
import java.awt.Container
import javax.swing.SwingUtilities

class HostedWorkspaceRowTest : BasePlatformTestCase() {
    fun `test row and tab titles prefer custom names then branches then workspace IDs`() {
        val dto = HostedWorkspaceDto(
            HostedWorkspaceRefDto("cloud", "wrk_1"),
            name = "Custom workspace",
            repositoryUrl = "https://example.test/owner/repository",
            branch = "feature/cloud",
        )
        val cases = listOf(
            dto to "Custom workspace",
            dto.copy(name = null) to "feature/cloud",
            dto.copy(name = " \t") to "feature/cloud",
            dto.copy(name = null, branch = null) to "wrk_1",
            dto.copy(name = " ", branch = " \t") to "wrk_1",
        )
        for ((item, expected) in cases) {
            val row = row(HostedWorkspaceRowData(item))
            val params = hostedWorkspaceParams(item)
            service<HostedWorkspaceCache>().put(item)
            assertEquals(expected, row.title)
            assertEquals(expected, HostedWorkspaceEditorKind.title(params))
            assertEquals(expected, HostedWorkspaceEditorKind.presentablePath(params))
        }
    }

    fun `test description shows only the branch even when root sessions exist`() {
        val dto = HostedWorkspaceDto(
            HostedWorkspaceRefDto("cloud", "wrk_1"),
            name = "Custom workspace",
            branch = "feature/cloud",
            sessions = listOf(HostedWorkspaceSessionDto("hosted:cloud:wrk_1:ses_1", "ses_1")),
        )
        assertEquals("feature/cloud", row(HostedWorkspaceRowData(dto)).description)
        assertNull(row(HostedWorkspaceRowData(dto.copy(branch = null))).description)
        assertNull(row(HostedWorkspaceRowData(dto.copy(branch = " \t"))).description)
    }

    fun `test local worktree row shows branch and merge base`() {
        fun local(dto: WorktreeDto, current: Boolean = false) = AgentManagerWorkspaceRow(
            LocalWorkspaceRowData(dto, null, current, false, null),
            FakeAgentManagerFacade(),
        )

        val main = local(
            WorktreeDto("/repo", "repo", "main", "/repo", main = true),
            current = true,
        )
        assertEquals("repo", main.description)

        val worktree = local(WorktreeDto(
            "/repo/.kilo/worktrees/feature-x",
            "feature-x",
            "feature/x",
            "/repo/.kilo/worktrees/feature-x",
            parentBranch = "main",
        ))
        assertEquals("feature/x -> main", worktree.description)
        assertTrue(worktree.search.contains("main"))

        val origin = local(WorktreeDto(
            "/repo/.kilo/worktrees/feature-y",
            "feature-y",
            "feature/y",
            "/repo/.kilo/worktrees/feature-y",
            parentBranch = "base-only",
            remote = "origin",
            parentBranchRecorded = true,
        ))
        assertEquals("feature/y -> base-only", origin.description)

        val detached = local(WorktreeDto(
            "/repo/.kilo/worktrees/detached",
            "detached",
            "(detached)",
            "/repo/.kilo/worktrees/detached",
            parentBranch = "main",
        ))
        assertEquals("detached", detached.description)
    }

    fun `test non-startup compute status stays discoverable in the tooltip without tree badges`() {
        val item = HostedWorkspaceDto(
            HostedWorkspaceRefDto("cloud", "wrk_1"),
            name = "Cloud workspace",
            branch = "feature/cloud",
        )
        val cases = mapOf(
            "active" to "Active",
            "running" to "Active",
            "failed" to "Failed",
            "error" to "Unavailable",
            "stopping" to "Stopping",
            "stopped" to "Stopped",
            "sleeping" to "Sleeping",
            "unknown" to "Unknown",
        )
        for ((state, text) in cases) {
            val status = HostedWorkspaceStatusDto(item.ref, "active", state, "detail", 100.0)
            val row = row(HostedWorkspaceRowData(item, status))
            assertEmpty(row.badges)
            assertEquals(listOf("feature/cloud", item.ref.key, text), row.tooltip.orEmpty().lines())
        }
        assertEquals(listOf("feature/cloud", item.ref.key), row(HostedWorkspaceRowData(item)).tooltip.orEmpty().lines())
    }

    fun `test rows tabs and file types use the same cloud icon`() {
        val row = row()
        val params = hostedWorkspaceParams(row.data.dto)
        assertSame(HostedWorkspaceIcons.cloud, row.icon)
        assertSame(row.icon, HostedWorkspaceEditorKind.icon(params))
        assertSame(row.icon, HostedWorkspaceFileType.getIcon())
    }

    fun `test deleting progress shows a spinner`() {
        val item = HostedWorkspaceDto(HostedWorkspaceRefDto("cloud", "wrk_1"), name = "Cloud workspace")
        val row = row(HostedWorkspaceRowData(
            item,
            activity = "Deleting…",
        ))

        assertEquals("Deleting…", row.progress)
        assertSame(WorktreeIcons.spinner, row.icon)
        assertEmpty(row.badges)
    }

    fun `test cloud icon has matching light and dark geometry with canonical palettes`() {
        val light = svg("cloud")
        val dark = svg("cloud_dark")
        assertTrue(light.contains("viewBox=\"0 0 16 16\""))
        assertTrue(light.contains("#6C707E"))
        assertTrue(dark.contains("#CED0D6"))
        assertEquals(light.replace("#6C707E", "GLYPH"), dark.replace("#CED0D6", "GLYPH"))
    }

    fun `test editor identity excludes mutable workspace name and branch metadata`() {
        val dto = HostedWorkspaceDto(HostedWorkspaceRefDto("cloud", "wrk_1"), name = "Custom", branch = "feature/cloud")
        assertEquals(
            mapOf("provider" to "cloud", "workspace" to "wrk_1"),
            hostedWorkspaceParams(dto),
        )
        assertEquals(
            hostedWorkspaceParams(dto),
            hostedWorkspaceParams(dto.copy(name = "Renamed", branch = "feature/renamed")),
        )
    }

    fun `test editor metadata cache is bounded and readable off the EDT`() {
        val cache = HostedWorkspaceCache()
        repeat(257) { index ->
            cache.put(HostedWorkspaceDto(HostedWorkspaceRefDto("cloud", "wrk_$index"), name = "Workspace $index"))
        }
        val first = java.util.concurrent.CompletableFuture.supplyAsync {
            cache.get(HostedWorkspaceRefDto("cloud", "wrk_0"))
        }.get()
        val latest = java.util.concurrent.CompletableFuture.supplyAsync {
            cache.get(HostedWorkspaceRefDto("cloud", "wrk_256"))
        }.get()
        assertNull(first)
        assertEquals("Workspace 256", latest?.name)
    }

    fun `test startup compute states use standard progress with workspace status`() {
        val item = row().data.dto
        for ((state, text) in mapOf(
            "starting" to "Starting",
            "setting_up" to "Setting Up",
            "stopping" to "Stopping",
        )) {
            val status = HostedWorkspaceStatusDto(item.ref, "active", state, "detail", 100.0)
            val row = row(HostedWorkspaceRowData(item, status))
            assertEquals(text, row.progress)
            assertSame(WorktreeIcons.spinner, row.icon)
            assertEmpty(row.badges)
            assertEquals(text, HostedWorkspaceStatus.of(status).label())
        }
    }

    fun `test workspace busy and attention icons reuse local worktree indicators`() {
        val idle = row()
        val busy = row(idle.data.copy(kind = SessionActivityKind.RUNNING))
        assertSame(SpinnerIcon.icon, busy.icon)
        assertFalse(busy.tinted)
        assertSame(HostedWorkspaceIcons.cloud, idle.icon)
        val waiting = row(idle.data.copy(kind = SessionActivityKind.QUESTION))
        assertSame(WorktreeIcons.forRow(false, SessionActivityKind.QUESTION), waiting.icon)
        assertFalse(busy == idle)
    }

    fun `test cloud verdict badges use the same trailing column regardless of title width`() {
        val cloud = listOf("Short", "A longer Cloud workspace title").map { name ->
            val item = HostedWorkspaceDto(HostedWorkspaceRefDto("cloud", name.replace(' ', '_')), name = name)
            row(HostedWorkspaceRowData(item), pull(item.ref, GhState.OPEN))
        }
        val localDto = WorktreeDto("/repo/local", "Local", "feature/local", "/repo/local")
        val localPr = pull(HostedWorkspaceRefDto("local", "row"), GhState.OPEN).copy(path = localDto.path)
        val local = AgentManagerWorkspaceRow(LocalWorkspaceRowData(localDto, null, false, false, null),
            FakeAgentManagerFacade(AgentManagerBadgeState(pr = localPr)))
        val rows = listOf(local) + cloud
        assertTrue(rows.all { it.javaClass == AgentManagerWorkspaceRow::class.java })
        val model = CollectionListModel<ActiveItem>(rows)
        val list = JBList<ActiveItem>(model)
        val renderer = ActiveListRenderer(model, ActiveConfig(badgesRight = true))
        list.cellRenderer = renderer
        list.setSize(560, 180)
        val edges = rows.mapIndexed { index, row ->
            val cell = renderer.getListCellRendererComponent(list, row, index, false, true)
            cell.setSize(list.width, cell.preferredSize.height)
            activeLayout(cell)
            val badges = descendants(cell).filterIsInstance<ActiveBadgeCell>()
            val badge = badges.single { it.cellId == "pr-checks" }
            val pill = SwingUtilities.convertRectangle(badge.parent, badge.bounds, cell)
            assertTrue(badges.none { it.cellId == "cloud-compute" })
            assertTrue(cell.bounds.contains(pill))
            pill.x + pill.width
        }
        assertEquals(1, edges.toSet().size)
    }

    fun `test linked pull request adds the worktree verdict glyphs and number pill`() {
        val item = HostedWorkspaceDto(HostedWorkspaceRefDto("cloud", "wrk_pr"), name = "Cloud PR", branch = "feature/pr")
        val row = row(HostedWorkspaceRowData(item), pull(item.ref, GhState.OPEN))

        assertEquals(listOf("pr-comments", "pr-review", "pr-checks"), row.badges.map { it.id })
        assertEquals("2", row.badges.single { it.id == "pr-comments" }.text)
        assertSame(PrIcons.reviewApproved, row.badges.single { it.id == "pr-review" }.icon)
        assertSame(PrIcons.checksPassed, row.badges.single { it.id == "pr-checks" }.icon)
        val pill = row.secondaryBadges.single()
        assertEquals("#42", pill.text)
        assertSame(style(GhState.OPEN), pill.style)
        assertTrue(row.search.contains("Fix Cloud PR"))
        assertTrue(row.search.contains("#42"))
    }

    fun `test workspace without a pull request has no badges`() {
        val row = row()
        assertEmpty(row.badges)
        assertEmpty(row.secondaryBadges)
    }

    fun `test pull request badges do not depend on the selected sibling session`() {
        val item = HostedWorkspaceDto(HostedWorkspaceRefDto("cloud", "wrk_pr"), name = "Cloud PR")
        val pr = pull(item.ref, GhState.DRAFT)
        val data = HostedWorkspaceRowData(item, kind = SessionActivityKind.RUNNING)
        val idle = row(data.copy(kind = null), pr)
        val busy = row(data, pr)

        assertEquals(idle.badges.map { it.id }, busy.badges.map { it.id })
        assertEquals(idle.secondaryBadges.map { it.text }, busy.secondaryBadges.map { it.text })
        assertSame(style(GhState.DRAFT), busy.secondaryBadges.single().style)
    }

    fun `test facade evidence and capabilities determine row badges without adding metrics`() = edtWait {
        val item = HostedWorkspaceDto(HostedWorkspaceRefDto("cloud", "wrk_pr"), name = "Cloud PR")
        val data = HostedWorkspaceRowData(item)
        val facade = FakeAgentManagerFacade(AgentManagerBadgeState(pr = pull(item.ref, GhState.OPEN)))
        val row = hostedWorkspaceRow(data, facade)
        assertEquals(AgentManagerElement.Cloud(item), row.element)
        assertEquals(listOf("pr-comments", "pr-review", "pr-checks"), row.badges.map { it.id })
        assertTrue(row.badges.all { it.action == null })
        assertNull(row.secondaryBadges.single().action)
        assertNull(row.metrics)
        assertTrue(row.search.contains("Fix Cloud PR"))

        facade.state = facade.state.copy(enabled = setOf(AgentManagerCommand.PR))
        val enabled = hostedWorkspaceRow(data, facade)
        assertFalse(row == enabled)
        assertEquals(enabled, hostedWorkspaceRow(data, facade))
        assertEquals(enabled.hashCode(), hostedWorkspaceRow(data, facade).hashCode())
        assertNotNull(enabled.secondaryBadges.single().action)
        assertNull(row.secondaryBadges.single().action)

        facade.state = facade.state.copy(busy = true)
        val busy = hostedWorkspaceRow(data, facade)
        assertEmpty(busy.badges)
        assertEmpty(busy.secondaryBadges)
        assertFalse(enabled == busy)
    }

    private fun pull(ref: HostedWorkspaceRefDto, state: GhState) = WorktreePrDto(
        path = ref.key,
        number = 42,
        state = state,
        url = "https://github.com/owner/repo/pull/42",
        title = "Fix Cloud PR",
        review = GhReview.APPROVED,
        checks = GhChecksDto(GhChecks.PASSED, total = 3, passed = 3),
        comments = GhCommentsDto(total = 2, unresolved = 2),
        merge = GhMerge.CLEAN,
    )

    private fun row(
        data: HostedWorkspaceRowData = HostedWorkspaceRowData(
            HostedWorkspaceDto(HostedWorkspaceRefDto("cloud", "wrk_1"), name = "Cloud workspace", branch = "main"),
        ),
        pr: WorktreePrDto? = null,
    ): AgentManagerWorkspaceRow<HostedWorkspaceRowData> = hostedWorkspaceRow(
        data,
        FakeAgentManagerFacade(AgentManagerBadgeState(
            pr = pr,
            busy = data.progress != null,
            enabled = AgentManagerCommand.entries.toSet(),
        )),
    )

    private fun descendants(root: Component): List<Component> = listOf(root) +
        if (root is Container) root.components.flatMap(::descendants) else emptyList()

    private fun svg(name: String): String =
        checkNotNull(HostedWorkspaceIcons::class.java.getResourceAsStream("/icons/$name.svg"))
            .use { it.readBytes().decodeToString() }
}
