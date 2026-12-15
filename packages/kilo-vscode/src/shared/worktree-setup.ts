import type { WorktreeSetupErrorCode } from "../agent-manager/git-import"

export interface AgentManagerWorktreeSetupMessage {
  type: "agentManager.worktreeSetup"
  projectId?: string
  /** Launch/request correlation ID echoed on setup, ready, and terminal error messages. */
  requestId?: string
  /** Tracks the checkout before the real worktree row exists. */
  checkoutId?: string
  /** Shared multi-version group so pending rows reserve their place together. */
  groupId?: string
  /** Planned display label shown in place while git creates the worktree. */
  label?: string
  /** A ready session that should leave the current conversation in view. */
  background?: boolean
  /** Error already reported by another surface (e.g. importResult toast in NewWorktreeDialog). */
  silentError?: boolean
  status: "creating" | "starting" | "ready" | "error"
  message: string
  sessionId?: string
  terminalId?: string
  branch?: string
  worktreeId?: string
  errorCode?: WorktreeSetupErrorCode
}

export interface PendingCheckoutReservation {
  checkoutId: string
  /** Group a delegated checkout before its worker session exists. */
  parentSessionId?: string
  branch?: string
  label?: string
}

export interface AgentManagerMultiVersionProgressMessage {
  type: "agentManager.multiVersionProgress"
  projectId?: string
  /** Launch correlation ID for dialog-initiated multi-version runs (omitted for background tool runs). */
  requestId?: string
  status: "creating" | "done"
  total: number
  completed: number
  groupId?: string
  /** In-place pending rows reserved together so multi-version launches render in a single frame. */
  pending?: PendingCheckoutReservation[]
}

export function worktreeReady(
  projectId: string | undefined,
  sessionId: string,
  branch: string,
  worktreeId?: string,
  background?: boolean,
  requestId?: string,
): AgentManagerWorktreeSetupMessage {
  return {
    type: "agentManager.worktreeSetup",
    status: "ready",
    message: "Worktree ready",
    projectId,
    requestId,
    sessionId,
    branch,
    worktreeId,
    background,
  }
}
