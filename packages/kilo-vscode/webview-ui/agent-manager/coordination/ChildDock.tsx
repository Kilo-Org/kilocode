// Workers with their own worktrees join the normal agent stack, with the same PR badges as the sidebar.
import { createMemo } from "solid-js"
import type { LinkedAgents, StackAgent } from "../../src/components/chat/linked-agents"
import type { ProjectSessionInfo } from "../../src/types/messages/agent-manager"
import type { ProjectStore } from "../project/store"
import { running, type Activity } from "../v2/activity"
import type { Sessions } from "../v2/sessions"
import { useBridge } from "../v2/vscode"
import { PRBadge } from "./PRBadge"
import { childRow, freedRow, ownedChildren, type ChildRow } from "./children"
import "./coordination.css"

export interface ChildDeps {
  /** The project whose state the app applies: its managed sessions, worktrees and PR statuses. */
  registry: { active(): Pick<ProjectStore, "id" | "managedSessions" | "freed" | "worktrees" | "prStatuses"> }
  activity: (projectId: string, worktreeId: string | null) => Activity
  sessionActivity: (id: string) => Activity
  /** Every project's sessions with their titles. */
  sessions: () => Record<string, ProjectSessionInfo[]>
  store: LinkedAgents["store"]
  /** Selects a child's worktree and opens its PR panel. */
  openPR: (target: { projectId: string; worktreeId: string }) => void
}

/** The dock and the usage tree follow the same ownership links, including released workers. */
function rowsByParent(deps: ChildDeps) {
  const store = deps.registry.active()
  const titles = new Map((deps.sessions()[store.id] ?? []).map((item) => [item.id, item.title]))
  const title = (id: string) => titles.get(id)
  const prs = store.prStatuses()
  const rows = new Map<string, ChildRow[]>()
  const add = (parent: string, row: ChildRow) => rows.set(parent, [...(rows.get(parent) ?? []), row])
  for (const child of ownedChildren(store.managedSessions(), store.worktrees())) {
    add(child.parentSessionId, childRow(child, title, (id) => deps.activity(store.id, id), prs))
  }
  for (const child of store.freed()) {
    add(child.parentSessionId, freedRow(child, title(child.id), deps.sessionActivity(child.id)))
  }
  return rows
}

/** The dock's dependencies, from the app's own objects. */
export function childDeps(
  registry: ChildDeps["registry"],
  activity: { project: ChildDeps["activity"] },
  catalog: ChildDeps["sessions"],
  sessions: Pick<Sessions, "scope" | "activityFor">,
  comments: { open: ChildDeps["openPR"] },
): ChildDeps {
  return {
    registry,
    activity: activity.project,
    sessionActivity: sessions.activityFor,
    sessions: catalog,
    store: (id) => sessions.scope(id)?.data.session,
    openPR: comments.open,
  }
}

export function linkChildren(deps: ChildDeps): LinkedAgents {
  const rows = createMemo(() => rowsByParent(deps))
  const names = createMemo(() => {
    const store = deps.registry.active()
    const names = new Map(store.freed().map((child) => [child.id, child.label]))
    for (const wt of store.worktrees()) {
      if (wt.ownerSessionId) names.set(wt.ownerSessionId, wt.label)
    }
    return names
  })
  return {
    name: (id) => names().get(id),
    agents: (id) => (rows().get(id ?? "") ?? []).map((row) => agent(row, deps.registry.active().id, deps.openPR)),
    store: deps.store,
  }
}

function agent(row: ChildRow, projectId: string, openPR: ChildDeps["openPR"]): StackAgent {
  const pr = row.pr
  return {
    id: row.sessionId ?? "",
    description: row.title,
    status:
      running(row.activity) || row.activity === "waiting"
        ? "running"
        : row.activity === "error"
          ? "error"
          : "completed",
    startedAt: 0,
    waiting: row.activity === "waiting",
    linked: {
      worktree: !!row.worktreeId,
      clearKey: row.clearKey,
      merged: pr && pr.state === "merged",
      badge: (close) => {
        if (!pr) return
        const vscode = useBridge()
        return (
          <PRBadge
            compact
            pr={pr}
            onOpenPR={() => {
              close()
              if (row.worktreeId) return openPR({ projectId, worktreeId: row.worktreeId })
              vscode.postMessage({ type: "agentManager.openExternal", url: pr.url })
            }}
          />
        )
      },
    },
  }
}
