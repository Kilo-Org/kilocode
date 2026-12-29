package ai.kilocode.client.session.views

import ai.kilocode.client.session.SessionDiffOpener
import ai.kilocode.client.session.SessionFileOpener
import ai.kilocode.client.session.views.base.GenericView
import ai.kilocode.client.session.views.base.PartView
import ai.kilocode.client.session.views.question.QuestionResultView
import ai.kilocode.client.session.views.tool.BoardToolView
import ai.kilocode.client.session.views.tool.EditToolView
import ai.kilocode.client.session.views.tool.GlobToolView
import ai.kilocode.client.session.views.tool.ReadToolView
import ai.kilocode.client.session.views.tool.SearchToolView
import ai.kilocode.client.session.views.tool.ShellToolView
import ai.kilocode.client.session.views.tool.TaskToolView
import ai.kilocode.client.session.views.tool.ToolView
import ai.kilocode.client.session.ui.SessionLayout
import ai.kilocode.client.session.ui.selection.SessionSelection
import ai.kilocode.client.session.ui.style.SessionEditorStyle
import ai.kilocode.client.session.model.Compaction
import ai.kilocode.client.session.model.Content
import ai.kilocode.client.session.model.FileAttachment
import ai.kilocode.client.session.model.Generic
import ai.kilocode.client.session.model.Notice
import ai.kilocode.client.session.model.Reasoning
import ai.kilocode.client.session.model.StepFinish
import ai.kilocode.client.session.model.Text
import ai.kilocode.client.session.model.Tool
import ai.kilocode.client.session.views.todo.TodoWriteView
import com.intellij.util.concurrency.annotations.RequiresEdt

/**
 * Creates the appropriate [PartView] for a given [Content] subtype.
 *
 * Adding a new content type means:
 * 1. Add a subclass of [Content] in the model.
 * 2. Add a [PartView] subclass in this package.
 * 3. Add a branch here — the exhaustive `when` will surface the gap as a compile error.
 */
object ViewFactory {
    fun create(
        content: Content,
        openFile: SessionFileOpener,
    ): PartView = create(content, openFile, openUrl = {}, selection = null, repo = null)

    fun create(
        content: Content,
        openFile: SessionFileOpener,
        openUrl: (String) -> Unit,
    ): PartView = create(content, openFile, openUrl = openUrl, selection = null, repo = null)

    fun create(
        content: Content,
        openFile: SessionFileOpener,
        openUrl: (String) -> Unit = {},
        selection: SessionSelection? = null,
        repo: String? = null,
        openAttachment: (FileAttachment) -> Unit = { AttachmentView.openDefault(it, openFile, openUrl) },
        openDiff: SessionDiffOpener = { _, _, _ -> },
        sessionId: String? = null,
        onOpenSubagent: ((String, String) -> Unit)? = null,
        // Whether a block built here may auto-expand from the transcript display settings. False for
        // history/rebuild construction and for blocks outside the actively streaming turn; see
        // SessionMessageListPanel/TurnView. Kept before avatarColor for the trailing-lambda rule below.
        live: () -> Boolean = { true },
        // avatarColor sits before onPromoteBackgroundAgent (not after) so this overload's last
        // parameter stays a non-function type: if a lambda type were last here, a trailing-lambda
        // call meant for the exact-arity `create(content, openFile, openUrl)` overload above would
        // also become applicable to this one, making every such call site ambiguous.
        avatarColor: (String) -> Int? = { null },
        onPromoteBackgroundAgent: BackgroundPromote? = null,
    ): PartView = when (content) {
        is Text -> TextView(content, openFile = openFile, openUrl = openUrl, selection = selection)
        is Reasoning -> ReasoningView(content, openFile = openFile, openUrl = openUrl, selection = selection, live = live)
        is FileAttachment -> AttachmentView(content, openAttachment)
        is Tool -> when {
            content.denial != null -> ToolErrorView(content)
            TodoWriteView.canRender(content) -> TodoWriteView(content)
            PlanExitView.canRender(content) -> PlanExitView(content, openFile, openUrl, selection)
            QuestionResultView.canRender(content) -> QuestionResultView(content, selection)
            ShellToolView.canRender(content) -> ShellToolView(content, selection = selection, live = live)
            GlobToolView.canRender(content) -> GlobToolView(content, selection = selection, repo = repo)
            SearchToolView.canRender(content) -> SearchToolView(content, selection = selection, repo = repo)
            ReadToolView.canRender(content) -> ReadToolView(content, openFile, selection = selection)
            EditToolView.canRender(content) -> EditToolView(content, openFile, selection, openDiff, sessionId, live = live)
            TaskToolView.canRender(content) -> TaskToolView(
                content,
                selection = selection,
                onOpenSubagent = onOpenSubagent,
                onPromoteBackgroundAgent = onPromoteBackgroundAgent,
                avatarColor = avatarColor,
            )
            BoardToolView.canRender(content) -> BoardToolView(content, selection = selection)
            else -> ToolView(content, selection = selection, live = live)
        }
        is Compaction -> CompactionView(content)
        is StepFinish -> error("step-finish is timeline-only")
        is Notice -> NoticeView(content)
        is Generic -> GenericView(content)
    }

