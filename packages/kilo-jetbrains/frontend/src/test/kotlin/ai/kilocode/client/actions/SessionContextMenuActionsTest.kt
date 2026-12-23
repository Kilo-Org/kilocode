package ai.kilocode.client.actions

import ai.kilocode.client.agentManager.worktree.KiloWorktreeService
import ai.kilocode.client.plugin.KiloBundle
import ai.kilocode.client.session.SessionActions
import ai.kilocode.client.session.SessionActionsKeys
import ai.kilocode.client.session.SessionManager
import ai.kilocode.client.session.SessionRef
import ai.kilocode.client.session.SessionUiTestBase
import ai.kilocode.client.session.model.SessionState
import ai.kilocode.client.session.ui.prompt.PromptDataKeys
import ai.kilocode.client.session.ui.selection.SessionContextMenu
import ai.kilocode.client.session.ui.selection.SessionSelection
import ai.kilocode.client.session.views.TextView
import ai.kilocode.client.testing.FakeWorktreeRpcApi
import ai.kilocode.client.testing.PluginDescriptor
import ai.kilocode.client.ui.md.MdViewFactory
import ai.kilocode.rpc.dto.BranchStatusDto
import ai.kilocode.rpc.dto.GhAvailability
import ai.kilocode.rpc.dto.WorktreePrDto
import ai.kilocode.rpc.dto.GhState
import com.intellij.ide.DataManager
import com.intellij.ide.impl.HeadlessDataManager
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionPlaces
import com.intellij.openapi.actionSystem.ActionUiKind
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.actionSystem.PlatformDataKeys
import com.intellij.openapi.actionSystem.Presentation
import com.intellij.openapi.actionSystem.Toggleable
import com.intellij.openapi.actionSystem.ex.ActionUtil
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.openapi.ui.popup.ListPopup
import com.intellij.openapi.ui.popup.ListPopupStep
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.replaceService
import com.intellij.ui.UiInterceptors
import com.intellij.ui.components.JBHtmlPane
import org.w3c.dom.Document
import org.w3c.dom.Element
import java.awt.BorderLayout
import java.awt.Component
import java.awt.Point
import java.awt.datatransfer.DataFlavor
import java.awt.datatransfer.StringSelection
import java.awt.event.InputEvent
import java.awt.event.MouseEvent
import javax.swing.JPanel
import javax.swing.SwingUtilities
import javax.swing.text.html.HTML
import javax.swing.text.html.HTMLDocument

/**
 * Covers the two session action menus — the right-click context menu and the prompt bar's "more"
 * popup — plus each new action's visibility rules. Most importantly, it covers that the context
 * published by `SessionUi` resolves from a target deep inside the transcript: the reused
 * `Kilo.StopSession` action reads a data key whose local provider is a sibling of the transcript, so
 * without `SessionUi` republishing it the menu would silently render it invisible.
 */
@Suppress("UnstableApiUsage")
class SessionContextMenuActionsTest : SessionUiTestBase() {

    // ---- group shape ----

    fun `test context menu group lists actions in order with separators`() {
        assertEquals(
            listOf(
                "Kilo.Session.AutoApprove",
                "---",
                "Kilo.Session.Fork",
                "Kilo.Session.Board",
                "---",
                "Kilo.Session.CompareToBase",
                "Kilo.Session.OpenPr",
                "Kilo.Session.CopyPrRef",
                "---",
                "Kilo.OpenSettings",
                "Kilo.ReloadCoreSettings",
                "---",
                "\$Copy",
                "Kilo.Session.CopyLinkAddress",
                "---",
                "Kilo.Session.CopyId",
                "Kilo.Session.CopyShareLink",
                "Kilo.Session.Share",
                "---",
                "Kilo.StopSession",
            ),
            menuChildren("Kilo.Session.ContextMenu"),
        )
    }

    /**
     * New Worktree / Move to Worktree are deliberately not here — they live only on the branch dock
     * toolbar, which is their own `UiDataProvider` and needs no republishing from `SessionUi`.
     */
    fun `test context menu does not reference worktree actions`() {
        val worktree = menuChildren("Kilo.Session.ContextMenu").filter { it.startsWith("Kilo.Chat.") }

        assertEquals(emptyList<String>(), worktree)
    }

