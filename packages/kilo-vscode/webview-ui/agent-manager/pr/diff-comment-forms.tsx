import { getOwner, runWithOwner, type Accessor } from "solid-js"
import { render as mount } from "solid-js/web"
import { PRCommentForm } from "./PRCommentForm"
import { useBridge } from "../v2/vscode"
import { reviewSelectionText } from "../../diff-viewer/review-comments"
import { createCommentsGithub, resolveGithubContext, side } from "../../diff-viewer/comments-github"
import type { CommentFormMount } from "../../diff-viewer/review-annotations"
import type { WorktreeFileDiff } from "../../src/types/messages/agent-manager"
import type { PRDiffSnapshot, PRTarget } from "../../../src/shared/pr-comment-actions"

interface Options {
  target: Accessor<PRTarget | undefined>
  snapshot: Accessor<PRDiffSnapshot | undefined>
  diffs: Accessor<WorktreeFileDiff[]>
  worktree: Accessor<string>
  hold: () => () => void
  /** Gate GitHub publication, for example when only a local diff source is shown. */
  canPublish?: Accessor<boolean>
}

export function createDiffCommentForms(opts: Options) {
  const owner = getOwner()
  const vscode = useBridge()
  const github = createCommentsGithub({
    target: opts.target,
    snapshot: opts.snapshot,
    diffs: opts.diffs,
    post: vscode.postMessage,
    canPublish: opts.canPublish,
  })

  const mountDraft: CommentFormMount = (host, meta, actions) => {
    const diff = opts.diffs().find((item) => item.file === meta.file)
    const end = meta.endLine ?? meta.line
    const selected = meta.selectedText ?? (diff ? reviewSelectionText(diff, meta.side, meta.line, end) : "")
    const context = () => {
      if (opts.canPublish?.() === false) return
      return resolveGithubContext({
        target: opts.target(),
        snapshot: opts.snapshot(),
        file: meta.file,
        side: meta.side,
        start: meta.line,
        end,
        patch: diff?.patch,
        selectedText: selected,
      })
    }
    const attach = () =>
      mount(
        () => (
          <PRCommentForm
            inline
            action="diff"
            annotation={meta}
            hold={opts.hold}
            worktreeId={opts.worktree()}
            projectId={opts.target()?.projectId}
            file={meta.file}
            side={side(meta.side)}
            startLine={meta.line}
            endLine={end}
            selectedText={selected}
            destination={context() && meta.destination === "github" ? "github" : "local"}
            github={context()}
            initialBody={actions.body}
            onBodyChange={actions.onBodyChange}
            onDestinationChange={actions.onDestination}
            onSave={actions.onSave}
            onSendKilo={actions.onSend}
            onGithubSuccess={actions.onGithubSuccess}
            onCancel={actions.onCancel}
          />
        ),
        host,
      )
    return owner ? runWithOwner(owner, attach) : attach()
  }

  return { mount: mountDraft, github }
}
