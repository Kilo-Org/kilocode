import { For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { render } from "solid-js/web"
import type { PRCommentRequest } from "../../src/shared/pr-comment-actions"
import { PRCommentForm } from "../../webview-ui/agent-manager/pr/PRCommentForm"
import { PRCommentCard } from "../../webview-ui/agent-manager/pr/PRCommentCard"
import { PRFiles } from "../../webview-ui/agent-manager/pr/PRFiles"
import {
  APPEND_REVIEW_COMMENTS,
  type AnnotationMeta,
  type AppendReviewCommentsDetail,
} from "../../webview-ui/diff-viewer/review-annotations"
import { FullScreenDiffView } from "../../webview-ui/diff-viewer/FullScreenDiffView"
import { DiffViewerApp } from "../../webview-ui/diff-viewer/DiffViewerApp"
import { createReviewSources, viewerReviewKey } from "../../webview-ui/diff-viewer/review-storage"
import { createPRDiffs } from "../../webview-ui/diff-viewer/pr-diff"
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
const [posts, setPosts] = createSignal(0)
Object.assign(window, {
  KILO_AGENT_MANAGER_WORKSPACE: location.hash === "#other-workspace" ? "other-workspace" : "fixture",
  acquireVsCodeApi: () => ({
    postMessage: (value: PRCommentRequest) => {
      if (value.type === "agentManager.createReviewComment") setPosts((count) => count + 1)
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
              files: [
                {
                  path: "a.ts",
                  status: "modified",
                  patch:
                    location.hash === "#missing-hunk"
                      ? "@@ -8 +8 @@\n-other line\n+new line"
                      : "@@ -1 +1 @@\n-  const removed = '<old>'\n+const source = 1",
                },
              ],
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
  const [project, setProject] = createSignal("0")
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
      <select aria-label="Project" value={project()} onChange={(e) => setProject(e.currentTarget.value)}>
        <For each={["0", "1", "2", "3", "4", "5"]}>{(id) => <option>{id}</option>}</For>
      </select>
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
          reviewScope={project()}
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
        <PRFiles projectId={project()} worktreeId={worktree()} {...pr} onRefresh={() => {}} />
      </Show>
    </WebviewShell>
  )
}

function RecoveryFixture() {
  const source = createReviewSources().mount("recovery")
  const snapshot = {
    id: "snapshot",
    head: "head",
    files: [{ path: "a.ts", status: "added", patch: "@@ -0,0 +1 @@\n+source" }],
  }
  const [restored, setRestored] = createSignal(false)
  source.setComments(
    ["a.ts", "b.ts"].map((file) => ({
      id: file,
      file,
      line: 1,
      side: "additions",
      selectedText: "source",
      comment: file,
    })),
  )
  const [sent, setSent] = createSignal("")
  const accept = (event: Event) => {
    const detail = (event as CustomEvent<AppendReviewCommentsDetail>).detail
    detail.handled = true
    setSent(detail.comments.map((item) => item.id).join(","))
  }
  window.addEventListener(APPEND_REVIEW_COMMENTS, accept)
  onCleanup(() => window.removeEventListener(APPEND_REVIEW_COMMENTS, accept))
  return (
    <WebviewShell>
      <button onClick={() => setRestored(true)}>Restore hunk</button>
      <button onClick={() => post({ ...request, type: `${request.type}Result`, success: true })}>Accept request</button>
      <output>{sent()}</output>
      <div style={{ height: "600px" }}>
        <FullScreenDiffView
          diffs={restored() ? createPRDiffs(snapshot) : []}
          source={source}
          loading={false}
          sessionKey="recovery"
          worktreeId="local"
          prTarget={{ ...pr, worktreeId: "local" }}
          prSnapshot={snapshot}
          diffStyle="unified"
          onDiffStyleChange={() => {}}
          onClose={() => {}}
        />
      </div>
    </WebviewShell>
  )
}

function ChangesFixture() {
  const target = { ...pr, worktreeId: "diff" }
  const source = createReviewSources().mount(viewerReviewKey("fixture", "workspace", target))
  source.setComments([
    {
      id: "c1",
      file: "a.ts",
      side: "additions",
      line: 1,
      selectedText: "const source = 1",
      comment: "saved",
    },
  ])
  onMount(() => {
    post({ type: "diffViewer.context", key: "fixture" })
    post({ type: "setAvailableSources", currentId: "workspace", descriptors: [{ id: "workspace", type: "workspace" }] })
    post({ type: "diffViewer.prComments", target })
  })
  return (
    <WebviewShell>
      <button onClick={() => post({ ...request, type: `${request.type}Result`, success: true })}>Accept request</button>
      <output>{posts()}</output>
      <DiffViewerApp />
    </WebviewShell>
  )
}

render(
  location.hash === "#changes" ? ChangesFixture : location.hash === "#recovery" ? RecoveryFixture : Fixture,
  document.body,
)