    fun `test prompt menu group lists session actions in order`() {
        assertEquals(
            listOf(
                "Kilo.Session.AutoApprove",
                "---",
                "Kilo.Session.Fork",
                "Kilo.Session.Board",
                "---",
                "Kilo.Session.CompareToBase",
                "Kilo.Session.OpenPr",
                "Kilo.Session.CopyPrRef",
                "---",
                "Kilo.OpenSettings",
                "Kilo.CliGroup",
                "---",
                "Kilo.Session.CopyId",
                "Kilo.Session.CopyShareLink",
                "Kilo.Session.Share",
            ),
            menuChildren("Kilo.Session.PromptMenu"),
        )
    }

    /**
     * The prompt menu reuses the gear menu's Core submenu rather than repeating Reload/Restart, so a
     * regression that flattens it would also drop the version/architecture footer.
     */
    fun `test prompt menu reuses the core group with its version footer`() {
        assertEquals(
            listOf(
                "Kilo.ReloadCoreSettings",
                "Kilo.RefreshCloud",
                "---",
                "Kilo.Restart",
                "Kilo.Reinstall",
                "---",
                "Kilo.CoreInfo",
            ),
            menuChildren("Kilo.CliGroup"),
        )
    }

    fun `test both menus reference only declared or platform actions`() {
        val declared = listOf("action", "group").flatMap { tag ->
            descriptor().getElementsByTagName(tag).let { nodes ->
                (0 until nodes.length).mapNotNull { (nodes.item(it) as Element).getAttribute("id").takeIf(String::isNotEmpty) }
            }
        }.toSet()

        for (group in listOf("Kilo.Session.ContextMenu", "Kilo.Session.PromptMenu")) {
            val missing = menuChildren(group)
                .filter { it != "---" && !it.startsWith("$") }
                .filterNot { it in declared }

            assertEquals("$group references undeclared action ids", emptyList<String>(), missing)
        }
    }

    fun `test reload slash command reloads core settings for the session workspace`() {
        rpc.history.addAll(history(1))
        ui = newUi(id = "ses_test")
        settle()
        val prompt = find<ai.kilocode.client.session.ui.prompt.PromptPanel>(ui)
        prompt.setText("/reload")

        prompt.send()
        settle()

        assertEquals(listOf(workspace.directory), workspaceRpc.coreReloads.toList())
        assertTrue("client command must not be sent to the model", rpc.prompts.isEmpty())
    }

    /**
     * The declarations carry no inline text, so the bundle is the only source of the menu labels. A
     * missing key would render a blank menu item rather than failing anywhere else.
     */
    fun `test every declared session action has bundle text and description`() {
        val ids = (menuChildren("Kilo.Session.ContextMenu") + menuChildren("Kilo.Session.PromptMenu"))
            .filter { it.startsWith("Kilo.Session.") }
            .distinct()

        assertTrue("expected the new session actions in at least one menu", ids.isNotEmpty())
        // optional() consults containsKey; message() would return "!key!" and pass vacuously.
        val keys = ids.flatMap { listOf("action.$it.text", "action.$it.description") } +
            // The share item flips its wording, so it needs a second pair.
            listOf("action.Kilo.Session.Share.stop.text", "action.Kilo.Session.Share.stop.description")

        val missing = keys.filter { KiloBundle.optional(it).isNullOrBlank() }

        assertEquals("session actions missing bundle strings", emptyList<String>(), missing)
    }

    fun `test every menu action class is instantiable`() {
        val ids = menuChildren("Kilo.Session.ContextMenu") + menuChildren("Kilo.Session.PromptMenu")
        val classes = descriptor().getElementsByTagName("action").let { nodes ->
            (0 until nodes.length).map { nodes.item(it) as Element }
        }.filter { it.getAttribute("id") in ids }
            .map { it.getAttribute("class") }

        assertTrue("expected the new session actions to be declared", classes.isNotEmpty())
        for (name in classes) {
            assertNotNull(name, Class.forName(name).getDeclaredConstructor().newInstance())
        }
    }

    // Dumb-awareness of these actions is covered for every declared action, not just the session
    // menus, by DeclaredActionsDumbAwareTest.

    // ---- context resolution from the transcript ----

