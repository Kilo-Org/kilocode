// The records Agent Manager persists per project: worktrees, sections, the sessions filed under them, and the children
// whose worktrees were freed. WorktreeStateManager owns them and re-exports these types.
import type { SidebarTarget } from "./project/route"
import type { WorktreeBase } from "./worktree-base"

/** Accept a persisted sidebar target only when its shape matches a known kind. */
export function validTarget(value: unknown): SidebarTarget | undefined {
  if (!value || typeof value !== "object") return undefined
  const target = value as Record<string, unknown>
  if (typeof target.projectId !== "string") return undefined
  if (target.kind === "local") return { projectId: target.projectId, kind: "local" }
  if (target.kind === "worktree" && typeof target.worktreeId === "string") {
    return { projectId: target.projectId, kind: "worktree", worktreeId: target.worktreeId }
  }
  if (target.kind === "session" && typeof target.sessionId === "string") {
    return { projectId: target.projectId, kind: "session", sessionId: target.sessionId }
  }
  return undefined
}

/** Worktree fields shared with the Agent Manager panel. */
export interface WorktreeState extends WorktreeBase {
  id: string
  branch: string
  path: string
  createdAt: string
  /** Shared identifier for worktrees created together via multi-version mode. */
  groupId?: string
  /** User-provided display name for the worktree. */
  label?: string
  /** Cached PR number for instant badge display on reload. */
  prNumber?: number
  /** Cached PR URL for instant badge display on reload. */
  prUrl?: string
  /** Cached PR state for correct badge color on reload (open/merged/closed/draft). */
  prState?: string
  /** Section this worktree belongs to, or undefined for ungrouped. */
  sectionId?: string
  /** Pinned worktrees show at the top of the sidebar. The section is kept for when the pin is removed. */
  pinned?: boolean
  /**
   * The child session Agent Manager created this worktree for. Only such a worktree belongs to its child: it is grouped
   * under the child's parent, and freed with the child. A child started in an existing worktree never owns it.
   */
  ownerSessionId?: string
  /** User-launched workers share the Swarm but do not send automatic PR updates to its coordinator. */
  addedByUser?: boolean
}

export interface Worktree extends WorktreeState {
  /** Direct assigner, retained when the owner's tab is closed. The Swarm board ID can be an ancestor. */
  ownerParentSessionId?: string
  /** Do not reclaim an already merged checkout just because its assignment was recovered. */
  recoveredOwner?: boolean
  /** Original branch created with the worktree, used for cleanup after a manual branch change. */
  originalBranch?: string
  /** Whether Agent Manager created and may safely clean up this branch. Undefined preserves legacy behavior. */
  branchOwned?: boolean
  /** Initial session whose prompts may name this placeholder branch once. */
  autoNameSessionId?: string
  /** Number of prompts observed for the armed session; bounds rename attempts. */
  autoNamePromptCount?: number
}

export interface Section {
  id: string
  name: string
  /** Color label (e.g. "Red", "Blue") mapped to VS Code theme CSS vars at render time, or null for default. */
  color: string | null
  /** Position among sections. Ungrouped worktrees are always rendered above sections. */
  order: number
  collapsed: boolean
}

export interface ManagedSession {
  id: string
  worktreeId: string | null
  createdAt: string
  /** The session coordinating this child, whether launched by the user or the agent_manager tool. */
  parentSessionId?: string
  /** Same-checkout context only. Never an assignment or an ownership link. */
  sharedSessionId?: string
}

/**
 * A session another session started whose worktree was freed, once its pull request merged or its parent released it.
 * It stays listed under its parent with the branch and pull request it had, and is filed as a session again when it
 * gets a worktree back.
 */
export interface FreedChild extends Pick<Worktree, "branch" | "label" | "prNumber" | "prUrl" | "prState" | "addedByUser"> {
  /** Older releases recorded only the worker branch. */
  parentBranch?: string
  remote?: string
  parentSessionId: string
  createdAt: string
  freedAt: string
}

export function freedChild(wt: Worktree, parentSessionId: string, createdAt: string, freedAt: string): FreedChild {
  return {
    parentSessionId,
    createdAt,
    freedAt,
    branch: wt.branch,
    addedByUser: wt.addedByUser,
    parentBranch: wt.parentBranch,
    remote: wt.remote,
    label: wt.label,
    prNumber: wt.prNumber,
    prUrl: wt.prUrl,
    prState: wt.prState,
  }
}
