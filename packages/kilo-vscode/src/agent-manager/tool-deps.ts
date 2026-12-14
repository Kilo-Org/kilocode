// Starts the sessions of an `agent_manager` request with dependencies built from the provider.
import type { ProviderHostsSource } from "./provider-hosts"
import type { AgentManagerOutMessage } from "./types"
import { startFromTool, type ToolDeps, type ToolRequest } from "./tool-start"
import type { WorktreeManager } from "./WorktreeManager"
import type { WorktreeStateManager } from "./WorktreeStateManager"
import { PLATFORM_METADATA } from "./session-create"
import { epicSender } from "./prompt-attribution"

export interface ToolDepsSource extends ProviderHostsSource {
  getRoot(): string | undefined
  getStateManager(): WorktreeStateManager | undefined
  getWorktreeManager(): WorktreeManager | undefined
  syncWorktrees(): Promise<void>
  readonly toolRequests: Set<string>
  /** While above zero, new worktrees set up in the background instead of taking the selection. */
  quietSetup: number
  readonly updates?: { delegated(sessionId: string): void }
}

/** The user stays with the session that started them: new worktrees set up in the background, under it in the sidebar. */
export async function startTool(p: ToolDepsSource, req: ToolRequest): Promise<void> {
  p.quietSetup++
  try {
    await startFromTool(toolDeps(p), req)
  } finally {
    p.quietSetup--
  }
}

function toolDeps(p: ToolDepsSource): ToolDeps {
  const client = p.connection.current()
  return {
    getClient: () => {
      if (!client) throw new Error("Not connected to CLI backend")
      return client
    },
    getRoot: () => p.getRoot(),
    // The request runs inside its owning project's scope when the caller directory matched one.
    getProjectId: () => p.projectScope.current()?.id ?? p.contexts.active()?.id,
    getState: () => p.getStateManager(),
    swarmWorktrees: !!p.updates,
    sender: (from) => client ? epicSender(client, p.getStateManager(), from) : Promise.resolve(undefined),
    getPanel: () => p.panel,
    openPanel: (preserveFocus) => p.openPanel(preserveFocus),
    waitReady: (context) => p.waitForStateReady(context),
    createWorktree: (opts) => p.createWorktreeOnDisk(opts),
    claimRequest: (id) => claim(p.toolRequests, id),
    cleanupWorktree: async (wid, dir) => {
      const release = await p.acquirePtyCleanup(dir)
      try {
        await p.getWorktreeManager()?.removeWorktree(dir)
        p.getStateManager()?.removeWorktree(wid)
        await p.syncWorktrees()
        p.pushState()
      } finally {
        release()
      }
    },
    hasScript: () => p.getSetupScriptService()?.hasScript() ?? false,
    setup: (dir, branch, id) => p.runSetupScriptForWorktree(dir, branch, id),
    createSessionInWorktree: (dir, branch, id, _source, boot, timing, model, agent) =>
      p.createSessionInWorktree(dir, branch, id, timing, model, agent, boot),
    sessionMetadata: async () => PLATFORM_METADATA,
    registerWorktreeSession: (sid, dir) => p.registerWorktreeSession(sid, dir),
    notifyReady: (sid, result, wid) => p.notifyWorktreeReady(sid, result, wid, true),
    delegated: (sid) => p.updates?.delegated(sid),
    push: () => p.pushState(),
    post: (message) => p.postToWebview(message as AgentManagerOutMessage),
    log: (...args) => p.log(...args),
    error: (message) => p.host.showError(message),
  }
}

/** A start request is handled once; the last 100 request IDs are remembered. */
function claim(requests: Set<string>, id: string): boolean {
  if (requests.has(id)) return false
  const oldest = requests.size >= 100 ? requests.values().next().value : undefined
  if (oldest) requests.delete(oldest)
  requests.add(id)
  return true
}