    fun `test session context resolves from a target deep in the transcript`() {
        realDataManager()
        branch(BranchStatusDto(branch = "main", availability = GhAvailability.OK))
        rpc.history.addAll(history(1))
        ui = newUi(id = "ses_test")
        settle()
        layout()

        val ctx = DataManager.getInstance().getDataContext(find<TextView>(ui))

        assertNotNull("SessionActions must resolve from the transcript", ctx.getData(SessionActionsKeys.ACTIONS))
        assertNotNull("PromptDataKeys.SEND must resolve from the transcript", ctx.getData(PromptDataKeys.SEND))
    }

    fun `test reused stop action is enabled from the transcript while a turn runs`() {
        realDataManager()
        rpc.history.addAll(history(1))
        ui = newUi(id = "ses_test")
        settle()
        layout()
        controller().model.setState(SessionState.Busy("running"))

        val event = eventAt(find<TextView>(ui), StopSessionAction())

        assertTrue(event.presentation.isEnabled)
    }

    // ---- auto-approve ----

    fun `test auto approve action reflects and flips state`() {
        val actions = Fake(id = "ses_test", auto = false)
        val action = SessionAutoApproveAction()
        val event = event(action, actions)

        ActionUtil.updateAction(action, event)
        assertTrue(event.presentation.isEnabledAndVisible)
        assertFalse(Toggleable.isSelected(event.presentation))

        action.setSelected(event, true)
        assertEquals(listOf(true), actions.autos)

        ActionUtil.updateAction(action, event)
        assertTrue(Toggleable.isSelected(event.presentation))
    }

    fun `test auto approve action stays visible but rejects changes when policy disables it`() {
        val actions = Fake(id = "ses_test", automatic = false)
        val action = SessionAutoApproveAction()
        val event = event(action, actions)

        ActionUtil.updateAction(action, event)
        assertTrue(event.presentation.isVisible)
        assertFalse(event.presentation.isEnabled)

        action.setSelected(event, true)
        assertTrue(actions.autos.isEmpty())
    }

    fun `test auto approve action hidden for readonly session`() {
        val action = SessionAutoApproveAction()
        val event = event(action, Fake(id = "ses_test", readonly = true))

        ActionUtil.updateAction(action, event)

        assertFalse(event.presentation.isEnabledAndVisible)
    }

    // ---- fork ----

    fun `test fork action follows the surface's fork capability`() {
        val action = ForkSessionAction()

        // The sidebar and read-only tabs report forkable=false; only worktree editor tabs opt in.
        val off = event(action, Fake(id = "ses_test", forkable = false))
        ActionUtil.updateAction(action, off)
        assertFalse(off.presentation.isEnabledAndVisible)

        val actions = Fake(id = "ses_test", forkable = true)
        val on = event(action, actions)
        ActionUtil.updateAction(action, on)
        assertTrue(on.presentation.isEnabledAndVisible)

        action.actionPerformed(on)
        assertEquals(1, actions.forks)
    }

    fun `test fork action does nothing without a session context`() {
        val action = ForkSessionAction()
        val event = event(action, null)

        ActionUtil.updateAction(action, event)
        action.actionPerformed(event)

        assertFalse(event.presentation.isEnabledAndVisible)
    }

    // ---- board ----

    fun `test board action follows the surface's board capability`() {
        val action = ShowSessionBoardAction()

        val off = event(action, Fake(id = "ses_test", board = false))
        ActionUtil.updateAction(action, off)
        assertFalse(off.presentation.isEnabledAndVisible)

        val actions = Fake(id = "ses_test", board = true)
        val on = event(action, actions)
        ActionUtil.updateAction(action, on)
        assertTrue(on.presentation.isEnabledAndVisible)

        action.actionPerformed(on)
        assertEquals(1, actions.boardOpens)
    }

    fun `test board action does nothing without a session context`() {
        val action = ShowSessionBoardAction()
        val event = event(action, null)

        ActionUtil.updateAction(action, event)
        action.actionPerformed(event)

        assertFalse(event.presentation.isEnabledAndVisible)
    }

    // ---- compare to base ----

    fun `test compare to base hidden without git`() {
        val action = CompareToBaseAction()
        val event = event(action, Fake(id = "ses_test", git = false))

        ActionUtil.updateAction(action, event)

        assertFalse(event.presentation.isEnabledAndVisible)
    }

    fun `test compare to base stays available when readonly`() {
        val action = CompareToBaseAction()
        val actions = Fake(id = "ses_test", git = true, readonly = true)
        val event = event(action, actions)

        ActionUtil.updateAction(action, event)
        assertTrue(event.presentation.isEnabledAndVisible)

        action.actionPerformed(event)
        assertEquals(1, actions.compares)
    }

