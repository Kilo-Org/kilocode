import { createSignal, onCleanup, onMount, type Component } from "solid-js"
import { useLanguage } from "../src/context/language"
import { useBridge } from "./v2/vscode"
import type { BranchInfo, WorktreeState } from "../src/types/messages/agent-manager"
import { remoteRef } from "../../src/agent-manager/worktree-base"
import { ProjectBranchDialog } from "./ProjectBranchDialog"

export const WorktreeBaseDialog: Component<{ worktree: WorktreeState; project: string; resetReview: () => void; close: () => void }> = (props) => {
  const vscode = useBridge()
  const { t } = useLanguage()
  const [branches, setBranches] = createSignal<BranchInfo[]>()
  const context = { projectId: props.project, sessionId: props.worktree.id, scope: "branch" }
  onMount(() => {
    const off = vscode.onMessage((msg) => {
      if (msg.type === "agentManager.diffBranches" && msg.projectId === context.projectId && msg.sessionId === `${context.sessionId}#branch`) {
        setBranches(msg.branches)
      }
    })
    onCleanup(off)
    vscode.postMessage({ type: "agentManager.requestDiffBranches", ...context })
  })
  return (
    <ProjectBranchDialog
      title={`${t("agentManager.dialog.baseBranch")} · ${props.worktree.branch}`}
      autoLabel={t("diffViewer.baseBranch.default")}
      detected={remoteRef(props.worktree)}
      selected={props.worktree.diffBase}
      branches={() => branches() ?? []}
      loading={() => !branches()}
      onSelect={(branch) => {
        if (branch === props.worktree.diffBase) return
        props.resetReview()
        vscode.postMessage({ type: "agentManager.setDiffBaseBranch", ...context, branch })
      }}
      onClose={props.close}
    />
  )
}
