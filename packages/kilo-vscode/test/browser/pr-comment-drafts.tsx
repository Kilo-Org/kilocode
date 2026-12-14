import { Show, createSignal } from "solid-js"
import { render } from "solid-js/web"
import type { PRCommentRequest } from "../../src/shared/pr-comment-actions"
import { PRCommentForm } from "../../webview-ui/agent-manager/pr/PRCommentForm"
import { PRCommentCard } from "../../webview-ui/agent-manager/pr/PRCommentCard"
import { PRFiles } from "../../webview-ui/agent-manager/pr/PRFiles"
import type { AnnotationMeta } from "../../webview-ui/diff-viewer/review-annotations"
import { post } from "../../webview-ui/src/utils/webview-message"
import { WebviewShell } from "../../webview-ui/src/v2/shell"

const first: AnnotationMeta = {
  type: "draft",
  comment: null,
  file: "a.ts",
  side: "additions",
  line: 1,
  text: "restored",
}
const second = { ...first, text: "" }
const pr = { prNumber: 7, prUrl: "https://github.com/fixture/repo/pull/7", closed: false }
const hostId = crypto.randomUUID()
let request: PRCommentRequest
Object.assign(window, {
  acquireVsCodeApi: () => ({
    postMessage: (value: PRCommentRequest) => {
      if (value.type === "agentManager.createReviewComment" || value.type === "agentManager.mutateComment")
        request = value
      if (value.type === "agentManager.loadPRFiles")
        queueMicrotask(() =>
          post({
            ...value,
            type: "agentManager.loadPRFilesResult",
            success: true,
            snapshot: {
              id: crypto.randomUUID(),
              head: "fixture-head",
              files: [{ path: "a.ts", status: "added", patch: "@@ -0,0 +1 @@\n+const source = 1" }],
            },
          }),
        )
    },
    getState: () => undefined,
    setState: () => {},
  }),
})

function Fixture() {
  const [active, setActive] = createSignal(first)
  const [snapshot, setSnapshot] = createSignal(0)
  const [mounted, setMounted] = createSignal(true)
  const [worktree, setWorktree] = createSignal("local")
  const [completed, setCompleted] = createSignal("")
  const settle = (success: boolean) => {
    if (success && request.type === "agentManager.mutateComment" && request.action === "edit")
      sessionStorage.setItem(`published:${request.commentId}`, request.body!)
    post({ ...request, type: `${request.type}Result`, success, error: "expired" })
  }
  return (
    <WebviewShell>
      <button onClick={() => setActive(active() === first ? second : first)}>Switch draft</button>
      <button onClick={() => setSnapshot(snapshot() + 1)}>Refresh snapshot</button>
      <button onClick={() => setMounted(!mounted())}>Toggle forms</button>
      <button onClick={() => setWorktree(worktree() === "local" ? "another" : "local")}>Switch worktree</button>
      <button onClick={() => settle(false)}>Reject request</button>
      <button onClick={() => settle(true)}>Accept request</button>
      <output>{completed()}</output>
      <Show when={mounted()}>
        <PRCommentForm
          action="diff"
          inline
          annotation={active()}
          file={active().file}
          side="RIGHT"
          startLine={1}
          endLine={1}
          worktreeId="local"
          initialBody={active().text}
          selectedText="source"
          onBodyChange={(body) => (active().text = body)}
          github={snapshot() ? { ...pr, snapshotId: `${snapshot()}` } : undefined}
          destination={snapshot() ? "github" : "local"}
          onSendKilo={() => false}
          onSave={() => {}}
          onCancel={() => {}}
          onGithubSuccess={active() === first ? () => setCompleted("first") : () => setCompleted("second")}
        />
        <PRCommentCard
          projectId={hostId}
          reviewScope="workspace"
          worktreeId={worktree()}
          {...pr}
          comment={{
            id: "comment-1",
            threadId: "thread-1",
            author: "Reviewer",
            body: "Published comment",
            canEdit: true,
            outdated: false,
            resolved: false,
            replies: [
              {
                id: "reply-1",
                author: "Reviewer",
                body: sessionStorage.getItem("published:reply-1") ?? "Published reply",
                canEdit: true,
              },
            ],
          }}
          resolved={false}
          pending={false}
          sent={false}
          open
          inline
          onToggleOpen={() => {}}
          onSend={() => {}}
        />
        <PRFiles worktreeId={worktree()} {...pr} onRefresh={() => {}} />
      </Show>
    </WebviewShell>
  )
}

render(Fixture, document.body)
