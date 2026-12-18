export type WorktreeLaunch = "agent" | "terminal"

export function isWorktreeLaunch(value: unknown): value is WorktreeLaunch {
  return value === "agent" || value === "terminal"
}

export interface WorktreeLaunchOptions {
  /** Omit for Quick Create; configured Agent sessions use createMultiVersion. */
  launch?: "terminal"
  name?: string
  baseBranch?: string
  branchName?: string
  /** Quick-create marker echoed on setup messages so a blocker can replace the transient overlay. */
  requestId?: string
}

export interface SetWorktreeLaunchMessage {
  type: "agentManager.setWorktreeLaunch"
  launch: WorktreeLaunch
  seq?: number
}

export interface WorktreeLaunchMessage {
  type: "agentManager.worktreeLaunch"
  launch: WorktreeLaunch
  seq?: number
}
