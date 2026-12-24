import { Show, type JSX } from "solid-js"
import { Tooltip } from "@kilocode/kilo-ui/tooltip"
import { useLanguage } from "../src/context/language"
import type { LocalGitStats, WorktreeGitStats } from "../src/types/messages/agent-manager"
import { SessionActionsRow } from "../src/v2/session-actions-row"
import { freezeValue, useViewActive } from "../src/v2/view-active"
import { linkChildren, type ChildDeps } from "./coordination/ChildDock"
export { childDeps } from "./coordination/ChildDock"
import { provideLinkedAgents } from "../src/components/chat/linked-agents"
import { LOCAL } from "./navigate"

export function createSessionActionsRenderer(deps: {
  sessionId: () => string | undefined
  shared: () => string | undefined
  title: (id: string) => string | undefined
  selection: () => string | null
  readOnly: () => boolean
  localSessionIDs: () => string[]
  isPending: (id: string) => boolean
  localStats: () => LocalGitStats | undefined
  worktreeStats: () => Record<string, WorktreeGitStats>
  isGitRepo: () => boolean
  branch: () => string | undefined
  transferring: () => boolean
  detail: () => string
  onNewWorktree: () => void
  onNewWorktreeFromBranch: (branch: string) => void
  onConfigureWorktree: () => void
  onMoveToWorktree: (id: string) => void
  onShowChanges: () => void
  /** The children of a coordinating session, shown alongside its background agents. */
  children: ChildDeps
}) {
  provideLinkedAgents(linkChildren(deps.children))
  return (hasMessages: boolean, todos: JSX.Element, agents: JSX.Element) => {
    const active = useViewActive()
    const shared = freezeValue(active, () => {
      const id = deps.shared()
      return id && deps.title(id)
    })
    const { t } = useLanguage()
    const id = freezeValue(active, deps.sessionId)
    const sel = freezeValue(active, deps.selection)
    const ro = freezeValue(active, deps.readOnly)
    const locals = freezeValue(active, deps.localSessionIDs)
    const movable = () => sel() === LOCAL && !ro() && !!id() && locals().includes(id()!) && !deps.isPending(id()!)
    const stats = freezeValue(active, () => (sel() === LOCAL ? deps.localStats() : deps.worktreeStats()[sel() ?? ""]))
    const branch = freezeValue(active, () => (deps.isGitRepo() ? deps.branch() : undefined))
    const moving = freezeValue(active, deps.transferring)
    const detail = freezeValue(active, deps.detail)
    return (
      <SessionActionsRow
        hasMessages={hasMessages}
        branch={branch()}
        onNewWorktree={deps.onNewWorktree}
        onNewWorktreeFromBranch={deps.onNewWorktreeFromBranch}
        onConfigureWorktree={deps.onConfigureWorktree}
        onMoveToWorktree={movable() && id() ? () => deps.onMoveToWorktree(id()!) : undefined}
        moving={moving()}
        moveDetail={detail()}
        stats={stats()}
        onShowChanges={deps.onShowChanges}
        todos={todos}
        agents={<>
          {agents}
          <Show when={shared()}>
            {(title) => (
              <Tooltip value={`${title()} · ${t("agentManager.worker.hint")}`} placement="top">
                <span class="am-shared-tab">{t("agentManager.documents.scratchpad")}</span>
              </Tooltip>
            )}
          </Show>
        </>}
      />
    )
  }
}