    // ---- pull request ----

    fun `test pull request actions hidden without a pull request`() {
        val actions = Fake(id = "ses_test", pr = null)

        for (action in listOf(OpenSessionPrAction(), CopySessionPrRefAction())) {
            val event = event(action, actions)
            ActionUtil.updateAction(action, event)
            assertFalse(action::class.java.simpleName, event.presentation.isEnabledAndVisible)
        }
    }

    fun `test copy pull request reference uses title and url`() {
        val pr = WorktreePrDto(path = "/test", number = 42, state = GhState.OPEN, url = "https://host/x/y/pull/42", title = "Fix the thing")

        assertEquals("Fix the thing - https://host/x/y/pull/42", CopySessionPrRefAction.reference(pr))
    }

    fun `test copy pull request reference falls back to number when title is blank`() {
        val pr = WorktreePrDto(path = "/test", number = 42, state = GhState.OPEN, url = "https://host/x/y/pull/42")

        assertEquals("#42 - https://host/x/y/pull/42", CopySessionPrRefAction.reference(pr))
    }

    // ---- session id ----

    fun `test copy session id hidden until the session exists`() {
        val action = CopySessionIdAction()

        val absent = event(action, Fake(id = null))
        ActionUtil.updateAction(action, absent)
        assertFalse(absent.presentation.isEnabledAndVisible)

        val present = event(action, Fake(id = "ses_test"))
        ActionUtil.updateAction(action, present)
        assertTrue(present.presentation.isEnabledAndVisible)
    }

    // ---- share ----

    fun `test share action text flips on share state`() {
        val action = ShareSessionAction()

        val unshared = Fake(id = "ses_test", share = null)
        val off = event(action, unshared)
        ActionUtil.updateAction(action, off)
        assertTrue(off.presentation.isEnabledAndVisible)
        assertEquals("Share Session", off.presentation.text)
        action.actionPerformed(off)
        assertEquals(1, unshared.started)
        assertEquals(0, unshared.stopped)

        val shared = Fake(id = "ses_test", share = "https://app.kilo.ai/s/tok")
        val on = event(action, shared)
        ActionUtil.updateAction(action, on)
        assertEquals("Stop Sharing", on.presentation.text)
        action.actionPerformed(on)
        assertEquals(0, shared.started)
        assertEquals(1, shared.stopped)
    }

    fun `test share action hidden without a session and when readonly`() {
        val action = ShareSessionAction()

        for (actions in listOf(Fake(id = null), Fake(id = "ses_test", readonly = true))) {
            val event = event(action, actions)
            ActionUtil.updateAction(action, event)
            assertFalse(event.presentation.isEnabledAndVisible)
        }
    }

    fun `test copy share link visible only while shared`() {
        val action = CopyShareLinkAction()

        val off = event(action, Fake(id = "ses_test", share = null))
        ActionUtil.updateAction(action, off)
        assertFalse(off.presentation.isEnabledAndVisible)

        val on = event(action, Fake(id = "ses_test", share = "https://app.kilo.ai/s/tok"))
        ActionUtil.updateAction(action, on)
        assertTrue(on.presentation.isEnabledAndVisible)
    }

    fun `test popup copies the clicked Markdown destination even after the document changes`() {
        realDataManager()
        val selection = SessionSelection().also { Disposer.register(testRootDisposable, it) }
        val md = MdViewFactory.create(selection = selection).also { Disposer.register(testRootDisposable, it) }
        val root = md.component
        val action = copyLinkAction()
        val clipboard = CopyPasteManager.getInstance()
        for (href in listOf("https://example.com/docs?q=a%20b&lang=en#usage", "src/config.ts:42")) {
            md.set("See [Open this]($href) for details")
            root.setSize(480, root.preferredSize.height)
            root.doLayout()
            val pane = find<JBHtmlPane>(root)
            val point = anchorCenter(pane, href)
            val source = SwingUtilities.convertPoint(pane, point, root)
            val target = SessionContextMenu.target(root, root, source)
            assertSame(pane, target)
            val ctx = SessionContextMenu.context(pane, point)
            assertNotNull("Standard Copy must remain available", ctx.getData(PlatformDataKeys.COPY_PROVIDER))
            assertTrue(action.templatePresentation.text in popupRows(action, ctx))
            val event = AnActionEvent.createEvent(action, ctx, null, ActionPlaces.POPUP, ActionUiKind.POPUP, null)
            ActionUtil.updateAction(action, event)
            assertTrue(event.presentation.isEnabledAndVisible)

            md.set("See [Different](https://example.com/changed)")
            assertSame(pane, find<JBHtmlPane>(root))
            action.actionPerformed(event)
            assertEquals(href, clipboard.getContents(DataFlavor.stringFlavor))
        }
    }