    fun createUser(
        content: Content,
        openFile: SessionFileOpener,
    ): PartView = createUser(content, openFile, openUrl = {}, selection = null, repo = null)

    fun createUser(
        content: Content,
        openFile: SessionFileOpener,
        openUrl: (String) -> Unit,
    ): PartView = createUser(content, openFile, openUrl = openUrl, selection = null, repo = null)

    fun createUser(
        content: Content,
        openFile: SessionFileOpener,
        openUrl: (String) -> Unit = {},
        selection: SessionSelection? = null,
        repo: String? = null,
        mentions: List<PromptMention> = emptyList(),
        openAttachment: (FileAttachment) -> Unit = { AttachmentView.openDefault(it, openFile, openUrl) },
        openDiff: SessionDiffOpener = { _, _, _ -> },
        sessionId: String? = null,
        onOpenSubagent: ((String, String) -> Unit)? = null,
        // See the matching comment on `create`: keep the live flag off the end.
        live: () -> Boolean = { true },
        // See the matching comment on `create`: keep this last parameter a non-function type.
        avatarColor: (String) -> Int? = { null },
        onPromoteBackgroundAgent: BackgroundPromote? = null,
    ): PartView = when (content) {
        is Text -> PromptView(content, openFile = openFile, openAttachment = openAttachment, openUrl = openUrl, selection = selection, mentions = mentions)
        else -> create(
            content, openFile, openUrl, selection, repo, openAttachment, openDiff, sessionId,
            onOpenSubagent = onOpenSubagent, live = live, avatarColor = avatarColor, onPromoteBackgroundAgent = onPromoteBackgroundAgent,
        )
    }

    /**
     * Returns true when [view] must be replaced by a new renderer for [content].
     * This happens when a running question tool (rendered as [ToolView]) completes
     * with structured data and should become a [QuestionResultView].
     */
    fun shouldReplace(view: PartView, content: Content): Boolean {
        if (content !is Tool) return false
        if (content.denial != null) return view !is ToolErrorView
        if (view is ToolErrorView) return true
        if (view is TodoWriteView) return !TodoWriteView.canRender(content)
        if (view !is TodoWriteView && TodoWriteView.canRender(content)) return true
        if (view is PlanExitView) return !PlanExitView.canRender(content)
        if (view !is PlanExitView && PlanExitView.canRender(content)) return true
        if (view is QuestionResultView) return !QuestionResultView.canRender(content)
        if (view is ShellToolView) return !ShellToolView.canRender(content) || QuestionResultView.canRender(content)
        if (view !is ShellToolView && ShellToolView.canRender(content)) return true
        if (view is GlobToolView) return !GlobToolView.canRender(content) || QuestionResultView.canRender(content)
        if (view !is GlobToolView && GlobToolView.canRender(content)) return true
        if (view is SearchToolView) return !SearchToolView.canRender(content) || QuestionResultView.canRender(content)
        if (view !is SearchToolView && SearchToolView.canRender(content)) return true
        if (view is ReadToolView) return !ReadToolView.canRender(content) || QuestionResultView.canRender(content)
        if (view is ToolView && ReadToolView.canRender(content)) return true
        if (view is EditToolView) return !EditToolView.canRender(content) || QuestionResultView.canRender(content)
        if (view is ToolView && EditToolView.canRender(content)) return true
        if (view is TaskToolView) return !TaskToolView.canRender(content) || QuestionResultView.canRender(content)
        if (view !is TaskToolView && TaskToolView.canRender(content)) return true
        if (view is BoardToolView) return !BoardToolView.canRender(content) || QuestionResultView.canRender(content)
        if (view is ToolView && BoardToolView.canRender(content)) return true
        if (view is ToolView) return QuestionResultView.canRender(content)
        return false
    }
}

/** Keep the refusal at the tool's slot, outside collapsible bodies and the turn's final error. */
private class ToolErrorView(tool: Tool) : PartView() {
    override val contentId = tool.id
    private val error = MessageErrorView()

    init {
        isOpaque = false
        layout = SessionLayout()
        add(error)
        update(tool)
    }

    @RequiresEdt
    override fun update(content: Content) {
        if (content is Tool) error.setText(content.denial.orEmpty())
    }

    @RequiresEdt
    override fun applyStyle(style: SessionEditorStyle) = error.applyStyle(style)
}
