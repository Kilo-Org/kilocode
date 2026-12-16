package ai.kilocode.client.session.ui.header

import ai.kilocode.client.actions.ChatMoveToWorktreeAction
import ai.kilocode.client.actions.ChatNewWorktreeAction
import ai.kilocode.client.session.background.BackgroundAgent
import ai.kilocode.client.session.background.BackgroundAgentStatus
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.ui.ChangesPanel
import ai.kilocode.client.ui.FilledBadgeIcon
import ai.kilocode.client.ui.PlainLabel
import ai.kilocode.client.util.edtWait
import ai.kilocode.rpc.dto.BranchStatusDto
import ai.kilocode.rpc.dto.DiffFileDto
import ai.kilocode.rpc.dto.GhAvailability
import ai.kilocode.rpc.dto.TodoDto
import ai.kilocode.rpc.dto.GhState
import ai.kilocode.rpc.dto.WorktreePrDto
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.actionSystem.Presentation
import com.intellij.openapi.actionSystem.ex.ActionUtil
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.ui.SimpleColoredComponent
import com.intellij.ui.SimpleTextAttributes
import com.intellij.ui.components.JBLabel
import com.intellij.util.concurrency.annotations.RequiresEdt
import com.intellij.util.ui.UIUtil
import java.awt.Component
import java.awt.Container
import java.awt.Point
import javax.swing.SwingUtilities

@Suppress("UnstableApiUsage")
class BranchDockTest : BasePlatformTestCase() {

    // ---- dock visibility ----