    fun `test popup hides copy link address on plain text and leaves clipboard unchanged`() {
        val md = MdViewFactory.create().also { Disposer.register(testRootDisposable, it) }
        md.set("Plain text beside [Open this](src/config.ts:42)")
        val pane = find<JBHtmlPane>(md.component).also { it.setSize(480, it.preferredSize.height) }
        val rect = pane.modelToView2D(2)!!.bounds
        val ctx = SessionContextMenu.context(pane, Point(rect.x + 1, rect.y + rect.height / 2))
        val action = copyLinkAction()
        val event = AnActionEvent.createEvent(action, ctx, null, ActionPlaces.POPUP, ActionUiKind.POPUP, null)
        val clipboard = CopyPasteManager.getInstance()
        clipboard.setContents(StringSelection("unchanged"))

        ActionUtil.updateAction(action, event)
        assertFalse(event.presentation.isVisible)
        assertFalse(action.templatePresentation.text in popupRows(action, ctx))
        action.actionPerformed(event)
        assertEquals("unchanged", clipboard.getContents(DataFlavor.stringFlavor))
    }

    fun `test installed popup listener suppresses the follow-up primary click on a Markdown link`() {
        val manager = ActionManager.getInstance()
        val id = "Kilo.Session.ContextMenu"
        manager.registerAction(id, DefaultActionGroup(copyLinkAction()))
        Disposer.register(testRootDisposable) { manager.unregisterAction(id) }

        val href = "https://example.com/docs"
        val opened = mutableListOf<String>()
        val md = MdViewFactory.create().also { Disposer.register(testRootDisposable, it) }
        md.addLinkListener { opened.add(it.href) }
        md.set("See [the docs]($href) for details")
        val root = object : JPanel(BorderLayout()) {
            override fun isShowing() = true
        }
        root.add(md.component)
        root.setSize(480, md.component.preferredSize.height)
        root.doLayout()
        md.component.doLayout()
        SessionContextMenu.install(root, testRootDisposable)

        val pane = find<JBHtmlPane>(root)
        val point = anchorCenter(pane, href)
        val source = SwingUtilities.convertPoint(pane, point, root)
        var menus = 0
        for (trigger in listOf(MouseEvent.MOUSE_PRESSED, MouseEvent.MOUSE_RELEASED)) {
            val before = menus
            UiInterceptors.registerPossible(testRootDisposable, object : UiInterceptors.UiInterceptor<ListPopup>(ListPopup::class.java) {
                override fun doIntercept(component: ListPopup) {
                    menus++
                    Disposer.register(testRootDisposable, component)
                }
            })
            // Deliver the trigger to the global listener without passing it through the pane.
            val event = MouseEvent(root, trigger, 0L, InputEvent.CTRL_DOWN_MASK, source.x, source.y, 1, true, MouseEvent.BUTTON1)
            root.dispatchEvent(event)
            assertEquals("The installed listener must show the popup", before + 1, menus)
            assertTrue(event.isConsumed)

            pane.dispatchEvent(MouseEvent(pane, MouseEvent.MOUSE_CLICKED, 0L, 0, point.x, point.y, 1, false, MouseEvent.BUTTON1))
            assertTrue("The click following the popup must not open the link", opened.isEmpty())
        }

        for (event in listOf(MouseEvent.MOUSE_PRESSED, MouseEvent.MOUSE_RELEASED, MouseEvent.MOUSE_CLICKED)) {
            val modifiers = if (event == MouseEvent.MOUSE_PRESSED) InputEvent.BUTTON1_DOWN_MASK else 0
            pane.dispatchEvent(MouseEvent(pane, event, 0L, modifiers, point.x, point.y, 1, false, MouseEvent.BUTTON1))
        }
        assertEquals(listOf(href), opened)
    }

    // ---- helpers ----

