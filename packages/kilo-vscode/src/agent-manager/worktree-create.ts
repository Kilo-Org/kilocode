import { randomUUID } from "node:crypto"
import type { Worktree, WorktreeStateManager } from "./WorktreeStateManager"
import type { WorktreeManager, CreateWorktreeResult } from "./WorktreeManager"
import { chooseBaseBranch } from "./base-branch"
import { classifyWorktreeError, type WorktreeSetupErrorCode } from "./git-import"
import type { AgentManagerOutMessage } from "./types"
import type { WorktreeCreationBatch } from "./worktree-batch"

export type CreateWorktreeOnDiskOptions = {
  /** Pre-allocated checkout ID when the caller reserved pending rows up front. */
  checkoutId?: string
  groupId?: string
  baseBranch?: string
  freshBase?: { remote?: string }
  baseRef?: string
  branchName?: string
  existingBranch?: string
  name?: string
  label?: string
  /** Quick-create marker, echoed on setup messages so the webview can replace the transient overlay. */
  requestId?: string
  /** Reads shared by one multi-worktree request; omit for a single creation. */
  batch?: WorktreeCreationBatch
  onError?: (failure: WorktreeCreationFailure) => void
}

export type WorktreeCreationFailure = {
  message: string
  code?: WorktreeSetupErrorCode
}

export type CreateWorktreeOnDiskResult = {
  worktree: Worktree
  result: CreateWorktreeResult
}

export interface CreateWorktreeOnDiskContext {
  getWorktreeManager: () => WorktreeManager | undefined
  getStateManager: () => WorktreeStateManager | undefined
  postToWebview: (message: AgentManagerOutMessage) => void
  pushState: () => void
  log: (...args: unknown[]) => void
}

function report(opts: CreateWorktreeOnDiskOptions | undefined, failure: WorktreeCreationFailure): void {
  const onError = opts?.onError
  if (!onError) return
  onError(failure)
}

/**
 * Create a git worktree on disk and register it in state. Returns null on failure.
 *
 * Pure orchestration — no vscode imports.
 */
export async function createWorktreeOnDisk(
  ctx: CreateWorktreeOnDiskContext,
  opts?: CreateWorktreeOnDiskOptions,
): Promise<CreateWorktreeOnDiskResult | null> {
  const manager = ctx.getWorktreeManager()
  const state = ctx.getStateManager()
  const requestId = opts?.requestId
  const checkoutId = opts?.checkoutId ?? randomUUID()
  if (!manager || !state) {
    failCreation(ctx, opts, checkoutId, "Open a folder that contains a git repository to use worktrees", "not_git_repo")
    return null
  }

  ctx.postToWebview({
    type: "agentManager.worktreeSetup",
    status: "creating",
    message: "Creating git worktree...",
    checkoutId,
    groupId: opts?.groupId,
    branch: opts?.branchName ?? opts?.existingBranch,
    label: opts?.label ?? opts?.name,
    requestId,
  })

  const result = await runWorktreeCreate(ctx, manager, state, checkoutId, opts)
  if (!result) return null

  const worktree = state.addWorktree({
    branch: result.branch,
    path: result.path,
    parentBranch: result.parentBranch,
    remote: result.remote,
    groupId: opts?.groupId,
    label: opts?.label,
    branchOwned: !opts?.existingBranch,
  })

  // Bind the pending checkout to the new worktree and mark it busy before pushing state so the swap is atomic.
  ctx.postToWebview({
    type: "agentManager.worktreeSetup",
    status: "creating",
    message: "Setting up worktree...",
    checkoutId,
    groupId: opts?.groupId,
    branch: result.branch,
    label: opts?.label,
    worktreeId: worktree.id,
    requestId,
  })
  ctx.pushState()

  return { worktree, result }
}

function failCreation(
  ctx: CreateWorktreeOnDiskContext,
  opts: CreateWorktreeOnDiskOptions | undefined,
  checkoutId: string,
  message: string,
  errorCode: WorktreeSetupErrorCode | undefined,
): void {
  report(opts, { message, code: errorCode })
  ctx.postToWebview({
    type: "agentManager.worktreeSetup",
    status: "error",
    message,
    errorCode,
    checkoutId,
    groupId: opts?.groupId,
    requestId: opts?.requestId,
  })
}

async function runWorktreeCreate(
  ctx: CreateWorktreeOnDiskContext,
  manager: WorktreeManager,
  state: WorktreeStateManager,
  checkoutId: string,
  opts?: CreateWorktreeOnDiskOptions,
): Promise<CreateWorktreeResult | null> {
  try {
    const effectiveBase = opts?.existingBranch ? undefined : await resolveBaseBranch(ctx, manager, state, opts)
    return await manager.createWorktree(
      {
        prompt: opts?.name || "kilo",
        baseBranch: effectiveBase ?? opts?.baseBranch,
        freshBase: opts?.freshBase,
        baseRef: opts?.baseRef,
        branchName: opts?.branchName,
        existingBranch: opts?.existingBranch,
      },
      opts?.batch,
    )
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    const errorCode = classifyWorktreeError(msg, {
      cwd: manager.repo,
      probeFailed: manager.gitProbeFailed,
      err: error,
    })
    ctx.log(`Worktree creation failed: ${msg}`)
    failCreation(ctx, opts, checkoutId, msg, errorCode)
    return null
  }
}

/** Resolve the effective base branch using the configured default, explicit override, and existence check. */
async function resolveBaseBranch(
  ctx: CreateWorktreeOnDiskContext,
  manager: WorktreeManager,
  state: WorktreeStateManager,
  opts?: CreateWorktreeOnDiskOptions,
): Promise<string | undefined> {
  if (opts?.baseBranch) return opts.baseBranch
  const configured = state.getDefaultBaseBranch()
  if (!configured) return undefined

  const check = () => manager.branchExists(configured)
  const configuredExists = await (opts?.batch?.once(`configured:${configured}`, check) ?? check())
  const result = chooseBaseBranch({ configured, configuredExists })

  if (result.stale) clearStaleDefaultBaseBranch(ctx, state, result.stale)
  return result.branch
}

/** Reset a stale default base branch and notify the webview. */
function clearStaleDefaultBaseBranch(
  ctx: CreateWorktreeOnDiskContext,
  state: WorktreeStateManager,
  stale: string,
): void {
  ctx.log(`Default base branch "${stale}" no longer exists, clearing`)
  state.setDefaultBaseBranch(undefined)
  ctx.pushState()
}