    fun `test dock visible with messages`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
        }
        assertTrue(edt { dock.isVisible })
    }

    fun `test dock visible with changes`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = true, availability = GhAvailability.OK))
            dock.setChanges(listOf(DiffFileDto("src/A.kt", 2, 1)))
        }
        assertTrue(edt { dock.isVisible })
    }

    fun `test dock hidden with nothing to show`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "main", worktree = false, availability = GhAvailability.OK))
        }
        assertFalse(edt { dock.isVisible })
    }

    fun `test dock hidden when git missing`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "main", worktree = false, availability = GhAvailability.GIT_MISSING))
            dock.setHasMessages(true)
        }
        assertFalse(edt { dock.isVisible })
    }

    fun `test PR makes dock visible`() {
        val dock = dock()
        edt {
            dock.setBranch(
                BranchStatusDto(
                    branch = "feature-x",
                    worktree = true,
                    availability = GhAvailability.GIT_MISSING,
                    pr = WorktreePrDto("/repo", 7, GhState.OPEN, "https://pr/7", "Title"),
                ),
            )
        }
        assertTrue(edt { dock.isVisible })
    }

    fun `test PR title uses normal text in the tool window dock`() {
        val dock = dock()
        edt { dock.setBranch(prBranch()) }

        val title = edt { components(dock).filterIsInstance<SimpleColoredComponent>().single() }
        assertEquals(SimpleTextAttributes.STYLE_PLAIN, edt { firstAttrs(title).style })
    }

    fun `test PR state badge is vertically centered in the reserved dock row`() {
        val dock = dock()
        edt {
            dock.setBranch(prBranch())
            dock.setSize(500, dock.preferredSize.height)
            layout(dock)
        }

        val badge = edt { components(dock).filterIsInstance<JBLabel>().single { it.icon is FilledBadgeIcon } }
        val center = edt { SwingUtilities.convertPoint(badge, Point(0, 0), dock).y + badge.height / 2 }
        assertTrue(kotlin.math.abs(edt { dock.height / 2 } - center) <= 1)
    }

    // ---- background agents ----

    fun `test agent toolbar keeps the dock visible without git`() {
        val agents = edt { agentToolbar() }
        val dock = edt { BranchDock(openDiff = {}, onMove = {}, agents = agents) }
        edt { dock.setBranch(BranchStatusDto(branch = "main", worktree = false, availability = GhAvailability.GIT_MISSING)) }

        assertTrue(edt { dock.isVisible })
        assertSame(agents, edt { dock.agentToolbar() })
        assertTrue(edt { agents.isVisible })
    }

    fun `test agent toolbar keeps the dock visible while the session is busy`() {
        val agents = edt { agentToolbar() }
        val dock = edt { BranchDock(openDiff = {}, onMove = {}, agents = agents) }
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
            dock.setBusy(true)
        }

        assertTrue(edt { dock.isVisible })
    }

    fun `test hidden agent toolbar leaves the dock hidden`() {
        val agents = edt { BackgroundAgentToolbar(false, { _, _ -> }, {}, {}, {}) }
        val dock = edt { BranchDock(openDiff = {}, onMove = {}, agents = agents) }
        edt { dock.setBranch(BranchStatusDto(branch = "main", worktree = false, availability = GhAvailability.GIT_MISSING)) }

        assertFalse(edt { dock.isVisible })
    }

    fun `test worktree actions stay hidden across parent idle transitions until the last agent finishes`() {
        val agents = edt { agentToolbar() }
        val dock = edt { BranchDock(openDiff = {}, onMove = {}, onNewWorktree = {}, agents = agents) }
        val first = BackgroundAgent("job1", "child1", "Research", BackgroundAgentStatus.COMPLETED)
        val last = BackgroundAgent("job2", "child2", "Summarize", BackgroundAgentStatus.RUNNING)
        fun check(visible: Boolean) {
            assertTrue(edt { dock.isVisible && agents.isVisible })
            assertEquals(visible, update(ChatNewWorktreeAction(), dock).isVisible)
            assertEquals(visible, update(ChatMoveToWorktreeAction(), dock).isVisible)
        }

        edt {
            dock.setBranch(BranchStatusDto(branch = "main", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
            dock.setBusy(true)
            agents.update(listOf(first, last))
        }
        check(false)
        edt { dock.setBusy(false) }
        check(false)
        edt { agents.update(listOf(first, last.copy(status = BackgroundAgentStatus.COMPLETED))) }
        check(true)
        edt { agents.update(listOf(first, last)) }
        check(false)
        edt { agents.update(listOf(first)) }
        check(true)
    }

    fun `test action row centers agents todos then worktree actions`() {
        val agents = edt { agentToolbar() }
        val todos = edt { todoToolbar() }
        val dock = edt { BranchDock(openDiff = {}, onMove = {}, agents = agents, todos = todos) }
        edt {
            agents.update(listOf(BackgroundAgent("job1", "ses_child1", "Explore", BackgroundAgentStatus.COMPLETED)))
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
            dock.setSize(600, 80)
            layout(dock)
        }

        assertTrue(edt { dock.isVisible })
        assertSame(todos, edt { dock.todoToolbar() })
        val agentX = edt { SwingUtilities.convertPoint(agents, 0, 0, dock).x }
        val todoX = edt { SwingUtilities.convertPoint(todos, 0, 0, dock).x }
        assertTrue("todo control should trail the agent control", todoX > agentX)
        val stack = edt { agents.parent }
        assertSame(stack, edt { todos.parent })
        assertEquals(0, edt { stack.getComponentZOrder(agents) })
        assertEquals(1, edt { stack.getComponentZOrder(todos) })
        assertEquals(3, edt { stack.components.size })
        assertTrue(edt { stack.getComponent(2).isVisible })
        val left = edt { SwingUtilities.convertPoint(stack, 0, 0, dock).x }
        assertTrue(kotlin.math.abs(left + stack.width / 2 - dock.width / 2) <= 1)
    }

    fun `test long todo expands with dock and yields space to worktree controls`() {
        edt {
            val agents = agentToolbar()
            val todos = todoToolbar()
            val title = "Research and summarize the company history and product releases ".repeat(5)
            todos.update(listOf(TodoDto(title, "in_progress", "high")))
            val dock = BranchDock(openDiff = {}, onMove = {}, onNewWorktree = {}, agents = agents, todos = todos)
            dock.setBranch(BranchStatusDto(branch = "main", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
            val label = components(todos).filterIsInstance<PlainLabel>().single { it.text == title }

            dock.setSize(440, 80)
            layout(dock)
            val narrow = label.width
            dock.setSize(700, 80)
            layout(dock)
            assertEquals(narrow + 260, label.width)
            assertEquals(dock.width, todos.x + todos.width)

            agents.update(listOf(BackgroundAgent("job1", "ses_child1", "Explore", BackgroundAgentStatus.COMPLETED)))
            dock.setChanges(listOf(DiffFileDto("test.kt", 2, 1)))
            layout(dock)
            val actions = todos.parent.getComponent(2)
            assertTrue(actions.isVisible)
            assertTrue(actions.width > 0)
            assertEquals(actions.preferredSize.width, actions.width)
            assertEquals(dock.width, actions.x + actions.width)
            assertTrue(todos.x + todos.width <= actions.x)
            assertEquals(label.parent.width, label.x + label.width)
        }
    }

    // ---- active session ----

    fun `test dock hidden while session is busy`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
        }
        assertTrue(edt { dock.isVisible })

        edt { dock.setBusy(true) }
        assertFalse(edt { dock.isVisible })

        edt { dock.setBusy(false) }
        assertTrue(edt { dock.isVisible })
    }

    fun `test dock hidden while busy with local changes`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setLocal(listOf(DiffFileDto("src/A.kt", 2, 1)))
            dock.setBusy(true)
        }
        assertFalse(edt { dock.isVisible })
    }

    fun `test dock keeps PR row while session is busy`() {
        val dock = dock()
        edt {
            dock.setBranch(
                BranchStatusDto(
                    branch = "feature-x",
                    worktree = false,
                    availability = GhAvailability.OK,
                    pr = WorktreePrDto("/repo", 7, GhState.OPEN, "https://pr/7", "Title"),
                ),
            )
            dock.setHasMessages(true)
            dock.setBusy(true)
        }
        assertTrue(edt { dock.isVisible })
    }

    fun `test move action hidden while session is busy`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
            dock.setBusy(true)
        }
        assertFalse(update(ChatMoveToWorktreeAction(), dock).isVisible)
    }

    fun `test new worktree action hidden while session is busy`() {
        val dock = dockWithNewWorktree()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
            dock.setBusy(true)
        }
        assertFalse(update(ChatNewWorktreeAction(), dock).isVisible)
    }

    // ---- Move to Worktree action ----

    fun `test move action visible with messages`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
            dock.setHasSession(true)
        }
        val p = update(ChatMoveToWorktreeAction(), dock)
        assertTrue(p.isVisible)
        assertTrue(p.isEnabled)
        assertEquals(KiloBundle.message("session.dock.move"), p.text)
        assertEquals(KiloBundle.message("session.dock.move.tooltip.empty"), p.description)
    }

    fun `test move action visible with changes and no messages`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setLocal(listOf(DiffFileDto("src/A.kt", 2, 1)))
            dock.setHasSession(true)
        }
        val p = update(ChatMoveToWorktreeAction(), dock)
        assertTrue(p.isVisible)
        assertEquals(KiloBundle.message("session.dock.move.tooltip.one"), p.description)
    }

    fun `test move action visible with changes and no session`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setLocal(listOf(DiffFileDto("src/A.kt", 2, 1), DiffFileDto("src/B.kt", 1, 0)))
        }
        // A new sidebar session has no id until its first prompt; the local changes alone are worth
        // moving, so the action is offered with changes-only wording.
        val p = update(ChatMoveToWorktreeAction(), dock)
        assertTrue(p.isVisible)
        assertTrue(p.isEnabled)
        assertEquals(KiloBundle.message("session.dock.move.tooltip.changes.other", 2), p.description)
    }

    fun `test move action hidden with nothing to move`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
        }
        assertFalse(update(ChatMoveToWorktreeAction(), dock).isVisible)
    }

    fun `test move action hidden when git missing`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.GIT_MISSING))
            dock.setHasMessages(true)
        }
        assertFalse(update(ChatMoveToWorktreeAction(), dock).isVisible)
    }

    fun `test move action invokes callback`() {
        var moved = 0
        val dock = edt { BranchDock(openDiff = {}, onMove = { moved++ }) }
        val action = ChatMoveToWorktreeAction()
        val event = event(action, dock)
        edt { ActionUtil.updateAction(action, event) }
        edt { action.actionPerformed(event) }
        assertEquals(1, moved)
    }

    fun `test move action hidden without a move host`() {
        val dock = edt { BranchDock(openDiff = {}, onMove = null) }
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
        }
        assertFalse(update(ChatMoveToWorktreeAction(), dock).isVisible)
    }

    // ---- New Worktree action ----

    fun `test new worktree action visible when dock active`() {
        val dock = dockWithNewWorktree()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
        }
        val p = update(ChatNewWorktreeAction(), dock)
        assertTrue(p.isVisible)
        assertEquals(KiloBundle.message("session.dock.newWorktree"), p.text)
    }

    fun `test new worktree action hidden with nothing to show`() {
        val dock = dockWithNewWorktree()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
        }
        assertFalse(update(ChatNewWorktreeAction(), dock).isVisible)
    }

    fun `test new worktree action hidden without callback`() {
        val dock = dock()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", worktree = false, availability = GhAvailability.OK))
            dock.setHasMessages(true)
        }
        assertFalse(update(ChatNewWorktreeAction(), dock).isVisible)
    }

    fun `test new worktree action invokes callback`() {
        var fired = 0
        val dock = edt { BranchDock(openDiff = {}, onMove = {}, onNewWorktree = { fired++ }) }
        val action = ChatNewWorktreeAction()
        val event = event(action, dock)
        edt { ActionUtil.updateAction(action, event) }
        edt { action.actionPerformed(event) }
        assertEquals(1, fired)
    }

    fun `test local only changes enable both actions without displaying a summary`() {
        val dock = dockWithNewWorktree()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", availability = GhAvailability.OK))
            dock.setLocal(listOf(DiffFileDto("rename.kt", 0, 0)))
        }
        assertTrue(edt { dock.isVisible })
        assertTrue(update(ChatMoveToWorktreeAction(), dock).isEnabledAndVisible)
        assertTrue(update(ChatNewWorktreeAction(), dock).isEnabledAndVisible)
        assertEquals(1, edt { dock.changeCount() })
        assertTrue(edt { components(dock).filterIsInstance<ChangesPanel>().all { !it.isVisible } })
        edt { dock.setLocal(emptyList()) }
        assertFalse(edt { dock.isVisible })
        assertFalse(update(ChatMoveToWorktreeAction(), dock).isVisible)
    }

    fun `test base changes do not enable transfer actions or inflate local counts`() {
        val dock = dockWithNewWorktree()
        edt {
            dock.setBranch(BranchStatusDto(branch = "feature-x", availability = GhAvailability.OK))
            dock.setChanges(listOf(DiffFileDto("base.kt", 11, 3), DiffFileDto("binary.dat", 0, 0)))
        }
        assertTrue(edt { dock.isVisible })
        assertFalse(update(ChatMoveToWorktreeAction(), dock).isVisible)
        assertFalse(update(ChatNewWorktreeAction(), dock).isVisible)
        assertEquals(0, edt { dock.changeCount() })
        edt { dock.setLocal(listOf(DiffFileDto("local.kt", 99, 21))) }
        assertEquals(1, edt { dock.changeCount() })
        assertEquals(KiloBundle.message("session.dock.move.tooltip.changes.one"), update(ChatMoveToWorktreeAction(), dock).description)
        edt { dock.setChanges(emptyList()) }
        assertEquals(1, edt { dock.changeCount() })
        assertTrue(update(ChatMoveToWorktreeAction(), dock).isVisible)
    }

    // ---- header=false (worktree editor: branch, PR, and counts shown by the tab's own header) ----

    fun `test header false hides the PR row and its changes summary`() {
        val dock = dockNoHeader()
        edt {
            dock.setBranch(prBranch())
            dock.setChanges(listOf(DiffFileDto("base.kt", 11, 3)))
            dock.setLocal(listOf(DiffFileDto("src/A.kt", 2, 1)))
        }

        val core = edt { UIUtil.findComponentOfType(dock, PrHeaderView::class.java)!! }
        assertFalse(edt { core.isVisible })
    }

    fun `test header false keeps the dock hidden while busy even with a PR`() {
        // With header=true (test dock keeps PR row while session is busy) the PR keeps the dock
        // visible through a busy session; header=false has no PR row to fall back on, so busy hides
        // it exactly like a PR-less branch.
        val dock = dockNoHeader()
        edt {
            dock.setBranch(prBranch())
            dock.setHasMessages(true)
            dock.setBusy(true)
        }
        assertFalse(edt { dock.isVisible })
    }

    fun `test header false shows the action row for a branch with a PR`() {
        val dock = dockWithNewWorktreeNoHeader()
        edt {
            dock.setBranch(prBranch())
            dock.setHasMessages(true)
        }
        assertTrue(edt { dock.isVisible })
        assertTrue(update(ChatMoveToWorktreeAction(), dock).isVisible)
        assertTrue(update(ChatNewWorktreeAction(), dock).isVisible)
        val core = edt { UIUtil.findComponentOfType(dock, PrHeaderView::class.java)!! }
        assertFalse(edt { core.isVisible })
    }

    fun `test PR and standalone paths use compact retained summaries`() {
        val dock = dock()
        edt {
            dock.setChanges(listOf(DiffFileDto("base.kt", 5, 2)))
            dock.setLocal(listOf(DiffFileDto("local.kt", 99, 21)))
            val nodes = components(dock).filterIsInstance<ChangesPanel>()
            assertEquals(2, nodes.size)
            repeat(100) { n ->
                dock.setBranch(prBranch().copy(pr = if (n % 2 == 0) prBranch().pr else null))
                val shown = nodes.single { generateSequence(it as Component) { item -> item.parent }.all { item -> item.isVisible } }
                assertEquals(listOf("1 file", "-2", "+5"), components(shown).filterIsInstance<JBLabel>().filter { it.isVisible }.map { it.text })
                assertEquals(nodes, components(dock).filterIsInstance<ChangesPanel>())
            }
        }
    }

    private fun agentToolbar(): BackgroundAgentToolbar =
        BackgroundAgentToolbar(false, { _, _ -> }, {}, {}, {}).apply {
            update(
                listOf(
                    BackgroundAgent(
                        job = "job1",
                        session = "ses_child1",
                        title = "Explore",
                        status = BackgroundAgentStatus.RUNNING,
                    ),
                ),
            )
        }

    private fun todoToolbar(): TodoToolbar = TodoToolbar().apply {
        update(
            listOf(
                TodoDto("Assign agent to task", "in_progress", "high"),
                TodoDto("Verify output", "pending", "medium"),
            ),
        )
    }

    private fun dock(): BranchDock = edt { BranchDock(openDiff = {}, onMove = {}) }

    private fun dockWithNewWorktree(): BranchDock = edt { BranchDock(openDiff = {}, onMove = {}, onNewWorktree = {}) }

    private fun dockNoHeader(): BranchDock = edt { BranchDock(openDiff = {}, onMove = {}, header = false) }

    private fun dockWithNewWorktreeNoHeader(): BranchDock =
        edt { BranchDock(openDiff = {}, onMove = {}, onNewWorktree = {}, header = false) }

    private fun prBranch() = BranchStatusDto(
        branch = "feature-x",
        worktree = true,
        availability = GhAvailability.OK,
        pr = WorktreePrDto("/repo", 7, GhState.OPEN, "https://pr/7", "Title"),
    )

    @RequiresEdt
    private fun firstAttrs(title: SimpleColoredComponent): SimpleTextAttributes {
        val iter = title.iterator()
        check(iter.hasNext()) { "missing title fragment" }
        iter.next()
        return iter.textAttributes
    }

    @RequiresEdt
    private fun layout(root: Component) {
        root.doLayout()
        if (root is Container) root.components.forEach(::layout)
    }

    @RequiresEdt
    private fun components(root: Component): List<Component> {
        val out = mutableListOf<Component>()
        fun visit(item: Component) {
            out += item
            if (item is Container) item.components.forEach { visit(it) }
        }
        visit(root)
        return out
    }

    private fun update(action: AnAction, dock: BranchDock): Presentation {
        val event = event(action, dock)
        edt { ActionUtil.updateAction(action, event) }
        return event.presentation
    }

    private fun event(action: AnAction, dock: BranchDock): AnActionEvent {
        val presentation = Presentation().apply { copyFrom(action.templatePresentation) }
        val context = DataContext { id -> if (ChatDockKeys.DOCK.`is`(id)) dock else null }
        return AnActionEvent.createFromDataContext("", presentation, context)
    }

    private fun <T> edt(block: () -> T): T = edtWait(block)
}
