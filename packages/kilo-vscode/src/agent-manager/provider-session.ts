// Session creation for a worktree, split out of AgentManagerProvider. Preparation and MCP warmup stay detached
// from the awaited session.create so the first prompt can arrive early.
import type { OpenCodeClient, SessionInfo } from "@opencode/client"
import type { AgentManagerConnection } from "./connection"
import type { AgentManagerOutMessage } from "./types"
import { getErrorMessage } from "./errors"
import { prepareDirectory } from "./mcp-warmup"
import { sessionCreateBody } from "./session-create"
import type { CreationBoot } from "./provider-lifecycle"

export interface ProviderSessionHost {
  readonly connection: AgentManagerConnection
  postToWebview(message: AgentManagerOutMessage): void
  log(...args: unknown[]): void
}

export async function createSessionInWorktree(
  host: ProviderSessionHost,
  worktreePath: string,
  branch: string,
  worktreeId?: string,
  timing?: { mark(label: string): void },
  model?: { providerID: string; modelID: string; variant?: string },
  agent?: string,
  boot?: CreationBoot,
  requestId?: string,
  groupId?: string,
): Promise<SessionInfo | null> {
  let client: OpenCodeClient
  try {
    client = await host.connection.client()
  } catch (err) {
    host.log("createSessionInWorktree: client not available:", err)
    host.postToWebview({
      type: "agentManager.worktreeSetup",
      status: "error",
      message: "Not connected to CLI backend",
      worktreeId,
      requestId,
      groupId,
    })
    return null
  }

  host.postToWebview({
    type: "agentManager.worktreeSetup",
    status: "starting",
    message: "Starting session...",
    branch,
    worktreeId,
    requestId,
    groupId,
  })

  try {
    void prepareDirectory(client, worktreePath, (...args) => host.log(...args)).catch((err) =>
      host.log("Worktree preparation failed:", err),
    )
    const metadata = await boot?.metadata()
    const created = await client.session.create(
      sessionCreateBody({ directory: worktreePath, model, agent, metadata, title: boot?.title }),
    )
    timing?.mark("session")
    return created
  } catch (error) {
    host.postToWebview({
      type: "agentManager.worktreeSetup",
      status: "error",
      message: `Failed to create session: ${getErrorMessage(error)}`,
      worktreeId,
      requestId,
      groupId,
    })
    return null
  }
}
