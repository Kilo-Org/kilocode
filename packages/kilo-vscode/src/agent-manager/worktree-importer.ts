import { randomUUID } from "node:crypto"
import type { SessionInfo } from "@opencode/client"
import type { AgentManagerOutMessage } from "./types"
import type { WorktreeManager, CreateWorktreeResult } from "./WorktreeManager"
import type { WorktreeStateManager } from "./WorktreeStateManager"
import { classifyWorktreeError } from "./git-import"

export interface WorktreeImporterHost {
  manager(): WorktreeManager | undefined
  state(): WorktreeStateManager | undefined
  post(msg: AgentManagerOutMessage): void
  push(): void
  setup(path: string, branch: string | undefined, worktreeId: string): Promise<void>
  session(path: string, branch: string, worktreeId?: string): Promise<SessionInfo | null>
  register(sessionId: string, directory: string): void
  acquirePtyCleanup?(directory: string): Promise<() => void>
  ready(sessionId: string, result: CreateWorktreeResult, worktreeId?: string): void
  log(...args: unknown[]): void
}

export class WorktreeImporter {
  private importing = false

  constructor(private readonly host: WorktreeImporterHost) {}

  async branches(projectId?: string): Promise<void> {
    const manager = this.host.manager()
    if (!manager) {
      this.host.post({
        type: "agentManager.branches",
        projectId,
        branches: [],
        defaultBranch: "main",
        errorCode: "not_git_repo",
      })
      return
    }

    try {
      const result = await manager.listBranches()
      const state = this.host.state()
      const configured = state?.getDefaultBaseBranch()
      const base =
        configured && result.branches.some((branch) => branch.name === configured) ? configured : result.defaultBranch
      void manager.prefetchBase(base).catch((err) => this.host.log("Failed to prefetch base branch:", err))
      const checked = await manager.checkedOutBranches()
      const branches = result.branches.map((branch) => ({
        ...branch,
        isCheckedOut: checked.has(branch.name),
      }))

      if (state && configured && !branches.some((branch) => branch.name === configured)) {
        this.host.log(`Default base branch "${configured}" no longer exists, clearing`)
        state.setDefaultBaseBranch(undefined)
        this.host.push()
      }

      this.host.post({
        type: "agentManager.branches",
        projectId,
        branches,
        defaultBranch: result.defaultBranch,
      })
    } catch (error) {
      this.host.log(`Failed to list branches: ${error}`)
      const code = classifyWorktreeError(error instanceof Error ? error.message : String(error))
      // Only the two setup blockers the dialog explains; other failures keep today's empty list.
      const errorCode = code === "not_git_repo" || code === "no_commits" ? code : undefined
      this.host.post({
        type: "agentManager.branches",
        projectId,
        branches: [],
        defaultBranch: "main",
        ...(errorCode ? { errorCode } : {}),
      })
    }
  }

  async branch(branch: string, projectId?: string): Promise<void> {
    await this.run({ branch }, projectId)
  }

  async pr(url: string, projectId?: string): Promise<void> {
    await this.run({ url }, projectId)
  }

  private async run(target: { branch: string } | { url: string }, projectId?: string): Promise<void> {
    const manager = this.host.manager()
    const state = this.host.state()
    if (!manager || !state) {
      this.host.post({ type: "agentManager.importResult", projectId, success: false, message: "Not a git repository" })
      return
    }
    if (this.busy(projectId)) return
    this.importing = true
    const branch = "branch" in target
    const creating = branch ? "Creating worktree from branch..." : "Resolving PR..."
    const setup = branch ? "Running setup script..." : "Setting up worktree..."
    const duplicate = branch
      ? `Branch "${target.branch}" is already checked out in another worktree`
      : "This PR's branch is already checked out in another worktree"
    const checkoutId = randomUUID()
    let createdWorktreeId: string | undefined
    try {
      const progress = { type: "agentManager.worktreeSetup", projectId, status: "creating", checkoutId } as const
      this.host.post({ ...progress, message: creating, branch: branch ? target.branch : undefined })
      const result = branch
        ? await manager.createWorktree({ existingBranch: target.branch })
        : await manager.createFromPR(target.url)
      const success = branch ? `Opened branch ${target.branch}` : `Opened PR branch ${result.branch}`
      const log = branch ? `Imported branch ${target.branch}` : `Imported PR ${target.url}`
      const worktree = state.addWorktree({
        branch: result.branch,
        path: result.path,
        parentBranch: result.parentBranch,
        remote: result.remote,
        branchOwned: false,
      })
      createdWorktreeId = worktree.id
      try {
        this.host.post({ ...progress, message: setup, branch: result.branch, worktreeId: worktree.id })
        this.host.push()
        await this.host.setup(result.path, result.branch, worktree.id)
        const session = await this.host.session(result.path, result.branch, worktree.id)
        if (!session) throw new Error("Failed to create session")
        state.addSession(session.id, worktree.id)
        this.host.register(session.id, result.path)
        this.host.post({ type: "agentManager.importResult", projectId, success: true, message: success })
        this.host.ready(session.id, result, worktree.id)
        this.host.log(`${log} as worktree ${worktree.id}`)
      } catch (error) {
        let releasePtyCleanup: (() => void) | undefined
        if (this.host.acquirePtyCleanup) {
          try {
            releasePtyCleanup = await this.host.acquirePtyCleanup(result.path)
          } catch (cleanup) {
            this.host.log("Failed to remove worktree PTYs:", cleanup)
            throw error
          }
        }
        try {
          await manager.removeWorktree(result.path)
          state.removeWorktree(worktree.id)
          createdWorktreeId = undefined
          this.host.push()
        } finally {
          releasePtyCleanup?.()
        }
        throw error
      }
    } catch (error) {
      this.importError(error, duplicate, projectId, checkoutId, createdWorktreeId)
    } finally {
      this.importing = false
    }
  }

  private busy(projectId?: string): boolean {
    if (!this.importing) return false
    this.host.post({
      type: "agentManager.importResult",
      projectId,
      success: false,
      message: "Another import is already in progress",
    })
    return true
  }

  private importError(
    error: unknown,
    duplicate: string,
    projectId?: string,
    checkoutId?: string,
    worktreeId?: string,
  ): void {
    const raw = error instanceof Error ? error.message : String(error)
    const message = raw.includes("already used by worktree") || raw.includes("already checked out") ? duplicate : raw
    const manager = this.host.manager()
    const code = classifyWorktreeError(message, {
      cwd: manager?.repo,
      probeFailed: manager?.gitProbeFailed,
      err: error,
    })
    this.host.post({
      type: "agentManager.worktreeSetup",
      projectId,
      status: "error",
      checkoutId,
      worktreeId,
      silentError: true,
      message,
      errorCode: code,
    })
    this.host.post({ type: "agentManager.importResult", projectId, success: false, message, errorCode: code })
  }
}
