import { randomUUID } from "node:crypto"
import { TERMINAL_PREFIX } from "../shared/terminal-tab-id"
import type { WorktreeLaunch, WorktreeLaunchOptions } from "../shared/worktree-launch"
import { sanitizeBranchName } from "./branch-name"
import { getErrorMessage } from "./errors"
import type { Host } from "./host"
import type { ProjectContext } from "./project/context"
import { createLifecycleWorktree, type LifecycleHost } from "./provider-lifecycle"
import type { TerminalRouter } from "./terminal-routing"

type LaunchStore = Pick<Host, "getWorktreeLaunch" | "saveWorktreeLaunch">

export async function launchWorktree(
  ctx: ProjectContext,
  host: LifecycleHost,
  storage: LaunchStore,
  terminals: Pick<TerminalRouter, "create">,
  opts: WorktreeLaunchOptions,
): Promise<void> {
  const launch = opts.launch ?? storage.getWorktreeLaunch?.() ?? "agent"
  const created =
    launch === "terminal"
      ? await createTerminalWorktree(
          ctx,
          host,
          (id) => terminals.create(`${TERMINAL_PREFIX}${randomUUID()}`, "tab", id),
          opts,
        )
      : await createLifecycleWorktree(ctx, host, opts)
  if (created) await rememberWorktreeLaunch(host, storage, launch)
}

export async function rememberWorktreeLaunch(
  host: LifecycleHost,
  storage: LaunchStore,
  launch: WorktreeLaunch,
): Promise<void> {
  if (!storage.saveWorktreeLaunch || launch === storage.getWorktreeLaunch?.()) return
  await storage.saveWorktreeLaunch(launch).catch((error: unknown) => host.log("Could not save worktree launch:", error))
  host.push()
}

async function createTerminalWorktree(
  ctx: Pick<ProjectContext, "id">,
  host: Pick<LifecycleHost, "createOnDisk" | "runSetup" | "post">,
  openTerminal: (worktreeId: string) => Promise<string | undefined>,
  opts: WorktreeLaunchOptions,
): Promise<boolean> {
  const name = opts.name?.trim() || undefined
  const created = await host.createOnDisk({
    baseBranch: opts.baseBranch,
    branchName: opts.branchName || (name ? sanitizeBranchName(name) || undefined : undefined),
    requestId: opts.requestId,
    name: opts.branchName || name,
    label: opts.branchName || name,
  })
  if (!created) return false
  const message = {
    type: "agentManager.worktreeSetup",
    projectId: ctx.id,
    requestId: opts.requestId,
    branch: created.result.branch,
    worktreeId: created.worktree.id,
  } as const
  try {
    await host.runSetup(created.result.path, created.result.branch, created.worktree.id)
    const terminalId = await openTerminal(created.worktree.id)
    if (!terminalId) {
      // The terminal router reports the failure; end setup without removing the usable checkout.
      host.post({ ...message, status: "error", message: "", silentError: true })
      return false
    }
    host.post({ ...message, status: "ready", message: "Worktree ready", terminalId })
    return true
  } catch (error) {
    host.post({ ...message, status: "error", message: getErrorMessage(error) })
  }
  return false
}