    // The test fixtures do not load the frontend module's action declarations into ActionManager.
    private fun copyLinkAction() = CopyLinkAddressAction().apply {
        templatePresentation.text = KiloBundle.message("action.Kilo.Session.CopyLinkAddress.text")
    }

    private fun popupRows(action: AnAction, ctx: DataContext): List<String> {
        val popup = JBPopupFactory.getInstance().createActionGroupPopup(
            null, DefaultActionGroup(action), ctx, JBPopupFactory.ActionSelectionAid.SPEEDSEARCH, true,
        )
        Disposer.register(testRootDisposable, popup)
        fun <T> rows(step: ListPopupStep<T>) = step.values.map(step::getTextFor)
        return rows(popup.listStep)
    }

    private fun anchorCenter(pane: JBHtmlPane, href: String): Point {
        val iter = (pane.document as HTMLDocument).getIterator(HTML.Tag.A)
        while (iter.isValid && iter.attributes.getAttribute(HTML.Attribute.HREF) != href) iter.next()
        assertTrue("anchor $href missing", iter.isValid)
        val start = pane.modelToView2D(iter.startOffset)!!.bounds
        val end = pane.modelToView2D((iter.endOffset - 1).coerceAtLeast(iter.startOffset))!!.bounds
        val box = start.union(end)
        return Point(box.x + box.width / 2, box.y + box.height / 2)
    }

    /**
     * `HeadlessDataManager` never traverses the Swing hierarchy by default, so every `UiDataProvider`
     * on the ancestor chain is ignored and even `COPY_PROVIDER` reads back null. Opt into the real
     * `DataManagerImpl` for the tests that assert context resolution.
     */
    private fun realDataManager() {
        HeadlessDataManager.fallbackToProductionDataManager(testRootDisposable)
    }

    private fun descriptor(): Document = PluginDescriptor.frontend()

    private fun menuChildren(groupId: String): List<String> {
        val groups = descriptor().getElementsByTagName("group")
        val menu = (0 until groups.length)
            .map { groups.item(it) as Element }
            .firstOrNull { it.getAttribute("id") == groupId }
            ?: error("$groupId group missing")
        val children = menu.childNodes
        return (0 until children.length)
            .mapNotNull { children.item(it) as? Element }
            .mapNotNull { child ->
                when (child.tagName) {
                    "separator" -> "---"
                    "reference" -> child.getAttribute("ref")
                    else -> null
                }
            }
    }

    private fun branch(status: BranchStatusDto) {
        val worktree = FakeWorktreeRpcApi().apply { branchResult = status }
        ApplicationManager.getApplication()
            .replaceService(KiloWorktreeService::class.java, KiloWorktreeService(scope, worktree), testRootDisposable)
    }

    private fun event(action: AnAction, actions: SessionActions?): AnActionEvent {
        val presentation = Presentation().apply { copyFrom(action.templatePresentation) }
        val context = DataContext { id -> if (SessionActionsKeys.ACTIONS.`is`(id)) actions else null }
        return AnActionEvent.createFromDataContext("", presentation, context)
    }

    private fun eventAt(component: Component, action: AnAction): AnActionEvent {
        val presentation = Presentation().apply { copyFrom(action.templatePresentation) }
        val event = AnActionEvent.createFromDataContext(
            "",
            presentation,
            DataManager.getInstance().getDataContext(component),
        )
        ActionUtil.updateAction(action, event)
        return event
    }

    private class Fake(
        override val id: String?,
        override val readonly: Boolean = false,
        override val pr: WorktreePrDto? = null,
        override val share: String? = null,
        override val git: Boolean = true,
        override val forkable: Boolean = false,
        override val board: Boolean = false,
        auto: Boolean = false,
        override val automatic: Boolean = true,
    ) : SessionActions {
        // Backing field rather than `override var auto`: a var would generate setAuto(Z)V and clash
        // with the interface's own setAuto.
        private var state = auto
        override val auto: Boolean get() = state
        val autos = mutableListOf<Boolean>()
        var compares = 0
        var started = 0
        var stopped = 0
        var forks = 0
        var boardOpens = 0

        override fun setAuto(value: Boolean) {
            autos.add(value)
            state = value
        }

        override fun fork() {
            forks++
        }

        override fun compare() {
            compares++
        }

        override fun startShare() {
            started++
        }

        override fun stopShare() {
            stopped++
        }

        override fun showBoard() {
            boardOpens++
        }
    }
}
