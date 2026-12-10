export type WorktreeLaunch = "agent" | "terminal"

export interface WorktreeLaunchOptions {
  launch?: WorktreeLaunch
  name?: string
  baseBranch?: string
  branchName?: string
  /** Quick-create marker echoed on setup messages so a blocker can replace the transient overlay. */
  requestId?: string
}
